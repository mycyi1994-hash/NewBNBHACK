// Sharing a made agent: the rule (plain data, see spec.ts), its name, who made it and the fee they ask.
// The server keeps the shared agents (server/shareStore.ts); this file is the part both sides agree on:
// how a rule that arrives from someone else is checked and cleaned, the fee choices, and the link.
// A creator fee is paid by the hirer's own vault, only once its owner approves it, and never above 1%
// (MoaVault.MAX_CREATOR_FEE_BPS). There is no platform fee.
import { MAX_CONDS, SPEC_INTERVALS, TEMPLATE_IDS, TERM_KINDS, problems, type Cond, type MadeSpec, type Term } from './spec.ts';

/** What a hired agent carries about the person who made it. The server fills `creator` and `feeBps` from its own record. */
export interface SharedRef { id: string; creator: string; nick?: string; feeBps: number }
/** What a shared agent's card shows beside its backtest. */
export interface SharedTag extends SharedRef { hires?: number; removedAt?: number }
/** Text in the two languages the app speaks. */
export interface TwoLang { en: string; ko: string }
/**
 * A shared agent as the server lists it. `hires` and `likes` are counted by the server: one per wallet that hired or
 * liked it, the creator not included. Neither is ever set by hand, and nothing in the app adds to them.
 */
export interface SharedAgent extends SharedRef {
  spec: MadeSpec;
  createdAt: number;
  /** Set when the creator stopped sharing it. Those who hired it keep their copy. */
  removedAt?: number;
  hires: number;
  likes: number;
  /** Only when the request carried a login: this wallet likes it. */
  liked?: boolean;
  /**
   * Only on the built-in examples written by the Moa team (src/sharedSeeds.ts): the name and the one line in both
   * languages. An agent with this is labelled as an example, never as a person's.
   */
  seed?: { name: TwoLang; line: TwoLang };
  /** Only in the creator's own list: the id of the made agent it was shared from. */
  sourceId?: string;
}

/* ---------- the ranking of shared agents (the "Made by people" tab) ---------- */

/** What the ranking can be ordered by. Every one is something the app computed (the backtest) or counted (the server). */
export type RankSort = 'result' | 'likes' | 'hires' | 'new';
export const RANK_SORTS: RankSort[] = ['result', 'likes', 'hires', 'new'];
/**
 * One row to rank: the server's record, and the backtest over the page's period when there is one: the agent's return
 * (`total`) and just holding the same coin over the same days (`hold`), both as fractions.
 */
export interface RankRow { s: Pick<SharedAgent, 'id' | 'likes' | 'hires' | 'createdAt'>; total?: number; hold?: number }
/**
 * What "result" ranks by: the agent's return minus holding its own coin over the same days. So one coin's agents are
 * compared with each other fairly, and with every coin at once each agent is measured against its own coin, not
 * against a coin that happened to rise more. Undefined when the period has no result.
 */
export function excessOf(x: Pick<RankRow, 'total' | 'hold'>): number | undefined {
  return x.total !== undefined && x.hold !== undefined && Number.isFinite(x.total) && Number.isFinite(x.hold) ? x.total - x.hold : undefined;
}
/**
 * The ranking, best first. By result: the return against holding (excessOf), an agent with no result for the period
 * last. By likes or hires: the server's count, as it was sent. Ties go to the better result, then the newer agent,
 * then the id, so the order is the same for everyone. Examples and people's agents are ranked by the same rule;
 * nothing is pinned or boosted, and nothing here adds to a count.
 */
export function rankShared<T extends RankRow>(rows: T[], sort: RankSort): T[] {
  const res = (x: T) => excessOf(x) ?? -Infinity;
  const byResult = (a: T, b: T) => (res(b) === res(a) ? 0 : res(b) > res(a) ? 1 : -1);
  const last = (a: T, b: T) => b.s.createdAt - a.s.createdAt || a.s.id.localeCompare(b.s.id);
  const first = (a: T, b: T) => (sort === 'likes' ? b.s.likes - a.s.likes : sort === 'hires' ? b.s.hires - a.s.hires : 0);
  return [...rows].sort((a, b) => (sort === 'new' ? last(a, b) : first(a, b) || byResult(a, b) || last(a, b)));
}

/**
 * The family a made rule belongs to, as one of Moa's own rules, so its mark wears that family's colour and symbol
 * (src/Mark.tsx) instead of the plain black one. Read from what the rule buys on, most telling part first:
 * buying weakness (a low RSI, a fall, the low band) is a dip-buyer; a new high is a breakout; one average over
 * another is a crossing; a rise over N days is momentum; the price over an average follows the average.
 */
export function familyRuleOf(spec: Pick<MadeSpec, 'buy'>): 'rsi' | 'break' | 'ema' | 'tsmom' | 'trend' | 'made' {
  const has = (f: (c: Cond) => boolean) => spec.buy.some(f);
  const avg = (t: Term) => t.k === 'sma' || t.k === 'ema';
  if (has((c) => (c.a.k === 'rsi' && c.op === 'below') || (c.a.k === 'ret' && c.op === 'below') || (c.a.k === 'price' && c.op === 'below' && c.b.k === 'bollLo'))) return 'rsi';
  if (has((c) => c.a.k === 'price' && c.op === 'above' && c.b.k === 'high')) return 'break';
  if (has((c) => avg(c.a) && avg(c.b))) return 'ema';
  if (has((c) => c.a.k === 'ret' && c.op === 'above')) return 'tsmom';
  if (has((c) => c.a.k === 'price' && avg(c.b))) return 'trend';
  return 'made';
}

/** The contract's cap: 100 basis points = 1% of a trade. */
export const MAX_FEE_BPS = 100;
/**
 * The fees a creator can pick from: none, 0.1%, 0.25%, 0.5%, 1%. Whether a new share may ask one at all is the
 * server's answer (`creatorFees` in /api/terms and /api/vault): yes only when the vaults it makes now are version 3
 * or newer, which can pay it. Until the browser has that answer there is no fee picker, and the server refuses a fee
 * its vaults could not pay.
 */
export const FEE_CHOICES = [0, 10, 25, 50, 100] as const;
export const MAX_NAME = 40;
export const MAX_NICK = 20;
/** Shared at once by one wallet, and ever (unpublished ones included), so one wallet cannot flood the market. */
export const MAX_LIVE_PER_WALLET = 10;
export const MAX_EVER_PER_WALLET = 50;
/** Agent ids of shared agents, beside "made:" for your own. */
export const SHARED_PREFIX = 'shared:';

/** "0.5%", "1%", "0%". */
export const feeText = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
/** The fee on a trade of `usd`, in dollars. */
export const feeOn = (usd: number, bps: number) => (usd * bps) / 10_000;
export const shareLink = (origin: string, id: string) => `${origin.replace(/\/+$/, '')}/?agent=${encodeURIComponent(id)}`;
/** The shared agent a link points at (`?agent=<id>`), if any. */
export function linkedId(search: string): string | null {
  const v = new URLSearchParams(search).get('agent');
  return v && /^[a-z0-9]{6,16}$/.test(v) ? v : null;
}

/** Text someone else typed, made safe to show: no control characters, no surrounding space, at most `max` characters. */
export const plainText = (x: unknown, max: number) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, '').trim().slice(0, max) : '');

function cleanTerm(x: unknown): Term | null {
  const t = x as Partial<Term> | null;
  if (!t || typeof t !== 'object' || !(TERM_KINDS as string[]).includes(String(t.k))) return null;
  if (t.k === 'price') return { k: 'price' };
  const n = Number(t.n);
  return Number.isFinite(n) ? { k: t.k!, n } : null;
}
function cleanCond(x: unknown): Cond | null {
  const c = x as Partial<Cond> | null;
  if (!c || typeof c !== 'object' || (c.op !== 'above' && c.op !== 'below')) return null;
  const a = cleanTerm(c.a), b = cleanTerm(c.b);
  return a && b ? { a, op: c.op, b } : null;
}

/**
 * A rule from someone else, rebuilt from its parts: only known kinds of terms, finite numbers in their ranges,
 * a market from `markets`, at most MAX_CONDS conditions a side, and no problems() at all. Anything else is refused
 * (null), never repaired. It stays data: nothing in it is ever run as code.
 */
export function cleanSpec(x: unknown, markets: readonly string[], id: string, createdAt: number): MadeSpec | null {
  const s = x as Partial<MadeSpec> | null;
  if (!s || typeof s !== 'object' || !Array.isArray(s.buy) || !Array.isArray(s.sell)) return null;
  if (s.buy.length > MAX_CONDS || s.sell.length > MAX_CONDS) return null;
  if (typeof s.market !== 'string' || !markets.includes(s.market)) return null;
  const buy = s.buy.map(cleanCond), sell = s.sell.map(cleanCond);
  if (buy.some((c) => !c) || sell.some((c) => !c)) return null;
  const name = plainText(s.name, MAX_NAME);
  const interval = s.interval === undefined ? undefined : SPEC_INTERVALS.find((v) => v === s.interval);
  if (s.interval !== undefined && !interval) return null;
  const from = TEMPLATE_IDS.find((r) => r === s.from);
  const spec: MadeSpec = { id, name, market: s.market, buy: buy as Cond[], sell: sell as Cond[], createdAt, ...(from ? { from } : {}), ...(interval && interval !== '1d' ? { interval } : {}) };
  return problems(spec).length ? null : spec;
}

/** A fee the contract can pay: a whole number of basis points from 0 to MAX_FEE_BPS. */
export const validFee = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= MAX_FEE_BPS;
