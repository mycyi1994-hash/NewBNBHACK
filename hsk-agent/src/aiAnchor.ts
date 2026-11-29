// Moa AI's decisions on HSK Chain: the payload of the one transaction the server sends per round of decisions, and
// how anyone reads it back. A round is one closed 4-hour candle: the last decision each coin recorded for it (a
// decision that kept the previous share is a decision too). The transaction goes from the agent wallet to itself,
// value 0, with no contract: its input data is the whole record, and its block is the proof of when it existed.
//
// Payload, format version 1 (104 bytes):
//   offset  bytes  field
//        0      4  tag: 0x4d 0x4f 0x41 ("MOA" in ASCII), then the format version, 0x01
//        4      4  candle: the candle's open time in seconds since 1970 (UTC), unsigned, big-endian (a decision's `candle`)
//        8     32  the BTC decision's hash
//       40     32  the ETH decision's hash
//       72     32  the HSK decision's hash
// The coin order is fixed for this version (ANCHOR_COINS). Each hash is the decision's `hash` as served by
// GET /api/ai/decisions?asset=BTC|ETH|HSK: keccak256 of the decision's canonical text (decisionHash in aiPilot.ts).
// To check a round without trusting this server: read the three feeds, take each coin's last decision with that
// `candle`, build the 104 bytes, and compare them with the input of the transaction the feed names (`anchors`).
// This file is pure: no clock, no network, no storage.
import { concatHex, hexToNumber, isHex, numberToHex, size, sliceHex, type Hex } from 'viem';
import type { Asset } from './intent.ts';
import { AI_EVERY_MS, lastClosedCandle, type AiDecision } from './aiPilot.ts';

export const ANCHOR_VERSION = 1;
/** "MOA" and the version byte. Another layout or coin order gets another version, so an old reader never misreads it. */
export const ANCHOR_TAG: Hex = '0x4d4f4101';
/** The coin order of version 1. Not tied to any list that may change later. */
export const ANCHOR_COINS: readonly Asset[] = ['BTC', 'ETH', 'HSK'];
export const ANCHOR_BYTES = 4 + 4 + 32 * ANCHOR_COINS.length;
const HASH = /^0x[0-9a-f]{64}$/;

/** The payload for one round. Throws when the candle or a hash cannot be what it says (never encodes a guess). */
export function encodeAnchor(candle: number, hashes: readonly Hex[]): Hex {
  if (!Number.isInteger(candle) || candle <= 0 || candle > 0xffff_ffff) throw new Error('anchor: the candle time does not fit');
  if (hashes.length !== ANCHOR_COINS.length) throw new Error(`anchor: ${ANCHOR_COINS.length} hashes are needed, one per coin`);
  const hs = hashes.map((h) => String(h).toLowerCase() as Hex);
  if (!hs.every((h) => HASH.test(h))) throw new Error('anchor: a decision hash is not 32 bytes');
  return concatHex([ANCHOR_TAG, numberToHex(candle, { size: 4 }), ...hs]);
}

export interface AnchorPayload { version: number; candle: number; hashes: Record<Asset, Hex> }
/** A transaction's input read as a version-1 payload; null when it is anything else (another tag, another length). */
export function decodeAnchor(data: unknown): AnchorPayload | null {
  if (typeof data !== 'string' || !isHex(data) || size(data) !== ANCHOR_BYTES) return null;
  const x = data.toLowerCase() as Hex;
  if (sliceHex(x, 0, 4) !== ANCHOR_TAG) return null;
  const hashes = Object.fromEntries(ANCHOR_COINS.map((c, i) => [c, sliceHex(x, 8 + 32 * i, 40 + 32 * i)])) as Record<Asset, Hex>;
  return { version: ANCHOR_VERSION, candle: hexToNumber(sliceHex(x, 4, 8)), hashes };
}

/** Does this transaction input record this decision: the same candle, and its hash in its coin's place? */
export function anchorHolds(input: unknown, d: Pick<AiDecision, 'asset' | 'candle' | 'hash'>): boolean {
  const p = decodeAnchor(input);
  return !!p && p.candle === d.candle && p.hashes[d.asset] === d.hash.toLowerCase();
}

/**
 * The round of one candle: the last decision each coin recorded for it, in the payload's coin order. Null while any
 * coin has none (the round is not complete, and nothing is anchored for it).
 */
export function roundOf(list: (asset: Asset) => AiDecision[], candle: number): AiDecision[] | null {
  const out: AiDecision[] = [];
  for (const c of ANCHOR_COINS) {
    const d = [...list(c)].reverse().find((x) => x.candle === candle);
    if (!d) return null;
    out.push(d);
  }
  return out;
}
/**
 * Can anything still be recorded for this round? A coin whose model was called is done with its candle; a hold made
 * without a call (old or missing data) is tried again until the candle after it closes. A round is anchored only once
 * it can no longer change, so the one transaction a candle gets carries the decisions that stand.
 */
export const roundFinal = (round: AiDecision[], candle: number, now: number) => lastClosedCandle(now) > candle || round.every((d) => d.model !== null);
/** The candles a look considers: the one that closed last and the one before it. Older rounds are left as they are. */
export const anchorCandles = (now: number) => { const c = lastClosedCandle(now); return [c - AI_EVERY_MS / 1000, c]; };

/** Where one decision is recorded on chain: the transaction, its block, and when the server saw it land. */
export interface AnchorRef { tx: Hex; block: number; at: number }
export type AnchorState = 'off' | 'on' | 'failing';
/** What the server says about recording on chain: off (the default), on, or failing with the reason in words. */
export interface AnchorStatus {
  state: AnchorState;
  reason?: string;
  /** The server's chain is a local test chain: its transactions are not on the public explorer. */
  local?: true;
  /** Where a transaction can be looked up (`<explorer>/tx/<hash>`). */
  explorer?: string;
}

/* ---------- checking one decision against the chain, in the browser ---------- */

/** same: the chain holds this hash; differs: the transaction holds something else; none: no such transaction; unread: the chain did not answer. */
export type ChainCheck = 'same' | 'differs' | 'none' | 'unread';
/**
 * Read the transaction's input from the chain and compare. `read` returns the input, null when the chain has no such
 * transaction, and throws when it could not be asked: not read is never reported as "differs".
 */
export async function checkOnChain(d: Pick<AiDecision, 'asset' | 'candle' | 'hash'>, ref: Pick<AnchorRef, 'tx'>, read: (tx: string) => Promise<string | null>): Promise<ChainCheck> {
  let input: string | null;
  try { input = await read(ref.tx); } catch { return 'unread'; }
  if (input === null) return 'none';
  return anchorHolds(input, d) ? 'same' : 'differs';
}
