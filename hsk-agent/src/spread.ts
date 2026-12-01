// The spread engine: how far the HSKSwap pool price is from the exchange price, and what is left of that gap after
// what it costs to act on it. Pure functions plus two small loaders (live prices, recorded history).
//
// Costs counted:
//  - the HSKSwap pool fee, 0.3% per swap (the pool's own fee tier);
//  - the exchange's taker fee, ASSUMED 0.1% (HashKey Global's and Gate's base spot tier; a higher tier pays less);
//  - price impact on HSKSwap for the size, from the pool's real liquidity on chain (src/depth.ts), as the average
//    price paid, not the last tick touched. The pool's side of every cost here is the one side-cost function
//    (fills.ts `sideCost`, on `poolOnly(depth)`: the fee and the impact; the pool's drift from the exchange is the
//    signal these strategies read, so it is not a cost on top).
// Not counted, and said so on screen: moving coins or USDT between HSK Chain and the exchange (withdrawal fees,
// bridge or transfer time, during which the gap can close), the exchange's own order book depth, and gas on HSK Chain
// (a few cents).
//
// The only thing Moa can act on inside a vault (long only, spot, HSKSwap only) is the discount side: buy the coin
// on HSKSwap when the pool is cheaper than USUAL against the exchange by more than a round trip costs, and sell it back
// on HSKSwap when the discount has closed. That is the spread hunter (hunterAgent below).
// "Usual" (round 10, team S): each pool keeps a steady gap to the exchange (its median over days: BTC about −0.5%,
// ETH +0.4%, HSK −0.55%), which fills.ts also measures as a constant that costs nothing. A zero gap is not fair value:
// the hunter's discount, its target and the card's "if it closes" figure are all measured from the pool's own median
// gap (`usualGap`), and it buys only on a pool that has actually traded lately (`poolMoves`).
import type { Asset } from './intent.ts';
import type { PoolState } from './depth.ts';
import { fills, impact, poolOnly, roundTripCost, POOL_FEE as FILL_POOL_FEE } from './fills.ts';
import { POOLS, poolState } from './dex.ts';
import * as cex from './cex.ts';
import type { Agent, Mark } from './agents.ts';

/** The HSKSwap pool fee: the one in fills.ts. */
export const POOL_FEE = FILL_POOL_FEE;
/** Assumed exchange taker fee (base tier). Shown wherever a net number is shown. */
export const TAKER_FEE = 0.001;
export const SIZES = [10, 100, 1000] as const;
/** The size the recorded history and the hunter's thresholds are costed at. */
export const REF_USD = 100;
/** How often the server records a gap. */
export const RECORD_EVERY_MS = 5 * 60_000;
/** How much history is kept (days). */
export const KEEP_DAYS = 14;
/** The hunter shows a past result only once the record covers this much time and this many points. */
export const MIN_SPAN_MS = 24 * 3_600_000;
export const MIN_POINTS = 100;

const sqrtAt = (tick: number) => Math.pow(1.0001, tick / 2);

/** How far a sale of `usd` worth of the coin moves the pool price down (0.01 = 1%), after the pool's fee. */
export function sellImpact(p: PoolState, usd: number): number {
  const price = p.sqrtPrice * p.sqrtPrice;             // raw USDT per raw coin
  if (!(price > 0) || !(p.liquidity > 0)) return Infinity;
  let left = ((usd * 1e6) / price) * (1 - POOL_FEE), at = p.sqrtPrice, L = p.liquidity;
  for (const t of p.ticks.filter((x) => x.tick <= p.tick).sort((a, b) => b.tick - a.tick)) {
    const edge = sqrtAt(t.tick), need = L * (1 / edge - 1 / at);
    if (L <= 0 || need >= left) break;
    left -= need; at = edge; L -= t.net;
  }
  if (L <= 0) return Infinity;
  const end = 1 / (1 / at + left / L);
  return 1 - (end / p.sqrtPrice) ** 2;
}

/**
 * What a swap of this size costs above (buy) or below (sell) the price before it, on average: the price-impact part of
 * the one side-cost function (fills.ts `impact`, half of how far the swap moves the price). Infinity when the pool's
 * depth cannot carry the size at all.
 */
export const buySlip = (p: PoolState, usd: number) => (fills(p, usd, 'buy') ? impact(p, usd, 'buy') : Infinity);
export const sellSlip = (p: PoolState, usd: number) => (fills(p, usd, 'sell') ? impact(p, usd, 'sell') : Infinity);

export type Venue = 'HashKey Global' | 'Gate';
export interface SizeEdge { usd: number; slip: number; net: number }
export interface Spread {
  asset: Asset; pool: number; exchange: number; venue: Venue;
  /** pool ÷ exchange − 1: below zero the pool is cheaper. */
  gap: number;
  /** Which way an arbitrage would go: buy on HSKSwap and sell on the exchange, or the other way. */
  side: 'poolCheap' | 'poolDear';
  /** What buying on one venue and selling on the other would earn before costs. */
  gross: number;
  /** Pool fee plus the assumed taker fee. */
  fees: number;
  /** After every counted cost, for each size. Undefined slip/net: the pool's depth was not available. */
  sizes: SizeEdge[];
  /** The largest size (USD) still worth it; 0 when no size is. Undefined without the pool's depth. */
  breakEven?: number;
  /** What the vault can do itself (HSKSwap only): buy at REF_USD and later sell back there. The round trip's cost, and
   *  what is left of the discount if the pool comes back to its usual gap (`base`; without one, to the exchange price).
   *  Only when the pool is cheaper than that and its depth is known. */
  roundTrip?: number; vaultNet?: number;
  /** The pool's usual gap (`usualGap`) the vault numbers above were measured from, when one was given. */
  base?: number;
  /** A live read only: when the pool was read (ms), and the block its price was read at (it rides on that read). */
  at?: number; block?: number;
  /** A live read only: the pool's depth as read, so a screen can cost another size (vaultTrip) without reading again. */
  state?: PoolState;
}

/** The gap between HSKSwap and an exchange for one coin, with what is left of it after costs at each size. */
export function spreadOf(i: { asset: Asset; pool: number; exchange: number; venue: Venue; state?: PoolState | null; /** The pool's usual gap (`usualGap`): the vault numbers are measured from it. */ base?: number }, sizes: readonly number[] = SIZES): Spread {
  const gap = i.pool / i.exchange - 1;
  const side = gap < 0 ? 'poolCheap' : 'poolDear';
  const gross = side === 'poolCheap' ? i.exchange / i.pool - 1 : i.pool / i.exchange - 1;
  const fees = POOL_FEE + TAKER_FEE;
  const slipAt = (usd: number) => (i.state ? (side === 'poolCheap' ? buySlip(i.state, usd) : sellSlip(i.state, usd)) : NaN);
  const netAt = (usd: number) => gross - fees - slipAt(usd);
  const out: Spread = { asset: i.asset, pool: i.pool, exchange: i.exchange, venue: i.venue, gap, side, gross, fees, sizes: sizes.map((usd) => ({ usd, slip: slipAt(usd), net: netAt(usd) })) };
  if (i.base !== undefined) out.base = i.base;
  if (i.state) {
    out.breakEven = breakEven(netAt);
    const trip = i.base !== undefined ? usualTrip(gap, i.base, i.state, REF_USD) : side === 'poolCheap' ? vaultTrip({ side, gross }, i.state, REF_USD) : undefined;
    if (trip) { out.roundTrip = trip.cost; out.vaultNet = trip.left; }
  }
  return out;
}

/** How much cheaper the pool is now than its usual gap would put it (a share; at or under zero it is not cheaper). */
export const usualGross = (gap: number, base: number) => (1 + base) / (1 + gap) - 1;
/**
 * The vault's round trip measured from the pool's usual gap: buy now, sell back once the pool is back at its usual gap
 * to the exchange. `gross` is how far the pool would rise for that, `left` what remains after the round trip. Undefined
 * when the pool is not cheaper than usual, or its depth cannot carry the size.
 */
export function usualTrip(gap: number, base: number, state: PoolState, usd: number): { cost: number; left: number; gross: number } | undefined {
  const gross = usualGross(gap, base);
  if (!(gross > 0)) return undefined;
  const t = vaultTrip({ side: 'poolCheap', gross }, state, usd);
  return t && { ...t, gross };
}

/**
 * What the vault can do itself with `usd` (HSKSwap only): buy now and sell back there later. `cost` is the round trip
 * (the pool fee twice and the price impact both ways at this size); `left` is what remains of the discount if the pool
 * rises all the way to the exchange price. Both are shares of the amount. Undefined when the pool is not the cheaper
 * side or its depth cannot carry the size. At REF_USD these are a spread's `roundTrip` and `vaultNet`.
 */
export function vaultTrip(s: Pick<Spread, 'side' | 'gross'>, state: PoolState, usd: number): { cost: number; left: number } | undefined {
  if (s.side !== 'poolCheap' || !(usd > 0) || !fills(state, usd, 'buy') || !fills(state, usd, 'sell')) return undefined;
  const cost = roundTripCost(poolOnly(state, usd), usd);
  return { cost, left: s.gross - cost };
}

/** The amounts the Arbitrage tab offers for a round trip. */
export const TRIP_AMOUNTS = [10, 50, 100] as const;
/**
 * Those amounts for a vault that allows `cap` per trade (undefined: not known, or no limit): nothing above the limit,
 * and the limit itself when it falls between or under them (a $5 limit offers $5; a $30 limit offers $10 and $30).
 * A limit under $1 cannot trade at all, so the plain amounts stay and the screen names the limit beside them.
 */
export function tripAmounts(cap?: number): number[] {
  if (cap === undefined || !(cap >= 1)) return [...TRIP_AMOUNTS];
  const under = TRIP_AMOUNTS.filter((x) => x <= cap);
  return cap < TRIP_AMOUNTS[TRIP_AMOUNTS.length - 1] && !under.includes(cap as 10) ? [...under, cap] : under;
}

/** The largest size where `net` is still above zero (net falls as the size grows). 0 when even $1 is not worth it. */
export function breakEven(net: (usd: number) => number, max = 10_000_000): number {
  if (!(net(1) > 0)) return 0;
  if (net(max) > 0) return max;
  let lo = 1, hi = max;
  for (let k = 0; k < 60 && hi / lo > 1.001; k++) { const mid = Math.sqrt(lo * hi); if (net(mid) > 0) lo = mid; else hi = mid; }
  return Math.floor(lo);
}

/* ---------- recorded history ---------- */

/** One record: prices, and the pool's average slip at REF_USD both ways, read at that moment. */
export interface GapPoint { t: number; pool: number; hk?: number; gate?: number; buy?: number; sell?: number }

/** The exchange price a record is compared with: HashKey Global, or Gate when HashKey Global was not read. */
export const refOf = (p: GapPoint) => p.hk ?? p.gate;
export const gapOf = (p: GapPoint) => { const r = refOf(p); return r ? p.pool / r - 1 : undefined; };
/** The band a gap must leave before an arbitrage at REF_USD pays: [lower, upper]. */
export function costBand(p: Pick<GapPoint, 'buy' | 'sell'>): [number, number] {
  return [-(POOL_FEE + TAKER_FEE + (p.buy ?? 0)), POOL_FEE + TAKER_FEE + (p.sell ?? 0)];
}
/** A round trip on HSKSwap only (buy, later sell back), at REF_USD: what the hunter's discount must beat. */
export const roundTrip = (p: Pick<GapPoint, 'buy' | 'sell'>) => 2 * POOL_FEE + (p.buy ?? 0) + (p.sell ?? 0);

/** Points from the last `ms`, oldest first. */
export const lastOf = (xs: GapPoint[], ms: number, now = Date.now()) => xs.filter((p) => p.t >= now - ms).sort((a, b) => a.t - b.t);

/**
 * How often the gap was outside the CROSS-VENUE cost band (buy on one venue, sell on the other), and the widest it got.
 * That needs an exchange account; for what the vault itself can do, see `vaultStats`.
 */
export function gapStats(xs: GapPoint[]) {
  let outside = 0, n = 0, widest = 0;
  for (const p of xs) {
    const g = gapOf(p);
    if (g === undefined) continue;
    n++;
    const [lo, hi] = costBand(p);
    if (g < lo || g > hi) outside++;
    if (Math.abs(g) > Math.abs(widest)) widest = g;
  }
  return { n, outside, widest };
}

/**
 * What the vault itself could act on: how many records had the pool cheaper than its usual gap by more than a round
 * trip on HSKSwap at REF_USD (the hunter's own entry test, before its record and trading checks). This is the arbitrage tab's
 * footer: the cross-venue band of `gapStats` counts gaps the vault cannot trade.
 */
export function vaultStats(xs: GapPoint[], inside: (p: GapPoint) => boolean = () => true) {
  let beat = 0, n = 0;
  // Read against the pool's usual gap, as the hunter reads it (a record before the usual gap is known counts in n only).
  // `inside`: count only these records (a window of the record), with the usual gap still measured from all of it.
  for (const { p, g, base } of usualSeries(xs)) {
    if (!inside(p)) continue;
    n++;
    if (base !== undefined && g - base < -roundTrip(p)) beat++;
  }
  return { n, beat };
}

/* ---------- the pool's usual gap, and whether it trades ---------- */

/** The pool's usual gap is its median gap over the records of this long before a moment. */
export const USUAL_MS = 3 * 86_400_000;
/** ...from at least this many records (an hour at the recorder's pace); fewer, and it is not known. */
export const USUAL_MIN = 12;
/** Pool trades are counted over this long... */
export const MOVES_MS = 86_400_000;
/** ...and the hunter buys only on a pool whose price changed in at least this many records in that time. */
export const MIN_MOVES = 3;
/** Whether the pool's price changed between two records: at least one swap happened in between (several count once). */
export const moved = (a: Pick<GapPoint, 'pool'>, b: Pick<GapPoint, 'pool'>) => Math.abs(b.pool / a.pool - 1) > 1e-9;
const median = (sorted: number[]) => { const n = sorted.length, m = n >> 1; return n % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2; };
/** The pool's usual gap at `at`: the median gap of the records in the USUAL_MS up to it; undefined under USUAL_MIN records. */
export function usualGap(xs: GapPoint[], at = Math.max(...xs.map((p) => p.t))): number | undefined {
  const gs = xs.filter((p) => p.t <= at && p.t > at - USUAL_MS).map(gapOf).filter((g): g is number => g !== undefined).sort((a, b) => a - b);
  return gs.length >= USUAL_MIN ? median(gs) : undefined;
}
/** How many records in the MOVES_MS up to `at` show the pool's price changed since the record before: a floor on its swaps. */
export function poolMoves(xs: GapPoint[], at = Math.max(...xs.map((p) => p.t))): number {
  const pts = xs.filter((p) => p.t <= at && gapOf(p) !== undefined).sort((a, b) => a.t - b.t);
  let n = 0;
  for (let k = 1; k < pts.length; k++) if (pts[k].t > at - MOVES_MS && moved(pts[k - 1], pts[k])) n++;
  return n;
}

/**
 * The usual gap as the records go by, one entry per record that has a gap (oldest first): the median of the records of
 * the USUAL_MS BEFORE it (nothing from the future), undefined while there are fewer than USUAL_MIN of them. One sorted
 * window slides along, so fourteen days of five-minute records cost a few milliseconds.
 */
export function usualSeries(xs: GapPoint[]): { p: GapPoint; g: number; base?: number }[] {
  const pts = [...xs].filter((p) => gapOf(p) !== undefined).sort((a, b) => a.t - b.t);
  const win: number[] = [], out: { p: GapPoint; g: number; base?: number }[] = [];
  const at = (g: number) => { let lo = 0, hi = win.length; while (lo < hi) { const m = (lo + hi) >> 1; if (win[m] < g) lo = m + 1; else hi = m; } return lo; };
  let old = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k], g = gapOf(p)!;
    while (old < k && pts[old].t <= p.t - USUAL_MS) win.splice(at(gapOf(pts[old++])!), 1);
    out.push({ p, g, ...(win.length >= USUAL_MIN ? { base: median(win) } : {}) });
    win.splice(at(g), 0, g);
  }
  return out;
}

/* ---------- the spread hunter ---------- */

/** Whether the hunter has enough records for a past result (and so can be hired). */
export type HunterState = { building: true; points: number; spanMs: number } | { building: false };
/** The hunter sells after this long in the coin, whatever the gap: a pool that never trades never closes its discount. */
export const MAX_HOLD_MS = 3 * 86_400_000;
/** ...or once the pool price is this far under what it paid. */
export const STOP = 0.05;
/** A discount counts as closed in the record once the gap is back to this or above (half a round trip under the usual gap). */
const closedAt = (p: GapPoint) => -roundTrip(p) / 2;

/**
 * The hunter's rule, walked over the records. Every gap is read against the pool's usual gap at that moment (`usualGap`,
 * from the records before it only: nothing from the future).
 *  In: the pool is cheaper than usual by more than a round trip on HSKSwap costs (at REF_USD); the record has already
 *      shown this pool closing such a discount once (a stale pool that never trades never qualifies); and the pool's
 *      price changed in at least MIN_MOVES records in the last day (`poolMoves`: a pool nobody trades cannot close it).
 *  Out, the first of: the pool price has risen to its usual gap from the exchange price of the moment it bought (the
 *      gain the card promised, the discount less the round trip); the pool has risen and the gap is back at or above
 *      usual now (closed, whatever it leaves); MAX_HOLD_MS in the coin; or the pool price STOP under what it paid.
 * Buys and sells are priced at the pool price with the recorded fee and slip: what the vault would get on HSKSwap.
 */
export function hunterRun(xs: GapPoint[]) {
  const series = usualSeries(xs), pts = series.map((x) => x.p);
  let cash = 1, qty = 0, peak = 1, maxDd = 0, trades = 0, inside = 0, since = 0, entry = 0, paid = 0, aim = 0, baseIn = 0;
  let dip = false, reverted = false, dipGap = 0, dipPool = 0;
  const equity: { time: number; value: number }[] = [], bench: { time: number; value: number }[] = [], marks: Mark[] = [];
  const exits: ('target' | 'closed' | 'time' | 'stop')[] = [];
  const p0 = pts[0]?.pool ?? 1;
  // The pool's moves: the times its price changed, the ones inside the last MOVES_MS counted.
  const moves: number[] = [];
  let firstMove = 0;
  for (let k = 0; k < pts.length; k++) {
    const { p, g, base } = series[k], rt = roundTrip(p);
    if (k > 0 && moved(pts[k - 1], p)) moves.push(p.t);
    while (firstMove < moves.length && moves[firstMove] <= p.t - MOVES_MS) firstMove++;
    const trading = moves.length - firstMove >= MIN_MOVES;
    if (qty === 0 && base !== undefined && g - base < -rt && reverted && trading) {
      entry = p.pool; paid = cash; aim = refOf(p)! * (1 + base); baseIn = base;
      qty = (cash * (1 - POOL_FEE)) / (p.pool * (1 + (p.buy ?? 0))); cash = 0; trades++; since = p.t;
      marks.push({ time: Math.floor(p.t / 1000), side: 'buy', price: p.pool });
    } else if (qty > 0) {
      const why = p.pool >= aim ? 'target' : g >= baseIn && p.pool > entry ? 'closed' : p.t - since >= MAX_HOLD_MS ? 'time' : p.pool <= entry * (1 - STOP) ? 'stop' : null;
      if (why) {
        const got = qty * p.pool * (1 - (p.sell ?? 0)) * (1 - POOL_FEE);
        marks.push({ time: Math.floor(p.t / 1000), side: 'sell', price: p.pool, ret: got / paid - 1 });
        exits.push(why);
        cash = got; qty = 0;
      }
    }
    // What the record shows about this pool: a discount past a round trip under its usual gap, later closed BY THE POOL
    // RISING. A gap that closes because the exchange came down to the pool is no evidence: the vault only profits when
    // the pool rises. The pool must have risen at least as far as the gap narrowed from its deepest point to "closed".
    if (base !== undefined) {
      const d = g - base;
      if (d < -rt) { if (!dip || d < dipGap) { dipGap = d; dipPool = p.pool; } dip = true; }
      else if (dip && d >= closedAt(p)) { if (p.pool / dipPool - 1 >= closedAt(p) - dipGap) reverted = true; dip = false; }
    }
    if (qty > 0 && k > 0) inside += p.t - pts[k - 1].t;
    const v = cash + qty * p.pool;
    peak = Math.max(peak, v); maxDd = Math.max(maxDd, 1 - v / peak);
    equity.push({ time: Math.floor(p.t / 1000), value: v });
    bench.push({ time: Math.floor(p.t / 1000), value: p.pool / p0 });
  }
  const span = pts.length > 1 ? pts[pts.length - 1].t - pts[0].t : 0;
  const last = pts[pts.length - 1];
  // Now: the pool's usual gap over the records up to the last one, and how often its price changed in the last day.
  const usual = last ? usualGap(pts, last.t) : undefined;
  const movesNow = last ? poolMoves(pts, last.t) : 0;
  return { pts, equity, bench, marks, exits, trades, maxDd, holding: qty > 0, since: qty > 0 ? since : undefined, reverted, inMarket: span ? inside / span : 0, span, usual, moves: movesNow };
}

export function hunterState(xs: GapPoint[]): HunterState {
  const pts = xs.filter((p) => gapOf(p) !== undefined);
  const span = pts.length > 1 ? Math.max(...pts.map((p) => p.t)) - Math.min(...pts.map((p) => p.t)) : 0;
  return span >= MIN_SPAN_MS && pts.length >= MIN_POINTS ? { building: false } : { building: true, points: pts.length, spanMs: span };
}

/**
 * The hunter as a market agent, so it is hired, asked and run like every other agent (position: in or out).
 * Its in/out comes from the records; with too little history its result numbers are zero, it is not hireable
 * (runnable false), and `hunterState` says it is still recording, which the screen shows instead of a result.
 * Once the record is long enough it can be hired even with no buy in it yet: it then has no past result to judge it
 * by, the screen says so, and the hire sheet asks for the same explicit tick a lab agent needs (agents.ts
 * `needsLabConfirm`). Its trading rule is the same either way (hunterRun).
 */
export function hunterAgent(asset: Asset, xs: GapPoint[]): Agent {
  const r = hunterRun(xs);
  const last = r.pts[r.pts.length - 1];
  const building = hunterState(xs).building;
  const endV = r.equity[r.equity.length - 1]?.value ?? 1, endB = r.bench[r.bench.length - 1]?.value ?? 1;
  return {
    id: `spread-${asset}`, kind: 'position', rule: 'spread', style: 'revert', risk: 2, tier: 3, base: asset, runnable: !building, source: 'hashkey',
    fee: POOL_FEE, days: Math.max(1, Math.round(r.span / 86_400_000)), from: Math.floor((r.pts[0]?.t ?? Date.now()) / 1000), to: Math.floor((last?.t ?? Date.now()) / 1000),
    total: building ? 0 : endV - 1, hold: building ? 0 : endB - 1, maxDd: building ? 0 : r.maxDd, sharpe: 0, trades: r.trades, inMarket: r.inMarket,
    equity: building ? [] : r.equity, bench: building ? [] : r.bench, marks: r.marks, live: r.holding, mult: r.holding ? 1 : 0, price: last?.pool ?? 0,
  };
}

/* ---------- loaders ---------- */

const GATE_PAIR: Record<Asset, string> = { BTC: 'BTC_USDT', ETH: 'ETH_USDT', HSK: 'HSK_USDT' };
async function gateLast(asset: Asset): Promise<number> {
  const r = await fetch(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${GATE_PAIR[asset]}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Gate HTTP ${r.status}`);
  const x = ((await r.json()) as { last: string }[])[0];
  const v = Number(x?.last);
  if (!(v > 0)) throw new Error('Gate: no price');
  return v;
}
const hkSpot = (asset: Asset) => cex.ticker(cex.MARKETS.find((m) => m.kind === 'spot' && m.base === asset) ?? cex.DEFAULT_MARKET).then((t) => { if (!(t.last > 0)) throw new Error('HashKey Global: no price'); return t.last; });

/** One live read: the pool (with its depth), HashKey Global and Gate. A source that fails is left out, never guessed. */
export async function readNow(asset: Asset, now = Date.now()): Promise<{ point: GapPoint; state: PoolState } | null> {
  const [st, hk, gate] = await Promise.allSettled([poolState(asset), hkSpot(asset), gateLast(asset)]);
  if (st.status !== 'fulfilled') return null;
  const state = st.value, pool = state.sqrtPrice ** 2 * 10 ** (POOLS[asset].decimals - 6);
  const point: GapPoint = { t: now, pool };
  if (hk.status === 'fulfilled') point.hk = hk.value;
  if (gate.status === 'fulfilled') point.gate = gate.value;
  const b = buySlip(state, REF_USD), sl = sellSlip(state, REF_USD);
  if (Number.isFinite(b)) point.buy = +b.toFixed(6);
  if (Number.isFinite(sl)) point.sell = +sl.toFixed(6);
  return { point, state };
}
/** The spread now for one coin, against HashKey Global (or Gate when HashKey Global did not answer). */
export async function liveSpread(asset: Asset): Promise<Spread | null> {
  const r = await readNow(asset);
  const ref = r && refOf(r.point);
  if (!r || !ref) return null;
  return { ...spreadOf({ asset, pool: r.point.pool, exchange: ref, venue: r.point.hk ? 'HashKey Global' : 'Gate', state: r.state }), at: r.point.t, ...(r.state.block ? { block: r.state.block } : {}), state: r.state };
}

/** Where the records come from: the server's own recorder in the server, its API in the browser. */
let source: (asset: Asset, days: number) => Promise<GapPoint[]> = async (asset, days) => {
  const r = await fetch(`/api/spread?asset=${asset}&days=${days}`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`spread history HTTP ${r.status}`);
  return ((await r.json()) as { points: GapPoint[] }).points;
};
export const setGapSource = (f: typeof source) => { source = f; };
export const gapHistory = (asset: Asset, days = 7) => source(asset, days);
export const spreadAgent = async (asset: Asset) => hunterAgent(asset, await gapHistory(asset, KEEP_DAYS));

/**
 * Moa's answer to "any arbitrage?", about what the vault can do: it trades only on HSKSwap and cannot sell on the
 * exchange. "Yes" only when a coin is cheaper on HSKSwap by more than a round trip there AND the record shows this pool
 * closing such a discount before; the cross-venue number is said to need an exchange account.
 */
export function spreadBrief(xs: { s: Spread; reverted: boolean; /** The pool's price changes in the last day (`poolMoves`); absent: not read. */ moves?: number }[], lang: 'en' | 'ko'): string {
  const pc = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(2)}%`;
  const ko = lang === 'ko';
  if (!xs.length) return ko ? '지금은 가격을 읽지 못했어요. 잠시 뒤에 다시 물어봐 주세요.' : 'I could not read the prices just now. Ask me again in a moment.';
  const can = xs.filter(({ s, reverted, moves }) => s.vaultNet !== undefined && s.vaultNet > 0 && reverted && moves !== undefined && moves >= MIN_MOVES);
  const head = can.length
    ? (ko ? `있어요: ${can.map((x) => x.s.asset).join(', ')}를 HSKSwap에서 싸게 살 수 있어요.` : `Yes: ${can.map((x) => x.s.asset).join(', ')} can be bought cheaper on HSKSwap.`)
    : (ko ? '지금은 금고로 할 수 있는 차익이 없어요.' : 'Nothing your vault can act on right now.');
  const lines = xs.map(({ s, reverted, moves }) => {
    if (s.side === 'poolDear') return ko ? `${s.asset}: HSKSwap이 ${pc(s.gap)} 비싸요. 금고에 이 코인이 있으면 HSKSwap에서 파는 게 거래소보다 나아요.` : `${s.asset}: HSKSwap is ${pc(s.gap)} dearer. If the vault holds it, selling on HSKSwap beats the exchange.`;
    const usual = s.base === undefined ? '' : ko ? ` 이 풀은 평소에도 ${pc(s.base)} 차이가 나요.` : ` This pool usually sits ${pc(s.base)} from the exchange.`;
    const net = s.vaultNet === undefined ? (s.base !== undefined ? (ko ? ' 평소보다 싸지 않아요.' : ' It is not cheaper than usual.') : '')
      : s.base !== undefined
        ? (ko ? ` 사서 HSKSwap에서 되팔면 왕복 비용 ${pc(-(s.roundTrip ?? 0))}, 풀이 평소 차이로 돌아오면 ${pc(s.vaultNet)} 남아요.` : ` Buying and selling back on HSKSwap costs ${pc(-(s.roundTrip ?? 0))} round trip; ${pc(s.vaultNet)} is left if the pool comes back to its usual gap.`)
        : (ko ? ` 사서 HSKSwap에서 되팔면 왕복 비용 ${pc(-(s.roundTrip ?? 0))}, 풀이 거래소 가격까지 오르면 ${pc(s.vaultNet)} 남아요.` : ` Buying and selling back on HSKSwap costs ${pc(-(s.roundTrip ?? 0))} round trip; ${pc(s.vaultNet)} is left if the pool rises to the exchange price.`);
    const rec = reverted ? '' : ko ? ' 다만 이 풀이 할인을 닫은 기록이 아직 없어요.' : ' But the record has not yet shown this pool closing a discount.';
    const quiet = moves === undefined ? (ko ? ' 이 풀의 최근 거래는 읽지 못했어요.' : ' Its recent trades were not read.')
      : moves < MIN_MOVES ? (ko ? ` 이 풀은 지난 24시간 동안 ${moves}번만 움직였어요.` : ` This pool moved only ${moves} ${moves === 1 ? 'time' : 'times'} in the last 24 hours.`) : '';
    const cross = s.sizes.find((z) => z.usd === REF_USD)?.net;
    const ex = cross === undefined || Number.isNaN(cross) ? '' : ko ? ` (거래소에서 팔 수 있을 때만 $${REF_USD} 기준 ${pc(cross)}, 금고로는 못 해요.)` : ` (Only with an exchange account: ${pc(cross)} at $${REF_USD}; the vault cannot.)`;
    return `${s.asset}: ${ko ? `HSKSwap이 ${pc(-s.gap).replace('+', '')} 싸요.` : `HSKSwap is ${pc(-s.gap).replace('+', '')} cheaper.`}${usual}${net}${rec}${quiet}${ex}`;
  });
  const tail = ko
    ? '금고는 HSKSwap에서만 사고팔아요. 거래소로 옮겨 파는 건 할 수 없고, 그 시간과 비용도 계산에 없어요.'
    : 'Your vault buys and sells only on HSKSwap. It cannot move coins to the exchange and sell there; that time and cost are not counted.';
  const act = can.length ? (ko ? '이걸 대신 해 주는 스프레드 헌터가 트레이드 화면의 아비트라지 탭에 있어요.' : 'The Spread Hunter on the trade screen’s Arbitrage tab does this for you.') : '';
  return [head, ...lines, tail, act].filter(Boolean).join('\n');
}

/**
 * The spread now with what the record says about this pool, for Moa's answer: has it closed a discount before, its usual
 * gap (the vault numbers are measured from it when known), and how often its price changed in the last day (absent when
 * the record did not load: not read is not zero).
 */
export async function spreadRead(asset: Asset): Promise<{ s: Spread; reverted: boolean; moves?: number } | null> {
  const [s, hist] = await Promise.all([liveSpread(asset).catch(() => null), gapHistory(asset, KEEP_DAYS).catch(() => null)]);
  if (!s) return null;
  const run = hunterRun(hist ?? []);
  const base = run.usual;
  const out = base !== undefined && s.state ? { ...s, ...spreadOf({ asset, pool: s.pool, exchange: s.exchange, venue: s.venue, state: s.state, base }), at: s.at, block: s.block, state: s.state } : s;
  return { s: out, reverted: run.reverted, ...(hist && hist.length ? { moves: run.moves } : {}) };
}
