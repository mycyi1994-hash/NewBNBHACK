// A hired agent's real trades, for the price chart: one mark per fill, read from the user's own record (the hired
// agent kept in this browser, which is also what the server sends back for an agent on auto). Nothing here is
// estimated or looked up: a mark exists only for a fill the record holds, with the amounts and the transaction the
// record holds for it.
//  - a fill with a transaction is real: it carries the explorer link the server returned with it;
//  - in demo mode nothing is sent, and the record holds the orders the user approved instead: those are drawn as
//    demo marks, and a demo mark never has a link (a fill with no transaction on record counts as demo too).
// Pure: no clock, no network, no storage.
import type { HiredAgent, Side } from './runner.ts';

export interface FillMark {
  /** Stable within the agent's record: the agent's id and the fill's time and side. */
  id: string;
  hiredId: string; asset: string;
  /** When it happened (ms). */
  at: number;
  side: Side;
  /** USDT paid (a buy) or received (a sell); for a demo order, what it would have spent. Absent when the record has no amount. */
  usd?: number;
  /** Coins bought or sold, and the price that makes (USDT per coin). Real fills only. */
  qty?: number; price?: number;
  /** Nothing was sent to a vault for this one. */
  demo: boolean;
  /** The transaction on the explorer: only for a real fill whose record has both the hash and a web address. */
  link?: string;
}

const webLink = (u: unknown): string | undefined => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

/** Every mark one hired agent's record holds, oldest first: its fills, and the orders approved in demo mode. */
export function fillMarks(h: Pick<HiredAgent, 'id' | 'asset' | 'fills' | 'log'>): FillMark[] {
  const out: FillMark[] = [];
  for (const f of h.fills ?? []) {
    if (!f || !Number.isFinite(f.at) || (f.side !== 'buy' && f.side !== 'sell')) continue;
    const usd = num(f.usd), qty = num(f.qty), real = typeof f.txHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(f.txHash);
    const link = real ? webLink(f.explorerUrl) : undefined;
    out.push({ id: `${h.id}:${f.at}:${f.side}`, hiredId: h.id, asset: h.asset, at: f.at, side: f.side, ...(usd !== undefined ? { usd } : {}), ...(qty !== undefined ? { qty } : {}), ...(usd !== undefined && qty !== undefined ? { price: usd / qty } : {}), demo: !real, ...(link ? { link } : {}) });
  }
  // Demo mode: the user said yes and nothing was sent. The order asked for is in the log under the same id.
  const asked = new Map((h.log ?? []).flatMap((e) => (e.k === 'asked' ? [[e.order.id, e.order] as const] : [])));
  for (const e of h.log ?? []) {
    if (e.k !== 'failed' || !e.demo) continue;
    const o = asked.get(e.orderId);
    if (!o) continue;   // the record does not say what was asked: nothing is drawn
    const usd = num(o.usd);
    out.push({ id: `${h.id}:${e.at}:${o.side}:demo`, hiredId: h.id, asset: h.asset, at: e.at, side: o.side, ...(usd !== undefined ? { usd } : {}), demo: true });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The marks of every hired agent that trades this coin, oldest first. */
export const marksFor = (hired: HiredAgent[], coin: string): FillMark[] => hired.filter((h) => h.asset === coin).flatMap(fillMarks).sort((a, b) => a.at - b.at);
/** The newest mark in one agent's record: where "see on the chart" goes. Undefined when it has none. */
export const lastMark = (h: Pick<HiredAgent, 'id' | 'asset' | 'fills' | 'log'>): FillMark | undefined => fillMarks(h).at(-1);

/**
 * Each mark on the candle it falls in (the candle's open time, seconds). A mark from before the first candle loaded,
 * or from more than one candle after the last, is left out: it is never drawn on a candle it does not belong to.
 */
export function pinMarks<M extends { at: number }>(marks: M[], candles: { time: number }[]): (M & { time: number })[] {
  const n = candles.length;
  if (!n) return [];
  const step = n > 1 ? candles[n - 1].time - candles[n - 2].time : Infinity;
  const out: (M & { time: number })[] = [];
  for (const m of marks) {
    const s = Math.floor(m.at / 1000);
    if (s < candles[0].time || s >= candles[n - 1].time + step) continue;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (candles[mid].time <= s) lo = mid; else hi = mid - 1; }
    out.push({ ...m, time: candles[lo].time });
  }
  return out;
}
