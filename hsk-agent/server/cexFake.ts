// A stand-in for HashKey Global, for tests and for the fork script: a `fetch` that answers the way the exchange's
// documentation says it does. It is NOT the exchange, and passing against it proves only that Moa does what the
// documentation describes. Nothing here is used by the running server.
//
// What it does, each from the page cited in server/cexOrders.ts:
//  - checks the X-HK-APIKEY header (else HTTP 400 {"code":"0102","msg":"Invalid APIKey"}, as the live exchange
//    answers), the signature over the query string (else 0001 "Incorrect signature") and the timestamp against its
//    own clock and recvWindow (else -1021), exactly as the Authentication page's rule reads;
//  - spot orders: LIMIT with GTC or IOC, checked against the symbol's steps and minimums (the real exchangeInfo
//    values of 29 Nov 2026), filled from a one-level order book, answered in the documented shapes: the create
//    answer has no average price, the query answer has avgPrice and cumulativeQuoteQty, fee fields are zero;
//  - the perpetual: whole contracts, the four sides, margin at the contract's leverage, positions per side,
//    BUY_CLOSE refused above the short held (-1127), leverage and margin type set and read back;
//  - faults a test asks for: an answer that never arrives (with the order placed, or not), an HTTP 5xx, any error
//    code, a create answer that only acknowledges (status NEW), an order that stays open until it is cancelled.
// Every request is kept in `sent`; one to a path the stand-in does not know is also kept in `strays`.
import { createHmac } from 'node:crypto';

export const FAKE_INFO = {
  timezone: 'UTC', serverTime: '1795967862631', brokerFilters: [], options: [],
  symbols: [
    { symbol: 'BTCUSDT', symbolName: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', filters: [{ minPrice: '0.01', maxPrice: '100000.00000000', tickSize: '0.01', filterType: 'PRICE_FILTER' }, { minQty: '0.00001', maxQty: '8', stepSize: '0.00001', marketOrderMinQty: '0.00001', marketOrderMaxQty: '4', filterType: 'LOT_SIZE' }, { minNotional: '1', filterType: 'MIN_NOTIONAL' }, { minAmount: '1', maxAmount: '400000', minBuyPrice: '0', marketOrderMinAmount: '1', marketOrderMaxAmount: '200000', filterType: 'TRADE_AMOUNT' }] },
    { symbol: 'ETHUSDT', symbolName: 'ETHUSDT', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT', filters: [{ minPrice: '0.01', maxPrice: '100000.00000000', tickSize: '0.01', filterType: 'PRICE_FILTER' }, { minQty: '0.0001', maxQty: '140', stepSize: '0.0001', marketOrderMinQty: '0.0001', marketOrderMaxQty: '70', filterType: 'LOT_SIZE' }, { minNotional: '1', filterType: 'MIN_NOTIONAL' }, { minAmount: '1', maxAmount: '400000', minBuyPrice: '0', marketOrderMinAmount: '1', marketOrderMaxAmount: '200000', filterType: 'TRADE_AMOUNT' }] },
    { symbol: 'HSKUSDT', symbolName: 'HSKUSDT', status: 'TRADING', baseAsset: 'HSK', quoteAsset: 'USDT', filters: [{ minPrice: '0.0001', maxPrice: '100000.00000000', tickSize: '0.0001', filterType: 'PRICE_FILTER' }, { minQty: '5', maxQty: '1000000', stepSize: '0.01', marketOrderMinQty: '5', marketOrderMaxQty: '10000', filterType: 'LOT_SIZE' }, { minNotional: '5', filterType: 'MIN_NOTIONAL' }, { minAmount: '5', maxAmount: '400000', minBuyPrice: '0', marketOrderMinAmount: '5', marketOrderMaxAmount: '200000', filterType: 'TRADE_AMOUNT' }] },
    { symbol: 'SOLUSDT', symbolName: 'SOLUSDT', status: 'TRADING', baseAsset: 'SOL', quoteAsset: 'USDT', filters: [{ minPrice: '0.01', maxPrice: '100000.00000000', tickSize: '0.01', filterType: 'PRICE_FILTER' }, { minQty: '0.01', maxQty: '300', stepSize: '0.001', marketOrderMinQty: '0.01', marketOrderMaxQty: '50', filterType: 'LOT_SIZE' }, { minNotional: '1', filterType: 'MIN_NOTIONAL' }, { minAmount: '1', maxAmount: '50000', minBuyPrice: '0', marketOrderMinAmount: '1', marketOrderMaxAmount: '25000', filterType: 'TRADE_AMOUNT' }] },
  ],
  contracts: [
    { symbol: 'BTCUSDT-PERPETUAL', symbolName: 'BTCUSDT-PERPETUAL', status: 'TRADING', baseAsset: 'BTCUSDT-PERPETUAL', quoteAsset: 'USDT', contractMultiplier: '0.001', underlying: 'BTC', marginToken: 'USDT', filters: [{ minPrice: '0.1', maxPrice: '100000.00000000', tickSize: '0.1', filterType: 'PRICE_FILTER' }, { minQty: '0.001', maxQty: '3', stepSize: '0.001', marketOrderMinQty: '0.001', marketOrderMaxQty: '0.5', filterType: 'LOT_SIZE' }, { minNotional: '0', filterType: 'MIN_NOTIONAL' }] },
    { symbol: 'ETHUSDT-PERPETUAL', symbolName: 'ETHUSDT-PERPETUAL', status: 'TRADING', baseAsset: 'ETHUSDT-PERPETUAL', quoteAsset: 'USDT', contractMultiplier: '0.001', underlying: 'ETH', marginToken: 'USDT', filters: [{ minPrice: '0.01', maxPrice: '100000.00000000', tickSize: '0.01', filterType: 'PRICE_FILTER' }, { minQty: '0.001', maxQty: '40', stepSize: '0.001', marketOrderMinQty: '0.001', marketOrderMaxQty: '2.5', filterType: 'LOT_SIZE' }, { minNotional: '0', filterType: 'MIN_NOTIONAL' }] },
  ],
};

export interface Sent { method: string; path: string; url: string; query: URLSearchParams; headers: Record<string, string>; body: unknown; redirect: unknown }
/** One level each side: a buy at or above `ask` fills up to `askQty` at `ask`; a sale at or below `bid` up to `bidQty` at `bid`. */
export interface Book { last: string; bid: number; bidQty: number; ask: number; askQty: number }
type Where = 'create' | 'query' | 'cancel';
/**
 * A fault for the next matching request (create = POST …/order, query = GET …/order, cancel = DELETE …/order):
 *  drop : no answer, and the exchange never saw it          lost : the exchange did it, the answer never arrived
 *  http : this HTTP status with no useful body (`done`: after doing it)
 *  code : HTTP 400 {"code","msg"} (`done`: after doing it)
 */
export interface Fault { on: Where; kind: 'drop' | 'lost' | 'http' | 'code'; status?: number; code?: string; msg?: string; done?: boolean }

interface Ord { market: 'spot' | 'perp'; orderId: string; clientOrderId: string; symbol: string; side: string; price: string; origQty: string; executed: number; quote: number; status: string; timeInForce: string; time: number; leverage?: number }

const round = (v: number, d = 10) => Number(v.toFixed(d));
const text = (v: number) => String(round(v));
const multipleOf = (v: string, step: string) => { const d = (step.split('.')[1] ?? '').length; return /^\d+(\.\d+)?$/.test(v) && (v.split('.')[1] ?? '').replace(/0+$/, '').length <= d && Math.abs(Number(v) / Number(step) - Math.round(Number(v) / Number(step))) < 1e-7; };

export function fakeExchange(opts: { key: string; secret: string; now?: () => number }) {
  const now = opts.now ?? Date.now;
  const x = {
    sent: [] as Sent[], strays: [] as Sent[], faults: [] as Fault[],
    info: structuredClone(FAKE_INFO) as typeof FAKE_INFO,
    books: {
      BTCUSDT: { last: '60000.00', bid: 59990, bidQty: 5, ask: 60010, askQty: 5 },
      ETHUSDT: { last: '3000.00', bid: 2999.5, bidQty: 50, ask: 3000.5, askQty: 50 },
      HSKUSDT: { last: '0.0800', bid: 0.0799, bidQty: 100_000, ask: 0.0801, askQty: 100_000 },
      'BTCUSDT-PERPETUAL': { last: '60000.0', bid: 59995, bidQty: 5000, ask: 60005, askQty: 5000 },
      'ETHUSDT-PERPETUAL': { last: '3000.00', bid: 2999.8, bidQty: 50_000, ask: 3000.2, askQty: 50_000 },
    } as Record<string, Book>,
    /** The spot account. */
    spot: { USDT: 1_000, BTC: 0.5, ETH: 2, HSK: 5_000 } as Record<string, number>,
    /** The futures account: free USDT, each contract's leverage and margin type (5x cross, as the documentation's example), contracts held per side. */
    futures: { usdt: 500, set: {} as Record<string, { leverage: number; marginType: string }>, short: {} as Record<string, number>, long: {} as Record<string, number>, margin: {} as Record<string, number> },
    orders: new Map<string, Ord>(),
    /** The create answer only acknowledges (status NEW, nothing executed); the final state shows on a look-up. */
    ackNew: false,
    /** Orders stay open (NEW) until they are cancelled; `cancelWorks` false: and stay open then too. */
    stuck: false, cancelWorks: true,
    /** A look-up of an order that is not there answers HTTP 400 with an empty body (the spot page's own example) instead of 0211. */
    lookupEmpty: false,
    /** The setting calls answer -2004 and change nothing. */
    leverageLocked: false,
    /** A fee taken from what a spot order receives (a fraction), not reported in any answer. */
    feeRate: 0,
    /** How many of each kind arrived. */
    count: (method: string, path: string) => x.sent.filter((s) => s.method === method && s.path === path).length,
    creates: () => x.sent.filter((s) => s.method === 'POST' && s.path.endsWith('/order')),
  };
  let nextId = 1_700_000_000_000_000_000n;

  const json = (status: number, body: unknown) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json;charset=UTF-8' } });
  const err = (code: string, msg: string) => json(400, { code, msg });
  const rulesOf = (symbol: string) => {
    const row = [...x.info.symbols, ...x.info.contracts].find((s) => s.symbol === symbol);
    if (!row) return null;
    const f = (type: string) => (row.filters as unknown as Record<string, string>[]).find((v) => v.filterType === type) ?? {};
    return { status: row.status, tick: f('PRICE_FILTER').tickSize, step: f('LOT_SIZE').stepSize, minQty: Number(f('LOT_SIZE').minQty), maxQty: Number(f('LOT_SIZE').maxQty), minAmount: Number(f('TRADE_AMOUNT').minAmount ?? f('MIN_NOTIONAL').minNotional ?? 0), mult: 'contractMultiplier' in row ? Number(row.contractMultiplier) : undefined };
  };
  const levOf = (symbol: string) => x.futures.set[symbol] ?? (x.futures.set[symbol] = { leverage: 5, marginType: 'CROSS' });

  /** Fill against the one level; returns what filled and at what price. */
  const match = (symbol: string, buy: boolean, qty: number, limit: number) => {
    const b = x.books[symbol];
    if (x.stuck) return { filled: 0, price: 0 };
    if (buy) { if (limit < b.ask) return { filled: 0, price: 0 }; const filled = Math.min(qty, b.askQty); b.askQty = round(b.askQty - filled); return { filled, price: b.ask }; }
    if (limit > b.bid) return { filled: 0, price: 0 };
    const filled = Math.min(qty, b.bidQty); b.bidQty = round(b.bidQty - filled);
    return { filled, price: b.bid };
  };
  const statusOf = (tif: string, filled: number, qty: number) => (filled >= qty - 1e-12 ? 'FILLED' : tif === 'IOC' && !x.stuck ? (filled > 0 ? 'PARTIALLY_CANCELED' : 'CANCELED') : filled > 0 ? 'PARTIALLY_FILLED' : 'NEW');

  const spotView = (o: Ord, full: boolean, ack = false) => ({
    accountId: '1464567707961719552', ...(full ? { exchangeId: '301' } : {}), symbol: o.symbol, symbolName: o.symbol, clientOrderId: o.clientOrderId, orderId: o.orderId,
    ...(full ? {} : { transactTime: String(o.time) }), price: o.price, origQty: o.origQty, executedQty: ack ? '0' : text(o.executed),
    ...(full ? { cummulativeQuoteQty: text(o.quote), cumulativeQuoteQty: text(o.quote), avgPrice: o.executed > 0 ? text(o.quote / o.executed) : '0' } : {}),
    status: ack ? 'NEW' : o.status, timeInForce: o.timeInForce, type: 'LIMIT', side: o.side,
    ...(full ? { stopPrice: '0.0', icebergQty: '0.0', time: String(o.time), updateTime: String(o.time), isWorking: true, reqAmount: '0', feeCoin: '', feeAmount: '0', sumFeeAmount: '0' } : { reqAmount: '0', concentration: '' }),
  });
  const perpView = (o: Ord, ack = false) => ({
    time: String(o.time), updateTime: String(o.time), orderId: o.orderId, clientOrderId: o.clientOrderId, symbol: o.symbol, price: o.price, leverage: String(o.leverage), origQty: o.origQty,
    executedQty: ack ? '0' : text(o.executed), avgPrice: ack || !(o.executed > 0) ? '0' : text(o.quote / o.executed), marginLocked: '0', type: 'LIMIT', side: o.side, timeInForce: o.timeInForce, status: ack ? 'NEW' : o.status, priceType: 'INPUT', contractMultiplier: '0.00100000',
  });

  function createSpot(q: URLSearchParams): Response {
    const symbol = q.get('symbol') ?? '', side = q.get('side') ?? '', qty = q.get('quantity') ?? '', price = q.get('price') ?? '', tif = q.get('timeInForce') ?? 'GTC', cid = q.get('newClientOrderId') ?? '';
    const r = rulesOf(symbol);
    if (!r || r.mult !== undefined || !x.books[symbol]) return err('0201', 'Instrument not found');
    if (r.status !== 'TRADING') return err('-1151', 'The trading pair is not open yet');
    if (side !== 'BUY' && side !== 'SELL') return err('-1117', 'Invalid order side');
    if (q.get('type') !== 'LIMIT') return err('0206', 'Unsupported order type');
    if (!['GTC', 'IOC', 'FOK'].includes(tif)) return err('-1115', 'Invalid timeInForce');
    if (!qty) return err('0001', "Required field 'quantity' missing or invalid");
    if (!price) return err('0001', "Required field 'price' missing or invalid");
    if (!cid) return err('-1123', 'Invalid client order id');
    if (!multipleOf(price, r.tick)) return err('0209', 'Invalid price precision');
    if (!multipleOf(qty, r.step)) return err('-1137', 'Order quantity precision too large');
    if (Number(qty) < r.minQty) return err('-1136', 'Order quantity lower than the minimum');
    if (Number(qty) > r.maxQty) return err('-1135', 'Order quantity greater than the maximum');
    if (Number(qty) * Number(price) < r.minAmount) return err('-1140', 'Order amount lower than the minimum');
    if (x.orders.has(cid)) return err('-1141', 'Duplicate order');
    const base = symbol.replace('USDT', ''), buy = side === 'BUY';
    if (buy ? x.spot.USDT < Number(qty) * Number(price) : (x.spot[base] ?? 0) < Number(qty)) return err('0401', 'Insufficient asset');
    const m = match(symbol, buy, Number(qty), Number(price));
    if (buy) { x.spot.USDT = round(x.spot.USDT - m.filled * m.price); x.spot[base] = round((x.spot[base] ?? 0) + m.filled * (1 - x.feeRate)); }
    else { x.spot[base] = round(x.spot[base] - m.filled); x.spot.USDT = round(x.spot.USDT + m.filled * m.price * (1 - x.feeRate)); }
    const o: Ord = { market: 'spot', orderId: String(nextId++), clientOrderId: cid, symbol, side, price, origQty: qty, executed: m.filled, quote: round(m.filled * m.price), status: statusOf(tif, m.filled, Number(qty)), timeInForce: tif, time: now() };
    x.orders.set(cid, o);
    return json(200, spotView(o, false, x.ackNew));
  }

  function createPerp(q: URLSearchParams): Response {
    const symbol = q.get('symbol') ?? '', side = q.get('side') ?? '', qty = q.get('quantity') ?? '', price = q.get('price') ?? '', tif = q.get('timeInForce') ?? 'GTC', cid = q.get('clientOrderId') ?? '';
    const r = rulesOf(symbol);
    if (!r || r.mult === undefined) return err('0201', 'Instrument not found');
    if (!['BUY_OPEN', 'SELL_OPEN', 'BUY_CLOSE', 'SELL_CLOSE'].includes(side)) return err('-1117', 'Invalid order side');
    if (q.get('type') !== 'LIMIT') return err('0206', 'Unsupported order type');
    if ((q.get('priceType') ?? 'INPUT') !== 'INPUT') return err('-1194', 'Market order creation forbidden');
    if (!['GTC', 'IOC', 'FOK', 'LIMIT_MAKER'].includes(tif)) return err('-1115', 'Invalid timeInForce');
    if (!cid) return err('-1130', 'Required field clientOrderId not provided. Please suplement');
    if (!/^[1-9]\d*$/.test(qty)) return err('-1126', 'Invalid quantity');
    if (!price || !multipleOf(price, r.tick)) return err('0209', 'Invalid price precision');
    if (x.orders.has(cid)) return err('-1141', 'Duplicate order');
    const n = Number(qty), lev = levOf(symbol), buy = side.startsWith('BUY'), opens = side.endsWith('OPEN');
    const book = opens ? (buy ? x.futures.long : x.futures.short) : (buy ? x.futures.short : x.futures.long);
    if (!opens && n > (book[symbol] ?? 0)) return err('-1127', 'Insufficient quantity for closing positions.');
    const need = (n * r.mult * Number(price)) / lev.leverage;
    if (opens && need > x.futures.usdt) return err('-2030', 'Insufficient margin');
    const m = match(symbol, buy, n, Number(price));
    const value = m.filled * r.mult * m.price;
    if (opens) { book[symbol] = (book[symbol] ?? 0) + m.filled; x.futures.usdt = round(x.futures.usdt - value / lev.leverage); x.futures.margin[symbol] = round((x.futures.margin[symbol] ?? 0) + value / lev.leverage); }
    else if (m.filled > 0) { const share = m.filled / book[symbol], back = (x.futures.margin[symbol] ?? 0) * share; book[symbol] -= m.filled; x.futures.margin[symbol] = round((x.futures.margin[symbol] ?? 0) - back); x.futures.usdt = round(x.futures.usdt + back); }
    const o: Ord = { market: 'perp', orderId: String(nextId++), clientOrderId: cid, symbol, side, price, origQty: qty, executed: m.filled, quote: round(m.filled * m.price), status: statusOf(tif, m.filled, n), timeInForce: tif, time: now(), leverage: lev.leverage };
    x.orders.set(cid, o);
    return json(200, perpView(o, x.ackNew));
  }

  const notFound = () => (x.lookupEmpty ? json(400, null) : err('0211', 'Order not found'));
  function act(method: string, path: string, q: URLSearchParams): Response {
    if (method === 'GET' && path === '/api/v1/account') return json(200, { balances: Object.entries(x.spot).map(([asset, total]) => ({ asset, assetId: asset, assetName: asset, total: text(total), free: text(total), locked: '0' })), userId: '4014986192463421361' });
    if (method === 'POST' && path === '/api/v1.1/spot/order') return createSpot(q);
    if (method === 'POST' && path === '/api/v1/futures/order') return createPerp(q);
    if ((method === 'GET' || method === 'DELETE') && (path === '/api/v1/spot/order' || path === '/api/v1/futures/order')) {
      const perp = path.includes('futures');
      if (perp && q.get('type') !== 'LIMIT') return err('-1130', 'Required field type not provided. Please suplement');
      const cid = q.get(perp ? 'clientOrderId' : method === 'GET' ? 'origClientOrderId' : 'clientOrderId') ?? '';
      const o = x.orders.get(cid);
      if (!o || (o.market === 'perp') !== perp) return notFound();
      if (method === 'DELETE') {
        if (o.status === 'FILLED') return err('-1139', 'Order has been filled');
        if (o.status === 'CANCELED' || o.status === 'PARTIALLY_CANCELED') return err('-1142', 'Order has been cancelled');
        if (!x.cancelWorks) return err('-2011', 'Order cancellation rejected');
        o.status = o.executed > 0 ? 'PARTIALLY_CANCELED' : 'CANCELED';
      }
      return json(200, perp ? perpView(o) : spotView(o, method === 'GET'));
    }
    const symbol = q.get('symbol') ?? '';
    if (path === '/api/v1/futures/marginType' && method === 'POST') {
      if (!rulesOf(symbol)?.mult || !['CROSS', 'ISOLATED'].includes(q.get('marginType') ?? '')) return err('-1130', 'Illegal parameter');
      if (x.leverageLocked) return err('-2040', 'There is a request being processed. Please try again later');
      levOf(symbol).marginType = q.get('marginType')!;
      return json(200, { code: '0000', symbol, marginType: levOf(symbol).marginType });
    }
    if (path === '/api/v1/futures/leverage' && method === 'POST') {
      if (!rulesOf(symbol)?.mult || !/^[1-9]\d?$/.test(q.get('leverage') ?? '')) return err('-1130', 'Illegal parameter');
      if (x.leverageLocked) return err('-2004', 'Adjust leverage fail');
      levOf(symbol).leverage = Number(q.get('leverage'));
      return json(200, { code: '0000', symbolId: symbol, leverage: String(levOf(symbol).leverage) });
    }
    if (path === '/api/v1/futures/leverage' && method === 'GET') {
      if (!rulesOf(symbol)?.mult) return err('-1130', 'Illegal parameter symbol');
      return json(200, [{ symbolId: symbol, leverage: String(levOf(symbol).leverage), marginType: levOf(symbol).marginType }]);
    }
    if (path === '/api/v1/futures/positions' && method === 'GET') {
      const rows = (['LONG', 'SHORT'] as const).filter((s) => !q.get('side') || q.get('side') === s).flatMap((s) => Object.entries(s === 'LONG' ? x.futures.long : x.futures.short)
        .filter(([sym, n]) => n > 0 && (!symbol || sym === symbol))
        .map(([sym, n]) => ({ symbol: sym, side: s, avgPrice: x.books[sym].last, position: String(n), available: String(n), leverage: String(levOf(sym).leverage), lastPrice: x.books[sym].last, positionValue: text(n * 0.001 * Number(x.books[sym].last)), liquidationPrice: '0', margin: text(x.futures.margin[sym] ?? 0), marginRate: '', unrealizedPnL: '0', profitRate: '0', realizedPnL: '0', marginType: levOf(sym).marginType, minMargin: '0' })));
      return json(200, rows);
    }
    if (path === '/api/v1/futures/balance' && method === 'GET') return json(200, [{ balance: text(x.futures.usdt), availableBalance: text(x.futures.usdt), positionMargin: '0', orderMargin: '0', asset: 'USDT', crossUnRealizedPnl: '0' }]);
    return json(404, { code: '-1000', msg: 'An unknown error occurred while processing the request' });
  }
  const KNOWN = ['GET /api/v1/account', 'POST /api/v1.1/spot/order', 'GET /api/v1/spot/order', 'DELETE /api/v1/spot/order', 'POST /api/v1/futures/order', 'GET /api/v1/futures/order', 'DELETE /api/v1/futures/order', 'POST /api/v1/futures/marginType', 'POST /api/v1/futures/leverage', 'GET /api/v1/futures/leverage', 'GET /api/v1/futures/positions', 'GET /api/v1/futures/balance'];

  const fetchFake = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input)), method = init?.method ?? 'GET', path = u.pathname;
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const s: Sent = { method, path, url: String(input), query: u.searchParams, headers, body: init?.body, redirect: init?.redirect };
    x.sent.push(s);
    // public market data: no key, no signature
    if (method === 'GET' && path === '/api/v1/exchangeInfo') return json(200, x.info);
    if (method === 'GET' && path === '/quote/v1/ticker/price') {
      const b = x.books[u.searchParams.get('symbol') ?? ''];
      return b ? json(200, [{ s: u.searchParams.get('symbol'), p: b.last }]) : json(400, { code: -100011, msg: 'Not supported symbols' });
    }
    if (!KNOWN.includes(`${method} ${path}`)) { x.strays.push(s); return json(404, { code: '-1000', msg: 'An unknown error occurred while processing the request' }); }
    // every other call is signed
    if (headers['X-HK-APIKEY'] !== opts.key) return err('0102', 'Invalid APIKey');
    const raw = u.search.slice(1), cut = raw.lastIndexOf('&signature=');
    if (cut < 0 || raw.slice(cut + 11) !== createHmac('sha256', opts.secret).update(raw.slice(0, cut)).digest('hex')) return err('0001', 'Incorrect signature');
    const ts = Number(u.searchParams.get('timestamp')), window = Number(u.searchParams.get('recvWindow') ?? 5000);
    if (!(ts < now() + 1000 && now() - ts <= window)) return err('-1021', 'Timestamp for this request is outside of the recvWindow');
    const where: Where | null = path.endsWith('/order') ? (method === 'POST' ? 'create' : method === 'GET' ? 'query' : 'cancel') : null;
    const at = x.faults.findIndex((f) => f.on === where);
    const fault = at >= 0 ? x.faults.splice(at, 1)[0] : undefined;
    if (!fault) return act(method, path, u.searchParams);
    if (fault.kind === 'drop') throw new TypeError('fetch failed');
    // `lost`, and the faults marked `done`, happen after the exchange did what was asked
    if (fault.kind === 'lost' || fault.done) act(method, path, u.searchParams);
    if (fault.kind === 'lost') throw new TypeError('fetch failed');
    return fault.kind === 'http' ? json(fault.status ?? 500, undefined) : err(fault.code ?? '-1000', fault.msg ?? 'fault');
  }) as typeof fetch;

  return Object.assign(x, { fetch: fetchFake });
}
export type FakeExchange = ReturnType<typeof fakeExchange>;

/* ---------- checks the tests share ---------- */

/** Every call that may carry a key, written out here on its own (the tests compare the module's list with it). */
export const ALLOWED = ['POST /api/v1.1/spot/order', 'GET /api/v1/spot/order', 'DELETE /api/v1/spot/order', 'POST /api/v1/futures/order', 'GET /api/v1/futures/order', 'DELETE /api/v1/futures/order',
  'POST /api/v1/futures/marginType', 'POST /api/v1/futures/leverage', 'GET /api/v1/futures/leverage', 'GET /api/v1/futures/positions', 'GET /api/v1/futures/balance'];
const PUBLIC = ['/api/v1/exchangeInfo', '/quote/v1/ticker/price'];
/**
 * What is wrong with a request, if anything: the host, the call, a body, a redirect that would be followed, an order
 * that is not a priced IOC limit order. (The balance read of server/cexExchange.ts is the one other signed call.)
 */
export function badRequest(s: Pick<Sent, 'method' | 'path' | 'url' | 'body' | 'redirect' | 'query' | 'headers'>): string | null {
  const call = `${s.method} ${s.path}`, signed = s.headers['X-HK-APIKEY'] !== undefined;
  if (new URL(s.url).origin !== 'https://api-glb.hashkey.com') return 'another host';
  if (s.body !== undefined) return 'a body';
  if (s.redirect !== 'error') return 'a redirect would be followed';
  if (signed ? !ALLOWED.includes(call) && call !== 'GET /api/v1/account' : !(s.method === 'GET' && PUBLIC.includes(s.path))) return `not an allowed call: ${call}`;
  if (s.method === 'POST' && s.path.endsWith('/order') && (s.query.get('type') !== 'LIMIT' || s.query.get('timeInForce') !== 'IOC' || (s.query.get('priceType') ?? 'INPUT') !== 'INPUT' || !s.query.get('price'))) return 'not a priced IOC limit order';
  return null;
}
