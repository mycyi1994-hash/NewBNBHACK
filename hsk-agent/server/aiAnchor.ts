// Records each round of Moa AI's decisions on HSK Chain, so nobody (this server included) can rewrite the record
// unnoticed: one transaction per closed 4-hour candle, from the agent wallet to itself, value 0, whose input is the
// candle time and the three decision hashes (the format is in src/aiAnchor.ts and in the README).
//
// Off unless MOA_AI_ANCHOR=on. It spends the agent wallet's gas, so everything here errs towards not sending:
//  - one attempt per candle, ever: the attempt is written down before anything is sent, so a crash cannot send twice;
//  - at most MOA_AI_ANCHOR_PER_DAY sends a UTC day (8: six candles and a little slack);
//  - nothing is sent when the wallet would be left under MOA_AI_ANCHOR_FLOOR_HSK (2 HSK: trades keep their gas), or
//    when one record would cost more than MOA_AI_ANCHOR_MAX_FEE_HSK (0.05 HSK; one costs about 0.013 at 500 gwei);
//  - no retry: a failed or refused attempt is recorded with its reason, and the next round gets its own one attempt;
//  - the send itself is the executor's (server/executor.ts sendAnchor): the same key, the same one-at-a-time line as
//    every trade, so the nonces never collide. This file never sees the key.
// The state (off, on, failing and why) is served in the feed and in /api/health, so a failure shows without logs.
import { parseEther, type Hex } from 'viem';
import { anchorCandles, encodeAnchor, roundFinal, roundOf, type AnchorRef, type AnchorStatus } from '../src/aiAnchor.ts';
import type { AiDecision } from '../src/aiPilot.ts';
import type { Asset } from '../src/intent.ts';
import type { AnchorLimits, AnchorSent } from './executor.ts';

type Env = Record<string, string | undefined>;
/**
 * sending: written down, about to be sent; sent: on its way, no receipt yet (looked up again on later looks);
 * ok: in a block; failed: sent or possibly sent, and it did not land; refused: nothing was sent (a limit said no).
 */
export type AttemptStatus = 'sending' | 'sent' | 'ok' | 'failed' | 'refused';
export interface AnchorAttempt {
  candle: number; at: number; status: AttemptStatus;
  /** The round's decision hashes, in the payload's coin order. */
  hashes: Hex[];
  tx?: Hex; block?: number; reason?: string;
  /** Gas used and the whole fee in wei (as text), once it landed. */
  gasUsed?: string; feeWei?: string;
}

export interface AnchorConfig extends AnchorLimits { on: boolean; perDay: number }
export const ANCHOR_PER_DAY = 8, ANCHOR_FLOOR_HSK = '2', ANCHOR_MAX_FEE_HSK = '0.05';
const amount = (v: string | undefined, dflt: string) => parseEther(v && /^\d+(\.\d{1,18})?$/.test(v.trim()) ? v.trim() : dflt);
/** On only when MOA_AI_ANCHOR is exactly "on" (any case). Limits that cannot be read fall back to the safe defaults. */
export function anchorConfig(env: Env): AnchorConfig {
  const n = Number(env.MOA_AI_ANCHOR_PER_DAY);
  return {
    on: String(env.MOA_AI_ANCHOR ?? '').trim().toLowerCase() === 'on',
    perDay: Number.isInteger(n) && n >= 1 && n <= 24 ? n : ANCHOR_PER_DAY,
    floorWei: amount(env.MOA_AI_ANCHOR_FLOOR_HSK, ANCHOR_FLOOR_HSK),
    maxFeeWei: amount(env.MOA_AI_ANCHOR_MAX_FEE_HSK, ANCHOR_MAX_FEE_HSK),
  };
}

/** What recording reaches outside itself: the store, the executor's send, and a receipt lookup. */
export interface AnchorBook {
  list(asset: Asset): AiDecision[];
  anchors(): AnchorAttempt[];
  /** Adds the attempt, or replaces the one for the same candle. Saved before it returns. */
  putAnchor(a: AnchorAttempt): void;
}
export interface AnchorDeps {
  send(data: Hex, lim: AnchorLimits): Promise<AnchorSent>;
  receipt(tx: Hex): Promise<{ ok: boolean; block: number; gasUsed: string; feeWei: string } | null>;
}

const DAY_MS = 86_400_000;
/** An attempt still marked "sending" after this was cut off (the server stopped): it is closed, never sent again. */
export const SENDING_STALE_MS = 5 * 60_000;
/** A sent transaction's receipt is looked for on later looks for this long. */
export const SETTLE_MS = DAY_MS;
/** Attempts that reached the send, on this UTC day. A refusal sent nothing and does not count. */
export const sentOn = (attempts: AnchorAttempt[], now: number) => attempts.filter((a) => a.status !== 'refused' && Math.floor(a.at / DAY_MS) === Math.floor(now / DAY_MS)).length;

/**
 * One look, after the coins have decided: settle what was sent earlier, then anchor each round that is complete, can
 * no longer change, and has no attempt yet (the candle that closed last and the one before it; never older ones).
 * Returns the attempts made or settled now. Never throws, never sends twice for a candle, never loops.
 */
export async function anchorOnce(book: AnchorBook, cfg: AnchorConfig, deps: AnchorDeps, now = Date.now()): Promise<AnchorAttempt[]> {
  if (!cfg.on) return [];
  const out: AnchorAttempt[] = [];
  const put = (a: AnchorAttempt) => { book.putAnchor(a); out.push(a); return a; };
  for (const a of book.anchors()) {
    if (a.status === 'sending' && now - a.at > SENDING_STALE_MS) put({ ...a, status: 'failed', reason: 'the server stopped while sending; this round is not sent again' });
    if (a.status === 'sent' && a.tx && now - a.at < SETTLE_MS) {
      const r = await deps.receipt(a.tx).catch(() => null);
      if (r) put({ ...a, status: r.ok ? 'ok' : 'failed', block: r.block, gasUsed: r.gasUsed, feeWei: r.feeWei, ...(r.ok ? { reason: undefined } : { reason: 'the transaction reverted' }) });
    }
  }
  for (const candle of anchorCandles(now)) {
    if (book.anchors().some((a) => a.candle === candle)) continue;   // one attempt per candle, ever
    const round = roundOf(book.list, candle);
    if (!round || !roundFinal(round, candle, now)) continue;
    const hashes = round.map((d) => d.hash);
    const base = { candle, at: now, hashes };
    if (sentOn(book.anchors(), now) >= cfg.perDay) { put({ ...base, status: 'refused', reason: `the daily limit (${cfg.perDay}) is used up` }); continue; }
    let data: Hex;
    try { data = encodeAnchor(candle, hashes); } catch (e) { put({ ...base, status: 'refused', reason: e instanceof Error ? e.message : String(e) }); continue; }
    // Written down first: whatever happens to this process from here, this candle is never sent again.
    book.putAnchor({ ...base, status: 'sending' });
    let r: AnchorSent;
    try { r = await deps.send(data, { floorWei: cfg.floorWei, maxFeeWei: cfg.maxFeeWei, waitMs: cfg.waitMs }); } catch (e) { r = { ok: false, reason: (e instanceof Error ? e.message : String(e)).slice(0, 160) }; }
    put(r.ok ? { ...base, status: 'ok', tx: r.tx, block: r.block, gasUsed: r.gasUsed, feeWei: r.feeWei }
      : r.refused ? { ...base, status: 'refused', reason: r.reason }
        : r.tx ? { ...base, status: 'sent', tx: r.tx, reason: r.reason } : { ...base, status: 'failed', reason: r.reason });
  }
  return out;
}

/** A sent transaction with no receipt after this long counts as failing (it is still looked up for SETTLE_MS). */
export const SENT_LATE_MS = 10 * 60_000;
/**
 * off unless switched on; failing while the last attempt did not land (with its reason) or the server has no key to
 * sign with; on otherwise, including before the first round. `local` and `explorer` tell the page where to look.
 */
export function anchorStatus(cfg: Pick<AnchorConfig, 'on'>, attempts: AnchorAttempt[], where: { hasKey: boolean; local?: boolean; explorer?: string }, now = Date.now()): AnchorStatus {
  if (!cfg.on) return { state: 'off' };
  const base = { ...(where.local ? { local: true as const } : {}), ...(where.explorer ? { explorer: where.explorer } : {}) };
  if (!where.hasKey) return { state: 'failing', reason: 'no agent key on this server', ...base };
  const last = attempts.reduce<AnchorAttempt | undefined>((m, a) => (!m || a.candle > m.candle ? a : m), undefined);
  const bad = last && (last.status === 'failed' || last.status === 'refused' || (last.status === 'sent' && now - last.at > SENT_LATE_MS) || (last.status === 'sending' && now - last.at > SENDING_STALE_MS));
  return bad ? { state: 'failing', reason: last.reason ?? 'the last record did not land', ...base } : { state: 'on', ...base };
}

/** Where each decision is recorded, by decision hash: only rounds whose transaction is in a block. */
export function anchorRefs(attempts: AnchorAttempt[]): Map<Hex, AnchorRef> {
  const m = new Map<Hex, AnchorRef>();
  for (const a of attempts) if (a.status === 'ok' && a.tx && a.block !== undefined) for (const h of a.hashes) m.set(h, { tx: a.tx, block: a.block, at: a.at });
  return m;
}
