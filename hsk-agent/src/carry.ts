// Funding carry, the arithmetic only: hold the coin and short the same amount of its perpetual, and the short is paid
// the funding rate at every settlement while the rate is above zero (and pays it while the rate is below zero).
// Nothing here sends an order: Moa reads the exchange's public funding numbers (src/cex.ts) and says what they add up
// to. Left out, and said so on screen: the exchange's trading fees, the pool's gap when the coin is bought on
// HSKSwap, the margin the short needs and the risk of that short being liquidated.
import { FUNDING_EVERY_MS, MARKETS, fundingHistory, fundingNow, type Funding } from './cex.ts';
import type { PoolState } from './depth.ts';
import { fills, poolOnly, roundTripCost } from './fills.ts';

const DAY = 86_400_000;

export interface Carry {
  /** Settlements counted, and the first and last of them (ms). */
  n: number; from: number; to: number;
  /** Time between settlements (ms), read off the settlements themselves. */
  every: number;
  /** The average rate per settlement (0.0001 = 0.01%). Above zero the short is paid; below zero it pays. */
  per: number;
  /** That average per day and per year, as a share of the position. Simple sums, not compounded. */
  day: number; year: number;
  /** How many settlements paid the short, and how many it paid. */
  paid: number; cost: number;
  /** The lowest and highest rate in the window. */
  low: number; high: number;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** A rate per settlement as a rate per day and per year (simple, not compounded). */
export function perDay(rate: number, every = FUNDING_EVERY_MS): number { return rate * (DAY / every); }
export function perYear(rate: number, every = FUNDING_EVERY_MS): number { return perDay(rate, every) * 365; }

/** What a list of settlements adds up to. Null when there is none: nothing is assumed. */
export function carryOf(xs: Funding[]): Carry | null {
  const pts = xs.filter((x) => Number.isFinite(x.rate) && x.t > 0).sort((a, b) => a.t - b.t);
  if (!pts.length) return null;
  const gaps = pts.slice(1).map((p, i) => p.t - pts[i].t).filter((g) => g > 0);
  const every = gaps.length ? median(gaps) : FUNDING_EVERY_MS;
  const per = pts.reduce((sum, p) => sum + p.rate, 0) / pts.length;
  return {
    n: pts.length, from: pts[0].t, to: pts[pts.length - 1].t, every, per, day: perDay(per, every), year: perYear(per, every),
    paid: pts.filter((p) => p.rate > 0).length, cost: pts.filter((p) => p.rate < 0).length,
    low: Math.min(...pts.map((p) => p.rate)), high: Math.max(...pts.map((p) => p.rate)),
  };
}

/**
 * The same in money for a position of `usd` (the coin held, and the same amount shorted): per day and per year.
 * `side` says which way the money goes: 'earn' above zero, 'pay' below (a cost, never shown as a gain), 'flat' at zero.
 */
export function carryMoney(c: Pick<Carry, 'day' | 'year'>, usd: number): { side: 'earn' | 'pay' | 'flat'; day: number; year: number } {
  const day = c.day * usd, year = c.year * usd;
  return { side: day > 0 ? 'earn' : day < 0 ? 'pay' : 'flat', day: Math.abs(day), year: Math.abs(year) };
}

/**
 * How many days of the average funding it takes to pay back buying the coin on HSKSwap and selling it back there,
 * for a position of `usd`: the pool's round trip at that size (the one side-cost function, fills.ts, on the pool's
 * depth: fee and price impact both ways) ÷ the average funding per day. Null when funding does not pay the short (a
 * zero or negative average never pays it back), undefined when the depth cannot carry the size.
 */
export function breakEvenDays(c: Pick<Carry, 'day'>, depth: PoolState, usd: number): { days: number; cost: number } | null | undefined {
  if (!(c.day > 0)) return null;
  if (!fills(depth, usd, 'buy') || !fills(depth, usd, 'sell')) return undefined;
  const cost = roundTripCost(poolOnly(depth, usd), usd);
  return { days: cost / c.day, cost };
}

/**
 * Funding on every HashKey Global perpetual, as plain numbers for Moa's chat tool (get_spread): the rate now, what
 * the last settlements add up to, and the same per $1,000. A coin whose funding was not read says so; nothing is
 * filled in. Percentages are in percent (0.01 = 0.01%).
 */
export async function fundingForModel() {
  const pct = (v: number, d = 4) => +(v * 100).toFixed(d), iso = (ms: number) => new Date(ms).toISOString();
  const perpetuals = await Promise.all(MARKETS.filter((m) => m.kind === 'perp').map(async (m) => {
    const [h, n] = await Promise.all([fundingHistory(m).catch(() => null), fundingNow(m).catch(() => null)]);
    const c = h ? carryOf(h) : null;
    if (!c) return { asset: m.base, symbol: m.symbol, unavailable: 'funding not readable now' };
    const money = carryMoney(c, 1000);
    return {
      asset: m.base, symbol: m.symbol, ratePctNow: n ? pct(n.rate) : null, nextSettlement: n ? iso(n.next) : null, settlesEveryHours: +(c.every / 3_600_000).toFixed(2),
      lastSettlements: { count: c.n, from: iso(c.from), to: iso(c.to), averagePct: pct(c.per), perDayPct: pct(c.day), perYearPct: pct(c.year, 2), lowestPct: pct(c.low), highestPct: pct(c.high), paidTheShort: c.paid, costTheShort: c.cost },
      per1000Usd: { perDayUsd: +money.day.toFixed(2), direction: money.side === 'earn' ? 'the short is paid this' : money.side === 'pay' ? 'the short pays this (a cost, not a gain)' : 'nothing either way' },
    };
  }));
  return {
    perpetuals,
    note: 'HashKey Global perpetual funding (BTC and ETH; HSK has no perpetual there). A funding carry holds the coin and shorts the same amount of the perpetual; it needs exchange orders, which Moa does not send yet. Not counted: exchange fees, the pool’s gap when the coin is bought on HSKSwap, margin and the risk of the short being liquidated. Past settlements do not promise future ones.',
  };
}
