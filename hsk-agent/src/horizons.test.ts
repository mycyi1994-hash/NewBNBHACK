import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HORIZON, SHORT_MAX_DAYS, SWING_MAX_DAYS, TIER, tierOf, horizonForDays, horizonOf, medianHoldDays, tradesOn, onCex, CEX_ONLY, type Agent, type RuleId } from './agents.ts';
import { ALWAYS_IN, byHorizon, columnOf, columnPicks, columns, HORIZONS, layoutFor, listedOn, catalogFor, orderColumn, ROWS } from './horizons.ts';

const DAY = 86_400;
/** A flat year of daily points, so tiers and period results have something to read. */
const curve = (end: number) => Array.from({ length: 400 }, (_, i) => ({ time: 1_700_000_000 + i * DAY, value: 1 + (end - 1) * (i / 399) }));
const fake = (p: Partial<Agent>): Agent => ({
  id: `${p.rule ?? 'trend'}-${p.base ?? 'BTC'}`, kind: 'position', rule: 'trend', style: 'trend', risk: 2, tier: 2, base: 'BTC', runnable: true, source: 'hashkey', fee: 0.003,
  days: 400, from: 0, to: 0, total: 0, hold: 0, maxDd: 0.2, sharpe: 0, trades: 3, inMarket: 0.5, equity: curve(1), bench: curve(1), marks: [], live: false, mult: 0, price: 1, ...p,
});
const RULES = (Object.keys(TIER) as RuleId[]).filter((r) => r !== 'made');

test('every agent but Moa AI sits in exactly one column, placed by how long it holds (its rule only as a fallback)', () => {
  const list = RULES.map((rule) => fake({ rule, id: `${rule}-BTC` }));
  const cols = columns(list);
  assert.deepEqual(Object.keys(cols).sort(), [...HORIZONS].sort());
  // The board's call until it pins Moa AI itself: the same columns, Moa AI placed in front of 단기, never ranked.
  const board = byHorizon(list);
  assert.equal(board.short[0].rule, 'aiPilot');
  assert.deepEqual(board.short.slice(1).map((a) => a.id), cols.short.map((a) => a.id));
  assert.deepEqual([board.long, board.swing], [cols.long, cols.swing]);
  const seen = HORIZONS.flatMap((h) => cols[h].map((a) => a.id));
  assert.equal(seen.length, list.length - 1, 'none missing but Moa AI');
  assert.equal(new Set(seen).size, seen.length, 'none twice');
  assert.ok(!seen.includes('aiPilot-BTC'), 'Moa AI is pinned above the columns, not ranked in one');
  // With no measured holding time the rule's own horizon places it.
  for (const h of HORIZONS) for (const a of cols[h]) assert.equal(HORIZON[a.rule as Exclude<RuleId, 'made'>], h);
  // Measured: a rule that holds a month is 중기 whatever its look-back, two days is 단기, half a year 장기.
  assert.equal(horizonOf({ rule: 'tsmom', holdDays: 30 }), 'swing');
  assert.equal(horizonOf({ rule: 'rsi', holdDays: 33 }), 'swing', 'the bounce agent holds 33 days: not "within days"');
  assert.equal(horizonOf({ rule: 'trend', holdDays: 2 }), 'short');
  assert.equal(horizonOf({ rule: 'ma520', holdDays: 180 }), 'long');
  assert.deepEqual([SHORT_MAX_DAYS, SWING_MAX_DAYS], [10, 60]);
  assert.deepEqual([10, 10.5, 60, 61].map(horizonForDays), ['short', 'swing', 'swing', 'long']);
  // A different result does not move an agent to another column; only how long it holds does.
  const moved = columns(list.map((a) => ({ ...a, total: 5, maxDd: 0.9, equity: curve(6) })));
  for (const h of HORIZONS) assert.deepEqual(moved[h].map((a) => a.id).sort(), cols[h].map((a) => a.id).sort());
});

test('the measured holding time is weighted by days: the holding that covers the middle day in the coin', () => {
  const T = 1_700_000_000;
  const m = (d: number, side: 'buy' | 'sell', resize?: true) => ({ time: T + d * DAY, side, price: 1, ...(resize ? { resize } : {}) });
  // Round trips of 3, 5 and 40 days: 48 days in the coin, the 24th falls in the 40-day hold (a plain median said 5).
  assert.equal(medianHoldDays({ kind: 'position', to: T + 100 * DAY, marks: [m(0, 'buy'), m(3, 'sell'), m(10, 'buy'), m(15, 'sell'), m(20, 'buy'), m(60, 'sell')] }), 40);
  assert.equal(medianHoldDays({ kind: 'position', to: T + 100 * DAY, marks: [m(0, 'buy'), m(4, 'sell'), m(90, 'buy')] }), 10, 'the open one counts up to the end: 4 and 10');
  assert.equal(medianHoldDays({ kind: 'position', to: T + 100 * DAY, marks: [m(0, 'buy'), m(30, 'buy', true), m(50, 'sell', true), m(80, 'sell')] }), 80, 'a resize is not an exit');
  assert.equal(medianHoldDays({ kind: 'collect', to: T + 100 * DAY, marks: [m(0, 'buy'), m(50, 'buy'), m(99, 'buy')] }), 100, 'each DCA buy is held to the end');
  // A slow trend rule: eight 2-day false starts and one 150-day hold is a long holder, not "days".
  const whip = [0, 5, 10, 15, 20, 25, 30, 35].flatMap((d) => [m(d, 'buy'), m(d + 2, 'sell')]);
  assert.equal(medianHoldDays({ kind: 'position', to: T + 400 * DAY, marks: [...whip, m(100, 'buy'), m(250, 'sell')] }), 150);
  assert.equal(medianHoldDays({ kind: 'position', to: T, marks: [] }), undefined);
});

test('Moa AI decides every 4 hours; it is not in a column (columnOf: null), the board pins it', async () => {
  const { AI_EVERY_MS, AI_INTERVAL } = await import('./aiPilot.ts');
  assert.equal(horizonOf({ rule: 'aiPilot' }), 'short');
  assert.equal(columnOf({ rule: 'aiPilot' }), null);
  assert.equal(AI_EVERY_MS, 4 * 3_600_000);
  assert.equal(AI_INTERVAL, '4h');
  assert.equal(horizonOf({ rule: 'spread' }), 'short', 'the spread hunter holds 3 days at most');
  assert.equal(columnOf({ rule: 'basket' }), 'long');
  assert.equal(horizonOf({ rule: 'daily' }), 'long');
});

test('inside a column: the default first, then one always-holding agent, then the in-and-out ones, the lab last', () => {
  const basket = fake({ rule: 'basket', maxDd: 0.6, inMarket: 1 }), tsmom = fake({ rule: 'tsmom', maxDd: 0.01, live: true, mult: 1, inMarket: 0.5 });
  const anchor = fake({ rule: 'coreTrend', maxDd: 0.02, inMarket: 1 }), balance = fake({ rule: 'volTarget', maxDd: 0.03, inMarket: 1 }), dual = fake({ rule: 'dualMom', maxDd: 0.1, inMarket: 0.4 });
  const long = byHorizon([tsmom, balance, fake({ rule: 'golden' }), dual, anchor, basket]).long.map((a) => a.rule);
  assert.equal(long[0], 'basket', 'the default leads 장기 whatever its numbers');
  assert.deepEqual(long.slice(1, 4), ['coreTrend', 'tsmom', 'dualMom'], 'one always-holding agent, then the agents that go in and out');
  assert.ok(long.indexOf('volTarget') > long.indexOf('dualMom'), 'a second always-holding agent waits until the in-and-out ones');
  const ai = fake({ rule: 'aiPilot', interval: '4h' }), lab = fake({ rule: 'rsi2h', interval: '1h', maxDd: 0.01, total: 9, inMarket: 0.2 }), swift = fake({ rule: 'ma520' }), classic = fake({ rule: 'psar' });
  const short = columns([lab, classic, swift, ai]).short.map((a) => a.rule);
  assert.ok(!short.includes('aiPilot'), 'Moa AI is not ranked inside 단기');
  assert.equal(short[short.length - 1], 'rsi2h', 'a lab agent is last, whatever its backtest says');
  assert.ok(short.indexOf('rsi2h') > Math.max(short.indexOf('psar'), short.indexOf('ma520')), 'never a lab agent above a non-lab one');
  // HSK: the default is plain daily buying.
  assert.equal(byHorizon([fake({ rule: 'tsmom', base: 'HSK' }), fake({ rule: 'daily', base: 'HSK', kind: 'collect' })]).long[0].rule, 'daily');
  // The order is total and stable: the same agents in any order give the same rows.
  const xs = RULES.map((rule, i) => fake({ rule, id: `${rule}-BTC`, inMarket: i % 3 ? 0.5 : 0.95 }));
  for (const h of HORIZONS) assert.deepEqual(orderColumn(xs.filter((a) => horizonOf(a) === h)).map((a) => a.id), orderColumn(xs.filter((a) => horizonOf(a) === h).reverse()).map((a) => a.id));
  assert.equal(ALWAYS_IN, 0.9);
});

test('the CEX side lists the same catalog without the pool-only hunter, and nothing trades there', () => {
  const list = RULES.map((rule) => fake({ rule, id: `${rule}-BTC` }));
  const dex = listedOn('dex', list), cex = listedOn('cex', list);
  assert.equal(dex.length, list.length, 'the DEX side is every agent');
  assert.deepEqual(dex.filter((a) => !cex.includes(a)).map((a) => a.rule), ['spread'], 'only the spread hunter is missing from the CEX side');
  for (const a of cex) assert.equal(tradesOn(a), 'dex', 'being listed on the CEX side does not change where an agent trades');
  for (const r of RULES) assert.equal(onCex({ rule: r }), r !== 'spread');
  assert.deepEqual([...CEX_ONLY], ['arb2', 'carry']);
});

test('"더 보러가기 · N개" counts the catalog: hireable, this coin, this horizon, this side', () => {
  const list = [fake({ rule: 'basket' }), fake({ rule: 'tsmom' }), fake({ rule: 'trend' }), fake({ rule: 'ma520' }), fake({ rule: 'spread' }), fake({ rule: 'tsmom', base: 'ETH' }), fake({ rule: 'golden', runnable: false })];
  assert.equal(catalogFor(list, 'dex', 'BTC', 'long').length, 2);
  assert.equal(catalogFor(list, 'dex', 'BTC', 'swing').length, 1);
  assert.equal(catalogFor(list, 'dex', 'BTC', 'short').length, 2);
  assert.equal(catalogFor(list, 'cex', 'BTC', 'short').length, 1, 'no hunter on the CEX side');
  assert.equal(catalogFor(list, 'dex', 'BTC', 'all').length, 5);
  assert.equal(catalogFor(list, 'dex', 'ETH', 'all').length, 1);
});

test('the layout follows the panel width: four columns, three with the mix under them, one list on a phone', () => {
  assert.equal(layoutFor(1262), 'wide');
  assert.equal(layoutFor(770), 'mid');
  assert.equal(layoutFor(366), 'phone');
  // The interface scales with the root font size, and so do the cut-offs.
  assert.equal(layoutFor(1100, 14.5), 'mid');
  assert.deepEqual(ROWS, { wide: 4, mid: 3, phone: 3 });
});

test('the top of each column, per coin and never a lab agent, is what the marketplace main list always holds', () => {
  const list = (['BTC', 'ETH'] as const).flatMap((base) => RULES.map((rule) => fake({ rule, base, id: `${rule}-${base}` })));
  const picks = columnPicks(list);
  for (const base of ['BTC', 'ETH']) {
    const cols = columns(list.filter((a) => a.base === base));
    const mine = picks.filter((a) => a.base === base);
    assert.ok(mine.length >= 1 && mine.length <= 3, `${base}: at most one per column`);
    for (const a of mine) {
      const h = columnOf(a)!;
      assert.equal(a.id, cols[h].find((x) => tierOf(x) !== 'lab')!.id, `${base} ${h}: the column's first agent that is not in the lab`);
    }
    for (const h of HORIZONS) if (cols[h].some((x) => tierOf(x) !== 'lab')) assert.ok(mine.some((a) => columnOf(a) === h), `${base} ${h}: a pick`);
  }
  assert.ok(picks.every((a) => tierOf(a) !== 'lab'), 'no lab agent');
  assert.equal(new Set(picks.map((a) => a.id)).size, picks.length, 'none twice');
  assert.deepEqual(columnPicks([]), []);
});
