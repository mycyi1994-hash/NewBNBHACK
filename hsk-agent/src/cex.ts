// HashKey Global public market data (no API key): the two USDT perpetuals and the USDT spot pairs.
// Futures quantities are in contracts; 1 contract = 0.001 of the coin (exchangeInfo contractMultiplier).

const BASE = 'https://api-glb.hashkey.com';

export interface Market { symbol: string; base: string; kind: 'perp' | 'spot'; mult: number }
const perp = (base: string): Market => ({ symbol: `${base}USDT-PERPETUAL`, base, kind: 'perp', mult: 0.001 });
const spot = (base: string): Market => ({ symbol: `${base}USDT`, base, kind: 'spot', mult: 1 });
/** Perpetuals listed on HashKey Global (exchangeInfo.contracts), then the liquid USDT spot pairs. */
export const MARKETS: Market[] = [
  perp('BTC'), perp('ETH'),
  ...['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'SUI', 'AVAX', 'LINK', 'TRX', 'HSK'].map(spot),
];
export const DEFAULT_MARKET = MARKETS[0];
export const marketBySymbol = (s: string) => MARKETS.find((m) => m.symbol === s) ?? DEFAULT_MARKET;

export interface Ticker { last: number; open: number; high: number; low: number; volBase: number; volUsdt: number; bid: number; ask: number; at: number }
export interface Level { price: number; qty: number }
export interface Trade { t: number; price: number; qty: number; buyerIsMaker: boolean }
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export type Interval = '1m' | '15m' | '1h' | '4h' | '1d' | '1w';

/** Same-origin proxy first (vite dev/preview), then the public API directly (static hosting). */
const SOURCES = typeof window === 'undefined' ? [BASE] : ['./hk', BASE];
let working: string | undefined;

async function get<T>(path: string): Promise<T> {
  let last: unknown;
  for (const base of working ? [working] : SOURCES) {
    try {
      const r = await fetch(base + path, { signal: AbortSignal.timeout(8000) });
      if (!(r.headers.get('content-type') ?? '').includes('json') && r.ok) throw new Error('not JSON (no proxy here)');
      if (!r.ok) throw new Error(`HashKey Global HTTP ${r.status}`);
      const j = (await r.json()) as T;
      working = base;
      return j;
    } catch (e) { last = e; }
  }
  working = undefined;
  throw last instanceof Error ? last : new Error(String(last));
}

type RawTicker = { t: number; s: string; c: string; o: string; h: string; l: string; v: string; qv: string; b: string; a: string };
const toTicker = (x: RawTicker, mult: number): Ticker => ({ last: +x.c, open: +x.o, high: +x.h, low: +x.l, volBase: +x.v * mult, volUsdt: +x.qv, bid: +x.b, ask: +x.a, at: x.t });

export async function ticker(m: Market = DEFAULT_MARKET): Promise<Ticker> {
  const [x] = await get<RawTicker[]>(`/quote/v1/ticker/24hr?symbol=${m.symbol}`);
  return toTicker(x, m.mult);
}

/** Last price and 24h change for every market in the picker (spot in one call, perps one each). */
export async function allTickers(): Promise<Record<string, Ticker>> {
  const out: Record<string, Ticker> = {};
  const [spots, ...perps] = await Promise.all([
    get<RawTicker[]>('/quote/v1/ticker/24hr'),
    ...MARKETS.filter((m) => m.kind === 'perp').map((m) => get<RawTicker[]>(`/quote/v1/ticker/24hr?symbol=${m.symbol}`).catch(() => [] as RawTicker[])),
  ]);
  for (const x of [...spots, ...perps.flat()]) {
    const m = MARKETS.find((k) => k.symbol === x.s);
    if (m) out[m.symbol] = toTicker(x, m.mult);
  }
  return out;
}

export async function depth(m: Market = DEFAULT_MARKET, limit = 12): Promise<{ bids: Level[]; asks: Level[] }> {
  const d = await get<{ b: [string, string][]; a: [string, string][] }>(`/quote/v1/depth?symbol=${m.symbol}&limit=${limit}`);
  const map = (xs: [string, string][]) => xs.map(([p, q]) => ({ price: +p, qty: +q }));
  return { bids: map(d.b), asks: map(d.a) };
}

export async function trades(m: Market = DEFAULT_MARKET, limit = 20): Promise<Trade[]> {
  const xs = await get<{ t: number; p: string; q: string; ibm: boolean }[]>(`/quote/v1/trades?symbol=${m.symbol}&limit=${limit}`);
  return xs.map((x) => ({ t: x.t, price: +x.p, qty: +x.q, buyerIsMaker: x.ibm })).sort((a, b) => b.t - a.t);
}

/** Candles oldest first. `endTime` (ms) pages back into history. */
export async function klines(m: Market, interval: Interval, limit = 500, endTime?: number): Promise<Candle[]> {
  const xs = await get<(string | number)[][]>(`/quote/v1/klines?symbol=${m.symbol}&interval=${interval}&limit=${limit}${endTime ? `&endTime=${endTime}` : ''}`);
  return xs.map((k) => ({ time: Math.floor(Number(k[0]) / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
}

/** Perpetuals only: mark price and the spot index it tracks. */
export async function markAndIndex(mk: Market = DEFAULT_MARKET): Promise<{ mark: number; index: number }> {
  const ix = `${mk.base}USDT`;
  const [m, i] = await Promise.all([
    get<{ price: string }>(`/quote/v1/markPrice?symbol=${mk.symbol}`),
    get<{ index: Record<string, string> }>(`/quote/v1/index?symbol=${ix}`),
  ]);
  return { mark: +m.price, index: +i.index[ix] };
}

/* ---------- funding (perpetuals only) ---------- */

/** One funding settlement: when (ms) and the rate paid by longs to shorts for the 8 hours before it (0.0001 = 0.01%). */
export interface Funding { t: number; rate: number }
/** The rate that will be paid at the next settlement, and when that is (ms). */
export interface FundingNow { rate: number; next: number }
/** The perpetual of a coin, when HashKey Global lists one (BTC and ETH; HSK has none). */
export const perpOf = (base: string): Market | undefined => MARKETS.find((m) => m.kind === 'perp' && m.base === base);
/** HashKey Global settles funding every 8 hours. */
export const FUNDING_EVERY_MS = 8 * 3_600_000;
/** The most settlements one request returns (a larger limit is refused). */
export const FUNDING_MAX = 100;

const FUNDING_TTL = 5 * 60_000;
const fundingCache = new Map<string, { at: number; p: Promise<unknown> }>();
/** One answer per key for five minutes: funding moves once in 8 hours. A failed read is not kept. */
function kept<T>(key: string, read: () => Promise<T>, now = Date.now()): Promise<T> {
  const hit = fundingCache.get(key);
  if (hit && now - hit.at < FUNDING_TTL) return hit.p as Promise<T>;
  const p = read();
  fundingCache.set(key, { at: now, p });
  p.catch(() => { if (fundingCache.get(key)?.p === p) fundingCache.delete(key); });
  return p;
}
/** Forget what was read (tests). */
export const clearFunding = () => fundingCache.clear();

/** The last settlements of a perpetual, oldest first (at most FUNDING_MAX). A row that is not a number is left out. */
export function fundingHistory(m: Market, limit = FUNDING_MAX): Promise<Funding[]> {
  if (m.kind !== 'perp') return Promise.reject(new Error(`${m.symbol} is not a perpetual: no funding`));
  const n = Math.max(1, Math.min(FUNDING_MAX, Math.floor(limit)));
  return kept(`h:${m.symbol}:${n}`, async () => {
    const xs = await get<{ settleTime: string; settleRate: string }[] | { msg?: string }>(`/api/v1/futures/historyFundingRate?symbol=${m.symbol}&limit=${n}`);
    if (!Array.isArray(xs)) throw new Error(`HashKey Global funding: ${xs.msg ?? 'no data'}`);
    return xs.map((x) => ({ t: Number(x.settleTime), rate: Number(x.settleRate) })).filter((x) => x.t > 0 && Number.isFinite(x.rate)).sort((a, b) => a.t - b.t);
  });
}

/** The rate now (what the next settlement will pay) and when it settles. */
export function fundingNow(m: Market): Promise<FundingNow> {
  if (m.kind !== 'perp') return Promise.reject(new Error(`${m.symbol} is not a perpetual: no funding`));
  return kept(`n:${m.symbol}`, async () => {
    const xs = await get<{ symbol: string; rate: string; nextSettleTime: string }[] | { msg?: string }>(`/api/v1/futures/fundingRate?symbol=${m.symbol}&timestamp=${Date.now()}`);
    const x = Array.isArray(xs) ? xs.find((r) => r.symbol === m.symbol) : undefined;
    const rate = Number(x?.rate), next = Number(x?.nextSettleTime);
    if (!x || !Number.isFinite(rate) || !(next > 0)) throw new Error(`HashKey Global funding: ${Array.isArray(xs) ? 'no rate' : xs.msg ?? 'no data'}`);
    return { rate, next };
  });
}
