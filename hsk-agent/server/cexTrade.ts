// Trading on HashKey Global with a user's own exchange key: who may, how much, and the record of every attempt.
// The routes are /api/cex/trading, /propose, /order, /arb, /carry/open, /carry/close and /orders; server/api.ts
// hands them here with one line. What is actually sent to the exchange is in server/cexOrders.ts; the key comes
// from server/cexKeys.ts. NO ORDER HAS EVER BEEN SENT TO THE REAL EXCHANGE: the status says so
// (`tradingVerified: false`), and everything here was tested against a stand-in (server/cexFake.ts).
//
// The switches, all checked here on the server before anything is sent:
//  - the server: MOA_CEX_TRADING=on, else nothing in this file sends anything (the default; a deploy changes
//    nothing until the owner sets it). The perpetual needs MOA_CEX_FUTURES=on as well.
//  - the wallet: off until that wallet turns it on (POST /api/cex/trading, which records when), with its own
//    limits: per order (default $50) and per UTC day (default $100), which it can lower, or raise up to the
//    server's hard maxima (MOA_CEX_MAX_ORDER_USD, default 200; MOA_CEX_MAX_DAY_USD, default 500). Disconnecting
//    the key turns it off and forgets the limits.
//  - the ticket: each action that moves money runs only from a single-use ticket the server signed for that wallet
//    and that exact order (POST /api/cex/propose), the same kind the vault's chat orders use (server/guard.ts),
//    with its own label so neither works in the other's place.
//  - one order at a time per wallet: while one is under way, another is refused, not queued.
//
// How an order is priced: never a market order. A LIMIT order, IOC, at most BOUND (0.5%) past the last price this
// server read itself from the exchange's public ticker a moment before, on the symbol's own price and quantity
// steps. An order under the exchange's minimum, or that the steps round to nothing, is refused here with the reason.
//
// The record: one plain JSON file in MOA_DATA_DIR (cex-trading.json), no secret in it: every attempt with its
// client order id, time, symbol, side, size, limit price, the exchange's order id and status, what filled and at
// what average price, a fee if the exchange gave one, or the kind of refusal. An attempt is written as 'sending'
// before its request leaves; one found in that state when the server starts is 'unknown' from then on.
//
// The two-legged actions (arbOnce, carryOpen, carryClose) never undo a leg. Each sends the leg that leaves the
// safer position if the other fails first, sizes the second leg from what the first really did, and says exactly
// what each leg did. Their headers below say which leg is first and why.
import type { IncomingMessage } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rateLimiter } from './guard.ts';
import { sessionSecret } from './session.ts';
import { openCex, setTradingSide, TRADING_NOT_VERIFIED } from './cexKeys.ts';
import { readAccount } from './cexExchange.ts';
import { ensureIsolated1x, lastPrice, limitPrice, marginFree, newClientId, PERP, placePerpIoc, placeSpotIoc, rulesBook, shortOf, SPOT, toStep, type Creds, type OrdersDeps, type PerpSymbol, type Placed, type Rules, type SpotSymbol } from './cexOrders.ts';
import { POOL_FEE, readNow, spreadOf, TAKER_FEE } from '../src/spread.ts';
import type { ArbEdge, ArbResult, CarryCloseResult, CarryOpenResult, CexAsset, CexOrder, CexOrders, CexProposal, CexTicket, CexTradeWhy, CexTradingStatus, Refused, SpotResult, VaultLeg } from '../src/cexTrade.ts';
import type { Outcome } from '../src/runner.ts';

type Env = Record<string, string | undefined>;

/** How far past the public last price a limit may be. */
export const BOUND = 0.005;
/** What an arbitrage must leave after both fees, the pool's price impact and the bound, or it is not tried. */
export const ARB_MARGIN = 0.002;
export const DEFAULT_ORDER_USD = 50, DEFAULT_DAY_USD = 100;
export const TICKET_MS = 5 * 60_000;
/** Attempts kept per wallet, and the most one wallet may make in a UTC day. */
const KEEP = 2_000, DAY_ATTEMPTS = 500;
const DAY = 86_400_000;
const ASSETS: readonly CexAsset[] = ['BTC', 'ETH', 'HSK'];

/** Every refusal kind has an HTTP status (below) and a sentence on screen (src/i18n.ts): the list is src/cexTrade.ts's. */
export const WHY_STATUS = (why: CexTradeWhy) => STATUS[why];

export const tradeFile = (env: Env) => join(env.MOA_DATA_DIR || './data', 'cex-trading.json');

/** The server's own switches and hard maxima. Anything but the exact word "on" is off. */
export function tradeConfig(env: Env) {
  const usd = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const on = env.MOA_CEX_TRADING === 'on';
  return { on, futures: on && env.MOA_CEX_FUTURES === 'on', hardOrderUsd: usd(env.MOA_CEX_MAX_ORDER_USD, 200), hardDayUsd: usd(env.MOA_CEX_MAX_DAY_USD, 500) };
}

/* ---------- what the vault does for the two-legged actions ---------- */

/** The wallet's vault, through the server's one executor (server/executor.ts): api.ts gives these two. */
export interface VaultSide {
  trade(owner: string, req: { asset: CexAsset; side: 'buy' | 'sell'; amount: number; note: string }): Promise<VaultLeg>;
  status(owner: string): Promise<{ configured: boolean; paused?: boolean; usdtBalance?: string; maxTradeUsdt?: string; remainingTodayUsdt?: string; holdings?: { symbol: string; amount: string }[] }>;
}
/** What an arbitrage is decided on: the pool and exchange prices and the pool's average slip at this size. */
export interface EdgeRead { pool: number; exchange: number; side: 'poolCheap' | 'poolDear'; slip: number }

/** Read live, with the spread engine (src/spread.ts): the pool with its depth, and HashKey Global's own price. */
async function liveEdge(asset: CexAsset, usd: number): Promise<EdgeRead | null> {
  const r = await readNow(asset);
  // Only HashKey Global's price counts here (the engine falls back to another exchange for display; an order does not).
  if (!r || r.point.hk === undefined) return null;
  const s = spreadOf({ asset, pool: r.point.pool, exchange: r.point.hk, venue: 'HashKey Global', state: r.state }, [usd]);
  return { pool: s.pool, exchange: s.exchange, side: s.side, slip: s.sizes[0].slip };
}

export interface TradeDeps extends OrdersDeps {
  file?: string; edge?: (asset: CexAsset, usd: number) => Promise<EdgeRead | null>; vault?: VaultSide;
  retryAfterMs?: number;
  /** The rations per wallet: actions a minute and a day, and questions (propose, the switch) a minute. */
  perMinute?: number; perDay?: number; asksPerMinute?: number;
}

/* ---------- sizes ---------- */

const ceilCents = (v: number) => Math.ceil(v * 100 - 1e-6) / 100;
export type Sized = { ok: true; price: string; qty: string; coins: number; usd: number } | { ok: false; why: 'rules' | 'amount' | 'roundsToZero' | 'tooSmall' | 'tooLarge' };

/**
 * The order as it would be sent: the limit price (the bound past `last`, on the tick; a sale never under
 * `floorPrice` either), the quantity on the symbol's step (rounded down), and what it counts for in USD.
 *  spot: `usd` (a buy never costs more than it even at the limit; a sale is that much at the last price) or `qty`.
 *  the perpetual: `qty` is whole contracts.
 */
export function sizeOrder(rules: Rules, last: number, a: { buy: boolean; usd?: number; qty?: number; floorPrice?: number }, bound = BOUND): Sized {
  let price = limitPrice(last, a.buy ? 'buy' : 'sell', bound, rules.tick);
  if (!price || !(Number(price) > 0)) return { ok: false, why: 'rules' };
  if (!a.buy && a.floorPrice !== undefined) {
    const floor = toStep(a.floorPrice, rules.tick, 'up');
    if (!floor) return { ok: false, why: 'rules' };
    if (Number(floor) > Number(price)) price = floor;
  }
  const p = Number(price);
  if (rules.mult !== undefined) {
    const n = a.qty;
    if (n === undefined || !Number.isInteger(n) || n < 1) return { ok: false, why: 'roundsToZero' };
    const coins = n * rules.mult;
    if (coins < rules.minQty - 1e-12) return { ok: false, why: 'tooSmall' };
    if (coins > rules.maxQty) return { ok: false, why: 'tooLarge' };
    return { ok: true, price, qty: String(n), coins, usd: ceilCents(coins * (a.buy ? p : last)) };
  }
  const want = a.qty !== undefined ? a.qty : a.usd !== undefined ? a.usd / (a.buy ? p : last) : NaN;
  const qty = toStep(want, rules.step, 'down');
  if (!qty) return { ok: false, why: 'amount' };
  const q = Number(qty);
  if (!(q > 0)) return { ok: false, why: 'roundsToZero' };
  if (q < rules.minQty || q * p < rules.minUsd) return { ok: false, why: 'tooSmall' };
  if (q > rules.maxQty) return { ok: false, why: 'tooLarge' };
  return { ok: true, price, qty, coins: q, usd: ceilCents(q * (a.buy ? p : last)) };
}

/** A sane proposal, or why not. */
export function cleanProposal(x: unknown): CexProposal | { why: 'asset' | 'amount' | 'noPerp' } {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const asset = ASSETS.find((a) => a === o.asset);
  if (!asset) return { why: 'asset' };
  const amount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1e9 ? v : null);
  if (o.kind === 'spot') {
    const usd = o.usd === undefined ? undefined : amount(o.usd), qty = o.qty === undefined ? undefined : amount(o.qty);
    if ((o.side !== 'buy' && o.side !== 'sell') || usd === null || qty === null || (usd === undefined) === (qty === undefined)) return { why: 'amount' };
    return { kind: 'spot', asset, side: o.side, ...(usd !== undefined ? { usd } : { qty: qty! }) };
  }
  if (o.kind === 'arb') { const usd = amount(o.usd); return usd === null ? { why: 'amount' } : { kind: 'arb', asset, usd }; }
  if (o.kind === 'carryOpen' || o.kind === 'carryClose') {
    if (!(asset in PERP)) return { why: 'noPerp' };
    if (o.kind === 'carryClose') return { kind: 'carryClose', asset };
    const usd = amount(o.usd);
    return usd === null ? { why: 'amount' } : { kind: 'carryOpen', asset, usd };
  }
  return { why: 'amount' };
}

/* ---------- the routes' context ---------- */

export interface TradeCtx {
  who: string | null;
  send: (status: number, json: unknown) => void;
  posted: () => Promise<Record<string, unknown> | null>;
  vault?: VaultSide;
}

const STATUS: Record<CexTradeWhy, number> = {
  login: 401, rate: 429, inFlight: 409,
  serverOff: 503, futuresOff: 503, walletOff: 403, noKey: 409, noStore: 503,
  ticketInvalid: 409, ticketOther: 403, ticketExpired: 409, ticketUsed: 409,
  asset: 400, amount: 400, caps: 400,
  overOrderCap: 409, overDayCap: 409, dayFull: 429,
  rules: 502, halted: 409, noPrice: 502, tooSmall: 409, roundsToZero: 409, tooLarge: 409,
  key: 409, expired: 409, secret: 409, ip: 409, clock: 409, permission: 409, busy: 502, unreachable: 502, insufficient: 409, price: 409, rejected: 409, other: 409,
  noSpread: 502, wrongSide: 409, noEdge: 409, noInventory: 409, noVault: 409, vaultFunds: 409, vaultRefused: 409,
  noPerp: 400, leverage: 409, noMargin: 409, noPosition: 409,
};
const KIND_AT = { '/api/cex/order': 'spot', '/api/cex/arb': 'arb', '/api/cex/carry/open': 'carryOpen', '/api/cex/carry/close': 'carryClose' } as const;
const PATHS = ['/api/cex/switch', '/api/cex/trading', '/api/cex/propose', '/api/cex/order', '/api/cex/arb', '/api/cex/carry/open', '/api/cex/carry/close', '/api/cex/orders'];

interface WalletSet { on: boolean; onAt?: number; maxOrderUsd: number; maxDayUsd: number }
interface Data { v: 1; wallets: Record<string, WalletSet>; orders: Record<string, CexOrder[]>; carry: Record<string, Partial<Record<CexAsset, number>>> }

export function createTrade(env: Env, deps: TradeDeps = {}) {
  const cfg = tradeConfig(env);
  const file = deps.file ?? tradeFile(env);
  const now = deps.now ?? Date.now;
  const rules = rulesBook(deps);
  const id = (wallet: string) => wallet.toLowerCase();

  /* ----- the record ----- */
  let data: Data = { v: 1, wallets: {}, orders: {}, carry: {} };
  let writable = true;
  if (existsSync(file)) {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<Data>;
      data = { v: 1, wallets: v.wallets && typeof v.wallets === 'object' ? v.wallets : {}, orders: v.orders && typeof v.orders === 'object' ? v.orders : {}, carry: v.carry && typeof v.carry === 'object' ? v.carry : {} };
    } catch {
      // A record that cannot be read is not replaced by an empty one that would forget today's spending: trading stays shut.
      console.error(`[moa] could not read ${file}: exchange trading is off until it is repaired or removed`);
      cfg.on = false; cfg.futures = false; writable = false;
    }
  }
  const save = () => {
    if (!writable) return;   // the unreadable file is left as it is, for a person to look at
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  // An order that was being sent when the server stopped: nobody read its answer. It is unknown, and stays counted.
  let stale = false;
  for (const list of Object.values(data.orders)) for (const o of list) if (o.state === 'sending') { o.state = 'unknown'; o.seen = 'noAnswer'; stale = true; }
  if (stale) save();

  const listOf = (who: string) => data.orders[id(who)] ?? [];
  const sameDay = (a: number, b: number) => Math.floor(a / DAY) === Math.floor(b / DAY);
  /** What an attempt counts for against the day: what filled, or all of it while it is not settled. A close counts nothing. */
  const counted = (o: CexOrder) => (o.via === 'carryClose' ? 0 : o.state === 'filled' ? o.filledUsd ?? o.usd ?? 0 : o.state === 'sending' || o.state === 'unknown' ? o.usd ?? 0 : 0);
  const usedToday = (who: string, at = now()) => Math.round(listOf(who).filter((o) => sameDay(o.at, at)).reduce((sum, o) => sum + counted(o), 0) * 100) / 100;
  const record = (who: string, o: CexOrder) => {
    const had = listOf(who), at = now();
    const next = had.some((x) => x.id === o.id) ? had.map((x) => (x.id === o.id ? o : x)) : [o, ...had];
    // Newest first. Old attempts fall off the end; today's never do (the day's limit is counted from them).
    data.orders[id(who)] = next.filter((x, i) => i < KEEP || sameDay(x.at, at));
    save();
  };

  /* ----- the switches ----- */
  const setOf = (who: string): WalletSet => data.wallets[id(who)] ?? { on: false, maxOrderUsd: Math.min(DEFAULT_ORDER_USD, cfg.hardOrderUsd), maxDayUsd: Math.min(DEFAULT_DAY_USD, cfg.hardDayUsd) };
  const status = (who: string): CexTradingStatus => {
    const s = setOf(who);
    return {
      trading: cfg.on ? 'on' : 'off', tradingVerified: false, tradingVerifiedWhy: TRADING_NOT_VERIFIED, futures: cfg.futures ? 'on' : 'off',
      mine: { on: s.on, ...(s.on && s.onAt ? { onAt: s.onAt } : {}), maxOrderUsd: s.maxOrderUsd, maxDayUsd: s.maxDayUsd, usedTodayUsd: usedToday(who) },
      hardMax: { orderUsd: cfg.hardOrderUsd, dayUsd: cfg.hardDayUsd }, bound: BOUND,
    };
  };
  const forget = (who: string) => { if (data.wallets[id(who)]) { delete data.wallets[id(who)]; save(); console.log(`[moa] exchange trading for ${who}: off, limits forgotten (key disconnected)`); } };
  setTradingSide(env, { status: (who) => ({ ...status(who) }), forget });

  /** May this wallet trade right now? Its key and its limits, or why not. */
  function gate(who: string, futures = false): { creds: Creds; set: WalletSet } | { why: CexTradeWhy } {
    if (!cfg.on) return { why: 'serverOff' };
    if (futures && !cfg.futures) return { why: 'futuresOff' };
    const keys = openCex(env);
    if (!keys.canStore) return { why: 'noStore' };
    const set = setOf(who);
    if (!set.on) return { why: 'walletOff' };
    const creds = keys.creds(who);
    return creds ? { creds, set } : { why: 'noKey' };
  }

  /* ----- one at a time ----- */
  const under = new Set<string>();
  async function alone<T>(who: string, busy: () => T, job: () => Promise<T>): Promise<T> {
    if (under.has(id(who))) return busy();
    under.add(id(who));
    try { return await job(); } finally { under.delete(id(who)); }
  }

  /* ----- one bounded order ----- */
  interface Ask {
    via: CexOrder['via']; market: 'spot' | 'perp'; symbol: string; side: CexOrder['side'];
    usd?: number; qty?: number; floorPrice?: number; agent?: string; group?: string;
    /** The action's own size was already held to the limits (a carry), or it only reduces a position (a close). */
    capExempt?: boolean;
  }
  type Sent = { state: 'filled' | 'unfilled' | 'unknown'; order: CexOrder } | { state: 'refused'; why: CexTradeWhy; order: CexOrder };

  const blank = (a: Ask): CexOrder => ({ id: newClientId(now()), at: now(), via: a.via, market: a.market, symbol: a.symbol, side: a.side, state: 'refused', sent: false, ...(a.agent ? { agent: a.agent } : {}), ...(a.group ? { group: a.group } : {}) });
  /** An attempt refused before anything was sent: recorded, with its reason. */
  const refusedHere = (who: string, a: Ask, why: CexTradeWhy, more: Partial<CexOrder> = {}): Extract<Sent, { state: 'refused' }> => {
    const order: CexOrder = { ...blank(a), ...more, state: 'refused', sent: false, why };
    if (listOf(who).filter((o) => sameDay(o.at, order.at)).length < DAY_ATTEMPTS) record(who, order);
    return { state: 'refused', why, order };
  };

  /** Price it, size it, hold it to the limits, write it down, send it once, write down what became of it. Call only inside `alone`. */
  async function sendOne(who: string, a: Ask, g: { creds: Creds; set: WalletSet }): Promise<Sent> {
    if (listOf(who).filter((o) => sameDay(o.at, now())).length >= DAY_ATTEMPTS) return { state: 'refused', why: 'dayFull', order: { ...blank(a), why: 'dayFull' } };
    const r = await rules(a.symbol);
    if (!r) return refusedHere(who, a, 'rules');
    if (!r.trading) return refusedHere(who, a, 'halted');
    const last = await lastPrice(a.symbol, deps);
    if (!last) return refusedHere(who, a, 'noPrice');
    const buy = a.side === 'BUY' || a.side === 'BUY_CLOSE';
    const sized = sizeOrder(r, last.price, { buy, usd: a.usd, qty: a.qty, floorPrice: a.floorPrice });
    if (!sized.ok) return refusedHere(who, a, sized.why, { last: last.text });
    const shape = { qty: sized.qty, price: sized.price, last: last.text, usd: sized.usd };
    if (!a.capExempt) {
      if (sized.usd > g.set.maxOrderUsd + 1e-9) return refusedHere(who, a, 'overOrderCap', shape);
      if (usedToday(who) + sized.usd > g.set.maxDayUsd + 1e-9) return refusedHere(who, a, 'overDayCap', shape);
    }
    // Written down before the request leaves: if the server stops here, the attempt is on record as not settled.
    let order: CexOrder = { ...blank(a), ...shape, state: 'sending', sent: true };
    record(who, order);
    let placed: Placed;
    try {
      placed = a.market === 'spot'
        ? await placeSpotIoc({ symbol: a.symbol as SpotSymbol, side: a.side as 'BUY' | 'SELL', qty: sized.qty, price: sized.price, clientId: order.id }, g.creds, deps)
        : await placePerpIoc({ symbol: a.symbol as PerpSymbol, side: a.side as 'SELL_OPEN' | 'BUY_CLOSE', contracts: Number(sized.qty), price: sized.price, clientId: order.id }, g.creds, deps);
    } catch {
      // Nothing in the sending is meant to throw; if it does, what was sent is not known.
      placed = { state: 'unknown', seen: 'noAnswer' };
    }
    if (placed.state === 'refused') {
      order = { ...order, state: 'refused', why: placed.why, ...(placed.code ? { code: placed.code } : {}) };
      record(who, order);
      return { state: 'refused', why: placed.why, order };
    }
    const seen = { ...(placed.orderId ? { orderId: placed.orderId } : {}), ...(placed.status ? { status: placed.status } : {}), ...(placed.filledQty ? { filledQty: placed.filledQty } : {}), ...(placed.avgPrice ? { avgPrice: placed.avgPrice } : {}), ...(placed.fee ? { fee: placed.fee } : {}) };
    if (placed.state === 'unknown') {
      order = { ...order, ...seen, state: 'unknown', seen: placed.seen };
      record(who, order);
      return { state: 'unknown', order };
    }
    const filled = Number(placed.filledQty);
    if (!(filled > 0)) {
      order = { ...order, ...seen, state: 'unfilled' };
      record(who, order);
      return { state: 'unfilled', order };
    }
    // What it filled for: the exchange's own total; else quantity times its average price; else (the average was not
    // read) at the limit price, which is the most a buy can have cost and the least a sale can have brought.
    const each = a.market === 'perp' ? (r.mult ?? 0) : 1;
    const filledUsd = placed.quote !== undefined && a.market === 'spot' ? Number(placed.quote) : filled * each * Number(placed.avgPrice ?? sized.price);
    order = { ...order, ...seen, state: 'filled', filledUsd: Math.round(filledUsd * 100) / 100 };
    record(who, order);
    return { state: 'filled', order };
  }

  const refusal = (r: Extract<Sent, { state: 'refused' }>): Refused => ({ ok: false, state: 'refused', why: r.why, ...(r.order.code ? { code: r.order.code } : {}), order: r.order });
  const say = (who: string, what: string) => console.log(`[moa] exchange ${what} for ${who}`);

  /* ----- 1. one spot order ----- */

  /**
   * One bounded IOC order on a spot pair: buy `usd` worth, or sell `usd` worth or `qty` coins. This is what a
   * "CEX" agent's buy or sell calls, and what the Confirm button under a proposed order runs.
   */
  async function placeSpot(who: string, o: { asset: CexAsset; side: 'buy' | 'sell'; usd?: number; qty?: number }, meta: { via?: CexOrder['via']; agent?: string } = {}): Promise<SpotResult> {
    const p = cleanProposal({ kind: 'spot', ...o });
    if ('why' in p || p.kind !== 'spot') return { ok: false, state: 'refused', why: 'why' in p ? p.why : 'amount' };
    const a: Ask = { via: meta.via ?? 'order', market: 'spot', symbol: SPOT[p.asset], side: p.side === 'buy' ? 'BUY' : 'SELL', usd: p.usd, qty: p.qty, ...(meta.agent ? { agent: meta.agent.slice(0, 40) } : {}) };
    const g = gate(who);
    if ('why' in g) return refusal(refusedHere(who, a, g.why));
    const r = await alone<Sent>(who, () => refusedHere(who, a, 'inFlight'), () => sendOne(who, a, g));
    say(who, `order ${a.symbol} ${a.side}: ${r.state}${r.state === 'refused' ? ` (${r.why})` : ''}`);
    return r.state === 'refused' ? refusal(r) : r.state === 'filled' ? { ok: true, state: 'filled', order: r.order } : { ok: false, state: r.state, order: r.order };
  }

  /* ----- 2. arbitrage, one shot ----- */

  /**
   * When HSKSwap is cheaper than the exchange: sell the coin on the exchange and buy the same amount on HSKSwap
   * from the wallet's vault. The exchange leg sells coins THE ACCOUNT ALREADY HOLDS: Moa moves nothing between the
   * vault and the exchange, so this only works for an account with that coin in it, and it leaves the account
   * with fewer coins and more USDT, and the vault the other way round.
   *
   * The exchange leg goes first. It is the one that can come back unknown or partly filled, and until it has
   * answered nobody knows how much to buy: the vault then buys exactly what was sold. If the vault's buy fails
   * (its limits, its balance, the price moved), the sale stands and the answer says so ('exchangeOnly'): the
   * account sold coins above the pool price and holds USDT for them. Nothing is ever sold or bought back to undo
   * a leg. If the exchange leg is unknown, the vault does nothing.
   *
   * Refused unless something is left after both fees, the pool's price impact at this size and the price bound:
   *   net = exchange × (1 − BOUND) × (1 − taker fee) ÷ (pool × (1 + slip) ÷ (1 − pool fee)) − 1  ≥  ARB_MARGIN
   * and the sale's limit price is never under what that needs, so a sale that fills has the margin over the pool
   * price that was read. What it does not cover: the pool moving between that read and the vault's buy (the
   * vault's own price floor still applies), and the taker fee being the assumed 0.1% (src/spread.ts).
   * The other direction (the pool dearer) is not done.
   */
  /** Does the gap pay at this size, after everything counted? The preview asks this, and the action asks it again. */
  async function arbPlan(asset: CexAsset, usd: number): Promise<{ ok: true; edge: ArbEdge; cost: number; read: EdgeRead } | { ok: false; why: 'noSpread' | 'wrongSide' | 'noEdge'; edge?: ArbEdge }> {
    const read = await (deps.edge ?? liveEdge)(asset, usd).catch(() => null);
    if (!read || !(read.pool > 0) || !(read.exchange > 0) || !Number.isFinite(read.slip) || read.slip < 0) return { ok: false, why: 'noSpread' };
    const cost = (read.pool * (1 + read.slip)) / (1 - POOL_FEE);   // USDT per coin bought on the pool, all in
    const net = (read.exchange * (1 - BOUND) * (1 - TAKER_FEE)) / cost - 1;
    const edge: ArbEdge = { pool: read.pool, exchange: read.exchange, gross: read.exchange / read.pool - 1, fees: POOL_FEE + TAKER_FEE, slip: read.slip, bound: BOUND, net, margin: ARB_MARGIN };
    if (read.side !== 'poolCheap') return { ok: false, why: 'wrongSide', edge };
    if (!(net >= ARB_MARGIN)) return { ok: false, why: 'noEdge', edge };
    return { ok: true, edge, cost, read };
  }
  /** What a sale must bring per coin for the margin to be there over the pool's all-in price. */
  const arbFloor = (cost: number) => (cost * (1 + ARB_MARGIN)) / (1 - TAKER_FEE);

  async function arbOnce(who: string, o: { asset: CexAsset; usd: number }, vault: VaultSide | undefined = deps.vault): Promise<ArbResult> {
    const p = cleanProposal({ kind: 'arb', ...o });
    if ('why' in p || p.kind !== 'arb') return { ok: false, state: 'refused', why: 'why' in p ? p.why : 'amount' };
    const group = `arb${randomBytes(4).toString('hex')}`;
    const a: Ask = { via: 'arb', market: 'spot', symbol: SPOT[p.asset], side: 'SELL', usd: p.usd, group };
    const g = gate(who);
    if ('why' in g) return refusal(refusedHere(who, a, g.why));
    const out = await alone<ArbResult>(who, () => refusal(refusedHere(who, a, 'inFlight')), async () => {
      const no = (why: CexTradeWhy, edge?: ArbEdge): ArbResult => ({ ...refusal(refusedHere(who, a, why)), ...(edge ? { edge } : {}) });
      if (!vault) return no('noVault');
      // The wallet's limits first (the sale itself is held to them again, at its real size, when it is sent).
      if (p.usd > g.set.maxOrderUsd + 1e-9) return no('overOrderCap');
      if (usedToday(who) + p.usd > g.set.maxDayUsd + 1e-9) return no('overDayCap');
      const plan = await arbPlan(p.asset, p.usd);
      if (!plan.ok) return no(plan.why, plan.edge);
      const { edge, cost, read } = plan;
      // The vault can do its leg: it exists, is not locked, holds the USDT, and its own limits allow one trade this size.
      const v = await vault.status(who).catch(() => null);
      if (!v?.configured) return no('noVault', edge);
      const below = (x: string | undefined) => x !== undefined && Number(x) < p.usd;
      if (v.paused || !(Number(v.usdtBalance) >= p.usd) || below(v.maxTradeUsdt) || below(v.remainingTodayUsdt)) return no('vaultFunds', edge);
      // The account holds the coin to sell (its total as the exchange reports it; this read is server/cexExchange.ts's).
      const account = await readAccount(g.creds.key, g.creds.secret, deps);
      if (!account.ok) return no(account.why, edge);
      if (!(Number(account.balances.find((b) => b.asset === p.asset)?.total ?? 0) >= p.usd / read.exchange)) return no('noInventory', edge);

      const sell = await sendOne(who, { ...a, floorPrice: arbFloor(cost) }, g);
      if (sell.state === 'refused') return { ...refusal(sell), edge };
      if (sell.state !== 'filled') return { ok: false, state: sell.state, edge, sell: sell.order };
      const sold = Number(sell.order.filledQty);
      const leg = await vault.trade(who, { asset: p.asset, side: 'buy', amount: ceilCents(sold * cost), note: `Moa arbitrage ${group}: sold ${sell.order.filledQty} ${p.asset} on HashKey Global, buying it on HSKSwap` }).catch((e: unknown): VaultLeg => ({ ok: false, reason: `The vault trade failed: ${String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 160)}` }));
      const order: CexOrder = { ...sell.order, vault: leg };
      record(who, order);
      return leg.ok ? { ok: true, state: 'both', edge, sell: order, vault: leg } : { ok: false, state: 'exchangeOnly', edge, sell: order, vault: leg };
    });
    say(who, `arbitrage ${p.asset} $${p.usd}: ${out.state}${out.state === 'refused' ? ` (${out.why})` : ''}`);
    return out;
  }

  /* ----- 3. funding carry ----- */

  const carryOf = (who: string, asset: CexAsset) => data.carry[id(who)]?.[asset] ?? 0;
  const carryAdd = (who: string, asset: CexAsset, contracts: number) => { data.carry[id(who)] = { ...data.carry[id(who)], [asset]: Math.max(0, carryOf(who, asset) + contracts) }; save(); };
  const vaultTry = (vault: VaultSide, who: string, req: Parameters<VaultSide['trade']>[1]) => vault.trade(who, req).catch((e: unknown): VaultLeg => ({ ok: false, reason: `The vault trade failed: ${String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 160)}` }));

  /**
   * Buy the coin on HSKSwap from the vault and short the same amount on the exchange's perpetual, at 1x, isolated:
   * the coin's price then moves the two against each other, and the short is paid (or pays) the funding rate.
   *
   * Before anything is bought: the perpetual's switch, the contract's rules and price, the size (at least one
   * contract, 0.001 coin), the wallet's limits, 1x isolated set AND read back from the exchange, enough free
   * margin in the futures account (at 1x the short needs its whole value; Moa never moves money there), and that
   * the vault can buy. Any one missing refuses with nothing done.
   *
   * The vault buys first, the short follows for what the vault really bought, in whole contracts. A short without
   * the coin is the position that can lose without limit, so it is never opened first. If the short is then
   * refused or not filled, the coin stays in the vault, unhedged, and the answer says so ('vaultOnly'); if its
   * outcome is unknown, the answer says that. Nothing is sold back.
   */
  async function carryOpen(who: string, o: { asset: CexAsset; usd: number }, vault: VaultSide | undefined = deps.vault): Promise<CarryOpenResult> {
    const p = cleanProposal({ kind: 'carryOpen', ...o });
    if ('why' in p || p.kind !== 'carryOpen') return { ok: false, state: 'refused', why: 'why' in p ? p.why : 'amount' };
    const symbol = PERP[p.asset as keyof typeof PERP];
    const group = `carry${randomBytes(4).toString('hex')}`;
    const a: Ask = { via: 'carryOpen', market: 'perp', symbol, side: 'SELL_OPEN', group, capExempt: true };
    const g = gate(who, true);
    if ('why' in g) return refusal(refusedHere(who, a, g.why));
    const out = await alone<CarryOpenResult>(who, () => refusal(refusedHere(who, a, 'inFlight')), async () => {
      const no = (why: CexTradeWhy, more: Partial<CexOrder> = {}): Refused => refusal(refusedHere(who, a, why, more));
      if (!vault) return no('noVault');
      const r = await rules(symbol);
      if (!r || r.mult === undefined) return no('rules');
      if (!r.trading) return no('halted');
      const last = await lastPrice(symbol, deps);
      if (!last) return no('noPrice');
      // The whole action is held to the limits here, at its size in USD; the short is then sent for what was bought.
      if (p.usd > g.set.maxOrderUsd + 1e-9) return no('overOrderCap', { usd: p.usd });
      if (usedToday(who) + p.usd > g.set.maxDayUsd + 1e-9) return no('overDayCap', { usd: p.usd });
      // 2% is left for the pool's fee, its price impact and a gap between the pool and the perpetual.
      if (Math.floor((p.usd * 0.98) / last.price / r.mult) < 1) return no('tooSmall', { usd: p.usd, last: last.text });
      const lev = await ensureIsolated1x(symbol, g.creds, deps);
      if (!lev.ok) return no('leverage');
      const free = await marginFree(g.creds, deps);
      if (free === null || free < p.usd * 1.01) return no('noMargin');
      const v = await vault.status(who).catch(() => null);
      if (!v?.configured) return no('noVault');
      const below = (x: string | undefined) => x !== undefined && Number(x) < p.usd;
      if (v.paused || !(Number(v.usdtBalance) >= p.usd) || below(v.maxTradeUsdt) || below(v.remainingTodayUsdt)) return no('vaultFunds');

      const bought = await vaultTry(vault, who, { asset: p.asset, side: 'buy', amount: p.usd, note: `Moa funding carry ${group}: buying ${p.asset} on HSKSwap; a 1x short on HashKey Global follows` });
      if (!bought.ok) return { ...no('vaultRefused'), vault: bought };
      const coins = Number(bought.amountOut);
      const contracts = Math.floor(coins / r.mult + 1e-9);
      if (contracts < 1) { const none = refusedHere(who, a, 'tooSmall', { vault: bought }); return { ok: false, state: 'vaultOnly', vault: bought, short: none.order }; }
      const short = await sendOne(who, { ...a, qty: contracts }, g);
      const order: CexOrder = { ...short.order, vault: bought };
      record(who, order);
      if (short.state !== 'filled') return { ok: false, state: short.state === 'unknown' ? 'unknown' : 'vaultOnly', vault: bought, short: order };
      const done = Number(order.filledQty);
      carryAdd(who, p.asset, done);
      return { ok: true, state: 'both', vault: bought, short: order, contracts: done, unhedgedQty: Math.max(0, coins - done * r.mult) };
    });
    say(who, `carry open ${p.asset} $${p.usd}: ${out.state}${out.state === 'refused' ? ` (${out.why})` : ''}`);
    return out;
  }

  /**
   * The reverse: close the short, then sell the coin from the vault. Only what Moa's own record says it opened
   * for this wallet is closed, and never more than the exchange says the short still holds. The order's side
   * (BUY_CLOSE) can only reduce a short: the exchange refuses more than there is. A close is not held back by the
   * spending limits (it adds no risk), but the switches still apply: with trading off, close it at the exchange.
   *
   * The short is closed first, for the same reason as on the way in: coin without a short is an ordinary holding;
   * a short without coin is not. If the vault's sale then fails, the coin stays in the vault ('perpOnly').
   */
  async function carryClose(who: string, o: { asset: CexAsset }, vault: VaultSide | undefined = deps.vault): Promise<CarryCloseResult> {
    const p = cleanProposal({ kind: 'carryClose', ...o });
    if ('why' in p || p.kind !== 'carryClose') return { ok: false, state: 'refused', why: 'why' in p ? p.why : 'amount' };
    const symbol = PERP[p.asset as keyof typeof PERP];
    const group = `carry${randomBytes(4).toString('hex')}`;
    const a: Ask = { via: 'carryClose', market: 'perp', symbol, side: 'BUY_CLOSE', group, capExempt: true };
    const g = gate(who, true);
    if ('why' in g) return refusal(refusedHere(who, a, g.why));
    const out = await alone<CarryCloseResult>(who, () => refusal(refusedHere(who, a, 'inFlight')), async () => {
      const no = (why: CexTradeWhy): Refused => refusal(refusedHere(who, a, why));
      if (!vault) return no('noVault');
      const mine = carryOf(who, p.asset);
      if (mine < 1) return no('noPosition');
      const r = await rules(symbol);
      if (!r || r.mult === undefined) return no('rules');
      const held = await shortOf(symbol, g.creds, deps);
      if (!held) return no('unreachable');
      const contracts = Math.min(mine, Math.floor(held.available));
      if (contracts < 1) return no('noPosition');
      const close = await sendOne(who, { ...a, qty: contracts }, g);
      if (close.state === 'refused') return refusal(close);
      if (close.state !== 'filled') return { ok: false, state: close.state, close: close.order };
      const done = Number(close.order.filledQty);
      carryAdd(who, p.asset, -done);
      // Sell the coin those contracts stood for, and never more than the vault holds.
      const v = await vault.status(who).catch(() => null);
      const inVault = Number(v?.holdings?.find((h) => h.symbol === `W${p.asset}`)?.amount ?? NaN);
      const amount = Math.min(done * r.mult, Number.isFinite(inVault) ? inVault : done * r.mult);
      const sold: VaultLeg = amount > 0 ? await vaultTry(vault, who, { asset: p.asset, side: 'sell', amount, note: `Moa funding carry ${group}: the short on HashKey Global is closed; selling ${p.asset} on HSKSwap` }) : { ok: false, reason: 'The vault holds none of this coin.' };
      const order: CexOrder = { ...close.order, vault: sold };
      record(who, order);
      return sold.ok ? { ok: true, state: 'both', close: order, contracts: done, vault: sold } : { ok: false, state: 'perpOnly', close: order, contracts: done, vault: sold };
    });
    say(who, `carry close ${p.asset}: ${out.state}${out.state === 'refused' ? ` (${out.why})` : ''}`);
    return out;
  }

  /* ----- an agent hired on the exchange (server/autoRunner.ts) ----- */

  const runner = {
    /** Why this wallet's exchange agents cannot trade right now, or nothing. */
    off(owner: string): CexTradeWhy | undefined { const g = gate(owner); return 'why' in g ? g.why : undefined; },
    /** The most one order of this wallet may be now: its own per-order limit, or what is left of today's if that is less. */
    maxOrderUsd(owner: string): number { const s = setOf(owner); return Math.max(0, Math.min(s.maxOrderUsd, s.maxDayUsd - usedToday(owner))); },
    /** An agent's buy (USD) or sell (coins), as one bounded order; the result in the shape the agent's books take. */
    async trade(owner: string, req: { asset: CexAsset; side: 'buy' | 'sell'; amount: number; agent?: string }): Promise<Outcome & { unknown?: true }> {
      let qty = req.amount;
      if (req.side === 'sell') {
        // Never ask the exchange to sell more of a coin than the account holds (a fee taken in the coin, or the
        // owner selling some, leaves less than the agent's books say).
        const g = gate(owner);
        if ('why' in g) return { ok: false, reason: `Exchange trading is not available (${g.why}).` };
        const account = await readAccount(g.creds.key, g.creds.secret, deps);
        if (!account.ok) return { ok: false, reason: `The exchange account could not be read (${account.why}).` };
        qty = Math.min(req.amount, Number(account.balances.find((b) => b.asset === req.asset)?.total ?? 0));
        if (!(qty > 0)) return { ok: false, reason: 'The exchange account holds none of this coin.' };
      }
      const r = await placeSpot(owner, req.side === 'buy' ? { asset: req.asset, side: 'buy', usd: req.amount } : { asset: req.asset, side: 'sell', qty }, { via: 'agent', agent: req.agent });
      if (r.state === 'filled') {
        const usd = String(r.order.filledUsd ?? 0), coins = r.order.filledQty ?? '0';
        return req.side === 'buy' ? { ok: true, amountIn: usd, amountOut: coins } : { ok: true, amountIn: coins, amountOut: usd };
      }
      if (r.state === 'refused') return { ok: false, reason: `Refused (${r.why}${r.code ? ` ${r.code}` : ''}).` };
      if (r.state === 'unknown') return { ok: false, reason: `Outcome unknown: the exchange did not say what became of order ${r.order.id}. Check the exchange.`, unknown: true };
      return { ok: false, reason: 'The exchange filled nothing within the price bound; the order was cancelled.' };
    },
  };

  /* ----- tickets ----- */

  const secret = sessionSecret(env);
  const mac = (text: string) => createHmac('sha256', secret).update(`cex-order|${text}`).digest('base64url');
  const spent = new Map<string, number>();
  function issue(who: string, order: CexProposal, at = now()): CexTicket {
    const expiresAt = at + TICKET_MS;
    const body = Buffer.from(JSON.stringify({ w: id(who), o: order, e: expiresAt, n: randomBytes(9).toString('base64url') })).toString('base64url');
    return { token: `${body}.${mac(body)}`, expiresAt, order };
  }
  /** Single use: the first redeem of a good ticket of this kind by its own wallet returns the order. */
  function redeem(token: unknown, who: string, kind: CexProposal['kind'], at = now()): { ok: true; order: CexProposal } | { ok: false; why: 'ticketInvalid' | 'ticketOther' | 'ticketExpired' | 'ticketUsed' } {
    const [body, sig] = typeof token === 'string' ? token.split('.') : [];
    if (!body || !sig) return { ok: false, why: 'ticketInvalid' };
    const want = Buffer.from(mac(body)), got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, why: 'ticketInvalid' };
    let t: { w?: unknown; o?: unknown; e?: unknown; n?: unknown };
    try { t = JSON.parse(Buffer.from(body, 'base64url').toString()) as typeof t; } catch { return { ok: false, why: 'ticketInvalid' }; }
    const order = cleanProposal(t.o);
    if ('why' in order || order.kind !== kind || typeof t.e !== 'number' || typeof t.n !== 'string') return { ok: false, why: 'ticketInvalid' };
    if (t.w !== id(who)) return { ok: false, why: 'ticketOther' };
    if (t.e < at) return { ok: false, why: 'ticketExpired' };
    for (const [n, e] of spent) if (e < at) spent.delete(n);
    if (spent.has(t.n)) return { ok: false, why: 'ticketUsed' };
    spent.set(t.n, t.e);
    return { ok: true, order };
  }

  /* ----- the routes ----- */

  // Like the key's routes: a few a minute per wallet. Each action costs the exchange's order ration too.
  const askLimit = rateLimiter({ perMinute: deps.asksPerMinute ?? 10, perDayKnown: 300, perDayAnon: 0, perDayAll: 20_000 });
  const actLimit = rateLimiter({ perMinute: deps.perMinute ?? 5, perDayKnown: deps.perDay ?? 60, perDayAnon: 0, perDayAll: 2_000 });

  const owns = (url: string | undefined) => PATHS.includes((url ?? '').split('?')[0]);

  async function handle(req: IncomingMessage, { who, send, posted, vault }: TradeCtx): Promise<void> {
    const path = (req.url ?? '').split('?')[0];
    const fail = (why: CexTradeWhy) => send(STATUS[why], { ok: false, state: 'refused', why });
    const answer = (r: { state: string; why?: CexTradeWhy }) => send(r.state === 'refused' && r.why ? STATUS[r.why] : 200, r);

    // The server's two switches, for anyone: every screen words itself by them. Nothing about a wallet or a key.
    if (path === '/api/cex/switch' && req.method === 'GET') return send(200, { trading: cfg.on ? 'on' : 'off', futures: cfg.futures ? 'on' : 'off', tradingVerified: false, tradingVerifiedWhy: TRADING_NOT_VERIFIED });
    if (path === '/api/cex/orders' && req.method === 'GET') {
      if (!who) return fail('login');
      const out: CexOrders = { orders: listOf(who).slice(0, 200), usedTodayUsd: usedToday(who), carry: { ...data.carry[id(who)] } };
      return send(200, out);
    }
    if (req.method !== 'POST' || !PATHS.includes(path)) return send(404, { error: 'not found' });
    const b = await posted();
    if (!b) return;
    if (!who) return fail('login');
    const key = `w:${id(who)}`;

    if (path === '/api/cex/trading') {
      const had = data.wallets[id(who)];
      if (b.on === false) {
        // Off always works: whatever the server's switch says, and however many requests came before. The limits
        // stay until the key is disconnected.
        if (had) { data.wallets[id(who)] = { on: false, maxOrderUsd: had.maxOrderUsd, maxDayUsd: had.maxDayUsd }; save(); }
        say(who, 'trading: off');
        return send(200, { ok: true, ...status(who) });
      }
      if (askLimit.take(key, true, now())) return fail('rate');
      if (b.on !== true) return fail('caps');
      // On: only where the server's owner has turned trading on (a wallet cannot arm itself ahead of that), and
      // only with a key connected.
      if (!cfg.on) return fail('serverOff');
      const keys = openCex(env);
      if (!keys.canStore) return fail('noStore');
      if (!keys.creds(who)) return fail('noKey');
      const pick = (v: unknown, kept: number, max: number) => (v === undefined ? (kept <= max ? kept : null) : typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= max ? Math.round(v * 100) / 100 : null);
      const base = setOf(who);
      const maxOrderUsd = pick(b.maxOrderUsd, base.maxOrderUsd, cfg.hardOrderUsd), maxDayUsd = pick(b.maxDayUsd, base.maxDayUsd, cfg.hardDayUsd);
      // A limit over the server's maximum is refused, not quietly lowered: the wallet is told its number was not taken.
      if (maxOrderUsd === null || maxDayUsd === null) return fail('caps');
      data.wallets[id(who)] = { on: true, onAt: had?.on && had.onAt ? had.onAt : now(), maxOrderUsd, maxDayUsd };
      save();
      say(who, `trading: on, $${maxOrderUsd} per order, $${maxDayUsd} per day`);
      return send(200, { ok: true, ...status(who) });
    }

    if (path === '/api/cex/propose') {
      if (askLimit.take(key, true, now())) return fail('rate');
      const p = cleanProposal(b);
      if ('why' in p) return fail(p.why);
      const g = gate(who, p.kind === 'carryOpen' || p.kind === 'carryClose');
      if ('why' in g) return fail(g.why);
      let preview: CexTicket['preview'];
      if (p.kind === 'spot') {
        // The order as it would be sent at the price read now: what the Confirm button shows. What cannot be sent
        // (too small, over this wallet's limits) gets no ticket. Nothing is sent to the exchange with a key here.
        const symbol = SPOT[p.asset], r = await rules(symbol);
        if (!r) return fail('rules');
        if (!r.trading) return fail('halted');
        const last = await lastPrice(symbol, deps);
        if (!last) return fail('noPrice');
        const sized = sizeOrder(r, last.price, { buy: p.side === 'buy', usd: p.usd, qty: p.qty });
        if (!sized.ok) return fail(sized.why);
        if (sized.usd > g.set.maxOrderUsd + 1e-9) return fail('overOrderCap');
        if (usedToday(who) + sized.usd > g.set.maxDayUsd + 1e-9) return fail('overDayCap');
        preview = { symbol, last: last.text, limit: sized.price, qty: sized.qty, usd: sized.usd };
      } else if (p.kind === 'arb') {
        // The same questions the action asks, in the same order, with the public reads only: the limits, whether the
        // gap pays (with the numbers, also when it does not), and the sale as it would be sent now.
        if (p.usd > g.set.maxOrderUsd + 1e-9) return fail('overOrderCap');
        if (usedToday(who) + p.usd > g.set.maxDayUsd + 1e-9) return fail('overDayCap');
        const plan = await arbPlan(p.asset, p.usd);
        if (!plan.ok) return send(STATUS[plan.why], { ok: false, state: 'refused', why: plan.why, ...(plan.edge ? { edge: plan.edge } : {}) });
        const symbol = SPOT[p.asset], r = await rules(symbol);
        if (!r) return fail('rules');
        if (!r.trading) return fail('halted');
        const last = await lastPrice(symbol, deps);
        if (!last) return fail('noPrice');
        const sized = sizeOrder(r, last.price, { buy: false, usd: p.usd, floorPrice: arbFloor(plan.cost) });
        if (!sized.ok) return fail(sized.why);
        preview = { symbol, last: last.text, limit: sized.price, qty: sized.qty, usd: sized.usd, edge: plan.edge, vaultUsd: ceilCents(sized.coins * plan.cost) };
      } else {
        // A carry: the contract's price now, and how many whole contracts it comes to (to open: about, since the short
        // follows what the vault really buys; to close: what Moa's record says it opened).
        const symbol = PERP[p.asset as keyof typeof PERP], r = await rules(symbol);
        if (!r || r.mult === undefined) return fail('rules');
        if (!r.trading) return fail('halted');
        const last = await lastPrice(symbol, deps);
        if (!last) return fail('noPrice');
        if (p.kind === 'carryOpen') {
          if (p.usd > g.set.maxOrderUsd + 1e-9) return fail('overOrderCap');
          if (usedToday(who) + p.usd > g.set.maxDayUsd + 1e-9) return fail('overDayCap');
        }
        const contracts = p.kind === 'carryOpen' ? Math.floor((p.usd * 0.98) / last.price / r.mult) : carryOf(who, p.asset);
        if (contracts < 1) return fail(p.kind === 'carryOpen' ? 'tooSmall' : 'noPosition');
        const sized = sizeOrder(r, last.price, { buy: p.kind === 'carryClose', qty: contracts });
        if (!sized.ok) return fail(sized.why);
        preview = { symbol, last: last.text, limit: sized.price, qty: sized.qty, usd: sized.usd };
      }
      return send(200, { ok: true, ticket: { ...issue(who, p), ...(preview ? { preview } : {}) } });
    }

    // The four actions: each runs only from its own kind of ticket, once.
    const kind = (KIND_AT as Record<string, CexProposal['kind'] | undefined>)[path];
    if (!kind) return send(404, { error: 'not found' });
    if (actLimit.take(key, true, now())) return fail('rate');
    const t = redeem(b.token, who, kind);
    if (!t.ok) return fail(t.why);
    const o = t.order;
    if (o.kind === 'spot') return answer(await placeSpot(who, o));
    if (o.kind === 'arb') return answer(await arbOnce(who, o, vault ?? deps.vault));
    if (o.kind === 'carryOpen') return answer(await carryOpen(who, o, vault ?? deps.vault));
    return answer(await carryClose(who, o, vault ?? deps.vault));
  }

  return { handle, owns, status, forget, placeSpot, arbOnce, carryOpen, carryClose, runner, issue, redeem, orders: (who: string) => listOf(who), usedToday, config: cfg };
}

// One per server (per environment object), like the key's routes.
const made = new WeakMap<Env, ReturnType<typeof createTrade>>();
/** The server's exchange-trading side. A test may give its own exchange (`deps.fetch`) before the first request. */
export function openCexTrade(env: Env, deps?: TradeDeps) {
  let t = made.get(env);
  if (!t || deps) { t = createTrade(env, deps); made.set(env, t); }
  return t;
}
