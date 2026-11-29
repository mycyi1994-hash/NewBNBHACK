import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillMarks, lastMark, marksFor, pinMarks } from './realFills.ts';
import { centreOf, groupNear } from './chartMarks.ts';
import { settle, type HiredAgent, type Order } from './runner.ts';

const T0 = 1_800_000_000_000;
const TX = `0x${'ab'.repeat(32)}`;
const hired = (over: Partial<HiredAgent> = {}): HiredAgent => ({
  id: 'h1', createdAt: T0, source: { type: 'market', agentId: 'basket-BTCUSDT', kind: 'position', rule: 'basket', base: 'BTC' }, asset: 'BTC',
  perBuyUsd: 12, budgetUsd: 50, mode: 'ask', paused: false, fired: [], fills: [], log: [], ...over,
});
const order = (id: string, side: 'buy' | 'sell', usd?: number, qty?: number): Order => ({ id, at: T0, side, usd, qty, why: { k: 'weight', pct: 50 } });

test('a real fill becomes a mark with the record’s amounts, price and explorer link', () => {
  // the way the app books a fill (runner.settle): what came back from the vault, nothing else
  const o = order('o1', 'buy', 12);
  const h = settle(hired({ pending: o }), o, { ok: true, amountIn: '12', amountOut: '0.00013', txHash: TX, explorerUrl: `https://hsk.blockscout.com/tx/${TX}` }, T0 + 60_000);
  const [m] = fillMarks(h);
  assert.deepEqual(m, { id: `h1:${T0 + 60_000}:buy`, hiredId: 'h1', asset: 'BTC', at: T0 + 60_000, side: 'buy', usd: 12, qty: 0.00013, price: 12 / 0.00013, demo: false, link: `https://hsk.blockscout.com/tx/${TX}` });
  assert.equal(fillMarks(h).length, 1, 'one mark per fill, and none for anything else in the log');
});

test('a sell carries what it brought back', () => {
  const h = hired({ fills: [{ at: T0, side: 'buy', usd: 12, qty: 0.0002, txHash: TX, explorerUrl: `https://hsk.blockscout.com/tx/${TX}` }, { at: T0 + 1000, side: 'sell', usd: 13, qty: 0.0002, txHash: TX, explorerUrl: `https://hsk.blockscout.com/tx/${TX}` }] });
  assert.deepEqual(fillMarks(h).map((m) => [m.side, m.usd, m.demo]), [['buy', 12, false], ['sell', 13, false]]);
  assert.equal(lastMark(h)?.side, 'sell');
});

test('demo mode: an approved order that was not sent is a demo mark, and never has a link', () => {
  const o = order('o1', 'buy', 12);
  const asked = hired({ pending: o, log: [{ at: T0, k: 'asked', order: o }] });
  const h = settle(asked, o, { ok: false, reason: 'No vault is connected (demo).', demo: true }, T0 + 5_000);
  assert.deepEqual(fillMarks(h), [{ id: `h1:${T0 + 5_000}:buy:demo`, hiredId: 'h1', asset: 'BTC', at: T0 + 5_000, side: 'buy', usd: 12, demo: true }]);
  // a real refusal (the vault said no) is not a trade of any kind
  const refused = settle(asked, o, { ok: false, reason: 'TradeTooLarge(60, 50)' }, T0 + 5_000);
  assert.deepEqual(fillMarks(refused), []);
  // a demo failure whose order the record no longer holds is not guessed
  assert.deepEqual(fillMarks(hired({ log: [{ at: T0, k: 'failed', orderId: 'gone', reason: 'demo', demo: true }] })), []);
});

test('a fill with no transaction on record is drawn as demo; a link that is not a web address is dropped', () => {
  const noTx = fillMarks(hired({ fills: [{ at: T0, side: 'buy', usd: 5, qty: 1, explorerUrl: 'https://hsk.blockscout.com/tx/0x1' }] }))[0];
  assert.deepEqual([noTx.demo, noTx.link], [true, undefined], 'no hash: no link, whatever address the record carries');
  const odd = fillMarks(hired({ fills: [{ at: T0, side: 'buy', usd: 5, qty: 1, txHash: TX, explorerUrl: 'javascript:alert(1)' }] }))[0];
  assert.deepEqual([odd.demo, odd.link], [false, undefined]);
  assert.deepEqual(fillMarks(hired({ fills: [{ at: NaN, side: 'buy', usd: 5, qty: 1 }] })), [], 'a fill with no time cannot be placed');
});

test('only the agents of the coin on the chart, oldest first', () => {
  const f = (at: number) => ({ at, side: 'buy' as const, usd: 1, qty: 1, txHash: TX });
  const all = [hired({ id: 'a', fills: [f(T0 + 3)] }), hired({ id: 'b', asset: 'ETH', fills: [f(T0 + 1)] }), hired({ id: 'c', fills: [f(T0 + 2)] })];
  assert.deepEqual(marksFor(all, 'BTC').map((m) => m.hiredId), ['c', 'a']);
  assert.deepEqual(marksFor(all, 'HSK'), []);
  assert.equal(lastMark(hired()), undefined);
});

test('a mark is pinned to the candle it falls in, and left out when no loaded candle holds it', () => {
  const H = 3600, t0 = T0 / 1000;
  const candles = [0, 1, 2, 3].map((i) => ({ time: t0 + i * H }));
  const at = (s: number) => ({ at: (t0 + s) * 1000 });
  assert.deepEqual(pinMarks([at(0), at(H - 1), at(H), at(2.5 * H), at(4 * H - 1)], candles).map((m) => (m.time - t0) / H), [0, 0, 1, 2, 3]);
  assert.deepEqual(pinMarks([at(-1), at(4 * H)], candles), [], 'before the first candle, or after the last one closed');
  assert.deepEqual(pinMarks([at(0)], []), []);
  assert.equal(pinMarks([at(10 * H)], [{ time: t0 }]).length, 1, 'a single candle has no known length: what follows it is taken as inside');
});

test('crowded marks join one group; notes stay alone', () => {
  const m = (x: number, note = false) => ({ x, y: 10, note });
  assert.deepEqual(groupNear([m(100), m(0), m(10), m(23)], 24).map((g) => g.map((p) => p.x)), [[0, 10, 23], [100]]);
  assert.deepEqual(groupNear([m(0), m(24)], 24).length, 2, 'exactly the distance apart: separate');
  assert.deepEqual(groupNear([m(0), m(5, true), m(8)], 24, (p) => p.note).map((g) => g.length), [1, 1, 1], 'a note neither joins nor is joined');
  assert.deepEqual(groupNear([], 24), []);
  assert.deepEqual(centreOf([{ x: 0, y: 0 }, { x: 10, y: 4 }]), { x: 5, y: 2 });
});
