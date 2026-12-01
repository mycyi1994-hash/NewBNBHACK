// The chat's tools about the user's own agents, called as the model would call them, without the model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeTool, coinTool, mineTool, refusalText, vaultBrief, vaultTool } from './moaTools.ts';
import { withPace } from './api.ts';
import { checkChange, cleanMine, mineSummary } from '../src/chatAgents.ts';
import { DAY, type HiredAgent } from '../src/runner.ts';

const NOW = 1_800_000_000_000;
const hired = (p: Partial<HiredAgent> = {}): HiredAgent => ({
  id: 'bas', createdAt: NOW - DAY, asset: 'BTC', perBuyUsd: 100, budgetUsd: 100, mode: 'ask', paused: false, fired: [], fills: [], log: [],
  source: { type: 'market', agentId: 'basket-BTCUSDT-PERPETUAL', kind: 'position', rule: 'basket', base: 'BTC' }, ...p,
});
const PLAN_SRC = { type: 'custom' as const, goal: 'buy a little ETH', plan: { steps: [{ kind: 'accumulate' as const, asset: 'ETH' as const, perBuyUsd: 5, every: 'day' as const }, { kind: 'stopLoss' as const, asset: 'ETH' as const, dropPct: 10, sellFraction: 1 }], missing: [] } };
const LIST = [
  hired({ fills: [{ at: NOW - 1000, side: 'buy', usd: 40, qty: 0.001 }] }),
  hired({ id: 'dual', asset: 'ETH', perBuyUsd: 10, budgetUsd: 60, mode: 'auto', source: { type: 'market', agentId: 'dualMom-ETHUSDT-PERPETUAL', kind: 'position', rule: 'dualMom', base: 'ETH' } }),
  hired({ id: 'plan', asset: 'ETH', perBuyUsd: 5, budgetUsd: 40, source: PLAN_SRC }),
];
const NAMES: Record<string, string> = { bas: 'BTC Basket', dual: 'ETH Dual', plan: 'My ETH plan' };
const price: Record<string, number> = { BTC: 50_000, ETH: 2000 };
// As it travels: built in the browser, sent as JSON, cleaned by the server.
const sent = (demo: boolean, list = LIST) => cleanMine(JSON.parse(JSON.stringify(mineSummary(list, (a) => price[a], NOW, (h) => ({ name: NAMES[h.id] }), demo))))!;

test('get_my_agents answers from what the browser shows, says the demo is a demo, and never turns "not known" into a number', () => {
  const out = mineTool(sent(true), null);
  assert.equal((out as { agents: unknown[] }).agents.length, 3);
  const text = JSON.stringify(out);
  assert.match(text, /DEMO/);
  assert.match(text, /"vault":"none \(demo\)"/);
  const [bas, dual] = (out as { agents: Record<string, unknown>[] }).agents;
  assert.equal(bas.profitOrLossUsd, 10);
  assert.equal(bas.valueNowUsd, 50);
  assert.match(String(dual.profitOrLossUsd), /not known/);
  assert.equal(dual.works, 'on its own');
  assert.equal((out as { total: { budgetUsd: number } }).total.budgetUsd, 200);
  // a logged-in wallet: the vault the server read itself goes along
  const real = mineTool(sent(false), vaultBrief({ configured: true, usdtBalance: '29', holdings: [{ symbol: 'WBTC', amount: '0.001', costUsdt: '40', valueUsdt: '50' }], maxTradeUsdt: '50', maxDailyUsdt: '100', stopLossBps: 1500, paused: false }));
  assert.match(JSON.stringify(real), /a real vault is connected/);
  assert.deepEqual((real as { vault: unknown }).vault, { usdt: '29', holdings: [{ coin: 'WBTC', amount: '0.001', costUsdt: '40', valueNowUsdt: '50' }], limits: { perTradeUsdt: '50', perDayUsdt: '100' }, stopLoss: '15%', lockedByOwner: false });
  assert.equal(vaultBrief({ configured: false }), null);
  assert.equal(vaultBrief(null), null);
  // nothing sent, or nothing hired: said in words, no made-up list
  assert.match(JSON.stringify(mineTool(null, null)), /cannot see them/);
  assert.match(JSON.stringify(mineTool(sent(true, []), null)), /hired no agent/);
});

test('propose_agent_change: a good change comes back as a card, a bad one as a plain reason, and nothing is changed', () => {
  const mine = sent(true);
  const before = JSON.stringify(mine);
  const ok = changeTool({ agent: 'bas', action: 'amounts', budgetUsd: 50 }, mine);
  assert.ok(ok.ok);
  assert.deepEqual(ok.change, { action: 'amounts', agent: 'bas', budgetUsd: 50 });
  assert.match(ok.content, /BTC Basket: budget \$100 → \$50/);
  assert.match(ok.content, /Nothing has changed and no trade is sent/);
  assert.match(ok.content, /demo/);
  assert.equal(JSON.stringify(mine), before, 'the tool reads; it changes nothing');
  const no = (input: unknown) => { const r = changeTool(input, mine); assert.equal(r.ok, false); return r.content; };
  assert.match(no({ agent: 'someone', action: 'pause' }), /No hired agent has that id/);
  assert.match(no({ agent: 'bas', action: 'amounts', budgetUsd: 1e9 }), /above \$50000/);
  assert.match(no({ agent: 'dual', action: 'amounts', budgetUsd: 5 }), /below the \$10 ETH Dual buys each time/);
  assert.match(no({ agent: 'bas', action: 'amounts', perBuyUsd: 5 }), /no amount per buy/);
  assert.match(no({ agent: 'dual', action: 'pace', every: 'week' }), /cannot be told another pace: it decides when its candle closes, once a day.*nearest real things/);
  assert.match(no({ agent: 'bas', action: 'amounts', budgetUsd: 0.2 }), /under \$1/);
  assert.match(no({ agent: 'bas', action: 'resume' }), /not paused/);
  assert.match(no({ agent: 'bas', action: 'sell_everything' }), /Not a change the app has/);
  assert.match(no({ agent: 'all', action: 'remove' }), /No hired agent has that id/);
  assert.match(changeTool({ agent: 'bas', action: 'pause' }, null).content, /were not sent/);
  // pause all, a plan's pace, and deleting one agent
  const all = changeTool({ agent: 'all', action: 'pause' }, mine);
  assert.ok(all.ok && /BTC Basket: running → paused; ETH Dual: running → paused; My ETH plan: running → paused/.test(all.content));
  const pace = changeTool({ agent: 'plan', action: 'pace', every: 'week' }, mine);
  assert.ok(pace.ok && /buys once a day → once a week/.test(pace.content));
  const del = changeTool({ agent: 'dual', action: 'remove' }, sent(false));
  assert.ok(del.ok);
  assert.deepEqual(del.change, { action: 'remove', agent: 'dual' });
  assert.match(del.content, /delete ETH Dual \(it sells nothing: coins it bought stay in the vault; it stops working\)/);
  assert.doesNotMatch(del.content, /demo/);
});

test('every refusal has words', () => {
  const mine = sent(true).agents;
  for (const why of ['none', 'unknown', 'badAction', 'noAmount', 'badAmount', 'tooSmall', 'tooBig', 'budgetUnderBuy', 'buyOverBudget', 'noPerBuy', 'same', 'paused', 'notPaused', 'done', 'noneRunning', 'nonePaused', 'fixedPace', 'badPace'] as const) {
    const text = refusalText({ ok: false, why, agent: mine[0], limit: 10 });
    assert.ok(text.length > 15 && !/undefined|NaN/.test(text), why);
  }
  const r = checkChange({ action: 'pace', agent: 'bas', every: 'hour' }, mine);
  assert.ok(!r.ok && /BTC Basket cannot be told another pace/.test(refusalText(r)));
  // The basket's pace is the sentence its card and hire sheet use (quantText BASKET_HOW), not "once a day, when its candle closes".
  assert.match(refusalText(r), /it looks once a month and trades only when its share moves 25 points or more/);
  assert.doesNotMatch(refusalText(r), /candle closes/);
});

test('propose_agent_on_coin: a new hire of the same rule, only where the market has it', () => {
  const market = [{ id: 'dualMom-BTCUSDT-PERPETUAL', rule: 'dualMom', base: 'BTC', runnable: true }, { id: 'dualMom-SOLUSDT', rule: 'dualMom', base: 'SOL', runnable: false }];
  const ok = coinTool({ agent: 'dual', coin: 'BTC' }, sent(true), market);
  assert.ok(ok.ok);
  assert.deepEqual(ok.hire, { agentId: 'dualMom-BTCUSDT-PERPETUAL', from: 'dual' });
  assert.match(ok.content, /new hire.*ETH Dual keeps running/);
  const no = (input: unknown, m = market) => { const r = coinTool(input, sent(true), m); assert.equal(r.ok, false); return r.content; };
  assert.match(no({ agent: 'dual', coin: 'SOL' }), /only HSK, ETH and BTC/);
  assert.match(no({ agent: 'dual', coin: 'ETH' }), /already on that coin/);
  assert.match(no({ agent: 'plan', coin: 'BTC' }), /propose_plan/);
  assert.match(no({ agent: 'x', coin: 'BTC' }), /No hired agent/);
  assert.match(no({ agent: 'dual', coin: 'HSK' }), /no HSK version of ETH Dual/);
});

test('propose_vault_change only opens the card the owner’s wallet signs, and only where there is a vault', () => {
  assert.match(vaultTool({ setting: 'stopLoss', value: 10 }, false).content, /no vault here/);
  const stop = vaultTool({ setting: 'stopLoss', value: 10 }, true);
  assert.ok(stop.ok);
  assert.deepEqual(stop.change, { kind: 'stop', pct: 10 });
  assert.match(stop.content, /You cannot sign it and nothing has changed on chain/);
  const day = vaultTool({ setting: 'dailyLimit', value: 0 }, true);
  assert.ok(day.ok);
  assert.deepEqual(day.change, { kind: 'limits', perDay: null });
  const lock = vaultTool({ setting: 'lock' }, true);
  assert.ok(lock.ok);
  assert.deepEqual(lock.change, { kind: 'lock', on: true });
  for (const bad of [{ setting: 'stopLoss', value: 99 }, { setting: 'tradeLimit', value: -3 }, { setting: 'dailyLimit' }, { setting: 'withdraw', value: 1 }, null]) {
    assert.equal(vaultTool(bad, true).ok, false, JSON.stringify(bad));
  }
});

test('the server takes a plan’s new pace from its owner and nothing else of the plan', () => {
  const had = PLAN_SRC;
  const sentSrc = { ...PLAN_SRC, goal: 'something else', plan: { steps: [{ kind: 'accumulate' as const, asset: 'BTC' as const, perBuyUsd: 9999, every: 'week' as const }, { kind: 'stopLoss' as const, asset: 'ETH' as const, dropPct: 99, sellFraction: 1 }], missing: [] } };
  const out = withPace(had, sentSrc);
  assert.deepEqual(out, { ...PLAN_SRC, plan: { steps: [{ ...PLAN_SRC.plan.steps[0], every: 'week' }, PLAN_SRC.plan.steps[1]], missing: [] } });
  const market = { type: 'market' as const, agentId: 'daily-HSK', kind: 'collect' as const, rule: 'daily' as const, base: 'HSK' };
  assert.equal(withPace(market, sentSrc), market, 'a market agent has no pace to take');
  assert.equal(withPace(had, market), had);
  assert.deepEqual(withPace(had, { type: 'custom', goal: '', plan: { steps: [{ kind: 'accumulate', asset: 'ETH', every: 'minute' as never }], missing: [] } }), had, 'a pace that is not one is ignored');
  assert.deepEqual(withPace(had, { type: 'custom' } as never), had, 'a plan that is not one is ignored');
});
