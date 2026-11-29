import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Agent } from './agents.ts';
import { startAmounts } from './hireSteps.ts';
import { COMBO_MID, COMBO_SHARES, comboFor, comboMoney, splitBudget } from './recommend.ts';
import { shownMoney, stakeOf } from './vsHold.ts';

const DAY = 86_400;
/** A year and a bit of daily points ending at `end` times the start. */
const curve = (end: number) => Array.from({ length: 400 }, (_, i) => ({ time: 1_700_000_000 + i * DAY, value: 1 + (end - 1) * (i / 399) }));
const fake = (p: Partial<Agent>): Agent => ({
  id: `${p.rule ?? 'trend'}-${p.base ?? 'BTC'}`, kind: 'position', rule: 'trend', style: 'trend', risk: 2, tier: 2, base: 'BTC', runnable: true, source: 'hashkey', fee: 0.003,
  days: 400, from: 0, to: 0, total: 0, hold: 0, maxDd: 0.2, sharpe: 0, trades: 3, inMarket: 0.5, equity: curve(1), bench: curve(1), marks: [], live: false, mult: 0, price: 1, ...p,
});
const aiOn = (base = 'BTC', state: 'on' | 'off' | 'noKey' = 'on') => fake({ rule: 'aiPilot', base, interval: '4h', runnable: state === 'on', equity: [], bench: [], ai: { state, model: 'x', every: 14_400_000, count: 1, decisions: [], paper: null } });

test('the mix is fixed in advance: the default 60, a mid-term ensemble 30, Moa AI 10', () => {
  assert.deepEqual(COMBO_SHARES, { core: 60, mid: 30, ai: 10 });
  assert.deepEqual(COMBO_MID, ['donchEns', 'maEns']);
  const list = [fake({ rule: 'tsmom' }), fake({ rule: 'maEns' }), fake({ rule: 'trend' }), fake({ rule: 'donchEns' }), fake({ rule: 'basket' }), fake({ rule: 'basket', base: 'ETH' })];
  const parts = comboFor(list, 'BTC', aiOn())!;
  assert.deepEqual(parts.map((p) => [p.role, p.agent.id, p.share]), [['core', 'basket-BTC', 60], ['mid', 'donchEns-BTC', 30], ['ai', 'aiPilot-BTC', 10]]);
  assert.equal(parts.reduce((s, p) => s + p.share, 0), 100);
});

test('the mix never reads a result: a spectacular backtest does not make an agent a part', () => {
  const star = fake({ rule: 'trend', total: 9, maxDd: 0.01, equity: curve(10), live: true, mult: 1 });
  const parts = comboFor([star, fake({ rule: 'basket', total: -0.5, equity: curve(0.5) }), fake({ rule: 'donchEns', total: -0.4, equity: curve(0.6) })], 'BTC', aiOn())!;
  assert.deepEqual(parts.map((p) => p.agent.rule), ['basket', 'donchEns', 'aiPilot']);
});

test('the mid-term part: the second ensemble when the first is missing, else the list order, never a lab or a made agent', () => {
  const basket = fake({ rule: 'basket' });
  assert.equal(comboFor([basket, fake({ rule: 'maEns' }), fake({ rule: 'trend' })], 'BTC')![1].agent.rule, 'maEns');
  assert.equal(comboFor([basket, fake({ rule: 'trend' }), fake({ rule: 'tsmom3' })], 'BTC')![1].agent.rule, 'trend', 'the lab agent (7/28/91-day momentum) is passed over');
  const onlyLab = comboFor([basket, fake({ rule: 'tsmom3' }), fake({ rule: 'made', made: { name: 'mine', market: 'BTCUSDT-PERPETUAL', buy: [], sell: [] } as unknown as Agent['made'] })], 'BTC')!;
  assert.deepEqual(onlyLab.map((p) => [p.role, p.share]), [['core', 100]], 'with no fit mid-term agent and no AI the default stands alone');
  assert.equal(comboFor([basket, fake({ rule: 'donchEns', runnable: false })], 'BTC')!.length, 1, 'a part must be hireable');
});

test('a missing part gives its share back to the core, never to Moa AI', () => {
  const list = [fake({ rule: 'basket' }), fake({ rule: 'donchEns' })];
  assert.deepEqual(comboFor(list, 'BTC')!.map((p) => p.share), [70, 30], 'no Moa AI');
  assert.deepEqual(comboFor(list, 'BTC', aiOn('BTC', 'noKey'))!.map((p) => p.share), [70, 30], 'Moa AI is not deciding on this server');
  assert.deepEqual(comboFor(list, 'BTC', aiOn('ETH'))!.map((p) => p.share), [70, 30], 'another coin\'s Moa AI is not a part');
  // HSK: daily buying is the default, and the research allows no active part there.
  const hsk = [fake({ rule: 'daily', base: 'HSK', kind: 'collect' }), fake({ rule: 'donchEns', base: 'HSK' }), fake({ rule: 'trend', base: 'HSK' })];
  assert.deepEqual(comboFor(hsk, 'HSK', aiOn('HSK'))!.map((p) => [p.agent.rule, p.share]), [['daily', 90], ['aiPilot', 10]]);
  assert.deepEqual(comboFor(hsk, 'HSK')!.map((p) => [p.agent.rule, p.share]), [['daily', 100]]);
  // A coin with no default has no mix.
  assert.equal(comboFor([fake({ rule: 'trend', base: 'SOL' })], 'SOL'), null);
  assert.equal(comboFor([fake({ rule: 'basket', runnable: false })], 'BTC'), null);
});

test('the mix\'s money is its parts added up: each share through that part\'s own result, Moa AI left out', () => {
  // Over the last year the basket ended at 0.746 of the start, the ensemble at 0.931, holding at 0.66.
  const year = (end: number) => { const c = curve(1); const from = c.length - 366; return c.map((p, i) => ({ ...p, value: i < from ? 1 : 1 + (end - 1) * ((i - from) / 365) })); };
  const basket = fake({ rule: 'basket', equity: year(0.746), bench: year(0.66) }), mid = fake({ rule: 'donchEns', equity: year(0.931), bench: year(0.66) });
  const parts = comboFor([basket, mid], 'BTC', aiOn())!;
  for (const lang of ['ko', 'en'] as const) {
    const m = comboMoney(parts, 365, lang)!, stake = stakeOf(lang);
    assert.deepEqual(m.left.map((p) => p.role), ['ai'], 'Moa AI has no past result');
    assert.equal(m.put, stake * 0.9, 'what the parts with a result were given');
    const rows = m.rows.filter((r) => r.now !== undefined);
    assert.deepEqual(rows.map((r) => r.now), [shownMoney(lang, stake * 0.6 * 0.746), shownMoney(lang, stake * 0.3 * 0.931)]);
    assert.equal(m.now, rows.reduce((s, r) => s + r.now!, 0), 'the figure is the sum of the amounts on screen');
    assert.equal(m.hold, shownMoney(lang, stake * 0.9 * 0.66), 'holding with the same money');
    assert.equal(m.diff, m.now - m.hold);
    assert.equal(m.verdict, 'ahead');
    assert.ok(m.down && !m.up, 'ahead of holding but under what was put in: not green');
  }
  // Korean: 60만원 → 45만원, 30만원 → 28만원, together 73만원; holding 90만원 → 59만원.
  const ko = comboMoney(parts, 365, 'ko')!;
  assert.deepEqual([ko.rows[0].now, ko.rows[1].now, ko.now, ko.hold], [450_000, 280_000, 730_000, 590_000]);
  // Above what was put in is the only green.
  const up = comboMoney(comboFor([fake({ rule: 'basket', equity: year(1.4), bench: year(1.2) })], 'BTC')!, 365, 'ko')!;
  assert.ok(up.up && !up.down);
  // A period longer than the record: no figure at all, never a guess.
  assert.equal(comboMoney(parts, 3000, 'ko'), null);
  assert.equal(comboMoney([parts[2]], 365, 'ko'), null, 'Moa AI alone has nothing to show');
});

test('the budget is cut by the shares and adds up to the cent; each part starts as the hire sheet would start it', () => {
  const parts = comboFor([fake({ rule: 'basket' }), fake({ rule: 'donchEns' })], 'BTC', aiOn())!;
  assert.deepEqual(splitBudget(100, parts), [60, 30, 10]);
  assert.deepEqual(splitBudget(50, parts), [30, 15, 5]);
  for (const total of [10, 33.33, 99.99, 1234.57]) {
    const cut = splitBudget(total, parts);
    assert.equal(Math.round(cut.reduce((a, b) => a + b, 0) * 100), Math.round(total * 100), `${total} adds up`);
  }
  // A weight agent and Moa AI hold a share of their budget: no per-buy amount. A buyer buys $10 at a time, or less.
  assert.deepEqual(startAmounts('basket', 60), { perBuyUsd: 60, budgetUsd: 60 });
  assert.deepEqual(startAmounts('aiPilot', 10), { perBuyUsd: 10, budgetUsd: 10 });
  assert.deepEqual(startAmounts('daily', 90), { perBuyUsd: 10, budgetUsd: 90 });
  assert.deepEqual(startAmounts('daily', 6), { perBuyUsd: 6, budgetUsd: 6 });
  assert.deepEqual(startAmounts('trend', 100, 5), { perBuyUsd: 5, budgetUsd: 100 }, 'the vault\'s per-trade limit caps one buy');
});
