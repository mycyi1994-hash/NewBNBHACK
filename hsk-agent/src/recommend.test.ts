import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Agent } from './agents.ts';
import { startAmounts } from './hireSteps.ts';
import { aiStretch, COMBO_MID, COMBO_SHARES, comboDrop, comboFor, comboMoney, MID_TIERS, splitBudget } from './recommend.ts';
import { shownMoney, stakeOf } from './vsHold.ts';

const DAY = 86_400;
/** A year and a bit of daily points ending at `end` times the start. */
const curve = (end: number) => Array.from({ length: 400 }, (_, i) => ({ time: 1_700_000_000 + i * DAY, value: 1 + (end - 1) * (i / 399) }));
const fake = (p: Partial<Agent>): Agent => ({
  id: `${p.rule ?? 'trend'}-${p.base ?? 'BTC'}`, kind: 'position', rule: 'trend', style: 'trend', risk: 2, tier: 2, base: 'BTC', runnable: true, source: 'hashkey', fee: 0.003,
  days: 400, from: 0, to: 0, total: 0, hold: 0, maxDd: 0.2, sharpe: 0, trades: 3, inMarket: 0.5, equity: curve(1), bench: curve(1), marks: [], live: false, mult: 0, price: 1, ...p,
});
const aiOn = (base = 'BTC', state: 'on' | 'off' | 'noKey' = 'on') => fake({ rule: 'aiPilot', base, interval: '4h', runnable: state === 'on', equity: [], bench: [], ai: { state, model: 'x', every: 14_400_000, count: 1, decisions: [], paper: null } });
/**
 * A 중기 agent (held about a month per round trip) in the "덜 출렁인" tier: holding fell 50% at worst over its days,
 * it fell 20% at worst and ended where it started (at least 80% of holding's end), holding the coin half the time.
 */
const calm = (p: Partial<Agent>) => fake({ holdDays: 30, bench: curve(0.5), hold: -0.5, maxDd: 0.2, exposure: 0.5, ...p });

test('the mix is set by a rule: the default 60, a calmer mid-term agent 30, Moa AI 10', () => {
  assert.deepEqual(COMBO_SHARES, { core: 60, mid: 30, ai: 10 });
  assert.deepEqual(COMBO_MID, ['donchEns', 'maEns']);
  assert.deepEqual(MID_TIERS, ['ahead', 'calmer']);
  const list = [calm({ rule: 'tsmom' }), calm({ rule: 'maEns' }), calm({ rule: 'trend' }), calm({ rule: 'donchEns' }), fake({ rule: 'basket' }), fake({ rule: 'basket', base: 'ETH' })];
  const parts = comboFor(list, 'BTC', aiOn())!;
  assert.deepEqual(parts.map((p) => [p.role, p.agent.id, p.share]), [['core', 'basket-BTC', 60], ['mid', 'donchEns-BTC', 30], ['ai', 'aiPilot-BTC', 10]]);
  assert.equal(parts.reduce((s, p) => s + p.share, 0), 100);
});

test('the mid part respects the tiers: a classic (or a spectacular backtest without the tier) is never a part', () => {
  // The research's first ensemble, but it held the coin only 15% of the time: the tier rule calls that a classic.
  const absent = calm({ rule: 'donchEns', exposure: 0.15, total: 0.5, equity: curve(1.5) });
  const star = fake({ rule: 'trend', holdDays: 30, total: 9, maxDd: 0.01, equity: curve(10), live: true, mult: 1 });
  const parts = comboFor([star, absent, fake({ rule: 'basket', total: -0.5, equity: curve(0.5) }), calm({ rule: 'maEns', total: -0.4, equity: curve(0.6) })], 'BTC', aiOn())!;
  assert.deepEqual(parts.map((p) => p.agent.rule), ['basket', 'maEns', 'aiPilot'], 'the calmer ensemble, not the classic one nor the star');
  assert.deepEqual(comboFor([star, absent, fake({ rule: 'basket' })], 'BTC')!.map((p) => [p.role, p.share]), [['core', 100]], 'no qualifying mid part: none');
});

test('the mid-term part: from the 중기 column (by holding time), the second ensemble when the first is missing, else the column order, never a lab or a made agent', () => {
  const basket = fake({ rule: 'basket' });
  assert.equal(comboFor([basket, calm({ rule: 'maEns' }), calm({ rule: 'trend' })], 'BTC')![1].agent.rule, 'maEns');
  assert.equal(comboFor([basket, calm({ rule: 'trend' }), calm({ rule: 'tsmom3' })], 'BTC')![1].agent.rule, 'trend', 'the lab agent (7/28/91-day momentum) is passed over');
  assert.equal(comboFor([basket, calm({ rule: 'donchEns', holdDays: 120 }), calm({ rule: 'trend' })], 'BTC')![1].agent.rule, 'trend', 'held for months: a 장기 agent is not the mid part');
  const onlyLab = comboFor([basket, calm({ rule: 'tsmom3' }), calm({ rule: 'made', made: { name: 'mine', market: 'BTCUSDT-PERPETUAL', buy: [], sell: [] } as unknown as Agent['made'] })], 'BTC')!;
  assert.deepEqual(onlyLab.map((p) => [p.role, p.share]), [['core', 100]], 'with no fit mid-term agent and no AI the default stands alone');
  assert.equal(comboFor([basket, calm({ rule: 'donchEns', runnable: false })], 'BTC')!.length, 1, 'a part must be hireable');
});

test('a missing part gives its share back to the core, never to Moa AI; HSK has no mix', () => {
  const list = [fake({ rule: 'basket' }), calm({ rule: 'donchEns' })];
  assert.deepEqual(comboFor(list, 'BTC')!.map((p) => p.share), [70, 30], 'no Moa AI');
  assert.deepEqual(comboFor(list, 'BTC', aiOn('BTC', 'noKey'))!.map((p) => p.share), [70, 30], 'Moa AI is not deciding on this server');
  assert.deepEqual(comboFor(list, 'BTC', aiOn('ETH'))!.map((p) => p.share), [70, 30], 'another coin\'s Moa AI is not a part');
  // HSK: daily buying is the default and the research allows no active part: a mix would be daily buying again.
  const hsk = [fake({ rule: 'daily', base: 'HSK', kind: 'collect' }), calm({ rule: 'donchEns', base: 'HSK' }), calm({ rule: 'trend', base: 'HSK' })];
  assert.equal(comboFor(hsk, 'HSK', aiOn('HSK')), null);
  assert.equal(comboFor(hsk, 'HSK'), null);
  // A coin with no default has no mix.
  assert.equal(comboFor([fake({ rule: 'trend', base: 'SOL' })], 'SOL'), null);
  assert.equal(comboFor([fake({ rule: 'basket', runnable: false })], 'BTC'), null);
});

test('the mix\'s money is on the whole stake: each part through its own result, Moa AI at its paper result (cash before)', () => {
  // Over the last year the basket ended at 0.746 of the start, the ensemble at 0.931, holding at 0.66.
  const year = (end: number) => { const c = curve(1); const from = c.length - 366; return c.map((p, i) => ({ ...p, value: i < from ? 1 : 1 + (end - 1) * ((i - from) / 365) })); };
  const basket = fake({ rule: 'basket', equity: year(0.746), bench: year(0.66) }), mid = calm({ rule: 'donchEns', equity: year(0.931), bench: year(0.66) });
  const parts = comboFor([basket, mid], 'BTC', aiOn())!;
  for (const lang of ['ko', 'en'] as const) {
    const m = comboMoney(parts, 365, lang)!, stake = stakeOf(lang);
    assert.deepEqual(m.left, [], 'nothing left out');
    assert.equal(m.put, stake, 'the figure is on the whole stake the bar names');
    assert.deepEqual(m.rows.map((r) => r.now), [shownMoney(lang, stake * 0.6 * 0.746), shownMoney(lang, stake * 0.3 * 0.931), shownMoney(lang, stake * 0.1)], 'Moa AI with no decision yet: its stake, in cash');
    assert.equal(m.now, m.rows.reduce((s, r) => s + r.now!, 0), 'the figure is the sum of the amounts on screen');
    assert.equal(m.hold, shownMoney(lang, stake * 0.66), 'holding with the same money');
    assert.equal(m.diff, m.now - m.hold);
    assert.equal(m.verdict, 'ahead');
    assert.ok(m.down && !m.up, 'ahead of holding but under what was put in: not green');
  }
  // Korean: 60만원 → 45만원, 30만원 → 28만원, 10만원 cash; together 83만원; holding 100만원 → 66만원.
  const ko = comboMoney(parts, 365, 'ko')!;
  assert.deepEqual([ko.rows[0].now, ko.rows[1].now, ko.rows[2].now, ko.now, ko.hold], [450_000, 280_000, 100_000, 830_000, 660_000]);
  // Moa AI with a paper record of the last 40 days at +5%: before that cash, then its paper curve.
  const last = basket.equity[basket.equity.length - 1].time;
  const paper = Array.from({ length: 41 }, (_, i) => ({ time: last - (40 - i) * DAY, value: 1 + 0.05 * (i / 40) }));
  const ai = { ...aiOn(), equity: paper };
  const withAi = comboMoney(comboFor([basket, mid], 'BTC', ai)!, 365, 'ko')!;
  assert.equal(withAi.rows[2].now, shownMoney('ko', 100_000 * 1.05), 'the whole paper result: the period starts before its first decision');
  assert.ok(Math.abs(aiStretch(ai, 20, last) - (1.05 / (1 + 0.05 * (20 / 40)) - 1)) < 1e-12, 'a period inside the record: from that day on');
  assert.equal(aiStretch(aiOn(), 365, last), 0, 'no decision yet: cash');
  // Above what was put in is the only green.
  const up = comboMoney(comboFor([fake({ rule: 'basket', equity: year(1.4), bench: year(1.2) })], 'BTC')!, 365, 'ko')!;
  assert.ok(up.up && !up.down);
  // A period longer than the record: no figure at all, never a guess.
  assert.equal(comboMoney(parts, 3000, 'ko'), null);
  assert.equal(comboMoney([parts[2]], 365, 'ko'), null, 'Moa AI alone has nothing to show');
});

test('the mix\'s worst drop: one backtest of the parts at their shares, never rebalanced', () => {
  // The core falls 40% and recovers; the mid part never moves; Moa AI is cash.
  const n = 400, at = (i: number) => 1_700_000_000 + i * DAY;
  const dip = Array.from({ length: n }, (_, i) => ({ time: at(i), value: i < 200 ? 1 - 0.4 * (i / 200) : 0.6 + 0.4 * ((i - 200) / 199) }));
  const flatC = Array.from({ length: n }, (_, i) => ({ time: at(i), value: 1 }));
  const parts = comboFor([fake({ rule: 'basket', equity: dip, bench: dip }), calm({ rule: 'donchEns', equity: flatC, bench: dip })], 'BTC', aiOn())!;
  assert.deepEqual(parts.map((p) => p.share), [60, 30, 10]);
  const dd = comboDrop(parts, 365)!;
  // From the period's first day (day 34 of the curve), at the core's bottom: 0.6·(0.6/v0) + 0.3 + 0.1.
  const v0 = 1 - 0.4 * (34 / 200);
  assert.ok(Math.abs(dd - (1 - (0.6 * (0.6 / v0) + 0.4))) < 1e-9, String(dd));
  assert.equal(comboMoney(parts, 365, 'ko')!.maxDd, dd, 'the money figure carries it');
  assert.equal(comboDrop(parts, 3000), undefined, 'longer than the record: not known');
});

test('the budget is cut by the shares and adds up to the cent; each part starts as the hire sheet would start it', () => {
  const parts = comboFor([fake({ rule: 'basket' }), calm({ rule: 'donchEns' })], 'BTC', aiOn())!;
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
