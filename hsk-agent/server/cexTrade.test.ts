// Trading on the exchange with a user's key (server/cexTrade.ts), with the stand-in exchange (server/cexFake.ts)
// and a stand-in vault: the switches, the limits, the lock, the tickets, the record, every refusal, the price bound
// and the rounding as they arrive at the exchange, and the three things built on it (one order, the arbitrage, the
// carry) with what each does when a leg fails. Nothing here talks to the real exchange or a chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { openCex } from './cexKeys.ts';
import { ARB_MARGIN, BOUND, cleanProposal, openCexTrade, sizeOrder, tradeConfig, tradeFile, WHY_STATUS, type EdgeRead, type TradeDeps, type VaultSide } from './cexTrade.ts';
import { CEX_WHYS } from '../src/cexTrade.ts';
import { rulesOf } from './cexOrders.ts';
import { badRequest, FAKE_INFO, fakeExchange, type Sent } from './cexFake.ts';
import { createApi } from './api.ts';
import { openStore } from './autoStore.ts';
import { issue } from './session.ts';
import { issueTicket } from './guard.ts';
import { tick, newRunnerState, type Deps } from './autoRunner.ts';
import { book, type HiredAgent, type Signal } from '../src/runner.ts';
import type { CexAsset, CexOrder, CexTradeWhy } from '../src/cexTrade.ts';

const ANN = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const BOB = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
// Made up for this test: not keys of any account.
const KEY = 'MoaTestKeyAAAA1111bbbb2222CCCC3333dddd4444EEEE5555ffff6666GGGG7777';
const SECRET = 'MoaTestSecretZZZZ9999yyyy8888XXXX7777wwww6666VVVV5555uuuu4444TTTT';
const NOON = Date.UTC(2026, 10, 29, 12, 0, 0);
const tmp = () => mkdtempSync(join(tmpdir(), 'moa-cextrade-'));
type Answer = { status: number; json: Record<string, unknown> };

/** A stand-in vault: buys and sells at its own price with the pool's 0.3% fee, and remembers what it was asked and when. */
function fakeVault(creates: () => number) {
  const v = {
    calls: [] as { owner: string; asset: string; side: string; amount: number; note: string; exchangeOrdersBefore: number }[],
    usdt: 500, coins: { BTC: 0, ETH: 0, HSK: 0 } as Record<string, number>, price: { BTC: 59_000, ETH: 2_950, HSK: 0.078 } as Record<string, number>,
    fail: null as string | null, configured: true, paused: false, maxTrade: '100' as string | undefined,
    side: undefined as unknown as VaultSide,
  };
  v.side = {
    async trade(owner, req) {
      v.calls.push({ owner, ...req, exchangeOrdersBefore: creates() });
      if (v.fail) return { ok: false, reason: v.fail };
      const coins = req.side === 'buy' ? (req.amount / v.price[req.asset]) * 0.997 : req.amount, usd = req.side === 'buy' ? req.amount : req.amount * v.price[req.asset] * 0.997;
      v.usdt += req.side === 'buy' ? -usd : usd; v.coins[req.asset] += req.side === 'buy' ? coins : -coins;
      return { ok: true, txHash: '0xabc', explorerUrl: 'https://x/tx/0xabc', amountIn: String(req.side === 'buy' ? usd : coins), amountOut: String(req.side === 'buy' ? coins : usd), tokenIn: req.side === 'buy' ? 'USDT' : `W${req.asset}`, tokenOut: req.side === 'buy' ? `W${req.asset}` : 'USDT' };
    },
    async status() {
      return v.configured ? { configured: true, paused: v.paused, usdtBalance: String(v.usdt), maxTradeUsdt: v.maxTrade, remainingTodayUsdt: '100', holdings: Object.entries(v.coins).filter(([, n]) => n > 0).map(([a, n]) => ({ symbol: `W${a}`, amount: String(n) })) } : { configured: false };
    },
  };
  return v;
}

/** A server's trading side with the stand-in exchange. ANN has a key connected; whoever else is asked for is connected too. */
async function world(envOver: Record<string, string | undefined> = {}, opts: { connect?: string[]; deps?: Partial<TradeDeps>; dir?: string } = {}) {
  const env: Record<string, string | undefined> = { MOA_SESSION_SECRET: 'test-secret', MOA_DATA_DIR: opts.dir ?? tmp(), MOA_CEX_TRADING: 'on', MOA_CEX_FUTURES: 'on', ...envOver };
  const clock = { now: NOON };
  const x = fakeExchange({ key: KEY, secret: SECRET, now: () => clock.now });
  const keys = openCex(env, { fetch: x.fetch, now: () => clock.now, retryAfterMs: 0 });
  const vault = fakeVault(() => x.creates().length);
  const edge: { read: EdgeRead | null } = { read: { pool: 2_900, exchange: 3_000, side: 'poolCheap', slip: 0.001 } };
  const trade = openCexTrade(env, { fetch: x.fetch, now: () => clock.now, sleep: async () => undefined, lookupGapMs: 0, retryAfterMs: 0, vault: vault.side, edge: async () => edge.read, perMinute: 1_000, perDay: 10_000, asksPerMinute: 1_000, ...opts.deps });
  const through = async (h: { handle: (req: never, ctx: never) => Promise<void> }, method: string, path: string, who: string | null, body?: Record<string, unknown>): Promise<Answer> => {
    let out: Answer | undefined;
    await h.handle({ url: path, method } as never, { who, send: (status: number, json: Record<string, unknown>) => { out = { status, json }; }, posted: async () => body ?? {} } as never);
    return out!;
  };
  const post = (who: string | null, path: string, body: Record<string, unknown> = {}) => through(trade, 'POST', `/api/cex/${path}`, who, body);
  const get = (who: string | null, path: string) => through(trade, 'GET', `/api/cex/${path}`, who);
  const keyCall = (who: string, path: string, body: Record<string, unknown> = {}) => through(keys, path === 'status' ? 'GET' : 'POST', `/api/cex/${path}`, who, body);
  for (const who of opts.connect ?? [ANN]) assert.equal((await keyCall(who, 'connect', { key: KEY, secret: SECRET })).status, 200);
  x.sent.length = 0;
  const on = (who = ANN, caps: Record<string, unknown> = {}) => post(who, 'trading', { on: true, ...caps });
  /** Every signed request to the exchange so far (the public reads of rules and prices are not orders). */
  const signed = () => x.sent.filter((s) => s.headers['X-HK-APIKEY'] !== undefined);
  const file = () => JSON.parse(readFileSync(tradeFile(env), 'utf8')) as { wallets: Record<string, unknown>; orders: Record<string, CexOrder[]>; carry: Record<string, unknown> };
  return { env, clock, x, keys, vault, edge, trade, post, get, keyCall, on, signed, file };
}
type World = Awaited<ReturnType<typeof world>>;
const why = (r: { state: string; why?: CexTradeWhy }) => (r.state === 'refused' ? r.why : r.state);
const createOf = (s: Sent) => Object.fromEntries(s.query.entries());

/* ---------- the switches ---------- */

test('off is the default: without MOA_CEX_TRADING=on nothing can be turned on and nothing is sent', async () => {
  for (const value of [undefined, '', 'off', '1', 'true', 'ON', 'yes', ' on']) {
    assert.equal(tradeConfig({ MOA_CEX_TRADING: value }).on, false, `MOA_CEX_TRADING=${value}`);
  }
  assert.deepEqual(tradeConfig({ MOA_CEX_TRADING: 'on' }), { on: true, futures: false, hardOrderUsd: 200, hardDayUsd: 500 });
  assert.equal(tradeConfig({ MOA_CEX_FUTURES: 'on' }).futures, false, 'the perpetual’s switch alone does nothing');
  assert.deepEqual(tradeConfig({ MOA_CEX_TRADING: 'on', MOA_CEX_FUTURES: 'on', MOA_CEX_MAX_ORDER_USD: '75', MOA_CEX_MAX_DAY_USD: 'abc' }), { on: true, futures: true, hardOrderUsd: 75, hardDayUsd: 500 });

  const w = await world({ MOA_CEX_TRADING: undefined });
  assert.deepEqual(w.trade.status(ANN), { trading: 'off', tradingVerified: false, tradingVerifiedWhy: 'never run against the real exchange', futures: 'off', mine: { on: false, maxOrderUsd: 50, maxDayUsd: 100, usedTodayUsd: 0 }, hardMax: { orderUsd: 200, dayUsd: 500 }, bound: 0.005 });
  const turned = await w.on();
  assert.deepEqual([turned.status, turned.json], [503, { ok: false, state: 'refused', why: 'serverOff' }], 'a wallet cannot arm itself before the owner turns the server on');
  assert.equal(why(await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 })), 'serverOff');
  assert.equal(why(await w.trade.arbOnce(ANN, { asset: 'ETH', usd: 20 })), 'serverOff');
  assert.equal(why(await w.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 })), 'serverOff');
  assert.equal(why(await w.trade.carryClose(ANN, { asset: 'ETH' })), 'serverOff');
  assert.equal((await w.post(ANN, 'propose', { kind: 'spot', asset: 'BTC', side: 'buy', usd: 20 })).json.why, 'serverOff');
  assert.equal(w.trade.runner.off(ANN), 'serverOff');
  assert.equal(w.x.sent.length, 0, 'not one request to the exchange, not even for a price');
  assert.equal(w.vault.calls.length, 0);
});

test('the status says trading is not verified, in the key card’s own answer', async () => {
  const w = await world();
  const s = await w.keyCall(ANN, 'status');
  assert.deepEqual(s.json, {
    connected: true, canStore: true, key: 'MoaT…7777', connectedAt: NOON, checkedAt: NOON, balances: [{ asset: 'USDT', total: '1000' }, { asset: 'BTC', total: '0.5' }, { asset: 'ETH', total: '2' }, { asset: 'HSK', total: '5000' }],
    trading: 'on', tradingVerified: false, tradingVerifiedWhy: 'never run against the real exchange', futures: 'on', mine: { on: false, maxOrderUsd: 50, maxDayUsd: 100, usedTodayUsd: 0 }, hardMax: { orderUsd: 200, dayUsd: 500 }, bound: 0.005,
  });
  // a server with no trading side at all still says the same two things, and that it is off
  const bare = { MOA_SESSION_SECRET: 'test-secret', MOA_DATA_DIR: tmp() };
  let out: unknown;
  await openCex(bare, { fetch: w.x.fetch }).handle({ url: '/api/cex/status', method: 'GET' } as never, { who: ANN, send: (_s, json) => { out = json; }, posted: async () => ({}) });
  assert.deepEqual(out, { connected: false, canStore: true, trading: 'off', tradingVerified: false, tradingVerifiedWhy: 'never run against the real exchange' });
});

test('a wallet’s trading is off until that wallet turns it on, which records when; its limits are its own, up to the server’s maxima', async () => {
  const w = await world({}, { connect: [ANN, BOB] });
  assert.equal(why(await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 })), 'walletOff');
  assert.equal(w.signed().length, 0);
  w.clock.now += 5_000;
  const turned = await w.on();
  assert.equal(turned.status, 200);
  assert.deepEqual(turned.json.mine, { on: true, onAt: NOON + 5_000, maxOrderUsd: 50, maxDayUsd: 100, usedTodayUsd: 0 });
  // the other wallet is still off: one wallet's switch is not another's
  assert.equal(why(await w.trade.placeSpot(BOB, { asset: 'BTC', side: 'buy', usd: 20 })), 'walletOff');
  // lower, and raise up to the hard maxima
  w.clock.now += 5_000;
  assert.deepEqual((await w.on(ANN, { maxOrderUsd: 20, maxDayUsd: 40 })).json.mine, { on: true, onAt: NOON + 5_000, maxOrderUsd: 20, maxDayUsd: 40, usedTodayUsd: 0 }, 'the time it was turned on stays');
  assert.deepEqual((await w.on(ANN, { maxOrderUsd: 200, maxDayUsd: 500 })).json.mine, { on: true, onAt: NOON + 5_000, maxOrderUsd: 200, maxDayUsd: 500, usedTodayUsd: 0 });
  // above a maximum, or not a number: refused, and nothing changes (never quietly lowered to the maximum)
  for (const caps of [{ maxOrderUsd: 200.01 }, { maxDayUsd: 501 }, { maxOrderUsd: 0 }, { maxOrderUsd: -5 }, { maxOrderUsd: '50' }, { maxDayUsd: null }, { maxOrderUsd: Infinity }, { maxDayUsd: 0.5 }]) {
    const r = await w.on(ANN, caps);
    assert.deepEqual([r.status, r.json], [400, { ok: false, state: 'refused', why: 'caps' }], JSON.stringify(caps));
  }
  assert.deepEqual([w.trade.status(ANN).mine?.maxOrderUsd, w.trade.status(ANN).mine?.maxDayUsd], [200, 500]);
  assert.equal((await w.post(ANN, 'trading', { on: 'yes' })).json.why, 'caps', 'on must be true or false');
  // off keeps the limits; on again records a new time
  assert.deepEqual((await w.post(ANN, 'trading', { on: false })).json.mine, { on: false, maxOrderUsd: 200, maxDayUsd: 500, usedTodayUsd: 0 });
  assert.equal(why(await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 })), 'walletOff');
  w.clock.now += 5_000;
  assert.equal((await w.on()).json.mine && ((await w.on()).json.mine as { onAt: number }).onAt, NOON + 15_000);
  // the server's own maxima come from its environment
  const small = await world({ MOA_CEX_MAX_ORDER_USD: '30', MOA_CEX_MAX_DAY_USD: '60' });
  assert.deepEqual((await small.on()).json.mine, { on: true, onAt: NOON, maxOrderUsd: 30, maxDayUsd: 60, usedTodayUsd: 0 }, 'the defaults never exceed the maxima');
  assert.equal((await small.on(ANN, { maxOrderUsd: 31 })).json.why, 'caps');
  assert.equal(w.signed().length, 0);
});

test('no key, no trading: it cannot be turned on without one, and disconnecting the key turns it off and forgets the limits', async () => {
  const w = await world({}, { connect: [ANN] });
  assert.deepEqual((await w.on(BOB)).json, { ok: false, state: 'refused', why: 'noKey' });
  await w.on(ANN, { maxOrderUsd: 20, maxDayUsd: 40 });
  assert.equal(w.trade.runner.off(ANN), undefined);
  assert.deepEqual(Object.keys(w.file().wallets), [ANN.toLowerCase()]);
  assert.equal((await w.keyCall(ANN, 'disconnect')).json.deleted, true);
  assert.deepEqual(w.file().wallets, {}, 'forgotten on disk');
  assert.deepEqual(w.trade.status(ANN).mine, { on: false, maxOrderUsd: 50, maxDayUsd: 100, usedTodayUsd: 0 });
  assert.equal(why(await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 })), 'walletOff');
  // connecting a key again does not bring trading back by itself
  await w.keyCall(ANN, 'connect', { key: KEY, secret: SECRET });
  assert.equal(w.trade.status(ANN).mine?.on, false);
  assert.equal(w.trade.runner.off(ANN), 'walletOff');
  // a wallet that turned trading on and whose key record is then gone some other way trades nothing either
  const lone = await world({}, { connect: [] });
  writeFileSync(tradeFile(lone.env), JSON.stringify({ v: 1, wallets: { [ANN.toLowerCase()]: { on: true, onAt: 1, maxOrderUsd: 50, maxDayUsd: 100 } }, orders: {}, carry: {} }));
  const again = openCexTrade(lone.env, { fetch: lone.x.fetch, now: () => NOON });
  assert.equal(why(await again.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 })), 'noKey');
  assert.equal(lone.x.sent.length, 0);
});

/* ---------- one order ---------- */

test('a buy is one LIMIT IOC order, at most 0.5% over the last price the server read, on the symbol’s steps, and it is all on record', async () => {
  const w = await world();
  await w.on(ANN, { maxDayUsd: 200 });
  const r = await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 50 });
  assert.equal(r.state, 'filled');
  const sent = w.x.creates();
  assert.equal(sent.length, 1);
  const c = createOf(sent[0]);
  // last 60000.00 → limit 60300.00; $50 at the limit is 0.000829… → 0.00082 on the 0.00001 step
  assert.deepEqual([c.symbol, c.side, c.type, c.timeInForce, c.price, c.quantity], ['BTCUSDT', 'BUY', 'LIMIT', 'IOC', '60300.00', '0.00082']);
  assert.ok(Number(c.price) <= 60_000 * (1 + BOUND) + 1e-9);
  assert.ok(Number(c.quantity) * Number(c.price) <= 50, 'even at the limit it cannot cost more than was asked');
  assert.deepEqual(w.x.sent.map((s) => `${s.method} ${s.path}`), ['GET /api/v1/exchangeInfo', 'GET /quote/v1/ticker/price', 'POST /api/v1.1/spot/order', 'GET /api/v1/spot/order']);
  const order = (r as { order: CexOrder }).order;
  assert.deepEqual(order, { id: c.newClientOrderId, at: NOON, via: 'order', market: 'spot', symbol: 'BTCUSDT', side: 'BUY', qty: '0.00082', price: '60300.00', last: '60000.00', usd: 49.45, state: 'filled', sent: true, orderId: '1700000000000000000', status: 'FILLED', filledQty: '0.00082', avgPrice: '60010', filledUsd: 49.21 });
  assert.match(order.id, /^moa\d{13}[0-9a-f]{16}$/, 'the client order id was made by the server');
  assert.deepEqual(w.file().orders[ANN.toLowerCase()], [order], 'the same record is on disk');
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 49.21, 'what filled counts against the day');
  // a sale: 0.5% under at most, rounded up to the tick; $50 at the last price
  const s = await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'sell', usd: 50 });
  const sc = createOf(w.x.creates()[1]);
  assert.deepEqual([sc.side, sc.price, sc.quantity, s.state], ['SELL', '59700.00', '0.00083', 'filled']);
  assert.deepEqual([(s as { order: CexOrder }).order.avgPrice, (s as { order: CexOrder }).order.filledUsd], ['59990', 49.79]);
  // a sale by quantity
  await w.trade.placeSpot(ANN, { asset: 'HSK', side: 'sell', qty: 100.129 });
  const hc = createOf(w.x.creates()[2]);
  assert.deepEqual([hc.symbol, hc.price, hc.quantity], ['HSKUSDT', '0.0796', '100.12']);
  for (const req of w.x.sent) assert.equal(badRequest(req), null);
});

test('the rounding with a last price that is not round, as it arrives at the exchange', async () => {
  const w = await world();
  await w.on();
  w.x.books.BTCUSDT = { last: '60035.29', bid: 60030, bidQty: 5, ask: 60040, askQty: 5 };
  await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 });
  await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'sell', usd: 20 });
  const [b, s] = w.x.creates().map(createOf);
  assert.deepEqual([b.price, b.quantity], ['60335.46', '0.00033'], '60035.29 × 1.005 = 60335.466… rounded DOWN to the tick');
  assert.deepEqual([s.price, s.quantity], ['59735.12', '0.00033'], '60035.29 × 0.995 = 59735.113… rounded UP to the tick');
  const r = rulesOf(FAKE_INFO).BTCUSDT;
  assert.deepEqual(sizeOrder(r, 60_035.29, { buy: true, usd: 20 }), { ok: true, price: '60335.46', qty: '0.00033', coins: 0.00033, usd: 19.92 });
  assert.deepEqual(sizeOrder(r, 60_035.29, { buy: false, qty: 0.5 }), { ok: true, price: '59735.12', qty: '0.50000', coins: 0.5, usd: 30_017.65 });
  // a sale's floor only ever tightens the limit
  assert.equal((sizeOrder(r, 60_000, { buy: false, usd: 20, floorPrice: 59_800.001 }) as { price: string }).price, '59800.01');
  assert.equal((sizeOrder(r, 60_000, { buy: false, usd: 20, floorPrice: 59_000 }) as { price: string }).price, '59700.00');
  // the perpetual: whole contracts only
  const p = rulesOf(FAKE_INFO)['ETHUSDT-PERPETUAL'];
  assert.deepEqual(sizeOrder(p, 3_000, { buy: false, qty: 20 }), { ok: true, price: '2985.00', qty: '20', coins: 0.02, usd: 60 });
  for (const qty of [0, 0.5, -1, NaN, undefined]) assert.deepEqual(sizeOrder(p, 3_000, { buy: false, qty }), { ok: false, why: 'roundsToZero' });
});

test('the bound holds: when the market is further away than 0.5%, nothing fills and nothing is bought', async () => {
  const w = await world();
  await w.on();
  w.x.books.BTCUSDT.ask = 60_400;   // 0.67% over the last price
  const r = await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 50 });
  assert.equal(r.state, 'unfilled');
  assert.deepEqual([(r as { order: CexOrder }).order.status, (r as { order: CexOrder }).order.filledQty, r.ok], ['CANCELED', '0', false]);
  assert.equal(w.x.spot.BTC, 0.5);
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 0, 'an order that filled nothing counts nothing');
  w.x.books.BTCUSDT = { last: '60000.00', bid: 59_500, bidQty: 5, ask: 60_010, askQty: 5 };
  assert.equal((await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'sell', usd: 50 })).state, 'unfilled', 'a bid 0.83% under the last price is not sold into');
  // part fills, the rest is cancelled, and only the part counts
  w.x.books.BTCUSDT = { last: '60000.00', bid: 59_990, bidQty: 5, ask: 60_010, askQty: 0.0003 };
  const part = await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 50 });
  assert.deepEqual([part.state, (part as { order: CexOrder }).order.status, (part as { order: CexOrder }).order.filledQty, (part as { order: CexOrder }).order.filledUsd], ['filled', 'PARTIALLY_CANCELED', '0.0003', 18]);
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 18);
});

test('every refusal before sending: its own kind, on record, and not one signed request leaves', async () => {
  const w = await world();
  // not an order at all: refused, and not recorded as an attempt
  for (const [o, kind] of [[{ asset: 'DOGE', side: 'buy', usd: 5 }, 'asset'], [{ asset: 'BTC', side: 'hold', usd: 5 }, 'amount'], [{ asset: 'BTC', side: 'buy' }, 'amount'], [{ asset: 'BTC', side: 'buy', usd: 5, qty: 1 }, 'amount'],
    [{ asset: 'BTC', side: 'buy', usd: -5 }, 'amount'], [{ asset: 'BTC', side: 'buy', usd: 0 }, 'amount'], [{ asset: 'BTC', side: 'sell', qty: NaN }, 'amount'], [{ asset: 'BTC', side: 'buy', usd: Infinity }, 'amount'], [{ asset: 'BTC', side: 'buy', usd: '5' }, 'amount']] as const) {
    assert.equal(why(await w.trade.placeSpot(ANN, o as never)), kind, JSON.stringify(o));
  }
  assert.equal(w.trade.orders(ANN).length, 0);
  const tries: [string, (w: World) => void | Promise<unknown>, { asset: CexAsset; side: 'buy' | 'sell'; usd?: number; qty?: number }, CexTradeWhy][] = [
    ['the wallet has not turned it on', () => undefined, { asset: 'BTC', side: 'buy', usd: 20 }, 'walletOff'],
    ['over this wallet’s limit for one order', (v) => v.on(), { asset: 'BTC', side: 'buy', usd: 60 }, 'overOrderCap'],
    ['over it as a sale by quantity', (v) => v.on(), { asset: 'BTC', side: 'sell', qty: 0.001 }, 'overOrderCap'],
    ['over this wallet’s limit for the day', (v) => v.on(ANN, { maxOrderUsd: 50, maxDayUsd: 30 }), { asset: 'BTC', side: 'buy', usd: 40 }, 'overDayCap'],
    ['under the exchange’s minimum amount (HSK: 5 USDT)', (v) => v.on(), { asset: 'HSK', side: 'buy', usd: 3 }, 'tooSmall'],
    ['under the exchange’s minimum quantity (HSK: 5)', (v) => v.on(), { asset: 'HSK', side: 'sell', qty: 4 }, 'tooSmall'],
    ['under the minimum amount (BTC: 1 USDT)', (v) => v.on(), { asset: 'BTC', side: 'buy', usd: 0.9 }, 'tooSmall'],
    ['the step rounds it to nothing', (v) => v.on(), { asset: 'BTC', side: 'sell', qty: 0.000001 }, 'roundsToZero'],
    ['the step rounds the dollars to nothing', (v) => v.on(), { asset: 'BTC', side: 'buy', usd: 0.5 }, 'roundsToZero'],
    ['over the exchange’s maximum quantity', (v) => v.on(), { asset: 'BTC', side: 'sell', qty: 9 }, 'tooLarge'],
    ['the symbol’s rules were not read', async (v) => { await v.on(); (v.x.info as { symbols: unknown[] }).symbols = []; }, { asset: 'BTC', side: 'buy', usd: 20 }, 'rules'],
    ['the symbol is not trading', async (v) => { await v.on(); v.x.info.symbols[0].status = 'HALT'; }, { asset: 'BTC', side: 'buy', usd: 20 }, 'halted'],
    ['the public price was not read', async (v) => { await v.on(); delete (v.x.books as Record<string, unknown>).BTCUSDT; }, { asset: 'BTC', side: 'buy', usd: 20 }, 'noPrice'],
  ];
  for (const [what, prepare, o, kind] of tries) {
    const v = await world();
    await prepare(v);
    const r = await v.trade.placeSpot(ANN, o);
    assert.deepEqual([r.state, why(r)], ['refused', kind], what);
    assert.equal(v.signed().length, 0, `${what}: nothing with the key left the server`);
    const rec = v.trade.orders(ANN)[0];
    assert.deepEqual([rec.state, rec.sent, rec.why, rec.symbol, rec.orderId], ['refused', false, kind, `${o.asset}USDT`, undefined], `${what}: on record`);
    assert.equal(v.trade.status(ANN).mine?.usedTodayUsd, 0, 'a refusal counts nothing');
  }
});

test('what the exchange itself refuses is on record as sent and refused, with its code; the secret and the key are in no record', async () => {
  const w = await world();
  await w.on();
  w.x.spot.USDT = 5;
  const r = await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 50 });
  assert.deepEqual([r.state, why(r), (r as { code?: string }).code], ['refused', 'insufficient', '0401']);
  const rec = w.trade.orders(ANN)[0];
  assert.deepEqual([rec.state, rec.sent, rec.why, rec.code, rec.qty, rec.price], ['refused', true, 'insufficient', '0401', '0.00082', '60300.00']);
  w.x.faults.push({ on: 'create', kind: 'code', code: '-1020', msg: 'Unsupported operation' });
  assert.equal(why(await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'sell', usd: 20 })), 'permission', 'a read-only key');
  const raw = readFileSync(tradeFile(w.env), 'utf8');
  for (const s of [KEY, SECRET, KEY.slice(0, 12), SECRET.slice(-12), Buffer.from(SECRET).toString('base64'), 'signature', 'X-HK']) assert.ok(!raw.includes(s), `the record contains ${s}`);
});

/* ---------- the limits over a day ---------- */

test('the day’s limit counts what filled, holds across orders, and starts again at midnight UTC', async () => {
  const w = await world();
  w.clock.now = Date.UTC(2026, 10, 29, 23, 40, 0);
  await w.on();   // $50 an order, $100 a day
  const buy = (usd: number) => w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd });
  assert.equal((await buy(50)).state, 'filled');
  w.clock.now += 60_000;
  assert.equal((await buy(50)).state, 'filled');
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 98.42, 'two fills of 49.21');
  w.clock.now += 60_000;
  assert.equal(why(await buy(50)), 'overDayCap');
  assert.equal(why(await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'sell', usd: 50 })), 'overDayCap', 'a sale counts like a buy');
  assert.equal((await buy(1.5)).state, 'filled', 'what still fits under the day’s limit goes through');
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 99.62);
  assert.equal(why(await buy(1.5)), 'overDayCap');
  assert.equal(w.x.creates().length, 3);
  // 23:59:59 is still today
  w.clock.now = Date.UTC(2026, 10, 29, 23, 59, 59, 999);
  assert.equal(why(await buy(50)), 'overDayCap');
  // midnight UTC: a new day
  w.clock.now = Date.UTC(2026, 10, 30, 0, 0, 0);
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 0);
  assert.equal((await buy(50)).state, 'filled');
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 49.21);
  assert.equal((await w.get(ANN, 'orders')).json.usedTodayUsd, 49.21);
  // the count is the record's: it is the same after a restart
  const again = openCexTrade(w.env, { fetch: w.x.fetch, now: () => w.clock.now });
  assert.equal(again.status(ANN).mine?.usedTodayUsd, 49.21);
  assert.equal(again.orders(ANN).length, 8, 'four filled, four refused: every attempt is there');
});

test('an order whose outcome is unknown keeps counting against the day, at everything it could have cost', async () => {
  const w = await world();
  await w.on();
  w.x.faults.push({ on: 'create', kind: 'drop' });
  const r = await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 50 });
  assert.deepEqual([r.state, r.ok], ['unknown', false]);
  const rec = (r as { order: CexOrder }).order;
  assert.deepEqual([rec.state, rec.sent, rec.seen, rec.why, rec.filledQty, rec.usd], ['unknown', true, 'notFound', undefined, undefined, 49.45], 'neither refused nor filled');
  assert.equal(w.x.creates().length, 1, 'sent once');
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 49.45);
  assert.equal((await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 50 })).state, 'filled');
  assert.equal(why(await w.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 5 })), 'overDayCap', '49.45 unknown + 49.21 filled + 4.83 would pass $100');
  // an answer that was lost for an order that WAS placed: found by its client id, recorded as what it is
  const v = await world();
  await v.on();
  v.x.faults.push({ on: 'create', kind: 'lost' });
  const found = await v.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 50 });
  assert.deepEqual([found.state, (found as { order: CexOrder }).order.filledQty, v.x.creates().length, v.x.orders.size], ['filled', '0.00082', 1, 1]);
});

test('an attempt that was being sent when the server stopped is unknown when it starts again, and still counts', async () => {
  const dir = tmp();
  const sending: CexOrder = { id: 'moa1795953600000aaaaaaaaaaaaaaaa', at: NOON - 1_000, via: 'order', market: 'spot', symbol: 'BTCUSDT', side: 'BUY', qty: '0.00082', price: '60300.00', last: '60000.00', usd: 49.45, state: 'sending', sent: true };
  writeFileSync(join(dir, 'cex-trading.json'), JSON.stringify({ v: 1, wallets: { [ANN.toLowerCase()]: { on: true, onAt: 1, maxOrderUsd: 50, maxDayUsd: 100 } }, orders: { [ANN.toLowerCase()]: [sending] }, carry: {} }));
  const w = await world({}, { dir });
  assert.deepEqual(w.trade.orders(ANN), [{ ...sending, state: 'unknown', seen: 'noAnswer' }]);
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 49.45);
  assert.equal(w.file().orders[ANN.toLowerCase()][0].state, 'unknown', 'written back');
  // a record that cannot be read does not become an empty one that forgets today's spending: trading stays shut
  const broken = tmp();
  writeFileSync(join(broken, 'cex-trading.json'), '{ not json');
  const had = console.error; console.error = () => undefined;
  let b: World;
  try { b = await world({}, { dir: broken }); } finally { console.error = had; }
  assert.equal(b.trade.status(ANN).trading, 'off');
  assert.equal(why(await b.trade.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 })), 'serverOff');
  assert.equal(readFileSync(join(broken, 'cex-trading.json'), 'utf8'), '{ not json', 'and the file is left for a person to look at');
});

/* ---------- one at a time ---------- */

test('two orders of one wallet are never in flight at once: the second is refused, not queued; another wallet is not held up', async () => {
  const w = await world({}, { connect: [ANN, BOB] });
  await w.on(ANN); await w.on(BOB);
  // the exchange holds its answer to every order until released
  const held: (() => void)[] = [];
  const slow = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'POST') await new Promise<void>((go) => held.push(go));
    return w.x.fetch(url, init);
  }) as typeof fetch;
  const t = openCexTrade(w.env, { fetch: slow, now: () => w.clock.now, sleep: async () => undefined, lookupGapMs: 0, vault: w.vault.side, edge: async () => w.edge.read });
  const waitFor = async (n: number) => { for (let i = 0; i < 200 && held.length < n; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(held.length, n); };
  const first = t.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 });
  await waitFor(1);
  const second = await t.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 });
  assert.deepEqual([second.state, why(second)], ['refused', 'inFlight']);
  assert.equal(why(await t.arbOnce(ANN, { asset: 'ETH', usd: 20 })), 'inFlight', 'the two-legged actions take the same lock');
  assert.equal(why(await t.carryOpen(ANN, { asset: 'ETH', usd: 30 })), 'inFlight');
  const other = t.placeSpot(BOB, { asset: 'BTC', side: 'buy', usd: 20 });
  await waitFor(2);
  held.splice(0).forEach((go) => go());
  assert.deepEqual([(await first).state, (await other).state], ['filled', 'filled']);
  assert.equal(w.x.creates().length, 2, 'ANN’s second order never left');
  // and once it has ended, the wallet can order again
  const third = t.placeSpot(ANN, { asset: 'BTC', side: 'buy', usd: 20 });
  await waitFor(1); held.splice(0).forEach((go) => go());
  assert.equal((await third).state, 'filled');
  assert.deepEqual(t.orders(ANN).map((o) => [o.state, o.why]).reverse().slice(0, 2), [['filled', undefined], ['refused', 'inFlight']]);
});

/* ---------- tickets, and the routes ---------- */

test('an order runs only from its own single-use ticket, for its own wallet and its own kind', async () => {
  const w = await world({}, { connect: [ANN, BOB] });
  await w.on(ANN); await w.on(BOB);
  const p = await w.post(ANN, 'propose', { kind: 'spot', asset: 'BTC', side: 'buy', usd: 50, wallet: BOB });
  assert.equal(p.status, 200);
  const ticket = p.json.ticket as { token: string; expiresAt: number; order: unknown; preview: unknown };
  assert.deepEqual([ticket.order, ticket.preview, ticket.expiresAt], [{ kind: 'spot', asset: 'BTC', side: 'buy', usd: 50 }, { symbol: 'BTCUSDT', last: '60000.00', limit: '60300.00', qty: '0.00082', usd: 49.45 }, NOON + 300_000]);
  assert.equal(w.signed().length, 0, 'proposing sends nothing with the key');
  // not this wallet's, not this kind, bent, made up, missing
  assert.deepEqual((await w.post(BOB, 'order', { token: ticket.token })).json, { ok: false, state: 'refused', why: 'ticketOther' });
  assert.deepEqual((await w.post(ANN, 'arb', { token: ticket.token })).json, { ok: false, state: 'refused', why: 'ticketInvalid' });
  assert.deepEqual((await w.post(ANN, 'carry/open', { token: ticket.token })).json, { ok: false, state: 'refused', why: 'ticketInvalid' });
  const [body, sig] = ticket.token.split('.');
  const bigger = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), o: { kind: 'spot', asset: 'BTC', side: 'buy', usd: 5_000 } })).toString('base64url');
  for (const token of [`${bigger}.${sig}`, `${body}.${sig.slice(0, -2)}xx`, body, '', undefined, 5, 'a.b', `${body}.`]) assert.equal((await w.post(ANN, 'order', { token })).json.why, 'ticketInvalid', String(token));
  // an order named in the request itself is not an order: only the ticket's is
  assert.equal((await w.post(ANN, 'order', { kind: 'spot', asset: 'BTC', side: 'buy', usd: 50 })).json.why, 'ticketInvalid');
  // a vault ticket (the chat's Confirm) is not an exchange ticket
  assert.equal((await w.post(ANN, 'order', { token: issueTicket('test-secret', ANN, { asset: 'BTC', side: 'buy', amount: 50, note: '' }).token })).json.why, 'ticketInvalid');
  assert.equal(w.signed().length, 0);
  // its own: once
  const done = await w.post(ANN, 'order', { token: ticket.token });
  assert.deepEqual([done.status, done.json.state, done.json.ok], [200, 'filled', true]);
  assert.deepEqual((await w.post(ANN, 'order', { token: ticket.token })).json, { ok: false, state: 'refused', why: 'ticketUsed' });
  assert.equal(w.x.creates().length, 1);
  // five minutes, no more
  const late = (await w.post(ANN, 'propose', { kind: 'spot', asset: 'BTC', side: 'sell', usd: 20 })).json.ticket as { token: string };
  w.clock.now += 300_001;
  assert.equal((await w.post(ANN, 'order', { token: late.token })).json.why, 'ticketExpired');
  assert.equal(w.x.creates().length, 1);
});

test('the server’s two switches are readable by anyone, and say nothing about a wallet', async () => {
  for (const [env, want] of [[{}, ['on', 'on']], [{ MOA_CEX_FUTURES: undefined }, ['on', 'off']], [{ MOA_CEX_TRADING: undefined }, ['off', 'off']], [{ MOA_CEX_TRADING: 'yes' }, ['off', 'off']]] as const) {
    const w = await world(env);
    const r = await w.get(null, 'switch');
    assert.deepEqual([r.status, r.json], [200, { trading: want[0], futures: want[1], tradingVerified: false, tradingVerifiedWhy: 'never run against the real exchange' }]);
    assert.equal(w.x.sent.length, 0);
  }
});

test('every refusal kind has an HTTP status, and the list on the screen side is the same list', () => {
  assert.equal(new Set(CEX_WHYS).size, CEX_WHYS.length);
  for (const why of CEX_WHYS) assert.ok(WHY_STATUS(why) >= 400 && WHY_STATUS(why) < 600, why);
});

test('the preview of an arbitrage and of a carry says what would be sent, from public reads only', async () => {
  const w = await world();
  await w.on(ANN, { maxOrderUsd: 100, maxDayUsd: 200 });
  const arb = await w.post(ANN, 'propose', { kind: 'arb', asset: 'ETH', usd: 50 });
  const pv = (arb.json.ticket as { preview: { edge: { net: number } } }).preview;
  assert.deepEqual({ ...pv, edge: { ...pv.edge, net: Number(pv.edge.net.toFixed(5)), gross: undefined } }, { symbol: 'ETHUSDT', last: '3000.00', limit: '2985.00', qty: '0.0166', usd: 49.8, vaultUsd: 48.34, edge: { pool: 2_900, exchange: 3_000, gross: undefined, fees: 0.004, slip: 0.001, bound: 0.005, net: 0.02417, margin: ARB_MARGIN } });
  // a gap that does not pay gets no ticket, and the numbers it was refused on
  w.edge.read = { pool: 2_970, exchange: 3_000, side: 'poolCheap', slip: 0.001 };
  const thin = await w.post(ANN, 'propose', { kind: 'arb', asset: 'ETH', usd: 50 });
  assert.deepEqual([thin.status, thin.json.ok, thin.json.why, (thin.json.edge as { net: number }).net < ARB_MARGIN], [409, false, 'noEdge', true]);
  w.edge.read = { pool: 3_100, exchange: 3_000, side: 'poolDear', slip: 0.001 };
  assert.equal((await w.post(ANN, 'propose', { kind: 'arb', asset: 'ETH', usd: 50 })).json.why, 'wrongSide');
  w.edge.read = null;
  assert.deepEqual((await w.post(ANN, 'propose', { kind: 'arb', asset: 'ETH', usd: 50 })).json, { ok: false, state: 'refused', why: 'noSpread' });
  // a carry: about how many whole contracts $60 comes to; to close, what Moa's record says is open
  const open = await w.post(ANN, 'propose', { kind: 'carryOpen', asset: 'ETH', usd: 60 });
  assert.deepEqual((open.json.ticket as { preview: unknown }).preview, { symbol: 'ETHUSDT-PERPETUAL', last: '3000.00', limit: '2985.00', qty: '19', usd: 57 });
  assert.equal((await w.post(ANN, 'propose', { kind: 'carryOpen', asset: 'BTC', usd: 55 })).json.why, 'tooSmall');
  assert.equal((await w.post(ANN, 'propose', { kind: 'carryClose', asset: 'ETH' })).json.why, 'noPosition');
  await w.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  const before = w.signed().length;
  const close = await w.post(ANN, 'propose', { kind: 'carryClose', asset: 'ETH' });
  assert.deepEqual((close.json.ticket as { preview: unknown }).preview, { symbol: 'ETHUSDT-PERPETUAL', last: '3000.00', limit: '3015.00', qty: '20', usd: 60.3 });
  assert.equal(w.signed().length, before, 'a preview sends nothing with the key');
});

test('no ticket is made for what could not be sent', async () => {
  const w = await world();
  const ask = async (b: Record<string, unknown>) => { const r = await w.post(ANN, 'propose', b); return r.json.ok ? 'ticket' : r.json.why; };
  assert.equal(await ask({ kind: 'spot', asset: 'BTC', side: 'buy', usd: 20 }), 'walletOff');
  await w.on();
  assert.equal(await ask({ kind: 'spot', asset: 'BTC', side: 'buy', usd: 20 }), 'ticket');
  assert.equal(await ask({ kind: 'spot', asset: 'BTC', side: 'buy', usd: 60 }), 'overOrderCap');
  assert.equal(await ask({ kind: 'spot', asset: 'HSK', side: 'buy', usd: 3 }), 'tooSmall');
  assert.equal(await ask({ kind: 'spot', asset: 'BTC', side: 'sell', qty: 0.000001 }), 'roundsToZero');
  assert.equal(await ask({ kind: 'spot', asset: 'SOL', side: 'buy', usd: 20 }), 'asset');
  assert.equal(await ask({ kind: 'spot', asset: 'BTC', side: 'buy', usd: 20, qty: 1 }), 'amount');
  assert.equal(await ask({ kind: 'swap', asset: 'BTC', usd: 20 }), 'amount');
  assert.equal(await ask({ kind: 'arb', asset: 'ETH', usd: 20 }), 'ticket');
  assert.equal(await ask({ kind: 'arb', asset: 'ETH', usd: 51 }), 'overOrderCap');
  assert.equal(await ask({ kind: 'carryOpen', asset: 'HSK', usd: 20 }), 'noPerp');
  assert.equal(await ask({ kind: 'carryOpen', asset: 'ETH', usd: 30 }), 'ticket');
  assert.equal(await ask({ kind: 'carryClose', asset: 'BTC' }), 'noPosition', 'nothing Moa opened is there to close');
  assert.deepEqual(cleanProposal({ kind: 'carryClose', asset: 'ETH', usd: 5, extra: 'x' }), { kind: 'carryClose', asset: 'ETH' }, 'nothing but the order itself is kept');
  const noFutures = await world({ MOA_CEX_FUTURES: undefined });
  await noFutures.on();
  assert.equal((await noFutures.post(ANN, 'propose', { kind: 'carryOpen', asset: 'ETH', usd: 30 })).json.why, 'futuresOff');
  assert.equal((await noFutures.post(ANN, 'propose', { kind: 'spot', asset: 'BTC', side: 'buy', usd: 20 })).json.ok, true, 'spot does not need the perpetual’s switch');
  assert.equal(w.signed().length + noFutures.signed().length, 0);
});

/** The whole server (server/api.ts) on a free port, with the stand-in exchange behind it. */
async function serve() {
  const w = await world({}, { connect: [ANN, BOB] });
  const store = openStore();
  const api = createApi(w.env as Record<string, string>, { store });
  const server = createServer((req, res) => void api.handler(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, who?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(who ? { authorization: `Bearer ${issue('test-secret', who as `0x${string}`, Date.now() + 60_000)}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) as Record<string, unknown> };
  };
  return { ...w, call, store, close: () => server.close() };
}

test('over HTTP: every route needs the wallet’s session, takes only this site’s JSON, and one wallet never sees or uses another’s', async () => {
  const s = await serve();
  const had = console.log; console.log = () => undefined;
  try {
    // nobody
    for (const [path, body] of [['/api/cex/trading', { on: true }], ['/api/cex/propose', { kind: 'spot', asset: 'BTC', side: 'buy', usd: 20 }], ['/api/cex/order', { token: 'x' }], ['/api/cex/arb', { token: 'x' }], ['/api/cex/carry/open', { token: 'x' }], ['/api/cex/carry/close', { token: 'x' }], ['/api/cex/orders', undefined]] as const) {
      const r = await s.call(path, undefined, body);
      assert.deepEqual([r.status, r.json], [401, { ok: false, state: 'refused', why: 'login' }], path);
    }
    const forged = await s.call('/api/cex/trading', undefined, { on: true }, { authorization: `Bearer ${issue('other-secret', ANN, Date.now() + 60_000)}` });
    assert.equal(forged.status, 401);
    // another website, or a form
    assert.equal((await s.call('/api/cex/trading', ANN, { on: true }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await s.call('/api/cex/order', ANN, { token: 'x' }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal(s.trade.status(ANN).mine?.on, false, 'none of that turned anything on');
    // the status through the whole server carries the trading fields
    const st = await s.call('/api/cex/status', ANN);
    assert.deepEqual([st.json.trading, st.json.tradingVerified, st.json.tradingVerifiedWhy, st.json.futures, st.json.connected], ['on', false, 'never run against the real exchange', 'on', true]);
    // ANN turns it on and orders; a wallet named in the request changes nothing: the session decides whose it is
    assert.equal((await s.call('/api/cex/trading', ANN, { on: true, wallet: BOB, owner: BOB })).status, 200);
    assert.equal(s.trade.status(BOB).mine?.on, false);
    const p = await s.call('/api/cex/propose', ANN, { kind: 'spot', asset: 'ETH', side: 'buy', usd: 30 });
    const token = (p.json.ticket as { token: string }).token;
    assert.equal((await s.call('/api/cex/order', BOB, { token })).status, 403);
    const done = await s.call('/api/cex/order', ANN, { token, wallet: BOB });
    assert.deepEqual([done.status, done.json.state], [200, 'filled']);
    assert.ok(!done.text.includes(KEY) && !done.text.includes(SECRET));
    // the record is its wallet's only
    const mine = await s.call('/api/cex/orders', ANN), theirs = await s.call(`/api/cex/orders?owner=${ANN}`, BOB);
    assert.equal((mine.json.orders as CexOrder[]).length, 1);
    assert.deepEqual(theirs.json, { orders: [], usedTodayUsd: 0, carry: {} });
    // an exchange ticket is not a vault ticket: the chat's Confirm refuses it and no vault trade is tried
    const other = (await s.call('/api/cex/propose', ANN, { kind: 'spot', asset: 'ETH', side: 'sell', usd: 10 })).json.ticket as { token: string };
    const confirm = await s.call('/api/moa/confirm', ANN, { token: other.token });
    assert.deepEqual([confirm.status, confirm.json.why], [409, 'invalid']);
    // the routes this file owns answer only to their own method; anything else under /api/cex/ is the key card's or nothing
    assert.equal((await s.call('/api/cex/order', ANN)).status, 404);
    assert.equal((await s.call('/api/cex/withdraw', ANN, { amount: 1 })).status, 404);
    for (const req of s.x.sent) assert.equal(badRequest(req), null);
  } finally { console.log = had; s.close(); }
});

test('an agent can be put on auto for the exchange without a vault, keeps its venue, and a vault agent cannot be turned into one', async () => {
  const s = await serve();
  try {
    // this server has no vault factory: a vault agent cannot go on auto here, an exchange agent can
    const dex = await s.call('/api/auto', ANN, { agent: agent({ id: 'dex1', venue: undefined }) });
    assert.deepEqual([dex.status, dex.json], [409, { ok: false, why: 'noVault' }]);
    const cex = await s.call('/api/auto', ANN, { agent: agent({ id: 'cex1' }) });
    assert.deepEqual([cex.status, (cex.json.agent as HiredAgent).venue, (cex.json.agent as HiredAgent).mode], [200, 'cex', 'auto']);
    assert.equal(s.store.list(ANN)[0].venue, 'cex');
    // anything but the exact word is the default: the vault
    assert.equal((await s.call('/api/auto', ANN, { agent: { ...agent({ id: 'odd' }), venue: 'binance' } })).status, 409, 'not an exchange agent, so it needs a vault');
    // amounts can change; where it trades cannot (its books are that place's)
    const edited = await s.call('/api/auto', ANN, { agent: { ...agent({ id: 'cex1', perBuyUsd: 20 }), venue: undefined } });
    assert.deepEqual([(edited.json.agent as HiredAgent).venue, (edited.json.agent as HiredAgent).perBuyUsd], ['cex', 20]);
    s.store.put(BOB, agent({ id: 'vaultOne', venue: undefined }));
    const flipped = await s.call('/api/auto', BOB, { agent: agent({ id: 'vaultOne' }) });
    assert.deepEqual([flipped.status, flipped.json, s.store.list(BOB)[0].venue], [409, { ok: false, why: 'noVault' }, undefined], 'an existing vault agent stays a vault agent: saying "cex" for it gets the vault’s answer');
    assert.equal(s.x.sent.length, 0);
  } finally { s.close(); }
});

test('the actions are rationed per wallet', async () => {
  const w = await world({}, { connect: [ANN, BOB], deps: { perMinute: 2, perDay: 3, asksPerMinute: 4 } });
  await w.on(ANN); await w.on(BOB);
  const go = async (who: string) => (await w.post(who, 'order', { token: 'x' })).json.why;
  assert.deepEqual([await go(ANN), await go(ANN), await go(ANN)], ['ticketInvalid', 'ticketInvalid', 'rate']);
  assert.equal(await go(BOB), 'ticketInvalid', 'another wallet has its own ration');
  w.clock.now += 61_000;
  assert.deepEqual([await go(ANN), await go(ANN)], ['ticketInvalid', 'rate'], 'three a day here');
  // asking for tickets and flipping the switch have their own ration (four a minute here; turning it on took one)
  const ask = async () => { const r = await w.post(BOB, 'propose', { kind: 'spot', asset: 'BTC', side: 'buy', usd: 20 }); return r.json.ok ? 'ticket' : r.json.why; };
  w.clock.now += 61_000;
  assert.deepEqual([await ask(), await ask(), await ask(), await ask(), await ask()], ['ticket', 'ticket', 'ticket', 'ticket', 'rate']);
  assert.equal((await w.post(BOB, 'trading', { on: true })).json.why, 'rate');
  assert.deepEqual([(await w.post(BOB, 'trading', { on: false })).status, w.trade.status(BOB).mine?.on], [200, false], 'turning it off is never refused');
});

/* ---------- arbitrage ---------- */

test('arbitrage: the exchange sells first, then the vault buys exactly what was sold; both legs are in the answer and on record', async () => {
  const w = await world();
  await w.on();
  const r = await w.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.equal(r.state, 'both');
  if (r.state !== 'both') return;
  // pool 2900, exchange 3000, slip 0.1%: a coin costs 2900 × 1.001 ÷ 0.997 = 2911.63 on the pool, all in
  assert.deepEqual({ ...r.edge, net: Number(r.edge.net.toFixed(5)), gross: Number(r.edge.gross.toFixed(5)) }, { pool: 2_900, exchange: 3_000, gross: 0.03448, fees: 0.004, slip: 0.001, bound: 0.005, net: 0.02417, margin: ARB_MARGIN });
  const c = createOf(w.x.creates()[0]);
  assert.deepEqual([c.symbol, c.side, c.type, c.timeInForce, c.price, c.quantity], ['ETHUSDT', 'SELL', 'LIMIT', 'IOC', '2985.00', '0.0166']);
  assert.deepEqual([r.sell.state, r.sell.filledQty, r.sell.avgPrice, r.sell.via, r.sell.group?.startsWith('arb')], ['filled', '0.0166', '2999.5', 'arb', true]);
  // the vault was asked once, after the exchange order, for what 0.0166 ETH costs on the pool: 0.0166 × 2911.63 = 48.34
  assert.equal(w.vault.calls.length, 1);
  assert.deepEqual([w.vault.calls[0].side, w.vault.calls[0].asset, w.vault.calls[0].amount, w.vault.calls[0].exchangeOrdersBefore, w.vault.calls[0].owner], ['buy', 'ETH', 48.34, 1, ANN]);
  assert.match(w.vault.calls[0].note, /sold 0\.0166 ETH on HashKey Global/);
  assert.deepEqual([r.vault.ok, r.vault.txHash], [true, '0xabc']);
  assert.deepEqual(w.trade.orders(ANN)[0].vault, r.vault, 'the record of the exchange leg says what the vault did');
  assert.equal(w.x.spot.ETH, 2 - 0.0166, 'the account’s own ETH was sold: Moa moved nothing to or from the exchange');
  assert.equal(w.x.creates().length, 1);
  for (const req of w.x.sent) assert.equal(badRequest(req), null);
});

test('arbitrage is refused, with nothing sent anywhere, unless the gap pays after both fees, the pool’s impact and the bound', async () => {
  const cases: [string, (w: World) => void, CexTradeWhy][] = [
    ['the prices or the pool’s depth were not read', (w) => { w.edge.read = null; }, 'noSpread'],
    ['the pool’s impact at this size is not known', (w) => { w.edge.read = { pool: 2_900, exchange: 3_000, side: 'poolCheap', slip: Infinity }; }, 'noSpread'],
    ['the pool is the dearer side', (w) => { w.edge.read = { pool: 3_100, exchange: 3_000, side: 'poolDear', slip: 0.001 }; }, 'wrongSide'],
    ['the gap is there but the costs eat it (1% cheaper)', (w) => { w.edge.read = { pool: 2_970, exchange: 3_000, side: 'poolCheap', slip: 0.001 }; }, 'noEdge'],
    ['a deep discount with a pool too thin for the size', (w) => { w.edge.read = { pool: 2_900, exchange: 3_000, side: 'poolCheap', slip: 0.03 }; }, 'noEdge'],
    ['just under the margin (0.19% left)', (w) => { w.edge.read = { pool: 2_964.5, exchange: 3_000, side: 'poolCheap', slip: 0.001 }; }, 'noEdge'],
    ['the wallet has no vault', (w) => { w.vault.configured = false; }, 'noVault'],
    ['the vault is locked', (w) => { w.vault.paused = true; }, 'vaultFunds'],
    ['the vault holds too little USDT', (w) => { w.vault.usdt = 20; }, 'vaultFunds'],
    ['the vault’s own per-trade limit is lower', (w) => { w.vault.maxTrade = '25'; }, 'vaultFunds'],
    ['the exchange account does not hold the coin', (w) => { w.x.spot.ETH = 0.001; }, 'noInventory'],
    ['the size is over this wallet’s limit', (w) => { w.edge.read = { pool: 2_900, exchange: 3_000, side: 'poolCheap', slip: 0.001 }; }, 'overOrderCap'],
  ];
  for (const [what, prepare, kind] of cases) {
    const w = await world();
    await w.on();
    prepare(w);
    const r = await w.trade.arbOnce(ANN, { asset: 'ETH', usd: kind === 'overOrderCap' ? 60 : 50 });
    assert.deepEqual([r.state, why(r)], ['refused', kind], what);
    assert.equal(w.x.creates().length, 0, `${what}: no order`);
    assert.equal(w.vault.calls.length, 0, `${what}: no vault trade`);
    assert.equal(w.signed().length, kind === 'noInventory' ? 1 : 0, `${what}: nothing with the key but the one balance read that found no coin`);
    assert.deepEqual([w.trade.orders(ANN)[0].why, w.trade.orders(ANN)[0].via, w.trade.orders(ANN)[0].sent], [kind, 'arb', false]);
  }
  // exactly at the margin's edge it goes: the same pool one step cheaper
  const w = await world();
  await w.on();
  w.edge.read = { pool: 2_964, exchange: 3_000, side: 'poolCheap', slip: 0.001 };
  const r = await w.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.equal(r.state, 'both');
  assert.ok(r.state === 'both' && r.edge.net >= ARB_MARGIN && r.edge.net < ARB_MARGIN + 0.001, 'net just over 0.2%');
  // without a vault side at all (a server that cannot trade vaults): refused
  const bare = openCexTrade(w.env, { fetch: w.x.fetch, now: () => w.clock.now, edge: async () => w.edge.read });
  assert.equal(why(await bare.arbOnce(ANN, { asset: 'ETH', usd: 20 })), 'noVault');
});

test('arbitrage, when a leg does not go as hoped: nothing is ever undone, and the answer says exactly what filled', async () => {
  // the exchange fills only part: the vault buys only that part
  const part = await world();
  await part.on();
  part.x.books.ETHUSDT.bidQty = 0.005;
  const p = await part.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.deepEqual([p.state, p.state === 'both' && p.sell.filledQty, p.state === 'both' && p.sell.status, part.vault.calls[0].amount], ['both', '0.005', 'PARTIALLY_CANCELED', 14.56], '0.005 × 2911.63');

  // the exchange fills nothing: the vault does nothing
  const none = await world();
  await none.on();
  none.x.books.ETHUSDT.bid = 2_950;   // the market fell away from the last price
  const n = await none.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.deepEqual([n.state, n.ok, none.vault.calls.length], ['unfilled', false, 0]);

  // the exchange leg is unknown: the vault does nothing, and it is not called failed
  const lost = await world();
  await lost.on();
  lost.x.faults.push({ on: 'create', kind: 'drop' });
  const u = await lost.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.deepEqual([u.state, u.state === 'unknown' && u.sell.state, u.state === 'unknown' && u.sell.seen, lost.vault.calls.length, lost.x.creates().length], ['unknown', 'unknown', 'notFound', 0, 1]);

  // the exchange refuses: nothing else happens
  const no = await world();
  await no.on();
  no.x.faults.push({ on: 'create', kind: 'code', code: '-1020', msg: 'Unsupported operation' });
  const f = await no.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.deepEqual([f.state, why(f), no.vault.calls.length], ['refused', 'permission', 0]);

  // the vault's buy fails AFTER the sale: the sale stands; no order is sent to buy it back
  const half = await world();
  await half.on();
  half.vault.fail = 'The vault refused or the transaction failed: DailyCapExceeded(110000000, 100000000)';
  const h = await half.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.equal(h.state, 'exchangeOnly');
  assert.ok(h.state === 'exchangeOnly' && h.ok === false && h.sell.state === 'filled' && h.sell.filledQty === '0.0166' && /DailyCapExceeded/.test(h.vault.reason));
  assert.equal(half.x.creates().length, 1, 'one exchange order in all: the sale');
  assert.equal(half.x.creates()[0].query.get('side'), 'SELL');
  assert.equal(half.vault.calls.length, 1, 'and one try at the vault, not repeated');
  assert.equal(half.x.spot.ETH, 2 - 0.0166, 'the coins stay sold');
  assert.deepEqual(half.trade.orders(ANN)[0].vault, { ok: false, reason: half.vault.fail }, 'on record with the vault’s reason');
  // a vault call that throws is a failed vault leg, said as such
  const thrown = await world();
  await thrown.on();
  thrown.vault.side.trade = async () => { throw new Error('RPC timed out\nat somewhere'); };
  const t = await thrown.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.ok(t.state === 'exchangeOnly' && t.vault.reason === 'The vault trade failed: RPC timed out');
});

test('arbitrage: the sale is never priced under what leaves the margin over the pool, even if the exchange price has moved since it was read', async () => {
  const w = await world();
  await w.on();
  // decided on exchange 3000 against pool 2925 (a coin costs 2936.74 there; the sale must bring at least 2945.56)
  w.edge.read = { pool: 2_925, exchange: 3_000, side: 'poolCheap', slip: 0.001 };
  // …but by the time of the order the exchange trades at 2950: the bound alone would allow 2935.25
  w.x.books.ETHUSDT = { last: '2950.00', bid: 2_949.5, bidQty: 50, ask: 2_950.5, askQty: 50 };
  const r = await w.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.equal(createOf(w.x.creates()[0]).price, '2945.56');
  assert.equal(r.state, 'both', 'the bid at 2949.5 is above the floor: it sells');
  const v = await world();
  await v.on();
  v.edge.read = { pool: 2_925, exchange: 3_000, side: 'poolCheap', slip: 0.001 };
  v.x.books.ETHUSDT = { last: '2950.00', bid: 2_940, bidQty: 50, ask: 2_950.5, askQty: 50 };
  const n = await v.trade.arbOnce(ANN, { asset: 'ETH', usd: 50 });
  assert.deepEqual([n.state, v.vault.calls.length], ['unfilled', 0], 'a bid under the floor is not sold into, though it is inside the 0.5% bound');
});

/* ---------- the carry ---------- */

const CAPS = { maxOrderUsd: 100, maxDayUsd: 200 };

test('carry: 1x isolated is confirmed first, the vault buys, then the short is opened for what was bought, in whole contracts', async () => {
  const w = await world();
  await w.on(ANN, CAPS);
  const r = await w.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  assert.equal(r.state, 'both');
  if (r.state !== 'both') return;
  // before anything was bought: leverage read, margin type and leverage set, read back, margin checked
  const before = w.signed().map((s) => `${s.method} ${s.path}`);
  assert.deepEqual(before.slice(0, 5), ['GET /api/v1/futures/leverage', 'POST /api/v1/futures/marginType', 'POST /api/v1/futures/leverage', 'GET /api/v1/futures/leverage', 'GET /api/v1/futures/balance']);
  assert.deepEqual(w.x.futures.set['ETHUSDT-PERPETUAL'], { leverage: 1, marginType: 'ISOLATED' });
  // the vault bought first: $60 at 2950 less the pool fee = 0.020278 ETH; no exchange order had been sent yet
  assert.deepEqual([w.vault.calls[0].side, w.vault.calls[0].amount, w.vault.calls[0].exchangeOrdersBefore], ['buy', 60, 0]);
  // then the short: 20 whole contracts (0.02 ETH), SELL_OPEN, a priced IOC limit
  const c = createOf(w.x.creates()[0]);
  assert.deepEqual([c.symbol, c.side, c.type, c.priceType, c.timeInForce, c.quantity, c.price], ['ETHUSDT-PERPETUAL', 'SELL_OPEN', 'LIMIT', 'INPUT', 'IOC', '20', '2985.00']);
  assert.deepEqual([r.contracts, Number(r.unhedgedQty.toFixed(6)), r.short.state, r.short.filledQty, r.short.avgPrice, r.short.filledUsd, r.short.usd], [20, 0.000278, 'filled', '20', '2999.8', 60, 60]);
  assert.deepEqual(w.x.futures.short, { 'ETHUSDT-PERPETUAL': 20 });
  assert.deepEqual(w.x.futures.long, {}, 'never a long');
  assert.deepEqual((await w.get(ANN, 'orders')).json.carry, { ETH: 20 });
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 60);
  assert.deepEqual(w.trade.orders(ANN)[0].vault, r.vault);
  for (const req of w.x.sent) assert.equal(badRequest(req), null);

  // closing: the short first (BUY_CLOSE, which can only reduce it), then the vault sells the same 0.02 ETH
  w.clock.now += 60_000;
  const done = await w.trade.carryClose(ANN, { asset: 'ETH' });
  assert.equal(done.state, 'both');
  if (done.state !== 'both') return;
  const k = createOf(w.x.creates()[1]);
  assert.deepEqual([k.side, k.quantity, k.price, k.type, k.timeInForce], ['BUY_CLOSE', '20', '3015.00', 'LIMIT', 'IOC']);
  assert.deepEqual([w.vault.calls[1].side, w.vault.calls[1].amount, w.vault.calls[1].exchangeOrdersBefore], ['sell', 0.02, 2]);
  assert.deepEqual([done.contracts, done.close.avgPrice, done.vault.ok], [20, '3000.2', true]);
  assert.deepEqual(w.x.futures.short, { 'ETHUSDT-PERPETUAL': 0 });
  assert.deepEqual((await w.get(ANN, 'orders')).json.carry, { ETH: 0 });
  assert.equal(w.trade.status(ANN).mine?.usedTodayUsd, 60, 'a close counts nothing against the day');
  assert.equal(why(await w.trade.carryClose(ANN, { asset: 'ETH' })), 'noPosition', 'nothing left to close');
  assert.equal(w.x.creates().every((s) => ['SELL_OPEN', 'BUY_CLOSE'].includes(s.query.get('side') ?? '')), true);
});

test('carry is refused with nothing bought and no order sent when any of its conditions is missing', async () => {
  const cases: [string, (w: World) => void, { asset: CexAsset; usd: number }, CexTradeWhy][] = [
    ['this coin has no perpetual', () => undefined, { asset: 'HSK', usd: 60 }, 'noPerp'],
    ['over this wallet’s limit', () => undefined, { asset: 'ETH', usd: 101 }, 'overOrderCap'],
    ['smaller than one contract (BTC: 0.001 BTC is $60)', () => undefined, { asset: 'BTC', usd: 55 }, 'tooSmall'],
    ['the exchange would not set 1x isolated', (w) => { w.x.leverageLocked = true; }, { asset: 'ETH', usd: 60 }, 'leverage'],
    ['too little free margin in the futures account', (w) => { w.x.futures.usdt = 60; }, { asset: 'ETH', usd: 60 }, 'noMargin'],
    ['the contract’s rules were not read', (w) => { (w.x.info as { contracts: unknown[] }).contracts = []; }, { asset: 'ETH', usd: 60 }, 'rules'],
    ['the perpetual’s price was not read', (w) => { delete (w.x.books as Record<string, unknown>)['ETHUSDT-PERPETUAL']; }, { asset: 'ETH', usd: 60 }, 'noPrice'],
    ['the wallet has no vault', (w) => { w.vault.configured = false; }, { asset: 'ETH', usd: 60 }, 'noVault'],
    ['the vault holds too little USDT', (w) => { w.vault.usdt = 10; }, { asset: 'ETH', usd: 60 }, 'vaultFunds'],
  ];
  for (const [what, prepare, o, kind] of cases) {
    const w = await world();
    await w.on(ANN, CAPS);
    prepare(w);
    const r = await w.trade.carryOpen(ANN, o);
    assert.deepEqual([r.state, why(r)], ['refused', kind], what);
    assert.equal(w.vault.calls.length, 0, `${what}: nothing bought`);
    assert.equal(w.x.creates().length, 0, `${what}: no order`);
  }
  // the perpetual's own switch
  const off = await world({ MOA_CEX_FUTURES: undefined });
  await off.on(ANN, CAPS);
  assert.equal(off.trade.status(ANN).futures, 'off');
  assert.equal(why(await off.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 })), 'futuresOff');
  assert.equal(why(await off.trade.carryClose(ANN, { asset: 'ETH' })), 'futuresOff');
  assert.equal(off.signed().length, 0);
  // the vault's buy (the first leg) fails: nothing went to the exchange's order book
  const w = await world();
  await w.on(ANN, CAPS);
  w.vault.fail = 'The vault refused or the transaction failed: TradeTooLarge(60000000, 50000000)';
  const r = await w.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  assert.deepEqual([r.state, why(r), r.state === 'refused' && r.vault?.ok, w.x.creates().length], ['refused', 'vaultRefused', false, 0]);
});

test('carry, when the short does not open after the vault bought: the coin stays, unhedged, and the answer says so; nothing is sold back', async () => {
  const refusedShort = await world();
  await refusedShort.on(ANN, CAPS);
  refusedShort.x.faults.push({ on: 'create', kind: 'code', code: '-2030', msg: 'Insufficient margin' });
  const r = await refusedShort.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  assert.equal(r.state, 'vaultOnly');
  assert.ok(r.state === 'vaultOnly' && r.vault.ok && r.short.state === 'refused' && r.short.why === 'insufficient' && r.short.code === '-2030');
  assert.deepEqual([refusedShort.vault.calls.length, refusedShort.vault.calls[0].side, refusedShort.x.creates().length], [1, 'buy', 1], 'one buy, one short attempt, no sale to undo it');
  assert.deepEqual((await refusedShort.get(ANN, 'orders')).json.carry, {}, 'no short is on Moa’s books');

  const unknown = await world();
  await unknown.on(ANN, CAPS);
  unknown.x.faults.push({ on: 'create', kind: 'drop' });
  const u = await unknown.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  assert.deepEqual([u.state, u.state === 'unknown' && u.short.state, unknown.x.creates().length, unknown.vault.calls.length], ['unknown', 'unknown', 1, 1]);

  const unfilled = await world();
  await unfilled.on(ANN, CAPS);
  unfilled.x.books['ETHUSDT-PERPETUAL'].bid = 2_900;   // the bid is further than the bound
  const n = await unfilled.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  assert.deepEqual([n.state, n.state === 'vaultOnly' && n.short.state], ['vaultOnly', 'unfilled']);

  // part of the short fills: both legs stand, and the part that is not hedged is named
  const part = await world();
  await part.on(ANN, CAPS);
  part.x.books['ETHUSDT-PERPETUAL'].bidQty = 5;
  const p = await part.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  assert.deepEqual([p.state, p.state === 'both' && p.contracts, p.state === 'both' && Number(p.unhedgedQty.toFixed(6))], ['both', 5, 0.015278]);
  assert.deepEqual((await part.get(ANN, 'orders')).json.carry, { ETH: 5 });
});

test('closing closes only what Moa opened and never more than the exchange says is there; if the vault then cannot sell, the coin stays', async () => {
  const w = await world();
  await w.on(ANN, CAPS);
  await w.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });   // 20 contracts on Moa's books
  w.x.futures.short['ETHUSDT-PERPETUAL'] = 50;               // the user holds 30 more of their own
  w.vault.fail = 'The vault refused or the transaction failed: IsPaused()';
  const r = await w.trade.carryClose(ANN, { asset: 'ETH' });
  assert.equal(r.state, 'perpOnly');
  assert.ok(r.state === 'perpOnly' && r.contracts === 20 && r.close.filledQty === '20' && /IsPaused/.test(r.vault.reason));
  assert.equal(w.x.futures.short['ETHUSDT-PERPETUAL'], 30, 'the user’s own 30 contracts are untouched');
  assert.equal(w.vault.calls.length, 2, 'the buy on the way in, one try to sell on the way out');
  assert.equal(why(await w.trade.carryClose(ANN, { asset: 'ETH' })), 'noPosition');

  // the exchange says less is there than Moa's books do (closed by hand): only that much is closed
  const v = await world();
  await v.on(ANN, CAPS);
  await v.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  v.x.futures.short['ETHUSDT-PERPETUAL'] = 8;
  const c = await v.trade.carryClose(ANN, { asset: 'ETH' });
  assert.deepEqual([c.state, c.state === 'both' && c.contracts, createOf(v.x.creates()[1]).quantity, v.vault.calls[1].amount], ['both', 8, '8', 0.008]);
  // the position could not be read: no order (not "nothing there")
  const blind = await world();
  await blind.on(ANN, CAPS);
  await blind.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  const answers = blind.x.fetch;
  const t = openCexTrade(blind.env, { fetch: (async (url: string | URL | Request, init?: RequestInit) => (String(url).includes('/futures/positions') ? new Response('{}', { status: 500 }) : answers(url, init))) as typeof fetch, now: () => blind.clock.now, sleep: async () => undefined, lookupGapMs: 0, vault: blind.vault.side });
  assert.equal(why(await t.carryClose(ANN, { asset: 'ETH' })), 'unreachable');
  assert.equal(blind.x.creates().length, 1);
  // the close itself unknown: the vault sells nothing
  const lost = await world();
  await lost.on(ANN, CAPS);
  await lost.trade.carryOpen(ANN, { asset: 'ETH', usd: 60 });
  lost.x.faults.push({ on: 'create', kind: 'drop' });
  const u = await lost.trade.carryClose(ANN, { asset: 'ETH' });
  assert.deepEqual([u.state, lost.vault.calls.length], ['unknown', 1]);
});

/* ---------- an agent hired on the exchange ---------- */

const agent = (over: Partial<HiredAgent> = {}): HiredAgent => ({
  id: 'cex1', createdAt: NOON - 86_400_000, asset: 'ETH', perBuyUsd: 10, budgetUsd: 100, mode: 'auto', venue: 'cex', paused: false, fired: [], fills: [], log: [],
  source: { type: 'market', agentId: 'trend200:ETHUSDT-PERPETUAL', kind: 'position', rule: 'trend200', base: 'ETH' }, ...over,
});
/** The runner's world: a vault that must not be touched by an exchange agent, a signal, and the real trading side. */
function runnerDeps(w: World, signal: { now: Signal }, vault: { configured: boolean } = { configured: false }) {
  const vaultTrades: unknown[] = [];
  const deps: Deps = {
    status: async () => (vault.configured ? { configured: true, maxTradeUsdt: '50', holdings: [] } : { configured: false }),
    signal: async () => signal.now,
    trade: async (_o, req) => { vaultTrades.push(req); return { ok: true, txHash: '0xvault', explorerUrl: '', amountIn: String(req.amount), amountOut: String(req.amount / 3000), tokenIn: '', tokenOut: '', block: '1' }; },
    stop: async () => ({ ok: false, reason: 'no stop here' }),
    cex: w.trade.runner,
  };
  return { deps, vaultTrades };
}

test('an agent hired on the exchange buys and sells through the bounded orders, never the vault, with the same books', async () => {
  const w = await world();
  await w.on();
  const store = openStore();
  store.put(ANN, agent());
  const signal = { now: { kind: 'position', live: true } as Signal };
  const { deps, vaultTrades } = runnerDeps(w, signal);   // this wallet has no vault at all
  const state = newRunnerState();
  const had = console.log; console.log = () => undefined;
  try {
    const lines = await tick(store, deps, w.clock.now, state);
    assert.match(lines[0], /buy 10 ETH on the exchange: filled/);
    const c = createOf(w.x.creates()[0]);
    assert.deepEqual([c.symbol, c.side, c.type, c.timeInForce, c.price, c.quantity], ['ETHUSDT', 'BUY', 'LIMIT', 'IOC', '3015.00', '0.0033']);
    let h = store.list(ANN)[0];
    // 0.0033 ETH at the ask 3000.5 = 9.90165 → $9.90 on its books, as a vault fill would be
    assert.deepEqual([h.fills.length, h.fills[0].side, h.fills[0].qty, h.fills[0].usd, h.log.at(-1)?.k, h.venue], [1, 'buy', 0.0033, 9.9, 'filled', 'cex']);
    assert.deepEqual([book(h).qty, book(h).spent], [0.0033, 9.9]);
    assert.deepEqual(state.agents.get('cex1'), { at: w.clock.now, k: 'order', signal: signal.now, side: 'buy', amount: 10, ok: true, tx: undefined });
    assert.deepEqual([w.trade.orders(ANN)[0].via, w.trade.orders(ANN)[0].agent], ['agent', 'cex1']);
    // Changed on purpose (round 9, R1): holding $9.90 of its $100 budget with the signal still on, it buys the next
    // slice through the same bounded order (it used to hold at the first $10 until the signal flipped).
    await tick(store, deps, w.clock.now + 300_000, state);
    assert.equal(w.x.creates().length, 2, 'the signal still on: one more slice');
    const c2 = createOf(w.x.creates()[1]);
    assert.deepEqual([c2.side, c2.quantity], ['BUY', '0.0033']);
    h = store.list(ANN)[0];
    assert.equal(h.log.find((e) => e.k === 'asked' && e.order.side === 'buy' && e.order.why.k === 'signalOn' && e.order.why.held === 9.9)?.k, 'asked', 'the second order tops up what it holds');
    // the signal goes off: it sells all it holds, on the exchange
    signal.now = { kind: 'position', live: false };
    await tick(store, deps, w.clock.now + 600_000, state);
    const s = createOf(w.x.creates()[2]);
    assert.deepEqual([s.side, s.quantity, s.price], ['SELL', '0.0066', '2985.00']);
    h = store.list(ANN)[0];
    assert.deepEqual([h.fills.length, h.fills[2].side, h.fills[2].qty, book(h).qty], [3, 'sell', 0.0066, 0]);
    assert.equal(vaultTrades.length, 0, 'the vault was never asked');
    assert.deepEqual(state.owners.get(ANN.toLowerCase()), { at: w.clock.now + 600_000 }, 'a wallet with only exchange agents is not reported as an error for having no vault');
  } finally { console.log = had; }
});

test('it is skipped, with the reason in the runner’s status, while the server’s switch, the wallet’s switch or the key is missing', async () => {
  const cases: [string, Record<string, string | undefined>, (w: World) => Promise<unknown>, string][] = [
    ['the server’s switch is off', { MOA_CEX_TRADING: undefined }, async () => undefined, 'serverOff'],
    ['the wallet has not turned it on', {}, async () => undefined, 'walletOff'],
    ['the wallet turned it off again', {}, async (w) => { await w.on(); await w.post(ANN, 'trading', { on: false }); }, 'walletOff'],
    ['the key was disconnected', {}, async (w) => { await w.on(); await w.keyCall(ANN, 'disconnect'); }, 'walletOff'],
  ];
  for (const [what, env, prepare, reason] of cases) {
    const w = await world(env);
    await prepare(w);
    w.x.sent.length = 0;
    const store = openStore();
    store.put(ANN, agent());
    const { deps, vaultTrades } = runnerDeps(w, { now: { kind: 'position', live: true } });
    const state = newRunnerState();
    await tick(store, deps, w.clock.now, state);
    assert.deepEqual(state.agents.get('cex1'), { at: w.clock.now, k: 'paused', why: 'cex', cex: reason }, what);
    assert.deepEqual([w.x.sent.length, vaultTrades.length, store.list(ANN)[0].fills.length, store.list(ANN)[0].log.length], [0, 0, 0, 0], `${what}: nothing sent anywhere, and the agent is left as it was`);
  }
  // a runner that was given no exchange side at all skips it too, and never falls back to the vault
  const w = await world();
  const store = openStore();
  store.put(ANN, agent());
  const { deps, vaultTrades } = runnerDeps(w, { now: { kind: 'position', live: true } }, { configured: true });
  const state = newRunnerState();
  await tick(store, { ...deps, cex: undefined }, w.clock.now, state);
  assert.deepEqual([state.agents.get('cex1'), vaultTrades.length], [{ at: w.clock.now, k: 'paused', why: 'cex', cex: 'serverOff' }, 0]);
});

test('an exchange agent’s order stays inside the wallet’s limits, sells no more than the account holds, and an unknown outcome stops it', async () => {
  // the wallet's per-order limit sizes the buy
  const w = await world();
  await w.on(ANN, { maxOrderUsd: 6, maxDayUsd: 100 });
  const store = openStore();
  store.put(ANN, agent({ perBuyUsd: 40 }));
  const signal = { now: { kind: 'position', live: true } as Signal };
  const { deps } = runnerDeps(w, signal);
  const had = console.log; console.log = () => undefined;
  try {
    await tick(store, deps, w.clock.now);
    assert.equal(createOf(w.x.creates()[0]).quantity, '0.0019', '$6 at the limit 3015, not the agent’s $40');
    assert.ok(w.trade.orders(ANN)[0].usd! <= 6);

    // the exchange took its fee in the coin: the account holds a little less than the books say, and that is what is sold
    const f = await world();
    await f.on();
    f.x.spot.ETH = 0; f.x.feeRate = 0.001;
    const fs = openStore();
    fs.put(ANN, agent());
    const sig = { now: { kind: 'position', live: true } as Signal };
    const fd = runnerDeps(f, sig).deps;
    await tick(fs, fd, f.clock.now);
    assert.equal(book(fs.list(ANN)[0]).qty, 0.0033);
    assert.equal(f.x.spot.ETH, 0.0032967);
    sig.now = { kind: 'position', live: false };
    await tick(fs, fd, f.clock.now + 600_000);
    assert.equal(createOf(f.x.creates()[1]).quantity, '0.0032', 'what the account holds, on the step: not the 0.0033 on the books');
    assert.equal(fs.list(ANN)[0].fills[1].qty, 0.0032);

    // unknown: recorded as a failure of that order in its log, and the agent is paused until its owner has looked
    const u = await world();
    await u.on();
    const us = openStore();
    us.put(ANN, agent());
    const ud = runnerDeps(u, { now: { kind: 'position', live: true } }).deps;
    u.x.faults.push({ on: 'create', kind: 'drop' });
    const state = newRunnerState();
    await tick(us, ud, u.clock.now, state);
    const h = us.list(ANN)[0];
    assert.deepEqual([h.paused, h.fills.length, h.log.map((e) => e.k)], [true, 0, ['asked', 'failed', 'paused']]);
    const check = state.agents.get('cex1') as { k: string; ok: boolean; error: string };
    assert.deepEqual([check.k, check.ok], ['order', false]);
    assert.match(check.error, /^Outcome unknown: the exchange did not say what became of order moa\d+[0-9a-f]+\. Check the exchange\.$/);
    await tick(us, ud, u.clock.now + 300_000, state);
    assert.equal(u.x.creates().length, 1, 'paused: it does not try again by itself');
  } finally { console.log = had; }
});

test('a vault agent and an exchange agent of one wallet each trade in their own place', async () => {
  const w = await world();
  await w.on();
  const store = openStore();
  store.put(ANN, agent());
  store.put(ANN, agent({ id: 'dex1', venue: undefined }));
  const { deps, vaultTrades } = runnerDeps(w, { now: { kind: 'position', live: true } }, { configured: true });
  const had = console.log; console.log = () => undefined;
  try { await tick(store, deps, w.clock.now); } finally { console.log = had; }
  assert.equal(vaultTrades.length, 1);
  assert.equal(w.x.creates().length, 1);
  const byId = Object.fromEntries(store.list(ANN).map((h) => [h.id, h]));
  assert.deepEqual([byId.dex1.fills[0].txHash, byId.cex1.fills[0].txHash], ['0xvault', undefined]);
});
