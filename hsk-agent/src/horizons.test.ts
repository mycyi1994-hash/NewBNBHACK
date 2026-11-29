import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HORIZON, TIER, horizonOf, tradesOn, onCex, CEX_ONLY, type Agent, type RuleId } from './agents.ts';
import { byHorizon, columnOrder, HORIZONS, layoutFor, listedOn, catalogFor, ROWS } from './horizons.ts';

const DAY = 86_400;
/** A flat year of daily points, so tiers and period results have something to read. */
const curve = (end: number) => Array.from({ length: 400 }, (_, i) => ({ time: 1_700_000_000 + i * DAY, value: 1 + (end - 1) * (i / 399) }));
const fake = (p: Partial<Agent>): Agent => ({
  id: `${p.rule ?? 'trend'}-${p.base ?? 'BTC'}`, kind: 'position', rule: 'trend', style: 'trend', risk: 2, tier: 2, base: 'BTC', runnable: true, source: 'hashkey', fee: 0.003,
  days: 400, from: 0, to: 0, total: 0, hold: 0, maxDd: 0.2, sharpe: 0, trades: 3, inMarket: 0.5, equity: curve(1), bench: curve(1), marks: [], live: false, mult: 0, price: 1, ...p,
});
const RULES = (Object.keys(TIER) as RuleId[]).filter((r) => r !== 'made');

test('every rule sits in exactly one of the three columns, and the column comes from the rule alone', () => {
  const list = RULES.map((rule) => fake({ rule, id: `${rule}-BTC` }));
  const cols = byHorizon(list);
  assert.deepEqual(Object.keys(cols).sort(), [...HORIZONS].sort());
  const seen = HORIZONS.flatMap((h) => cols[h].map((a) => a.id));
  assert.equal(seen.length, list.length, 'none missing');
  assert.equal(new Set(seen).size, list.length, 'none twice');
  for (const h of HORIZONS) for (const a of cols[h]) assert.equal(HORIZON[a.rule as Exclude<RuleId, 'made'>], h);
  // A different result does not move an agent to another column.
  const moved = byHorizon(list.map((a) => ({ ...a, total: 5, maxDd: 0.9, equity: curve(6) })));
  for (const h of HORIZONS) assert.deepEqual(moved[h].map((a) => a.id).sort(), cols[h].map((a) => a.id).sort());
});

test('Moa AI is a short-term agent: it decides every 4 hours', async () => {
  const { AI_EVERY_MS, AI_INTERVAL } = await import('./aiPilot.ts');
  assert.equal(horizonOf({ rule: 'aiPilot' }), 'short');
  assert.equal(AI_EVERY_MS, 4 * 3_600_000);
  assert.equal(AI_INTERVAL, '4h');
  assert.equal(horizonOf({ rule: 'spread' }), 'short', 'the spread hunter holds 3 days at most');
  assert.equal(horizonOf({ rule: 'basket' }), 'long');
  assert.equal(horizonOf({ rule: 'daily' }), 'long');
});

test('inside a column: the default first, Moa AI first, then the tiers in order with the lab last', () => {
  const basket = fake({ rule: 'basket', maxDd: 0.6 }), tsmom = fake({ rule: 'tsmom', maxDd: 0.01, live: true, mult: 1 });
  const long = byHorizon([tsmom, fake({ rule: 'golden' }), basket]).long;
  assert.equal(long[0].rule, 'basket', 'the default leads 장기 whatever its numbers');
  const ai = fake({ rule: 'aiPilot', interval: '4h' }), lab = fake({ rule: 'rsi2h', interval: '1h', maxDd: 0.01, total: 9 }), swift = fake({ rule: 'ma520' }), classic = fake({ rule: 'psar' });
  const short = byHorizon([lab, classic, swift, ai]).short.map((a) => a.rule);
  assert.equal(short[0], 'aiPilot', 'Moa AI leads 단기');
  assert.equal(short[short.length - 1], 'rsi2h', 'a lab agent is last, whatever its backtest says');
  // HSK: the default is plain daily buying.
  assert.equal(byHorizon([fake({ rule: 'tsmom', base: 'HSK' }), fake({ rule: 'daily', base: 'HSK', kind: 'collect' })]).long[0].rule, 'daily');
  // The order is total and stable: sorting twice gives the same list.
  const xs = RULES.map((rule) => fake({ rule, id: `${rule}-BTC` }));
  assert.deepEqual([...xs].sort(columnOrder).map((a) => a.id), [...xs].reverse().sort(columnOrder).map((a) => a.id));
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
