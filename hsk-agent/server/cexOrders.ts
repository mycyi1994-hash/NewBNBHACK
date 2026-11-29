// HashKey Global's signed REST API, the part that trades: what Moa may send to the exchange with a user's API key
// besides reading the balance (that one read stays in server/cexExchange.ts, which this file does not change).
// This file only speaks the exchange's protocol. Who may trade, how much, and the record of every attempt are in
// server/cexTrade.ts; nothing here is reachable from a request without going through it.
//
// NEVER RUN AGAINST THE REAL EXCHANGE WITH A WORKING KEY. Everything below is built from the exchange's
// documentation and tested against a stand-in (server/cexFake.ts). See "Not confirmed" at the end of this header.
//
// The rules this file keeps:
//  1. Only the (method, path) pairs on TRADE_CALLS can carry a key, and only the paths on PUBLIC_PATHS are read
//     without one. There is no path here that moves money out of or between accounts, makes or reads keys, or
//     touches other accounts; server/cexOrders.test.ts scans this source and every request to hold that.
//  2. No market orders. Every order is a LIMIT order with timeInForce=IOC (fill what can be filled at once at
//     this price or better, cancel the rest), at a price the caller bounded.
//  3. Every order carries a client order id made here before sending, and an order is sent ONCE. When the answer
//     is lost (no reply, a timeout, an HTTP 5xx, a code that leaves it open) the order is never sent again: it is
//     looked up by its client id. What cannot be established is returned as 'unknown', never as refused or filled.
//
// Taken from the exchange's documentation (read 29 Nov 2026; each page also as <url>.md):
//  - Signature, with the worked example the test reproduces (HMAC SHA256 of the query string with the secret, hex;
//    `timestamp` in ms required, `recvWindow` optional; the key in the X-HK-APIKEY header; Example 1 is a spot
//    order sent as a query string, which is how this file sends everything):
//      https://hashkeyglobal-apidoc.readme.io/reference/authentication-1
//  - Host, "parameters as query strings or form body" for POST and DELETE, HTTP 429 / 418, and that an HTTP 5xx
//    must not be read as a failure ("The execution status is uncertain"):
//      https://hashkeyglobal-apidoc.readme.io/reference/preparations
//  - Spot: create  POST   /api/v1.1/spot/order  (symbol, side BUY|SELL, type LIMIT, quantity, price,
//                          newClientOrderId, timeInForce "IOC for Limit order & Market order")
//      https://hashkeyglobal-apidoc.readme.io/reference/create-order-v1-1
//          query   GET    /api/v1/spot/order    (origClientOrderId) -> status, executedQty, avgPrice,
//                          cumulativeQuoteQty; feeCoin/feeAmount are "Deprecated, will return 0"
//      https://hashkeyglobal-apidoc.readme.io/reference/query-order
//          cancel  DELETE /api/v1/spot/order    (clientOrderId); "0211 Order not found"
//      https://hashkeyglobal-apidoc.readme.io/reference/cancel-order
//    Order status (NEW, PARTIALLY_FILLED, PARTIALLY_CANCELED, FILLED, CANCELED, PENDING_CANCEL, REJECTED,
//    PENDING_NEW) and "IOC (Currently supports limit and market orders)":
//      https://hashkeyglobal-apidoc.readme.io/reference/order-management
//  - Perpetual: create POST /api/v1/futures/order (symbol, side BUY_OPEN|SELL_OPEN|BUY_CLOSE|SELL_CLOSE,
//                          type LIMIT, priceType INPUT, price, quantity = whole contracts, timeInForce
//                          GTC|FOK|IOC|LIMIT_MAKER, clientOrderId required). The page says in words:
//                          "SELL_OPEN: Initiating a short position by selling. This results in a short position"
//                          and "BUY_CLOSE: Closing a short position by buying. This reduces the short position".
//                          Its own example (10,000 contracts of ETHUSDT-PERPETUAL at 3000, leverage 5, margin
//                          locked 6000) agrees with 1 contract = 0.001 coin.
//      https://hashkeyglobal-apidoc.readme.io/reference/create-new-futures-order
//          query  GET    /api/v1/futures/order (clientOrderId, type LIMIT)
//      https://hashkeyglobal-apidoc.readme.io/reference/get-futures-order
//          cancel DELETE /api/v1/futures/order (clientOrderId, type LIMIT, symbol)
//      https://hashkeyglobal-apidoc.readme.io/reference/cancel-futures-order
//          POST /api/v1/futures/marginType (symbol, marginType CROSS|ISOLATED)
//      https://hashkeyglobal-apidoc.readme.io/reference/change-margin-type
//          POST /api/v1/futures/leverage (symbol, leverage) and GET /api/v1/futures/leverage (symbol) ->
//          leverage, marginType
//      https://hashkeyglobal-apidoc.readme.io/reference/change-futures-leverage-trade
//      https://hashkeyglobal-apidoc.readme.io/reference/query-futures-leverage-trade
//          GET /api/v1/futures/positions (symbol, side LONG|SHORT) -> position, available (contracts), leverage,
//          marginType
//      https://hashkeyglobal-apidoc.readme.io/reference/get-futures-positions
//          GET /api/v1/futures/balance -> asset, availableBalance
//      https://hashkeyglobal-apidoc.readme.io/reference/get-futures-account-balance-user_data
//  - Each symbol's steps and minimum: GET /api/v1/exchangeInfo -> symbols[] / contracts[] with filters
//    PRICE_FILTER.tickSize, LOT_SIZE.minQty/maxQty/stepSize, MIN_NOTIONAL.minNotional, TRADE_AMOUNT.minAmount,
//    and contracts[].contractMultiplier:
//      https://hashkeyglobal-apidoc.readme.io/reference/exchangeinfo
//  - The public last price: GET /quote/v1/ticker/price?symbol= -> [{ s, p }]:
//      https://hashkeyglobal-apidoc.readme.io/reference/get-symbol-price-ticker
//  - The error codes sorted below (HTTP 400 with {"code","msg"}), among them the ones that say the outcome is
//    open: -1006 "Execution status unknown", -1007 "Send status unknown; execution status unknown", -1146 "Order
//    creation timeout":
//      https://hashkeyglobal-apidoc.readme.io/reference/error-codes
// Seen on the live exchange, without a key (public data, 29 Nov 2026): the symbols BTCUSDT, ETHUSDT, HSKUSDT,
// BTCUSDT-PERPETUAL and ETHUSDT-PERPETUAL exist and are TRADING; HSKUSDT-PERPETUAL does not (-1151); both
// perpetuals have contractMultiplier 0.001 and a lot step of 0.001; the ticker answers [{"s","p"}].
// Seen with a made-up key (two requests in all, 29 Nov 2026; an order with an invalid key can do nothing):
// POST /api/v1/spot/order and POST /api/v1/futures/order both answer HTTP 400 {"code":"0102","msg":"Invalid APIKey"}.
//
// NOT CONFIRMED (there is no working key here, and none was asked for):
//  - any successful answer of any signed call: the shapes parsed below are the documentation's examples;
//  - whether the answer to "create" for an IOC order already carries its final status (this file never relies on
//    it: it always asks again by client id);
//  - the answer to a look-up of an order that does not exist (the spot page's own example for it is empty; the
//    error list has 0211): anything that is not the order itself counts as "not seen";
//  - which characters a client order id may have (examples are digits, and letters with underscores; this file
//    uses letters and digits only);
//  - the page that explains the position mode (support.global.hashkey.com, "Futures Position Mode") could not be
//    opened (HTTP 403). What is used comes from the API reference alone: the order's side names the position it
//    opens or closes, and positions are reported per side (LONG, SHORT);
//  - whether a user's account can trade the perpetual at all (exchangeInfo marks both contracts retailAllowed
//    false, a flag the documentation calls "Will be released soon"), and whether its USDT must first be moved to
//    a futures account by the user (Moa never moves it);
//  - the fee: the order answers no longer report it, so none is recorded unless an answer carries one.
import { randomBytes } from 'node:crypto';
import { EXCHANGE_HOST, refusal as keyRefusal, sign, type ExchangeWhy } from './cexExchange.ts';

/* ---------- what may be sent ---------- */

/** Every (method, path) a user's key may be sent to from this file. */
export const TRADE_CALLS = [
  // spot: create, query, cancel
  ['POST', '/api/v1.1/spot/order'],
  ['GET', '/api/v1/spot/order'],
  ['DELETE', '/api/v1/spot/order'],
  // the perpetual: create, query, cancel
  ['POST', '/api/v1/futures/order'],
  ['GET', '/api/v1/futures/order'],
  ['DELETE', '/api/v1/futures/order'],
  // what a 1x isolated short needs: set and read back the margin type and the leverage, see the position to close,
  // and see that there is margin before the first leg is sent
  ['POST', '/api/v1/futures/marginType'],
  ['POST', '/api/v1/futures/leverage'],
  ['GET', '/api/v1/futures/leverage'],
  ['GET', '/api/v1/futures/positions'],
  ['GET', '/api/v1/futures/balance'],
] as const;
export type TradeCall = (typeof TRADE_CALLS)[number];
/** Public market data, read with no key: the symbols' rules and the last price. GET only. */
export const PUBLIC_PATHS = ['/api/v1/exchangeInfo', '/quote/v1/ticker/price'] as const;

/** The only symbols Moa trades on the exchange. HSK has no perpetual there. */
export const SPOT = { BTC: 'BTCUSDT', ETH: 'ETHUSDT', HSK: 'HSKUSDT' } as const;
export const PERP = { BTC: 'BTCUSDT-PERPETUAL', ETH: 'ETHUSDT-PERPETUAL' } as const;
export type SpotSymbol = (typeof SPOT)[keyof typeof SPOT];
export type PerpSymbol = (typeof PERP)[keyof typeof PERP];
const SYMBOLS: readonly string[] = [...Object.values(SPOT), ...Object.values(PERP)];

export const TIMEOUT_MS = 8_000;
export const RECV_WINDOW = 5_000;
/** How often an order is looked up by its client id before its outcome is called unknown, and how long between. */
export const LOOKUPS = 4;
export const LOOKUP_GAP_MS = 600;

export interface Creds { key: string; secret: string }
export interface OrdersDeps {
  fetch?: typeof fetch; now?: () => number; timeoutMs?: number;
  lookups?: number; lookupGapMs?: number; sleep?: (ms: number) => Promise<void>;
  /** How long the symbols' rules are reused (they change rarely). */
  rulesTtlMs?: number;
}

/** What came back: the HTTP status and the JSON it carried (`data`), or null when nothing came back. */
type Answer = { status: number; data: unknown } | null;
/** A value that goes into the signed string as it is: no character that would need escaping. */
const PLAIN = /^[A-Za-z0-9._-]{1,64}$/;

/** The parameter string as it is signed and sent: the given pairs in order, then recvWindow and timestamp. */
export function signedQuery(params: readonly (readonly [string, string])[], now: number, recvWindow: number | null = RECV_WINDOW): string {
  for (const [k, v] of params) if (!PLAIN.test(k) || !PLAIN.test(v)) throw new Error('not a plain exchange parameter');
  return [...params.map(([k, v]) => `${k}=${v}`), ...(recvWindow === null ? [] : [`recvWindow=${recvWindow}`]), `timestamp=${now}`].join('&');
}
/** The whole address of a signed call, as the documentation's Example 1 builds it. */
export const signedUrl = (path: string, query: string, secret: string) => `${EXCHANGE_HOST}${path}?${query}&signature=${sign(secret, query)}`;

/**
 * The one signed request. A pair that is not on the list throws before anything is sent; a redirect is refused,
 * so the key header can never follow one elsewhere. Returns null when the exchange did not answer.
 */
async function signed(call: TradeCall, params: readonly (readonly [string, string])[], creds: Creds, deps: OrdersDeps): Promise<Answer> {
  const [method, path] = call;
  if (!TRADE_CALLS.some(([m, p]) => m === method && p === path)) throw new Error('not an allowed exchange call');
  const query = signedQuery(params, (deps.now ?? Date.now)());
  try {
    const r = await (deps.fetch ?? fetch)(signedUrl(path, query, creds.secret), {
      method, headers: { 'X-HK-APIKEY': creds.key, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  } catch {
    // No answer, a timeout, a redirect: the error's text (which can carry the address asked) goes nowhere.
    return null;
  }
}
/** For the test only: the request function itself, to show that a call outside the list is never sent. */
export const signedForTest = signed as (call: readonly [string, string], params: readonly (readonly [string, string])[], creds: Creds, deps: OrdersDeps) => Promise<Answer>;

/** Public market data: a GET with no key to a listed path. */
async function open(path: (typeof PUBLIC_PATHS)[number], query: string, deps: OrdersDeps): Promise<Answer> {
  if (!(PUBLIC_PATHS as readonly string[]).includes(path)) throw new Error('not an allowed public path');
  try {
    const r = await (deps.fetch ?? fetch)(`${EXCHANGE_HOST}${path}${query ? `?${query}` : ''}`, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS) });
    return { status: r.status, data: await r.json().catch(() => null) };
  } catch { return null; }
}

/* ---------- steps, minimums, the last price ---------- */

const DECIMAL = /^\d{1,30}(\.\d{1,30})?$/;
const num = (v: unknown): number | null => (typeof v === 'string' && DECIMAL.test(v) ? Number(v) : null);

/** How many decimals a step has ("0.001" → 3, "1" → 0, "0.10" → 1). Null when it is not a plain positive number. */
export function decimalsOf(step: string): number | null {
  if (!DECIMAL.test(step) || !(Number(step) > 0)) return null;
  return (step.split('.')[1] ?? '').replace(/0+$/, '').length;
}
/**
 * `value` as a whole multiple of `step`, rounded down or up, written with the step's decimals ("0.00083").
 * Done in whole numbers (six decimals finer than the step), so no rounding noise decides which side it falls.
 * Null when it cannot be done.
 */
export function toStep(value: number, step: string, dir: 'down' | 'up'): string | null {
  const d = decimalsOf(step);
  if (d === null || d > 12 || !Number.isFinite(value) || value < 0 || value > 1e12) return null;
  const k = d + 6;
  const whole = (x: number) => BigInt(x.toFixed(k).replace('.', ''));
  const v = whole(value), s = whole(Number(step));
  if (s <= 0n) return null;
  let n = v / s;
  if (dir === 'up' && v % s !== 0n) n += 1n;
  const out = ((n * s) / 10n ** 6n).toString().padStart(d + 1, '0');
  return d ? `${out.slice(0, -d)}.${out.slice(-d)}` : out;
}

/** One symbol's trading rules, as the exchange publishes them. `mult`: coins per contract (the perpetual only). */
export interface Rules { symbol: string; trading: boolean; tick: string; step: string; minQty: number; maxQty: number; minUsd: number; mult?: number }

/** The rules of the symbols Moa trades, from one exchangeInfo answer. A symbol whose rules are not all there is left out. */
export function rulesOf(answer: unknown): Record<string, Rules> {
  const out: Record<string, Rules> = {};
  const a = (answer && typeof answer === 'object' ? answer : {}) as { symbols?: unknown; contracts?: unknown };
  const rows = [...(Array.isArray(a.symbols) ? a.symbols : []), ...(Array.isArray(a.contracts) ? a.contracts : [])] as { symbol?: unknown; status?: unknown; filters?: unknown; contractMultiplier?: unknown }[];
  for (const row of rows) {
    const symbol = typeof row?.symbol === 'string' ? row.symbol : '';
    if (!SYMBOLS.includes(symbol) || !Array.isArray(row.filters)) continue;
    const f = (type: string) => (row.filters as { filterType?: unknown }[]).find((x) => x?.filterType === type) as Record<string, unknown> | undefined;
    const tick = f('PRICE_FILTER')?.tickSize, lot = f('LOT_SIZE');
    const step = lot?.stepSize, minQty = num(lot?.minQty), maxQty = num(lot?.maxQty);
    if (typeof tick !== 'string' || typeof step !== 'string' || decimalsOf(tick) === null || decimalsOf(step) === null || minQty === null || maxQty === null) continue;
    const perp = symbol.endsWith('-PERPETUAL');
    if (perp) {
      // The order is in whole contracts. One contract must be exactly one lot step of the coin, as it is today;
      // if the exchange ever publishes something else, the units here are not what this file assumes: no rules.
      const mult = num(row.contractMultiplier);
      if (mult === null || !(mult > 0) || Number(step) !== mult) continue;
      out[symbol] = { symbol, trading: row.status === 'TRADING', tick, step, minQty, maxQty, minUsd: 0, mult };
    } else {
      const minNotional = num(f('MIN_NOTIONAL')?.minNotional), minAmount = num(f('TRADE_AMOUNT')?.minAmount);
      if (minNotional === null) continue;
      out[symbol] = { symbol, trading: row.status === 'TRADING', tick, step, minQty, maxQty, minUsd: Math.max(minNotional, minAmount ?? 0) };
    }
  }
  return out;
}

const RULES_TTL_MS = 10 * 60_000;
/** The rules, read from the exchange and reused for ten minutes. One book per server (per `deps` holder). */
export function rulesBook(deps: OrdersDeps) {
  let kept: { at: number; rules: Record<string, Rules> } | undefined;
  return async (symbol: string): Promise<Rules | null> => {
    const now = (deps.now ?? Date.now)();
    if (!kept || now - kept.at >= (deps.rulesTtlMs ?? RULES_TTL_MS)) {
      const r = await open('/api/v1/exchangeInfo', '', deps);
      if (!r || r.status !== 200) return null;
      kept = { at: now, rules: rulesOf(r.data) };
    }
    return kept.rules[symbol] ?? null;
  };
}

/** The public last price of a symbol, as a number and as written. Null when it was not read. */
export async function lastPrice(symbol: string, deps: OrdersDeps): Promise<{ price: number; text: string } | null> {
  if (!SYMBOLS.includes(symbol)) return null;
  const r = await open('/quote/v1/ticker/price', `symbol=${symbol}`, deps);
  const row = r && r.status === 200 && Array.isArray(r.data) ? (r.data as { s?: unknown; p?: unknown }[]).find((x) => x?.s === symbol) : undefined;
  const price = num(row?.p);
  return price !== null && price > 0 ? { price, text: row!.p as string } : null;
}

/** The limit price for a side: at most `bound` past the last price, on the symbol's tick, never looser than the bound. */
export const limitPrice = (last: number, side: 'buy' | 'sell', bound: number, tick: string) =>
  (side === 'buy' ? toStep(last * (1 + bound), tick, 'down') : toStep(last * (1 - bound), tick, 'up'));

/* ---------- reading the exchange's answers ---------- */

/** Why the exchange placed nothing, as a kind. */
export type OrderWhy = ExchangeWhy | 'insufficient' | 'tooSmall' | 'tooLarge' | 'price' | 'halted' | 'rejected';

/**
 * The codes that say, for certain, that nothing was placed. A code that is not here (the ones that say the outcome
 * is open, such as -1006, -1007 and -1146, a duplicate, an internal error, or one this file has never heard of)
 * is not read as a refusal: the order is looked up instead.
 */
const codes = (why: OrderWhy, list: string[]) => Object.fromEntries(list.map((c) => [c, why])) as Record<string, OrderWhy>;
const SAID_NO: Record<string, OrderWhy> = {
  ...codes('insufficient', ['0401', '-2030', '-2038', '-1127', '-2053', '-2034']),
  ...codes('tooSmall', ['-1136', '-1140', '-1200', '-1202']),
  ...codes('tooLarge', ['-1135', '-1201', '-1203', '-1206', '-2042', '-2043', '-3143']),
  ...codes('price', ['0207', '0209', '0210', '-1119', '-1124', '-1132', '-1133', '-2044', '-2045', '-2046']),
  ...codes('halted', ['0201', '-1151', '-2001', '-1101']),
  ...codes('permission', ['0104', '-1020', '-1155', '-2020', '-2021', '-2023']),
  ...codes('busy', ['-1015', '-3145', '-1193', '-2002', '-2017']),
  ...codes('rejected', ['0206', '0402', '-1004', '-1014', '-1115', '-1117', '-1123', '-1126', '-1129', '-1130', '-1137', '-1148', '-1153', '-1154', '-1156', '-1194', '-2010', '-2033', '-2051']),
};
/** The kinds server/cexExchange.ts already tells apart, which are also final for an order. */
const KEY_KINDS: readonly ExchangeWhy[] = ['key', 'expired', 'secret', 'ip', 'clock', 'permission', 'busy'];

/** Final statuses: the order will not change any more. Anything else is still open, or not a status this file knows. */
const FINAL = ['FILLED', 'CANCELED', 'PARTIALLY_CANCELED', 'REJECTED'];

/** What an answer says about one order. */
export interface OrderView { orderId: string; status: string; filledQty: string; avgPrice?: string; quote?: string; fee?: { asset: string; amount: string }; leverage?: string; side?: string }

/** The order in an answer, only when it is the order with this client id; everything is kept as the exchange wrote it. */
export function orderOf(said: unknown, clientId: string): OrderView | null {
  const o = (said && typeof said === 'object' ? said : {}) as Record<string, unknown>;
  if (o.clientOrderId !== clientId) return null;
  const orderId = typeof o.orderId === 'string' || typeof o.orderId === 'number' ? String(o.orderId) : '';
  if (!/^\d{1,30}$/.test(orderId) || typeof o.status !== 'string' || !/^[A-Z_]{1,32}$/.test(o.status) || num(o.executedQty) === null) return null;
  const avg = num(o.avgPrice), quote = num(o.cumulativeQuoteQty), fee = num(o.feeAmount);
  return {
    orderId, status: o.status, filledQty: o.executedQty as string,
    ...(avg !== null && avg > 0 ? { avgPrice: o.avgPrice as string } : {}),
    ...(quote !== null && quote > 0 ? { quote: o.cumulativeQuoteQty as string } : {}),
    ...(fee !== null && fee > 0 && typeof o.feeCoin === 'string' && /^[A-Z0-9]{1,12}$/.test(o.feeCoin) ? { fee: { asset: o.feeCoin, amount: o.feeAmount as string } } : {}),
    ...(num(o.leverage) !== null ? { leverage: o.leverage as string } : {}),
    ...(typeof o.side === 'string' && /^[A-Z_]{1,16}$/.test(o.side) ? { side: o.side } : {}),
  };
}

/** What became of one order. */
export type Placed =
  /** The exchange has the order and it is final: `filledQty` may be all of it, part of it, or zero. */
  | ({ state: 'done' } & OrderView)
  /** The exchange said no before placing anything. */
  | { state: 'refused'; why: OrderWhy; code?: string }
  /** It was sent and what happened could not be established: still open after the look-ups, never found, or no answer. */
  | ({ state: 'unknown'; seen: 'open' | 'notFound' | 'noAnswer' } & Partial<OrderView>);

/** A client order id: made here, before sending. Letters and digits only. */
export const newClientId = (now = Date.now()) => `moa${now}${randomBytes(8).toString('hex')}`;

interface Wire { create: TradeCall; query: TradeCall; cancel: TradeCall; createParams: [string, string][]; queryParams: [string, string][]; cancelParams: [string, string][] }

/**
 * Send one order, once, and establish what became of it.
 *  - The answer to "create" is read three ways: the order itself; a refusal that is certain (nothing was placed);
 *    or anything else (no answer, a timeout, HTTP 5xx, an unknown or open-ended code), which decides nothing.
 *  - Unless it was certainly refused, the order is then looked up by its client id (a read, safe to repeat) until
 *    it is final. An IOC order that still shows open after two looks is asked to be cancelled, once.
 *  - "create" is never sent a second time, whatever happens.
 */
async function place(w: Wire, clientId: string, creds: Creds, deps: OrdersDeps): Promise<Placed> {
  const made = await signed(w.create, w.createParams, creds, deps);
  let view = made && made.status >= 200 && made.status < 300 ? orderOf(made.data, clientId) : null;
  if (!view && made && (made.status < 200 || made.status >= 300)) {
    // HTTP 429 and 418 come from the gate in front of the exchange: the request was turned away, and the exchange
    // asks that nothing more be sent.
    if (made.status === 429 || made.status === 418) return { state: 'refused', why: 'busy' };
    const said = keyRefusal(made.status, made.data);
    if (made.status < 500 && said.code) {
      if (KEY_KINDS.includes(said.why)) return { state: 'refused', why: said.why, code: said.code };
      const why = said.code === '0001' ? 'rejected' : SAID_NO[said.code];
      if (why) return { state: 'refused', why, code: said.code };
    }
  }
  // The perpetual's own answer carries the average price; the spot one does not, so a spot order is always looked up.
  const settled = (v: OrderView | null) => !!v && FINAL.includes(v.status) && (Number(v.filledQty) === 0 || v.avgPrice !== undefined);
  let last: 'notFound' | 'noAnswer' = 'noAnswer', asked = false;
  const lookups = deps.lookups ?? LOOKUPS, sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  for (let i = 0; i < lookups && !settled(view); i++) {
    if (i > 0 || !view) await sleep(deps.lookupGapMs ?? LOOKUP_GAP_MS);
    const r = await signed(w.query, w.queryParams, creds, deps);
    const seen = r && r.status >= 200 && r.status < 300 ? orderOf(r.data, clientId) : null;
    if (seen) view = seen;
    else if (r) last = keyRefusal(r.status, r.data).code === '0211' ? 'notFound' : 'noAnswer';
    // Still open after a second look: an order that should have filled or been cancelled at once. Ask to cancel it.
    if (view && !FINAL.includes(view.status) && i >= 1 && !asked) { asked = true; await signed(w.cancel, w.cancelParams, creds, deps); }
  }
  if (view && FINAL.includes(view.status)) return { state: 'done', ...view };
  return view ? { state: 'unknown', seen: 'open', ...view } : { state: 'unknown', seen: last };
}

/** One spot order: LIMIT, IOC, with the given quantity and price (already on the symbol's steps). */
export function placeSpotIoc(o: { symbol: SpotSymbol; side: 'BUY' | 'SELL'; qty: string; price: string; clientId: string }, creds: Creds, deps: OrdersDeps = {}): Promise<Placed> {
  if (!(Object.values(SPOT) as string[]).includes(o.symbol) || (o.side !== 'BUY' && o.side !== 'SELL')) throw new Error('not a spot order Moa sends');
  return place({
    create: ['POST', '/api/v1.1/spot/order'], query: ['GET', '/api/v1/spot/order'], cancel: ['DELETE', '/api/v1/spot/order'],
    createParams: [['symbol', o.symbol], ['side', o.side], ['type', 'LIMIT'], ['timeInForce', 'IOC'], ['quantity', o.qty], ['price', o.price], ['newClientOrderId', o.clientId]],
    queryParams: [['origClientOrderId', o.clientId]],
    cancelParams: [['clientOrderId', o.clientId]],
  }, o.clientId, creds, deps);
}

/**
 * One order on the perpetual: LIMIT at the given price (priceType INPUT), IOC, in whole contracts. Only the two
 * sides a 1x short needs exist here: SELL_OPEN (open or add to a short) and BUY_CLOSE (reduce a short; the
 * exchange refuses more than the short holds). There is no way to open a long from this file.
 */
export function placePerpIoc(o: { symbol: PerpSymbol; side: 'SELL_OPEN' | 'BUY_CLOSE'; contracts: number; price: string; clientId: string }, creds: Creds, deps: OrdersDeps = {}): Promise<Placed> {
  if (!(Object.values(PERP) as string[]).includes(o.symbol) || (o.side !== 'SELL_OPEN' && o.side !== 'BUY_CLOSE') || !Number.isInteger(o.contracts) || o.contracts < 1) throw new Error('not a perpetual order Moa sends');
  return place({
    create: ['POST', '/api/v1/futures/order'], query: ['GET', '/api/v1/futures/order'], cancel: ['DELETE', '/api/v1/futures/order'],
    createParams: [['symbol', o.symbol], ['side', o.side], ['type', 'LIMIT'], ['priceType', 'INPUT'], ['timeInForce', 'IOC'], ['quantity', String(o.contracts)], ['price', o.price], ['clientOrderId', o.clientId]],
    queryParams: [['clientOrderId', o.clientId], ['type', 'LIMIT']],
    cancelParams: [['clientOrderId', o.clientId], ['type', 'LIMIT'], ['symbol', o.symbol]],
  }, o.clientId, creds, deps);
}

/* ---------- the perpetual: leverage, margin, position ---------- */

const ok = (r: Answer) => !!r && r.status >= 200 && r.status < 300;
const rowsOf = (said: unknown): Record<string, unknown>[] => (Array.isArray(said) ? said : said && typeof said === 'object' ? [said] : []) as Record<string, unknown>[];

/** The leverage and margin type the exchange reports for a contract. Null when it did not say. */
export async function leverageOf(symbol: PerpSymbol, creds: Creds, deps: OrdersDeps = {}): Promise<{ leverage: number; marginType: string } | null> {
  const r = await signed(['GET', '/api/v1/futures/leverage'], [['symbol', symbol]], creds, deps);
  if (!ok(r)) return null;
  // The page's table names the field `symbol`, its example `symbolId`: either is taken, nothing else.
  const row = rowsOf(r!.data).find((x) => (x.symbolId ?? x.symbol) === symbol);
  const leverage = num(row?.leverage);
  return row && leverage !== null && typeof row.marginType === 'string' ? { leverage, marginType: row.marginType } : null;
}

/**
 * Make the contract 1x and isolated, and prove it: whatever the two setting calls answer, the exchange is asked
 * again afterwards, and only "leverage 1, ISOLATED" from its own mouth counts. Nothing is set when it already is.
 */
export async function ensureIsolated1x(symbol: PerpSymbol, creds: Creds, deps: OrdersDeps = {}): Promise<{ ok: true } | { ok: false; seen: { leverage: number; marginType: string } | null }> {
  const good = (s: { leverage: number; marginType: string } | null) => !!s && s.leverage === 1 && s.marginType === 'ISOLATED';
  const before = await leverageOf(symbol, creds, deps);
  if (good(before)) return { ok: true };
  if (!before) return { ok: false, seen: null };
  if (before.marginType !== 'ISOLATED') await signed(['POST', '/api/v1/futures/marginType'], [['symbol', symbol], ['marginType', 'ISOLATED']], creds, deps);
  if (before.leverage !== 1) await signed(['POST', '/api/v1/futures/leverage'], [['symbol', symbol], ['leverage', '1']], creds, deps);
  const after = await leverageOf(symbol, creds, deps);
  return good(after) ? { ok: true } : { ok: false, seen: after };
}

/** The short position on a contract: how many contracts, and how many can be closed. Null when it was not read. */
export async function shortOf(symbol: PerpSymbol, creds: Creds, deps: OrdersDeps = {}): Promise<{ contracts: number; available: number; leverage?: number; marginType?: string } | null> {
  const r = await signed(['GET', '/api/v1/futures/positions'], [['symbol', symbol], ['side', 'SHORT']], creds, deps);
  if (!ok(r) || !Array.isArray(r!.data)) return null;
  const row = (r!.data as Record<string, unknown>[]).find((x) => x?.symbol === symbol && x?.side === 'SHORT');
  if (!row) return { contracts: 0, available: 0 };
  const contracts = num(row.position), available = num(row.available), leverage = num(row.leverage);
  if (contracts === null || available === null) return null;
  return { contracts, available, ...(leverage !== null ? { leverage } : {}), ...(typeof row.marginType === 'string' ? { marginType: row.marginType } : {}) };
}

/** USDT free to use as margin in the futures account. Null when it was not read. */
export async function marginFree(creds: Creds, deps: OrdersDeps = {}): Promise<number | null> {
  const r = await signed(['GET', '/api/v1/futures/balance'], [], creds, deps);
  if (!ok(r) || !Array.isArray(r!.data)) return null;
  const row = (r!.data as Record<string, unknown>[]).find((x) => x?.asset === 'USDT');
  return row ? num(row.availableBalance) : 0;
}
