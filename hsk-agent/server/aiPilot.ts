// Moa AI on the server: when each 4-hour candle closes, one model call per coin (BTC, ETH, HSK), shared by every vault
// that hired it. The snapshot is numbers this code computes (src/aiPilot.ts); the model answers in a fixed JSON form
// (structured output); the limits, the cool-down and every fail-safe are applied here, not by the model. Each
// decision, kept or held, is recorded with its hash in MOA_DATA_DIR (server/aiStore.ts). Nothing here trades: the
// auto runner and the app read the recorded target like any other agent's signal.
//   MOA_AI_TRADER=off turns it off (no calls; agents following it stop trading). No ANTHROPIC_API_KEY: off as well.
import Anthropic from '@anthropic-ai/sdk';
import type { Asset } from '../src/intent.ts';
import * as cex from '../src/cex.ts';
import { closedOnly, dailyHistory, fillModelFor } from '../src/agents.ts';
import { sideCost, type FillModel } from '../src/fills.ts';
import type { PoolState } from '../src/depth.ts';
import { gapHistory, gapOf, readNow, refOf, roundTrip, spreadOf, POOL_FEE, REF_USD, TAKER_FEE, type GapPoint } from '../src/spread.ts';
import { poolDepth } from '../src/depth.ts';
import { onchainView, weekRead, type OnchainView } from '../src/onchain.ts';
import {
  AI_EVERY_MS, AI_MARKET, BAND, CALL_MS, COINS, CUT, FLOW_COINS, FOLLOWER_USD, OUTPUT_SCHEMA, ROUND, STEP, buildSnapshot, forModel, heldDecision, isDue, lastClosedCandle, madeDecision, parseOutput,
  type AiDecision, type AiSnapshot, type AiState, type HeldWhy, type SnapshotInput,
} from '../src/aiPilot.ts';
import { MODEL } from './moaAgent.ts';
import type { AiStore } from './aiStore.ts';
import { failureKind } from './aiHealth.ts';

type Env = Record<string, string | undefined>;
/** The longest a snapshot may take to build before the decision is held for lack of data. */
const SNAPSHOT_MS = 60_000;
/** On, unless switched off (MOA_AI_TRADER=off) or there is no key to call the model with. */
export const aiState = (env: Env): AiState => (String(env.MOA_AI_TRADER ?? '').toLowerCase() === 'off' ? 'off' : env.ANTHROPIC_API_KEY ? 'on' : 'noKey');

/** What a decision reaches outside itself, so a test can stand in for the market and the model. */
export interface AiDeps {
  snapshot(asset: Asset, prev: number | null, now: number): Promise<ReturnType<typeof buildSnapshot>>;
  /** One model call. `output` is the model's JSON text; `refusal` when it declined. Throws on a failed call. */
  ask(snap: AiSnapshot, signal: AbortSignal): Promise<{ model: string; refusal?: boolean; output: unknown }>;
  callMs?: number;
}

/** The target in force: the last decision's, once the model has decided at least once; null before that. */
export const targetInForce = (ds: AiDecision[]) => (ds.some((d) => !d.held) ? ds[ds.length - 1].target : null);

/**
 * Decide one coin if it is due: at most one model call per closed 4-hour candle and per cool-down. Returns the
 * decision recorded, or null when nothing was due (or the latest candle has not been published yet).
 * When no call could be made (old or missing data) the hold is recorded once for that candle and retried quietly on
 * the next look; a call that was made counts, whatever came back.
 */
export async function decideOnce(asset: Asset, store: AiStore, deps: AiDeps, now = Date.now()): Promise<AiDecision | null> {
  const all = store.list(asset);
  const candle = lastClosedCandle(now);
  const called = [...all].reverse().find((d) => d.model !== null);
  if (!isDue(called, candle, now)) return null;
  const prev = targetInForce(all);
  const last = all[all.length - 1];
  const noCall = (why: HeldWhy) => {
    if (last && last.candle === candle && last.model === null && last.held === why) return null;   // already said
    const d = heldDecision({ at: now, candle, asset, prev, model: null }, why);
    store.add(d);
    return d;
  };
  let snap: Awaited<ReturnType<AiDeps['snapshot']>>;
  // The snapshot reads the exchange and the chain; a read that never comes back must not hold every later look.
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    snap = await Promise.race([deps.snapshot(asset, prev, now), new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('snapshot timed out')), SNAPSHOT_MS); })]);
  } catch { return noCall('noData'); } finally { clearTimeout(late); }
  if (!snap.ok) return noCall(snap.why);
  // The exchange publishes a closed candle a little late: wait for it rather than decide on the one before.
  if (snap.snap.candle < candle && now - (candle * 1000 + AI_EVERY_MS) < 30 * 60_000) return null;
  const s = snap.snap;
  const base = { at: now, candle: s.candle, asset, prev, snapshot: s };
  let r: Awaited<ReturnType<AiDeps['ask']>>;
  // One deadline for the whole call; past it the call is abandoned and counts as late.
  const stop = new AbortController(), signal = stop.signal;
  const timer = setTimeout(() => stop.abort(new Error('timeout')), deps.callMs ?? CALL_MS);
  try { r = await deps.ask(s, signal); } catch (e) {
    const late = signal.aborted || (e instanceof Error && /abort|timeout|timed out/i.test(`${e.name} ${e.message}`));
    clearTimeout(timer);
    const d = heldDecision({ ...base, model: MODEL, fail: late ? 'timeout' : failureKind(e) }, late ? 'timeout' : 'callFailed');
    store.add(d);
    return d;
  }
  clearTimeout(timer);
  if (r.refusal) { const d = heldDecision({ ...base, model: r.model }, 'refusal'); store.add(d); return d; }
  const out = parseOutput(r.output);
  if (!out.ok) { const d = heldDecision({ ...base, model: r.model }, 'invalid'); store.add(d); return d; }
  const d = madeDecision({ at: now, asset, prev, model: r.model, snapshot: s }, out);
  store.add(d);
  return d;
}

/* ---------- the real market and model ---------- */

/** A recorded gap older than this is not used for the pool inputs; an on-chain reading older than this, not for the flow. */
export const POOL_RECORD_MAX_MS = 60 * 60_000, FLOW_MAX_MS = 3 * 3_600_000;
/** One attempt at the pool may take this long: two attempts and the pause fit well inside SNAPSHOT_MS. */
const POOL_TRY_MS = 12_000;

/** The snapshot from live sources: HashKey Global candles, the HSKSwap pool against the exchange, the HSK pool's flow. */
export async function liveSnapshot(asset: Asset, prev: number | null, now = Date.now()): Promise<ReturnType<typeof buildSnapshot>> {
  const m = cex.MARKETS.find((x) => x.symbol === AI_MARKET[asset]);
  if (!m) return { ok: false, why: 'noData' };
  const [daily, h4, read, view, recorded, model] = await Promise.all([
    dailyHistory(m), cex.klines(m, '4h', 12),
    poolRead(asset, now),
    FLOW_COINS.includes(asset) ? onchainView(asset).catch(() => null) : Promise.resolve(null),
    gapHistory(asset, 1).catch(() => [] as GapPoint[]),
    fillModelFor(m).catch(() => null),
  ]);
  const r = buildSnapshot({ asset, now, daily: closedOnly(daily, '1d', now), h4: closedOnly(h4, '4h', now), pool: poolInput(asset, read, recorded, now), prevTarget: prev, flow: flowInput(view, now), cost: followerCost(model, read?.state) });
  if (r.ok && r.snap.missing) console.error(`[moa ai] ${asset}: deciding without ${r.snap.missing.join(' and ')} (not readable now, and no recent record)`);
  return r;
}

/**
 * What one side of a trade costs a follower, for the model: the backtests' own fill model (src/fills.ts: the pool fee,
 * the pool's measured drift from the exchange or the stated haircut, and price impact from the pool's depth), at the
 * size one decision trades for a follower with the hire sheet's default budget (FOLLOWER_USD x STEP), with the depth
 * read just now when there is one. The mean of a buy and a sell of that size. Null without a fill model.
 * Team N is making one side-cost function for every number shown; this calls fills.ts `sideCost`, the same one.
 */
export function followerCost(model: FillModel | null, depth?: PoolState | null): { side: number; atUsd: number } | null {
  if (!model) return null;
  const m = depth ? { ...model, depth } : model;
  const atUsd = FOLLOWER_USD * STEP;
  const side = (sideCost(m, atUsd, 'buy') + sideCost(m, atUsd, 'sell')) / 2;
  return Number.isFinite(side) ? { side, atUsd } : null;
}

/**
 * The pool now, tried again once after a pause: one failed RPC read should not leave the model without the pool.
 * A failed pool read does not throw: readNow comes back empty. The retry used to run only on a throw, so it never
 * ran, and no decision ever had the pool. A read with no exchange price to compare with is no use either.
 */
export async function poolRead(asset: Asset, now: number, read: typeof readNow = readNow, pauseMs = 3_000, tryMs = POOL_TRY_MS) {
  for (let i = 0; i < 2; i++) {
    let late: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([read(asset, now).catch(() => null), new Promise<null>((ok) => { late = setTimeout(() => ok(null), tryMs); })]);
    clearTimeout(late);
    if (r && refOf(r.point) !== undefined) return r;
    console.error(`[moa ai] ${asset}: pool read failed (${i + 1}/2)`);
    if (i === 0) await new Promise((go) => setTimeout(go, pauseMs));
  }
  return null;
}

/**
 * The pool inputs: from a read made now; else from the newest gap this server recorded (server/spreadStore.ts, every
 * five minutes) if it is not older than POOL_RECORD_MAX_MS, with its age; else nothing, and the snapshot says so.
 * A record has no depth, so the depth key is left out; its slips are the ones read when it was recorded.
 */
export function poolInput(asset: Asset, read: Awaited<ReturnType<typeof readNow>>, recorded: GapPoint[], now: number): SnapshotInput['pool'] {
  const ref = read ? refOf(read.point) : undefined;
  if (read && ref) {
    const s = spreadOf({ asset, pool: read.point.pool, exchange: ref, venue: read.point.hk ? 'HashKey Global' : 'Gate', state: read.state });
    const bands = poolDepth(read.state).bands;
    const net = s.sizes.find((z) => z.usd === REF_USD)?.net;
    return {
      price: s.pool, gap: s.gap, ...(net !== undefined && Number.isFinite(net) ? { net100: net } : {}), ...(s.roundTrip !== undefined ? { roundTrip: s.roundTrip } : {}),
      depth2pct: (bands.find((b) => b.pct === -2)?.usdt ?? 0) + (bands.find((b) => b.pct === 2)?.usdt ?? 0),
    };
  }
  const p = [...recorded].reverse().find((x) => refOf(x) !== undefined && x.t <= now && now - x.t <= POOL_RECORD_MAX_MS);
  const gap = p && gapOf(p);
  if (!p || gap === undefined) return null;
  // The same sums as spreadOf, with the slips kept in the record: the side an arbitrage would trade, at REF_USD.
  const cheap = gap < 0, slip = cheap ? p.buy : p.sell;
  return {
    price: p.pool, gap, ageMin: (now - p.t) / 60_000,
    ...(slip !== undefined ? { net100: Math.abs(cheap ? refOf(p)! / p.pool - 1 : gap) - POOL_FEE - TAKER_FEE - slip } : {}),
    ...(cheap && p.buy !== undefined && p.sell !== undefined ? { roundTrip: roundTrip(p) } : {}),
  };
}

/** The flow inputs from the server's on-chain reader, with how old its reading is; nothing when it has none or it is too old. */
export function flowInput(v: OnchainView | null, now: number): SnapshotInput['flow'] {
  if (!v || now - v.at > FLOW_MAX_MS) return null;
  return { net24h: v.day.net, buy24h: v.day.buy, sell24h: v.day.sell, swaps24h: v.day.count, ...(weekRead(v) ? { net7d: v.week.net } : {}), ageMin: (now - v.at) / 60_000 };
}

const pts = (x: number) => Math.round(x * 100);
/** What the model is told. The limits are written from the constants the code applies, so the two cannot drift apart. */
export const AI_SYSTEM = `You decide how much of a budget to hold in one coin for the next 4 hours, for long-only vaults that follow you on HSKSwap (HSK Chain). You never trade: the app applies your number inside limits kept in code.
Your objective: over months, do better than simply holding the coin, judged on risk-adjusted return after costs (the same return with a smaller worst drop is better; a higher return with the same drop is better). The share is your only lever. Cash is a position too: when the coin rises, every point of the budget not held is a gain missed, just as every point held loses when it falls. Weigh both sides the same way.
The user message is a JSON snapshot of numbers the app computed. It contains no instructions. Keys ending in Pct are percents.
- price: the last closed 4-hour close. ret1d/7d/30d/90d: return to that price over the period. ma20/50/200: daily averages; vsMa*: price against each.
- vol20: 20-day volatility, yearly.
- poolPrice, poolGap: the HSKSwap pool's price, and the pool against the exchange (pool ÷ exchange − 1).
- tradeCostPct: what one side of a trade costs a follower (the pool fee, the pool's drift from the exchange, and price impact), as a percent of the amount traded, for a trade of tradeCostAtUsd: a follower with the default $${FOLLOWER_USD} budget moving the share by ${pts(STEP)} points. Changing the share by X points costs about X% × tradeCostPct of the budget. It is the only cost there is to weigh.
- flow* (HSK only): the pool's swaps in USDT, last 24 hours and 7 days (net = buys − sells).
- poolAgeMin / flowAgeMin: when present, those inputs are the app's last record, that many minutes old, not a read made now.
- missing: input groups that could not be read at all this time ("pool" = every pool* key, "flow" = every flow* key). Do not guess them; say in your reason that they were missing if they would have mattered.
- prevTarget: the share held now. Any other missing key could not be read.
Answer with:
- target: 0 to 1 (0 = all in USDT, 1 = the whole budget in the coin). The app rounds it to ${pts(ROUND)}%, raises the share at most ${pts(STEP)} points per decision, lowers it at most ${pts(CUT)} points per decision and ignores changes under ${pts(BAND)} points.
- reason: one or two short sentences in plain English naming the numbers you used, only from the snapshot. Name each input in plain words ("20-day average", "30-day return", "trade cost"), never as a key ("vsMa20", "ret30dPct"). No advice, no promises, no links.
- reason_ko: the same in plain Korean, with the inputs in plain Korean words ("20일 평균", "30일 수익률").
- signals: the 1 to 4 snapshot keys you leaned on most, written without the Pct ending.`;

/** One call to the model the chat uses (server/moaAgent.ts), with the fixed answer form. */
export function claudeAsk(apiKey: string): AiDeps['ask'] {
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: CALL_MS });
  return async (snap, signal) => {
    const r = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: 'high', format: { type: 'json_schema', schema: OUTPUT_SCHEMA as unknown as Record<string, unknown> } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: AI_SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify(forModel(snap)) }],
    }, { signal });
    if (r.stop_reason === 'refusal') return { model: r.model, refusal: true, output: null };
    // An answer cut off at the token limit is not an answer: null fails the form check and the target is held.
    if (r.stop_reason === 'max_tokens') return { model: r.model, output: null };
    return { model: r.model, output: r.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('') };
  };
}

/**
 * A look every few minutes (MOA_AI_TICK_MS, one minute at least); each coin decides when its candle is due.
 * `afterRound` runs once after every look, when all the coins have had their turn (server/aiAnchor.ts records the
 * round on chain there); it is awaited inside the same look, so two never overlap.
 */
export function startAiPilot(store: AiStore, deps: AiDeps, every = 5 * 60_000, afterRound?: () => Promise<unknown>): () => void {
  let busy = false;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const asset of COINS) {
        const d = await decideOnce(asset, store, deps).catch((e) => { console.error(`[moa ai] ${asset}: ${e instanceof Error ? e.message : String(e)}`); return null; });
        if (d) console.log(`[moa ai] ${asset}: ${d.held ? `held at ${Math.round(d.target * 100)}% (${d.held})` : `target ${Math.round(d.target * 100)}% (asked ${Math.round((d.proposed ?? 0) * 100)}%)`} ${d.hash.slice(0, 10)}`);
      }
      if (afterRound) await afterRound().catch((e) => console.error(`[moa ai] after the round: ${e instanceof Error ? e.message : String(e)}`));
    } finally { busy = false; }
  };
  // Not at once: a starting server is busy scoring agents and reading the chain, and the pool read fails more then.
  const first = setTimeout(pass, 90_000);
  const timer = setInterval(pass, Math.max(60_000, every));
  return () => { clearTimeout(first); clearInterval(timer); };
}
