import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, type Fill, type HiredAgent, type LogEvent, type Order } from './runner.ts';
import { feedWhen, mineFeed } from './mineFeed.ts';

const NOW = 1_800_000_000_000, MIN = 60_000;
const agent = (id: string, p: Partial<HiredAgent> = {}): HiredAgent => ({
  id, createdAt: NOW - DAY, asset: 'BTC', perBuyUsd: 10, budgetUsd: 100, mode: 'auto', paused: false, fired: [], fills: [],
  log: [{ at: NOW - DAY, k: 'hired', to: { perBuyUsd: 10, budgetUsd: 100 } }],
  source: { type: 'market', agentId: `basket-BTCUSDT-${id}`, kind: 'position', rule: 'basket', base: 'BTC' }, ...p,
});
const fill = (at: number): Fill => ({ at, side: 'buy', usd: 3.33, qty: 0.00005615, txHash: `0x${'a'.repeat(64)}`, explorerUrl: `https://hsk.blockscout.com/tx/0x${'a'.repeat(64)}` });
const hiredAt: LogEvent = { at: NOW - DAY, k: 'hired', to: { perBuyUsd: 10, budgetUsd: 100 } };

test('a fill is in the feed with its record; an agent with nothing on record is quiet and gets no line', () => {
  const f = fill(NOW - 90 * MIN);
  const traded = agent('a', { fills: [f], log: [hiredAt, { at: f.at, k: 'filled', orderId: 'o1', fill: f }] });
  const idle = agent('b', { mode: 'ask' });
  const feed = mineFeed([traded, idle], undefined);
  assert.equal(feed.items.length, 1);
  assert.deepEqual({ id: feed.items[0].id, at: feed.items[0].at, from: feed.items[0].from }, { id: 'a', at: f.at, from: 'log' });
  assert.deepEqual(feed.quiet, ['b'], 'the agent with no event is named as quiet, and nothing is made up for it');
  assert.equal(feed.more, 0);
});

test('the owner’s own acts are not news: hiring, pausing, resuming and changing amounts never make a line', () => {
  const h = agent('a', { log: [hiredAt, { at: NOW - 5 * MIN, k: 'paused' }, { at: NOW - 4 * MIN, k: 'resumed' }, { at: NOW - 3 * MIN, k: 'changed', from: { perBuyUsd: 10, budgetUsd: 100 }, to: { perBuyUsd: 5, budgetUsd: 50 } }, { at: NOW - 2 * MIN, k: 'declined', orderId: 'o' }] });
  const feed = mineFeed([h], undefined);
  assert.deepEqual(feed.items, []);
  assert.deepEqual(feed.quiet, ['a']);
});

test('newest first across agents; skips, orders that were not sent and dropped orders are told; an order is told only while it waits', () => {
  const waiting: Order = { id: 'p1', at: NOW - 8 * MIN, side: 'buy', usd: 3, why: { k: 'signalOn' } };
  const answered: Order = { id: 'p0', at: NOW - 50 * MIN, side: 'buy', usd: 3, why: { k: 'signalOn' } };
  const a = agent('a', { mode: 'ask', pending: waiting, log: [hiredAt, { at: answered.at, k: 'asked', order: answered }, { at: NOW - 45 * MIN, k: 'failed', orderId: 'p0', reason: 'DailyCapExceeded' }, { at: waiting.at, k: 'asked', order: waiting }] });
  const b = agent('b', { log: [hiredAt, { at: NOW - 30 * MIN, k: 'skipped', why: { k: 'tooSmall' } }, { at: NOW - 20 * MIN, k: 'expired', orderId: 'x' }] });
  const feed = mineFeed([a, b], undefined);
  assert.deepEqual(feed.items.map((x) => [x.id, x.from === 'log' ? x.e.k : 'look', (NOW - x.at) / MIN]), [['a', 'asked', 8], ['b', 'expired', 20], ['b', 'skipped', 30], ['a', 'failed', 45]]);
  assert.deepEqual(feed.quiet, []);
});

test('the runner’s last look at an agent on auto is a line; a look the log already tells is not told twice', () => {
  const f = fill(NOW - 2 * MIN);
  const bought = agent('a', { fills: [f], log: [hiredAt, { at: f.at, k: 'filled', orderId: 'o1', fill: f }] });
  const idle = agent('b');
  const stale = agent('c');   // the server bought, this browser's copy of the log is older
  const checks = [
    { id: 'a', check: { at: f.at, k: 'order' as const, signal: { kind: 'position' as const, live: true }, side: 'buy' as const, amount: 3.33, ok: true, tx: f.txHash } },
    { id: 'b', check: { at: NOW - 2 * MIN, k: 'idle' as const, signal: { kind: 'position' as const, live: false } } },
    { id: 'c', check: { at: NOW - 2 * MIN, k: 'order' as const, signal: { kind: 'position' as const, live: true }, side: 'buy' as const, amount: 1, ok: true, tx: `0x${'b'.repeat(64)}` } },
  ];
  const feed = mineFeed([bought, idle, stale], checks);
  assert.deepEqual(feed.items.map((x) => [x.id, x.from]), [['a', 'log'], ['b', 'runner'], ['c', 'runner']], 'the fill once (from the log), the idle look, and the buy only the server knows yet');
  assert.deepEqual(feed.quiet, []);
});

test('a look is only for agents on auto, and a pause by the owner is not news (one by the server is)', () => {
  const ask = agent('a', { mode: 'ask' });
  const mine = agent('b', { paused: true });
  const moved = agent('c', { paused: true, pausedWhy: 'moved' });
  const none = agent('d');
  const checks = [
    { id: 'a', check: { at: NOW - MIN, k: 'idle' as const, signal: { kind: 'position' as const, live: false } } },
    { id: 'b', check: { at: NOW - MIN, k: 'paused' as const } },
    { id: 'c', check: { at: NOW - MIN, k: 'paused' as const, why: 'moved' as const } },
    { id: 'd', check: null },
  ];
  const feed = mineFeed([ask, mine, moved, none], checks);
  assert.deepEqual(feed.items.map((x) => x.id), ['c']);
  assert.deepEqual(feed.quiet, ['a', 'b', 'd']);
});

test('a look’s time is moved to this browser’s clock, and the list is cut at its length with the rest counted', () => {
  const idle = agent('a');
  const one = mineFeed([idle], [{ id: 'a', check: { at: NOW - 2 * MIN, k: 'idle', signal: { kind: 'collect', mult: 1 } } }], { skew: 5000 });
  assert.equal(one.items[0].at, NOW - 2 * MIN + 5000);
  const busy = agent('b', { log: [hiredAt, ...Array.from({ length: 15 }, (_, i): LogEvent => ({ at: NOW - (i + 1) * MIN, k: 'skipped', why: { k: 'belowMa' } }))] });
  const cut = mineFeed([busy], undefined, { max: 12 });
  assert.equal(cut.items.length, 12);
  assert.equal(cut.more, 3);
  assert.equal(cut.items[0].at, NOW - MIN, 'the newest is first');
});

test('when it happened, in the shortest honest form', () => {
  assert.deepEqual(feedWhen(NOW - 20_000, NOW), { kind: 'now' });
  assert.deepEqual(feedWhen(NOW - 3 * MIN - 59_000, NOW), { kind: 'min', n: 3 });
  const noon = new Date(2026, 10, 29, 12, 0, 0).getTime();
  assert.equal(feedWhen(noon - 2 * 3_600_000, noon).kind, 'time', 'earlier today: the time');
  assert.equal(feedWhen(noon - 20 * 3_600_000, noon).kind, 'day', 'yesterday: the day');
});
