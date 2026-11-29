// What Moa may send to the exchange to trade (server/cexOrders.ts), against the stand-in exchange
// (server/cexFake.ts): the signature as the documentation works it out, each order as the documentation describes
// it, every refusal as its own kind, that an order is sent once whatever happens to its answer, and that nothing
// but the listed calls can leave this module or server/cexTrade.ts (the requests and the source are both checked,
// and the checks are shown to catch a change that breaks them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXCHANGE_HOST, sign } from './cexExchange.ts';
import { decimalsOf, ensureIsolated1x, lastPrice, leverageOf, limitPrice, marginFree, newClientId, orderOf, PERP, placePerpIoc, placeSpotIoc, PUBLIC_PATHS, rulesBook, rulesOf, shortOf, signedForTest, signedQuery, signedUrl, SPOT, toStep, TRADE_CALLS, type OrdersDeps, type Placed } from './cexOrders.ts';
import { ALLOWED, badRequest, FAKE_INFO, fakeExchange, type FakeExchange, type Fault, type Sent } from './cexFake.ts';

// Made up for this test: not keys of any account.
const KEY = 'MoaTestKeyAAAA1111bbbb2222CCCC3333dddd4444EEEE5555ffff6666GGGG7777';
const SECRET = 'MoaTestSecretZZZZ9999yyyy8888XXXX7777wwww6666VVVV5555uuuu4444TTTT';
const CREDS = { key: KEY, secret: SECRET };
// The secret of the documentation's example (authentication-1): published, never a real account.
const DOC_SECRET = 'lH3ELTNiFxCQTmi9pPcWWikhsjO04Yoqw3euoHUuOLC3GYBW64ZqzQsiOEHXQS76';
const NOW = 1_800_000_000_000;

function world() {
  const x = fakeExchange({ key: KEY, secret: SECRET, now: () => NOW });
  const deps: OrdersDeps = { fetch: x.fetch, now: () => NOW, sleep: async () => undefined, lookupGapMs: 0 };
  return { x, deps };
}
const spot = (_x: FakeExchange, deps: OrdersDeps, over: Partial<Parameters<typeof placeSpotIoc>[0]> = {}) => placeSpotIoc({ symbol: 'BTCUSDT', side: 'BUY', qty: '0.00082', price: '60300.00', clientId: newClientId(NOW), ...over }, CREDS, deps);
const params = (s: Sent) => Object.fromEntries(s.query.entries());

/* ---------- the signature ---------- */

test('the signature and the address are the documentation’s worked example, character for character', () => {
  // Authentication, Example 1: a spot order in the query string
  const query = signedQuery([['symbol', 'ETHBTC'], ['side', 'BUY'], ['type', 'LIMIT'], ['timeInForce', 'GTC'], ['quantity', '1'], ['price', '0.1']], 1538323200000, 5000);
  assert.equal(query, 'symbol=ETHBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1538323200000');
  assert.equal(sign(DOC_SECRET, query), '5f2750ad7589d1d40757a55342e621a44037dad23b5128cc70e18ec1d1c3f4c6');
  assert.equal(signedUrl('/api/v1/spot/order', query, DOC_SECRET),
    'https://api-glb.hashkey.com/api/v1/spot/order?symbol=ETHBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1538323200000&signature=5f2750ad7589d1d40757a55342e621a44037dad23b5128cc70e18ec1d1c3f4c6');
  // nothing that would need escaping can get into the signed string
  for (const bad of ['a b', 'x&y=1', 'x=y', '', 'é', 'a/b', 'x'.repeat(65)]) assert.throws(() => signedQuery([['symbol', bad]], NOW), /not a plain exchange parameter/, bad);
});

test('the stand-in checks what the exchange checks: the key, the signature, the clock', async () => {
  const { x, deps } = world();
  const call = (creds: typeof CREDS, d: OrdersDeps = deps) => signedForTest(['GET', '/api/v1/futures/balance'], [], creds, d);
  assert.equal((await call(CREDS))?.status, 200);
  assert.deepEqual((await call({ key: 'someone-else', secret: SECRET }))?.data, { code: '0102', msg: 'Invalid APIKey' });
  assert.deepEqual((await call({ key: KEY, secret: 'not-the-secret' }))?.data, { code: '0001', msg: 'Incorrect signature' });
  // "timestamp < serverTime + 1000 && serverTime - timestamp <= recvWindow"
  assert.equal(((await call(CREDS, { ...deps, now: () => NOW - 5_001 }))?.data as { code: string }).code, '-1021');
  assert.equal(((await call(CREDS, { ...deps, now: () => NOW + 1_000 }))?.data as { code: string }).code, '-1021');
  assert.equal((await call(CREDS, { ...deps, now: () => NOW - 5_000 }))?.status, 200);
  assert.equal(x.strays.length, 0);
});

/* ---------- steps, minimums, the price bound ---------- */

test('a value is put on a symbol’s step in whole numbers: down for a quantity, down or up for a price', () => {
  assert.deepEqual(['0.001', '1', '0.10', '0.00001', '5', '0.0001000'].map(decimalsOf), [3, 0, 1, 5, 0, 4]);
  assert.deepEqual(['0', '-1', 'abc', '', '1e-3'].map(decimalsOf), [null, null, null, null, null]);
  assert.equal(toStep(0.000829187, '0.00001', 'down'), '0.00082');
  assert.equal(toStep(0.07, '0.00001', 'down'), '0.07000', 'a number that is already on the step stays there (0.07 is not exact in binary)');
  assert.equal(toStep(0.3, '0.1', 'down'), '0.3');
  assert.equal(toStep(0.1 + 0.2, '0.1', 'down'), '0.3', 'rounding noise far below the step does not push it a step down');
  assert.equal(toStep(0.1 + 0.2, '0.1', 'up'), '0.3', '…or a step up');
  assert.equal(toStep(60335.46645, '0.01', 'down'), '60335.46');
  assert.equal(toStep(59735.11355, '0.01', 'up'), '59735.12');
  assert.equal(toStep(59700, '0.01', 'up'), '59700.00');
  assert.equal(toStep(624.99, '5', 'down'), '620');
  assert.equal(toStep(0.0000099, '0.00001', 'down'), '0.00000', 'under one step rounds to nothing');
  assert.equal(toStep(12.345, '0.01', 'down'), '12.34');
  for (const [v, step] of [[NaN, '0.01'], [-1, '0.01'], [Infinity, '0.01'], [1, '0'], [1, 'x'], [1e13, '0.01']] as const) assert.equal(toStep(v, step, 'down'), null);
});

test('the limit is never further than the bound from the last price, whichever way the tick rounds', () => {
  for (const [last, tick] of [[60035.29, '0.01'], [60000, '0.01'], [3000.07, '0.01'], [0.0799, '0.0001'], [60008.6, '0.1'], [1.23456, '0.0001']] as const) {
    const buy = Number(limitPrice(last, 'buy', 0.005, tick)), sell = Number(limitPrice(last, 'sell', 0.005, tick));
    // (the tolerance is for this test's own multiplication: 60000 × 1.005 is 60299.99999999999 in binary)
    assert.ok(buy <= last * 1.005 + 1e-8 && buy > last * 1.005 - Number(tick), `${last}: buy limit ${buy}`);
    assert.ok(sell >= last * 0.995 - 1e-8 && sell < last * 0.995 + Number(tick), `${last}: sell limit ${sell}`);
  }
  assert.equal(limitPrice(60035.29, 'buy', 0.005, '0.01'), '60335.46');
  assert.equal(limitPrice(60035.29, 'sell', 0.005, '0.01'), '59735.12');
  assert.equal(limitPrice(0.0799, 'buy', 0.005, '0.0001'), '0.0802', '0.0803 would be past the bound (0.08030 is the bound exactly at 0.0799 × 1.005 = 0.0802995)');
});

test('the rules are read from the exchange’s own symbol list, only for the five symbols, and only when complete', () => {
  const r = rulesOf(FAKE_INFO);
  assert.deepEqual(Object.keys(r).sort(), ['BTCUSDT', 'BTCUSDT-PERPETUAL', 'ETHUSDT', 'ETHUSDT-PERPETUAL', 'HSKUSDT'], 'SOLUSDT is listed by the exchange and not traded by Moa');
  assert.deepEqual(r.BTCUSDT, { symbol: 'BTCUSDT', trading: true, tick: '0.01', step: '0.00001', minQty: 0.00001, maxQty: 8, minUsd: 1 });
  assert.deepEqual(r.HSKUSDT, { symbol: 'HSKUSDT', trading: true, tick: '0.0001', step: '0.01', minQty: 5, maxQty: 1_000_000, minUsd: 5 });
  assert.deepEqual(r['ETHUSDT-PERPETUAL'], { symbol: 'ETHUSDT-PERPETUAL', trading: true, tick: '0.01', step: '0.001', minQty: 0.001, maxQty: 40, minUsd: 0, mult: 0.001 });
  assert.equal(SPOT.HSK, 'HSKUSDT');
  assert.equal('HSK' in PERP, false, 'HSK has no perpetual');
  const change = (f: (info: typeof FAKE_INFO) => void) => { const info = structuredClone(FAKE_INFO); f(info); return rulesOf(info); };
  assert.equal(change((i) => { i.symbols[0].status = 'HALT'; }).BTCUSDT.trading, false);
  assert.equal(change((i) => { i.symbols[0].filters.shift(); }).BTCUSDT, undefined, 'no tick: no rules');
  assert.equal(change((i) => { (i.symbols[0].filters[1] as { stepSize?: string }).stepSize = 'abc'; }).BTCUSDT, undefined);
  assert.equal(change((i) => { i.symbols[0].filters.splice(2, 1); }).BTCUSDT, undefined, 'no minimum: no rules');
  // a contract whose lot step is not one contract would make "whole contracts" mean something else: no rules
  assert.equal(change((i) => { i.contracts[0].contractMultiplier = '0.01'; })['BTCUSDT-PERPETUAL'], undefined);
  assert.equal(change((i) => { delete (i.contracts[0] as { contractMultiplier?: string }).contractMultiplier; })['BTCUSDT-PERPETUAL'], undefined);
  assert.deepEqual(rulesOf(null), {});
  assert.deepEqual(rulesOf({ symbols: 'x', contracts: [null, 5, { symbol: 'BTCUSDT-PERPETUAL' }] }), {});
});

test('the rules are read once and reused for ten minutes; the last price is read from the public ticker, for a listed symbol only', async () => {
  const { x } = world();
  let clock = NOW;
  const deps: OrdersDeps = { fetch: x.fetch, now: () => clock };
  const book = rulesBook(deps);
  assert.equal((await book('BTCUSDT'))?.tick, '0.01');
  assert.equal((await book('ETHUSDT-PERPETUAL'))?.mult, 0.001);
  assert.equal(await book('SOLUSDT'), null);
  assert.equal(x.count('GET', '/api/v1/exchangeInfo'), 1);
  clock += 10 * 60_000;
  await book('BTCUSDT');
  assert.equal(x.count('GET', '/api/v1/exchangeInfo'), 2);
  assert.deepEqual(await lastPrice('BTCUSDT', deps), { price: 60000, text: '60000.00' });
  assert.deepEqual(await lastPrice('ETHUSDT-PERPETUAL', deps), { price: 3000, text: '3000.00' });
  const before = x.sent.length;
  assert.equal(await lastPrice('DOGEUSDT', deps), null);
  assert.equal(x.sent.length, before, 'a symbol Moa does not trade is not even asked for');
  x.books.BTCUSDT.last = '0';
  assert.equal(await lastPrice('BTCUSDT', deps), null, 'a price of zero is not a price');
  // the public calls carry no key and no signature
  for (const s of x.sent) { assert.equal(s.headers['X-HK-APIKEY'], undefined); assert.equal(s.query.has('signature'), false); assert.equal(s.method, 'GET'); }
  const down: OrdersDeps = { fetch: (async () => { throw new Error('down'); }) as unknown as typeof fetch };
  assert.equal(await rulesBook(down)('BTCUSDT'), null);
  assert.equal(await lastPrice('BTCUSDT', down), null);
});

/* ---------- a spot order ---------- */

test('a spot order is one LIMIT order with IOC, as the documentation writes it, then one look-up by its client id', async () => {
  const { x, deps } = world();
  const clientId = newClientId(NOW);
  assert.match(clientId, /^moa1800000000000[0-9a-f]{16}$/, 'letters and digits only');
  const r = await spot(x, deps, { clientId });
  assert.deepEqual(r, { state: 'done', orderId: '1700000000000000000', status: 'FILLED', filledQty: '0.00082', avgPrice: '60010', quote: '49.2082', side: 'BUY' });
  assert.deepEqual(x.sent.map((s) => `${s.method} ${s.path}`), ['POST /api/v1.1/spot/order', 'GET /api/v1/spot/order']);
  const [create, query] = x.sent;
  assert.deepEqual(Object.keys(params(create)), ['symbol', 'side', 'type', 'timeInForce', 'quantity', 'price', 'newClientOrderId', 'recvWindow', 'timestamp', 'signature']);
  assert.deepEqual(params(create), { symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', timeInForce: 'IOC', quantity: '0.00082', price: '60300.00', newClientOrderId: clientId, recvWindow: '5000', timestamp: String(NOW), signature: params(create).signature });
  assert.deepEqual(Object.keys(params(query)), ['origClientOrderId', 'recvWindow', 'timestamp', 'signature']);
  assert.equal(params(query).origClientOrderId, clientId);
  for (const s of x.sent) {
    assert.equal(new URL(s.url).origin, EXCHANGE_HOST);
    assert.equal(s.headers['X-HK-APIKEY'], KEY);
    assert.equal(s.body, undefined, 'everything is in the query string');
    assert.equal(s.redirect, 'error', 'the key never follows a redirect');
    assert.ok(!s.url.includes(SECRET) && !JSON.stringify(s.headers).includes(SECRET), 'the secret itself is never sent');
  }
  // the account moved as the fill says: 0.00082 BTC bought at the ask
  assert.equal(x.spot.BTC, 0.50082);
  assert.equal(x.spot.USDT, 1000 - 49.2082);
});

test('what fills at once fills, the rest is cancelled: all, part, or none', async () => {
  const { x, deps } = world();
  x.books.BTCUSDT.askQty = 0.0005;
  const part = await spot(x, deps);
  assert.deepEqual([part.state, (part as { status: string }).status, (part as { filledQty: string }).filledQty], ['done', 'PARTIALLY_CANCELED', '0.0005']);
  const none = await spot(x, deps);   // the level is empty now
  assert.deepEqual(none, { state: 'done', orderId: '1700000000000000001', status: 'CANCELED', filledQty: '0', side: 'BUY' });
  // a limit under the ask fills nothing: the bound holds
  x.books.BTCUSDT.askQty = 5;
  const under = await spot(x, deps, { price: '60009.99' });
  assert.deepEqual([under.state, (under as { status: string }).status, (under as { filledQty: string }).filledQty], ['done', 'CANCELED', '0']);
  const sell = await spot(x, deps, { side: 'SELL', price: '59700.00', qty: '0.00100' });
  assert.deepEqual([(sell as { status: string }).status, (sell as { avgPrice?: string }).avgPrice, (sell as { quote?: string }).quote], ['FILLED', '59990', '59.99']);
  assert.equal(x.creates().every((s) => s.query.get('type') === 'LIMIT' && s.query.get('timeInForce') === 'IOC'), true, 'never a market order, never one that rests');
});

test('only the three spot pairs and BUY or SELL can be asked for', async () => {
  const { x, deps } = world();
  for (const over of [{ symbol: 'SOLUSDT' }, { symbol: 'BTCUSDT-PERPETUAL' }, { side: 'SELL_OPEN' }, { symbol: '' }]) assert.throws(() => void spot(x, deps, over as never), /not a spot order Moa sends/);
  assert.equal(x.sent.length, 0);
});

test('each thing the exchange says no to is its own kind, and a no is final: one request, no look-up, no second try', async () => {
  const cases: [Fault | ((x: FakeExchange) => void), Placed][] = [
    [(x) => { x.spot.USDT = 1; }, { state: 'refused', why: 'insufficient', code: '0401' }],
    [{ on: 'create', kind: 'code', code: '0102', msg: 'Invalid APIKey' }, { state: 'refused', why: 'key', code: '0102' }],
    [{ on: 'create', kind: 'code', code: '0103', msg: 'APIKey expired' }, { state: 'refused', why: 'expired', code: '0103' }],
    [{ on: 'create', kind: 'code', code: '0001', msg: 'Incorrect signature' }, { state: 'refused', why: 'secret', code: '0001' }],
    [{ on: 'create', kind: 'code', code: '0001', msg: "Required field 'quantity' missing or invalid" }, { state: 'refused', why: 'rejected', code: '0001' }],
    [{ on: 'create', kind: 'code', code: '0202', msg: 'Invalid IP' }, { state: 'refused', why: 'ip', code: '0202' }],
    [{ on: 'create', kind: 'code', code: '-1021' }, { state: 'refused', why: 'clock', code: '-1021' }],
    [{ on: 'create', kind: 'code', code: '-1005', msg: 'No permission' }, { state: 'refused', why: 'permission', code: '-1005' }],
    // the documentation's own example for a read-only key on an order endpoint
    [{ on: 'create', kind: 'code', code: '-1020', msg: 'Unsupported operation' }, { state: 'refused', why: 'permission', code: '-1020' }],
    [{ on: 'create', kind: 'code', code: '-2023', msg: 'Need to pass KYC verification' }, { state: 'refused', why: 'permission', code: '-2023' }],
    [{ on: 'create', kind: 'code', code: '0003', msg: 'Rate limit exceeded' }, { state: 'refused', why: 'busy', code: '0003' }],
    [{ on: 'create', kind: 'code', code: '-1015' }, { state: 'refused', why: 'busy', code: '-1015' }],
    [{ on: 'create', kind: 'http', status: 429 }, { state: 'refused', why: 'busy' }],
    [{ on: 'create', kind: 'http', status: 418 }, { state: 'refused', why: 'busy' }],
    [{ on: 'create', kind: 'code', code: '-1140' }, { state: 'refused', why: 'tooSmall', code: '-1140' }],
    [{ on: 'create', kind: 'code', code: '-1136' }, { state: 'refused', why: 'tooSmall', code: '-1136' }],
    [{ on: 'create', kind: 'code', code: '-1135' }, { state: 'refused', why: 'tooLarge', code: '-1135' }],
    [{ on: 'create', kind: 'code', code: '0209' }, { state: 'refused', why: 'price', code: '0209' }],
    [{ on: 'create', kind: 'code', code: '-1119' }, { state: 'refused', why: 'price', code: '-1119' }],
    [{ on: 'create', kind: 'code', code: '-1151' }, { state: 'refused', why: 'halted', code: '-1151' }],
    [{ on: 'create', kind: 'code', code: '-2030', msg: 'Insufficient margin' }, { state: 'refused', why: 'insufficient', code: '-2030' }],
    [{ on: 'create', kind: 'code', code: '-1127' }, { state: 'refused', why: 'insufficient', code: '-1127' }],
    [{ on: 'create', kind: 'code', code: '-2051', msg: 'Create order rejected' }, { state: 'refused', why: 'rejected', code: '-2051' }],
  ];
  for (const [how, want] of cases) {
    const { x, deps } = world();
    if (typeof how === 'function') how(x); else x.faults.push(how);
    assert.deepEqual(await spot(x, deps), want, JSON.stringify(how));
    assert.equal(x.sent.length, 1, `${JSON.stringify(want)}: one request in all`);
    assert.equal(x.orders.size, 0);
  }
  // the stand-in's own checks arrive as the documented codes too
  const { x, deps } = world();
  assert.deepEqual(await spot(x, deps, { price: '60300.001' }), { state: 'refused', why: 'price', code: '0209' });
  assert.deepEqual(await spot(x, deps, { qty: '0.000001' }), { state: 'refused', why: 'rejected', code: '-1137' });
  assert.deepEqual(await spot(x, deps, { qty: '0.00001', price: '60300.00' }), { state: 'refused', why: 'tooSmall', code: '-1140' });
});

/* ---------- an order is sent once ---------- */

test('a lost answer is never followed by a second order: it is looked up by its client id, and found when it was placed', async () => {
  // In every one of these the exchange DID place the order and the answer did not say so.
  const lost: Fault[] = [
    { on: 'create', kind: 'lost' },
    { on: 'create', kind: 'http', status: 500, done: true },
    { on: 'create', kind: 'http', status: 502, done: true },
    { on: 'create', kind: 'http', status: 504, done: true },
    { on: 'create', kind: 'code', code: '-1007', msg: 'Timeout waiting for response from server', done: true },
    { on: 'create', kind: 'code', code: '-1006', msg: 'Execution status unknown', done: true },
    { on: 'create', kind: 'code', code: '-1146', msg: 'Order creation timeout', done: true },
    { on: 'create', kind: 'code', code: '-1000', msg: 'An unknown error occurred while processing the request', done: true },
    { on: 'create', kind: 'code', code: '-1001', msg: 'Internal error', done: true },
    { on: 'create', kind: 'code', code: '-98765', msg: 'a code nobody documented', done: true },
  ];
  for (const fault of lost) {
    const { x, deps } = world();
    x.faults.push(fault);
    const r = await spot(x, deps);
    assert.deepEqual([r.state, (r as { status?: string }).status, (r as { filledQty?: string }).filledQty], ['done', 'FILLED', '0.00082'], JSON.stringify(fault));
    assert.equal(x.creates().length, 1, 'one create');
    assert.equal(x.orders.size, 1, 'one order at the exchange');
    assert.equal(x.spot.BTC, 0.50082, 'bought once');
  }
});

test('when the order cannot be found either, the outcome is unknown: never "refused", never "filled", and still only one order sent', async () => {
  // Here the exchange did NOT place it; Moa cannot know that for sure, and says so.
  const open: Fault[] = [
    { on: 'create', kind: 'drop' },
    { on: 'create', kind: 'http', status: 500 },
    { on: 'create', kind: 'http', status: 503 },
    { on: 'create', kind: 'code', code: '-1007' },
    { on: 'create', kind: 'code', code: '-1006' },
    { on: 'create', kind: 'code', code: '-1146' },
    { on: 'create', kind: 'code', code: '-1149', msg: 'Order creation failed' },
    { on: 'create', kind: 'code', code: '-1141', msg: 'Duplicate order' },
    { on: 'create', kind: 'code', code: '-98765' },
    { on: 'create', kind: 'http', status: 403 },
  ];
  for (const fault of open) {
    const { x, deps } = world();
    x.faults.push(fault);
    assert.deepEqual(await spot(x, deps), { state: 'unknown', seen: 'notFound' }, JSON.stringify(fault));
    assert.equal(x.creates().length, 1, 'one create, whatever came back');
    assert.equal(x.count('GET', '/api/v1/spot/order'), 4, 'four look-ups');
    assert.equal(x.count('DELETE', '/api/v1/spot/order'), 0);
  }
  // the exchange does not answer the look-ups either
  const { x, deps } = world();
  x.faults.push({ on: 'create', kind: 'lost' }, ...Array.from({ length: 4 }, (): Fault => ({ on: 'query', kind: 'drop' })));
  assert.deepEqual(await spot(x, deps), { state: 'unknown', seen: 'noAnswer' });
  assert.equal(x.creates().length, 1);
  assert.equal(x.orders.size, 1, 'it was placed; Moa could not see it and did not guess');
  // an empty answer to the look-up (the documentation's own example of "does not exist") is not read as "not there"
  const y = world();
  y.x.lookupEmpty = true;
  y.x.faults.push({ on: 'create', kind: 'drop' });
  assert.deepEqual(await spot(y.x, y.deps), { state: 'unknown', seen: 'noAnswer' });
  // an answer that is not the order (another client id) is not taken for it
  assert.equal(orderOf({ clientOrderId: 'someone-elses', orderId: '1', status: 'FILLED', executedQty: '1' }, 'mine'), null);
  assert.equal(orderOf({ clientOrderId: 'mine', orderId: 'DROP TABLE', status: 'FILLED', executedQty: '1' }, 'mine'), null);
  assert.equal(orderOf({ clientOrderId: 'mine', orderId: '1', status: 'FILLED', executedQty: 'lots' }, 'mine'), null);
});

test('a create answer that only acknowledges is not taken as the result; the look-up is', async () => {
  const { x, deps } = world();
  x.ackNew = true;
  const r = await spot(x, deps);
  assert.deepEqual([r.state, (r as { status: string }).status, (r as { filledQty: string }).filledQty, (r as { avgPrice?: string }).avgPrice], ['done', 'FILLED', '0.00082', '60010']);
  assert.equal(x.creates().length, 1);
});

test('an order that still shows open is asked to be cancelled once; if it stays open the outcome is unknown, with what was seen', async () => {
  const { x, deps } = world();
  x.stuck = true;
  const cancelled = await spot(x, deps);
  assert.deepEqual([cancelled.state, (cancelled as { status: string }).status, (cancelled as { filledQty: string }).filledQty], ['done', 'CANCELED', '0']);
  assert.deepEqual(x.sent.map((s) => s.method), ['POST', 'GET', 'GET', 'DELETE', 'GET']);
  assert.equal(x.sent[3].query.get('clientOrderId'), x.sent[0].query.get('newClientOrderId'));

  const z = world();
  z.x.stuck = true; z.x.cancelWorks = false;
  const open = await spot(z.x, z.deps);
  assert.deepEqual([open.state, (open as { seen: string }).seen, (open as { status?: string }).status, (open as { filledQty?: string }).filledQty], ['unknown', 'open', 'NEW', '0']);
  assert.equal(z.x.creates().length, 1);
  assert.equal(z.x.count('DELETE', '/api/v1/spot/order'), 1, 'asked to cancel once, not again');
  assert.equal(z.x.count('GET', '/api/v1/spot/order'), 4);
});

/* ---------- the perpetual ---------- */

const perp = (_x: FakeExchange, deps: OrdersDeps, over: Partial<Parameters<typeof placePerpIoc>[0]> = {}) => placePerpIoc({ symbol: 'ETHUSDT-PERPETUAL', side: 'SELL_OPEN', contracts: 20, price: '2985.00', clientId: newClientId(NOW), ...over }, CREDS, deps);

test('a short is opened with SELL_OPEN and closed with BUY_CLOSE: LIMIT at a price, IOC, whole contracts', async () => {
  const { x, deps } = world();
  x.futures.set['ETHUSDT-PERPETUAL'] = { leverage: 1, marginType: 'ISOLATED' };
  const opened = await perp(x, deps);
  assert.deepEqual(opened, { state: 'done', orderId: '1700000000000000000', status: 'FILLED', filledQty: '20', avgPrice: '2999.8', leverage: '1', side: 'SELL_OPEN' });
  assert.deepEqual(x.sent.map((s) => `${s.method} ${s.path}`), ['POST /api/v1/futures/order'], 'the answer carries the average price: no look-up needed');
  const c = params(x.sent[0]);
  assert.deepEqual(Object.keys(c), ['symbol', 'side', 'type', 'priceType', 'timeInForce', 'quantity', 'price', 'clientOrderId', 'recvWindow', 'timestamp', 'signature']);
  assert.deepEqual([c.symbol, c.side, c.type, c.priceType, c.timeInForce, c.quantity, c.price], ['ETHUSDT-PERPETUAL', 'SELL_OPEN', 'LIMIT', 'INPUT', 'IOC', '20', '2985.00']);
  assert.deepEqual(x.futures.short, { 'ETHUSDT-PERPETUAL': 20 });
  assert.deepEqual(x.futures.long, {}, 'no long was opened');
  // 20 contracts = 0.02 ETH at 2999.8 = 59.996 USDT of margin at 1x
  assert.equal(x.futures.usdt, 500 - 59.996);
  assert.deepEqual(await shortOf('ETHUSDT-PERPETUAL', CREDS, deps), { contracts: 20, available: 20, leverage: 1, marginType: 'ISOLATED' });

  const closed = await perp(x, deps, { side: 'BUY_CLOSE', contracts: 20, price: '3015.00' });
  assert.deepEqual([closed.state, (closed as { status: string }).status, (closed as { filledQty: string }).filledQty, (closed as { avgPrice?: string }).avgPrice], ['done', 'FILLED', '20', '3000.2']);
  assert.deepEqual(x.futures.short, { 'ETHUSDT-PERPETUAL': 0 });
  assert.deepEqual(await shortOf('ETHUSDT-PERPETUAL', CREDS, deps), { contracts: 0, available: 0 });
  // closing more than the short holds is refused by the exchange; it cannot turn into a long
  assert.deepEqual(await perp(x, deps, { side: 'BUY_CLOSE', contracts: 1, price: '3015.00' }), { state: 'refused', why: 'insufficient', code: '-1127' });
  assert.deepEqual(x.futures.long, {});
  // a look-up of a perpetual order names its type, as the documentation requires
  x.ackNew = true;
  await perp(x, deps);
  const look = x.sent.filter((s) => s.method === 'GET' && s.path === '/api/v1/futures/order').at(-1)!;
  assert.deepEqual([look.query.get('type'), look.query.has('clientOrderId')], ['LIMIT', true]);
});

test('there is no way to open a long, close a long, send part of a contract or another symbol', async () => {
  const { x, deps } = world();
  for (const over of [{ side: 'BUY_OPEN' }, { side: 'SELL_CLOSE' }, { side: 'BUY' }, { contracts: 0 }, { contracts: 1.5 }, { contracts: -3 }, { contracts: NaN }, { symbol: 'HSKUSDT-PERPETUAL' }, { symbol: 'BTCUSDT' }]) {
    assert.throws(() => void perp(x, deps, over as never), /not a perpetual order Moa sends/, JSON.stringify(over));
  }
  assert.equal(x.sent.length, 0);
});

test('1x isolated is set and then read back from the exchange; only its own answer counts', async () => {
  const { x, deps } = world();
  const S = 'BTCUSDT-PERPETUAL';
  assert.deepEqual(await leverageOf(S, CREDS, deps), { leverage: 5, marginType: 'CROSS' }, 'as an account starts');
  x.sent.length = 0;
  assert.deepEqual(await ensureIsolated1x(S, CREDS, deps), { ok: true });
  assert.deepEqual(x.sent.map((s) => `${s.method} ${s.path}`), ['GET /api/v1/futures/leverage', 'POST /api/v1/futures/marginType', 'POST /api/v1/futures/leverage', 'GET /api/v1/futures/leverage']);
  assert.deepEqual([x.sent[1].query.get('marginType'), x.sent[2].query.get('leverage')], ['ISOLATED', '1']);
  assert.deepEqual(x.futures.set[S], { leverage: 1, marginType: 'ISOLATED' });
  // already so: one read, nothing set
  x.sent.length = 0;
  assert.deepEqual(await ensureIsolated1x(S, CREDS, deps), { ok: true });
  assert.deepEqual(x.sent.map((s) => s.method), ['GET']);
  // the exchange would not change it: not confirmed, with what it still says
  x.futures.set[S] = { leverage: 5, marginType: 'CROSS' };
  x.leverageLocked = true;
  assert.deepEqual(await ensureIsolated1x(S, CREDS, deps), { ok: false, seen: { leverage: 5, marginType: 'CROSS' } });
  x.futures.set[S] = { leverage: 1, marginType: 'CROSS' };
  assert.deepEqual(await ensureIsolated1x(S, CREDS, deps), { ok: false, seen: { leverage: 1, marginType: 'CROSS' } }, '1x but not isolated is not enough');
  x.futures.set[S] = { leverage: 2, marginType: 'ISOLATED' };
  assert.deepEqual(await ensureIsolated1x(S, CREDS, deps), { ok: false, seen: { leverage: 2, marginType: 'ISOLATED' } });
  // no answer: not confirmed, and nothing was set blind
  const down: OrdersDeps = { fetch: (async () => { throw new Error('down'); }) as unknown as typeof fetch };
  assert.deepEqual(await ensureIsolated1x(S, CREDS, down), { ok: false, seen: null });
  assert.equal(await shortOf(S, CREDS, down), null);
  assert.equal(await marginFree(CREDS, down), null);
  assert.equal(await marginFree(CREDS, deps), 500);
});

/* ---------- nothing else can leave ---------- */

/** What is wrong with a source file, if anything. Comments are not code and are left out. */
function badSource(file: string, src: string): string[] {
  const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  const fetches = (code.match(/\bfetch\)?\(/g) ?? []).length, want = file === 'cexOrders.ts' ? 2 : 0;
  if (fetches !== want) out.push(`${fetches} calls to fetch, not ${want}`);
  if (/\bbody:/.test(code)) out.push('a request body');
  if (/method:\s*['"`](?!GET['"`])/.test(code)) out.push('a request method written outside the list');
  const listed = [...TRADE_CALLS.map(([, p]) => p as string), ...PUBLIC_PATHS];
  for (const m of code.matchAll(/['"`]((?:\/api\/v[\d.]+|\/quote|\/openapi)\/[^'"`?]*)/g)) if (!listed.includes(m[1])) out.push(`${m[1]} is not on the list`);
  if (/withdraw|transfer|deposit|sub-?account|checkApiKey|listenKey|coinInfo|chainType/i.test(code)) out.push('names something Moa must never do at the exchange');
  if (/['"`]MARKET(_OF_BASE)?['"`]/.test(code)) out.push('a market order');
  if (/['"`](BUY_OPEN|SELL_CLOSE)['"`]/.test(code)) out.push('a side that opens or closes a long');
  if (/['"`](GTC|FOK|LIMIT_MAKER)['"`]/.test(code)) out.push('an order that is not IOC');
  return out;
}

test('only the listed calls can carry a key: create, query and cancel for spot and the perpetual, and what a 1x short needs', async () => {
  assert.deepEqual(TRADE_CALLS.map(([m, p]) => `${m} ${p}`), ALLOWED);
  assert.deepEqual([...PUBLIC_PATHS], ['/api/v1/exchangeInfo', '/quote/v1/ticker/price']);
  const { x, deps } = world();
  // calls that move money out, between accounts, or touch keys and other accounts (from the exchange's own reference),
  // and listed paths with another method: all refused before anything is sent
  const others: [string, string][] = [
    ['POST', '/api/v1/account/withdraw'], ['GET', '/api/v1/account/withdrawOrders'], ['POST', '/api/v1/account/assetTransfer'], ['GET', '/api/v1/account/deposit/address'],
    ['GET', '/api/v1/account/checkApiKey'], ['GET', '/api/v1/account/type'], ['GET', '/api/v1/account'], ['POST', '/api/v1/account'], ['GET', '/api/v1/spot/subAccount/openOrders'],
    ['POST', '/api/v1/spot/batchOrders'], ['DELETE', '/api/v1/spot/openOrders'], ['POST', '/api/v1/spot/order'], ['PUT', '/api/v1/spot/order'], ['POST', '/api/v1/spot/orderTest'],
    ['POST', '/api/v1/futures/batchOrders'], ['DELETE', '/api/v1/futures/batchOrders'], ['POST', '/api/v1/futures/position/trading-stop'], ['POST', '/api/v1/futures/positionMargin'],
    ['DELETE', '/api/v1/futures/leverage'], ['POST', '/api/v1/futures/positions'], ['POST', '/api/v1/futures/balance'], ['POST', '/api/v1/userDataStream'],
    ['POST', '/api/v1.1/spot/order/../../v1/account/withdraw'], ['post', '/api/v1.1/spot/order'], ['GET', ''], ['', '/api/v1/spot/order'],
  ];
  for (const call of others) await assert.rejects(signedForTest(call, [], CREDS, deps), /not an allowed exchange call/, call.join(' '));
  assert.equal(x.sent.length, 0);
});

test('every request of a whole session is an allowed call to the exchange’s host, with no body: checked request by request', async () => {
  const { x, deps } = world();
  const book = rulesBook(deps);
  await book('BTCUSDT'); await lastPrice('BTCUSDT', deps);
  await spot(x, deps);
  x.faults.push({ on: 'create', kind: 'drop' }); await spot(x, deps);
  x.stuck = true; await spot(x, deps); x.stuck = false;
  await ensureIsolated1x('ETHUSDT-PERPETUAL', CREDS, deps);
  await marginFree(CREDS, deps);
  await perp(x, deps);
  x.ackNew = true; await perp(x, deps, { side: 'BUY_CLOSE', contracts: 20, price: '3015.00' }); x.ackNew = false;
  x.stuck = true; await perp(x, deps); x.stuck = false;
  await shortOf('ETHUSDT-PERPETUAL', CREDS, deps);
  assert.ok(x.sent.length > 20);
  for (const s of x.sent) assert.equal(badRequest(s), null, `${s.method} ${s.path}`);
  assert.equal(x.strays.length, 0);
  assert.deepEqual([...new Set(x.sent.map((s) => `${s.method} ${s.path}`))].sort(), [...ALLOWED, 'GET /api/v1/exchangeInfo', 'GET /quote/v1/ticker/price'].sort(), 'and every listed call was exercised');
  // the check itself catches what it is there for
  const good = x.creates()[0];
  const bent = (over: Partial<Sent>, q: Record<string, string> = {}) => { const query = new URLSearchParams(good.query); for (const [k, v] of Object.entries(q)) query.set(k, v); return badRequest({ ...good, query, ...over }); };
  assert.equal(bent({}), null);
  assert.match(bent({ path: '/api/v1/account/withdraw' }) ?? '', /not an allowed call/);
  assert.match(bent({ method: 'PUT' }) ?? '', /not an allowed call/);
  assert.match(bent({ url: good.url.replace('api-glb.hashkey.com', 'api-glb.hashkey.com.evil.example') }) ?? '', /another host/);
  assert.match(bent({ body: 'symbol=BTCUSDT' }) ?? '', /a body/);
  assert.match(bent({ redirect: 'follow' }) ?? '', /redirect/);
  assert.match(bent({}, { type: 'MARKET' }) ?? '', /not a priced IOC limit order/);
  assert.match(bent({}, { timeInForce: 'GTC' }) ?? '', /not a priced IOC limit order/);
  assert.match(bent({ path: '/api/v1/futures/order' }, { priceType: 'MARKET' }) ?? '', /not a priced IOC limit order/);
  assert.match(bent({ headers: {}, path: '/api/v1/spot/order', method: 'GET' }) ?? '', /not an allowed call/, 'a public call can only be one of the two public paths');
});

test('the source itself: two places call fetch, every exchange path written anywhere is on the list, and nothing names a market order, a long, or moving money', () => {
  const read = (file: string) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
  for (const file of ['cexOrders.ts', 'cexTrade.ts']) assert.deepEqual(badSource(file, read(file)), [], file);
  // the check itself catches what it is there for: each of these one-line changes to the real source fails it
  const src = read('cexOrders.ts');
  const broken: [string, (s: string) => string, RegExp][] = [
    ['a path that moves money out', (s) => s.replace("['GET', '/api/v1/futures/balance'],", "['GET', '/api/v1/futures/balance'],\n  ['POST', '/api/v1/account/withdraw'],"), /is not on the list|must never do/],
    ['a path between accounts', (s) => s.replace("['GET', '/api/v1/futures/balance'],", "['GET', '/api/v1/futures/balance'],\n  ['POST', '/api/v1/account/assetTransfer'],"), /is not on the list|must never do/],
    ['a batch order path', (s) => `${s}\nconst more = '/api/v1/spot/batchOrders';`, /batchOrders is not on the list/],
    ['a third call to fetch', (s) => `${s}\nexport const also = (u: string) => fetch(u);`, /3 calls to fetch/],
    ['a request body', (s) => s.replace("redirect: 'error', signal", "body: 'x', redirect: 'error', signal"), /a request body/],
    ['a method written by hand', (s) => s.replace("method, headers: { 'X-HK-APIKEY'", "method: 'PUT', headers: { 'X-HK-APIKEY'"), /a request method written outside the list/],
    ['a market order', (s) => s.replace("['type', 'LIMIT'], ['timeInForce', 'IOC']", "['type', 'MARKET'], ['timeInForce', 'IOC']"), /a market order/],
    ['a market-priced perpetual order', (s) => s.replace("['priceType', 'INPUT']", "['priceType', 'MARKET']"), /a market order/],
    ['an order that rests', (s) => s.replace("['timeInForce', 'IOC'], ['quantity', o.qty]", "['timeInForce', 'GTC'], ['quantity', o.qty]"), /not IOC/],
    ['a long', (s) => s.replace("o.side !== 'SELL_OPEN' && o.side !== 'BUY_CLOSE'", "o.side !== 'SELL_OPEN' && o.side !== 'BUY_CLOSE' && o.side !== 'BUY_OPEN'"), /opens or closes a long/],
  ];
  for (const [what, change, says] of broken) {
    const changed = change(src);
    assert.notEqual(changed, src, `${what}: the change applies to the source as it is`);
    assert.match(badSource('cexOrders.ts', changed).join('; '), says, what);
  }
  // and the read-only module is still the read-only module (its own test holds it to one GET; this only shows it was not touched for trading)
  assert.ok(!/order|cancel/i.test(read('cexExchange.ts').replace(/\/\/.*$/gm, '')));
});
