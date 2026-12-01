import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, type HiredAgent } from './runner.ts';
import { agentRows, totalPnl } from './portfolio.ts';
import { checkChange, checkCoin, cleanMine, MAX_BUDGET, mineSummary, readAgentAsk, type MineAgent } from './chatAgents.ts';
import { cleanVaultChange } from './chatOrders.ts';
import { editSteps, walletSteps } from './hireSteps.ts';
import type { VaultInfo } from './parts.tsx';

const NOW = 1_800_000_000_000;
const hired = (p: Partial<HiredAgent> = {}): HiredAgent => ({
  id: 'bas', createdAt: NOW - DAY, asset: 'BTC', perBuyUsd: 100, budgetUsd: 100, mode: 'ask', paused: false, fired: [], fills: [], log: [],
  source: { type: 'market', agentId: 'basket-BTCUSDT-PERPETUAL', kind: 'position', rule: 'basket', base: 'BTC' }, ...p,
});
const buy = (usd: number, qty: number) => ({ at: NOW - 1000, side: 'buy' as const, usd, qty });
const NAMES: Record<string, { name: string; aka: string[] }> = {
  bas: { name: 'BTC 든든 바구니', aka: ['BTC Basket'] }, dual: { name: 'ETH 듀얼', aka: ['ETH Dual'] }, dca: { name: 'HSK 꾸준이', aka: ['HSK Steady'] }, plan: { name: '내 ETH 계획', aka: ['My ETH plan'] },
};
const names = (h: HiredAgent) => NAMES[h.id] ?? { name: h.id };
const prices: Record<string, number> = { BTC: 50_000, ETH: 2000, HSK: 0.5 };
const priceOf = (a: string) => prices[a];

const BASKET = hired({ fills: [buy(40, 0.001)] });   // 0.001 BTC now $50: +$10
const DUAL = hired({ id: 'dual', asset: 'ETH', perBuyUsd: 10, budgetUsd: 60, source: { type: 'market', agentId: 'dualMom-ETHUSDT-PERPETUAL', kind: 'position', rule: 'dualMom', base: 'ETH' } });
const DCA = hired({ id: 'dca', asset: 'HSK', perBuyUsd: 5, budgetUsd: 50, mode: 'auto', source: { type: 'market', agentId: 'daily-HSK', kind: 'collect', rule: 'daily', base: 'HSK' } });
const PLAN = hired({ id: 'plan', asset: 'ETH', perBuyUsd: 5, budgetUsd: 40, source: { type: 'custom', goal: 'buy a little ETH', plan: { steps: [{ kind: 'accumulate', asset: 'ETH', perBuyUsd: 5, every: 'day' }], missing: [] } } });
const ALL = [BASKET, DUAL, DCA, PLAN];
const mine = (list = ALL, demo = true) => mineSummary(list, priceOf, NOW, names, demo);
const byId = (id: string, list = ALL): MineAgent => mine(list).agents.find((a) => a.id === id)!;

test('the summary carries the numbers My agents shows, and says "not known" as null, never zero', () => {
  const m = mine();
  const rows = agentRows(ALL, priceOf, NOW);
  const bas = m.agents[0];
  assert.equal(bas.pnlUsd, 10);
  assert.equal(bas.pnlUsd, rows[0].pnl, 'the same profit as the portfolio row');
  assert.equal(bas.valueUsd, 50);
  assert.equal(bas.spentUsd, 40);
  assert.equal(bas.perBuyUsd, null, 'a weight agent has no amount per buy');
  assert.equal(m.agents[1].pnlUsd, null, 'nothing filled: no profit or loss is known');
  assert.equal(m.agents[1].perBuyUsd, 10);
  assert.equal(m.total.pnlUsd, totalPnl(rows)!.usd);
  assert.equal(m.total.budgetUsd, 250);
  assert.equal(m.total.count, 4);
  // with no price the coins count at cost and the profit is not known
  const blind = mineSummary([BASKET], () => undefined, NOW, names, true).agents[0];
  assert.deepEqual([blind.valueUsd, blind.atCost, blind.pnlUsd], [40, true, null]);
});

test('each agent says how often it looks, and only a plan with a buying step can change that', () => {
  assert.deepEqual([byId('bas').checks, byId('bas').paceEditable], ['day', false]);
  assert.deepEqual([byId('dca').kind, byId('dca').checks, byId('dca').paceEditable], ['collect', 'day', false]);
  assert.deepEqual([byId('plan').kind, byId('plan').checks, byId('plan').paceEditable], ['plan', 'day', true]);
  const hourly = hired({ id: 'h', source: { type: 'market', agentId: 'rsi2h-BTCUSDT-PERPETUAL', kind: 'position', rule: 'rsi2h', base: 'BTC' } });
  assert.equal(mineSummary([hourly], priceOf, NOW, names, true).agents[0].checks, 'hour');
  const guardOnly = hired({ id: 'g', source: { type: 'custom', goal: 'guard', plan: { steps: [{ kind: 'stopLoss', asset: 'BTC', dropPct: 10, sellFraction: 1 }], missing: [] } } });
  assert.equal(mineSummary([guardOnly], priceOf, NOW, names, true).agents[0].paceEditable, false);
});

test('what arrives at the server is cleaned: unknown fields go, broken agents are dropped', () => {
  const m = mine();
  assert.deepEqual(cleanMine(JSON.parse(JSON.stringify(m)))!.agents.map((a) => a.id), ['bas', 'dual', 'dca', 'plan']);
  assert.equal(cleanMine(null), null);
  assert.equal(cleanMine({ agents: 'x' }), null);
  const dirty = cleanMine({ demo: false, agents: [{ ...m.agents[0], name: 'a\nb', evil: 'x', budgetUsd: 'lots' }, { ...m.agents[1], state: 'flying' }, { ...m.agents[2], name: `${'n'.repeat(200)}` }, m.agents[2]] })!;
  assert.deepEqual(dirty.agents.map((a) => a.id), ['dca'], 'a non-number budget, an unknown state and a repeated id are refused');
  assert.equal(dirty.agents[0].name.length, 60);
  assert.equal(dirty.demo, false);
  assert.equal(cleanMine({ agents: [] })!.demo, true, 'not said: treated as the demo');
  assert.equal(cleanMine({ agents: Array.from({ length: 40 }, (_, i) => ({ ...m.agents[1], id: `a${i}` })) })!.agents.length, 12);
});

test('a budget change is checked by code: unknown agent, bad and out-of-range amounts are refused with a reason', () => {
  const list = mine().agents;
  const ok = checkChange({ action: 'amounts', agent: 'bas', budgetUsd: 50 }, list);
  assert.ok(ok.ok);
  assert.deepEqual(ok.diffs, [{ id: 'bas', name: 'BTC 든든 바구니', what: 'budget', from: 100, to: 50 }]);
  assert.deepEqual(ok.to, { perBuyUsd: 50, budgetUsd: 50 }, 'a weight agent is saved with its budget as its amount, as the sheet does');
  assert.ok(ok.notes.includes('mayRebalance') && ok.notes.includes('asks'));
  const no = (x: unknown, l = list) => { const r = checkChange(x, l); assert.equal(r.ok, false); return r.ok ? '' : r.why; };
  assert.equal(no({ action: 'amounts', agent: 'nobody', budgetUsd: 50 }), 'unknown');
  assert.equal(no({ action: 'amounts', agent: 'bas', budgetUsd: 50 }, []), 'none');
  assert.equal(no({ action: 'amounts', agent: 'bas' }), 'noAmount');
  assert.equal(no({ action: 'amounts', agent: 'bas', budgetUsd: -5 }), 'badAmount');
  assert.equal(no({ action: 'amounts', agent: 'bas', budgetUsd: Number.NaN }), 'badAmount');
  assert.equal(no({ action: 'amounts', agent: 'bas', budgetUsd: '50' }), 'badAmount');
  assert.equal(no({ action: 'amounts', agent: 'bas', budgetUsd: 0.5 }), 'tooSmall');
  assert.equal(no({ action: 'amounts', agent: 'bas', budgetUsd: MAX_BUDGET + 1 }), 'tooBig');
  assert.equal(no({ action: 'amounts', agent: 'bas', budgetUsd: 100 }), 'same');
  assert.equal(no({ action: 'amounts', agent: 'bas', perBuyUsd: 5 }), 'noPerBuy');
  assert.equal(no({ action: 'amounts', agent: 'dual', budgetUsd: 5 }), 'budgetUnderBuy');
  assert.equal(no({ action: 'amounts', agent: 'dual', perBuyUsd: 80 }), 'buyOverBudget');
  assert.equal(no({ action: 'amounts', agent: 'dual', perBuyUsd: 6000, budgetUsd: 9000 }), 'tooBig');
  assert.equal(no({ action: 'explode', agent: 'dual' }), 'badAction');
  // both amounts at once, and what a smaller budget than what is spent says
  const both = checkChange({ action: 'amounts', agent: 'dual', perBuyUsd: 5, budgetUsd: 20.004 }, list);
  assert.ok(both.ok);
  assert.deepEqual(both.to, { perBuyUsd: 5, budgetUsd: 20 });
  assert.deepEqual(both.diffs.map((d) => d.what), ['budget', 'perBuy']);
  const spent = checkChange({ action: 'amounts', agent: 'bas', budgetUsd: 30 }, list);
  assert.ok(spent.ok && spent.notes.includes('spentOver'));
});

test('pause and resume: one agent or all, and never one that is already there', () => {
  const paused = [BASKET, { ...DUAL, paused: true }, DCA, PLAN];
  const list = mine(paused).agents;
  const all = checkChange({ action: 'pause', agent: 'all' }, list);
  assert.ok(all.ok);
  assert.deepEqual(all.diffs.map((d) => d.id), ['bas', 'dca', 'plan'], 'the paused one is left out');
  const why = (x: unknown, l = list) => { const r = checkChange(x, l); return r.ok ? 'ok' : r.why; };
  assert.equal(why({ action: 'pause', agent: 'dual' }), 'paused');
  assert.equal(why({ action: 'resume', agent: 'bas' }), 'notPaused');
  assert.equal(why({ action: 'resume', agent: 'dual' }), 'ok');
  assert.equal(why({ action: 'resume', agent: 'all' }, mine().agents), 'nonePaused');
  assert.equal(why({ action: 'pause', agent: 'ghost' }), 'unknown');
  const resume = checkChange({ action: 'resume', agent: 'all' }, list);
  assert.ok(resume.ok && resume.diffs.length === 1 && resume.diffs[0].to === 'running');
  // an agent waiting for an answer: pausing drops the order it asks about, and the card says so
  const asking = mine([{ ...DUAL, pending: { id: 'o', at: NOW, side: 'buy', usd: 10, why: { k: 'signalOn' } } }]).agents;
  const p = checkChange({ action: 'pause', agent: 'dual' }, asking);
  assert.ok(p.ok && p.notes.includes('dropsAsk'));
});

test('deleting is for one known agent; the check says it keeps its coins and that one on auto stops', () => {
  const list = mine().agents;
  const r = checkChange({ action: 'remove', agent: 'dca' }, list);
  assert.ok(r.ok);
  assert.deepEqual(r.change, { action: 'remove', agent: 'dca' });
  assert.deepEqual(r.diffs, [{ id: 'dca', name: 'HSK 꾸준이', what: 'state', from: 'running', to: 'removed' }]);
  assert.deepEqual(r.notes, ['keepsCoins', 'autoStops']);
  const ask = checkChange({ action: 'remove', agent: 'bas' }, list);
  assert.ok(ask.ok);
  assert.deepEqual(ask.notes, ['keepsCoins'], 'one that asks first has nothing running on the server');
  const bad = checkChange({ action: 'remove', agent: 'nobody' }, list);
  assert.equal(bad.ok ? '' : bad.why, 'unknown');
  const all = checkChange({ action: 'remove', agent: 'all' }, list);
  assert.equal(all.ok ? '' : all.why, 'unknown', 'never every agent at once');
});

test('pace: only a plan made in the chat; a market agent is refused with what it really does', () => {
  const list = mine().agents;
  const r = checkChange({ action: 'pace', agent: 'plan', every: 'week' }, list);
  assert.ok(r.ok);
  assert.deepEqual(r.diffs, [{ id: 'plan', name: '내 ETH 계획', what: 'pace', from: 'day', to: 'week' }]);
  const why = (x: unknown) => { const c = checkChange(x, list); return c.ok ? 'ok' : c.why; };
  assert.equal(why({ action: 'pace', agent: 'plan', every: 'day' }), 'same');
  assert.equal(why({ action: 'pace', agent: 'plan', every: 'minute' }), 'badPace');
  assert.equal(why({ action: 'pace', agent: 'dual', every: 'week' }), 'fixedPace');
  assert.equal(why({ action: 'pace', agent: 'dca', every: 'week' }), 'fixedPace');
  assert.equal(why({ action: 'pace', agent: 'bas', every: 'hour' }), 'fixedPace');
});

test('another coin is a new hire: only HSK, ETH and BTC, never the same coin, not for a plan', () => {
  const list = mine().agents;
  assert.deepEqual(checkCoin('dual', 'btc', list), { ok: true, rule: 'dualMom', coin: 'BTC', from: list[1] });
  const why = (id: unknown, coin: unknown) => { const r = checkCoin(id, coin, list); return r.ok ? 'ok' : r.why; };
  assert.equal(why('dual', 'ETH'), 'sameCoin');
  assert.equal(why('dual', 'SOL'), 'notTradable');
  assert.equal(why('plan', 'BTC'), 'plan');
  assert.equal(why('nobody', 'BTC'), 'unknown');
});

test('plain sentences about my agents are read without the AI', () => {
  const list = mine().agents;
  const read = (q: string, last?: string, l = list) => readAgentAsk(q, l, last);
  assert.deepEqual(read('든든 바구니 예산을 50달러로 줄여줘'), { k: 'change', change: { action: 'amounts', agent: 'bas', budgetUsd: 50 } });
  assert.deepEqual(read('lower the BTC Basket budget to $50'), { k: 'change', change: { action: 'amounts', agent: 'bas', budgetUsd: 50 } });
  assert.deepEqual(read('바구니 30불로 낮춰'), { k: 'change', change: { action: 'amounts', agent: 'bas', budgetUsd: 30 } });
  assert.deepEqual(read('듀얼 한 번에 5달러만 사게 해줘'), { k: 'change', change: { action: 'amounts', agent: 'dual', perBuyUsd: 5 } });
  assert.deepEqual(read('듀얼 멈춰'), { k: 'change', change: { action: 'pause', agent: 'dual' } });
  assert.deepEqual(read('멈춰'), { k: 'change', change: { action: 'pause', agent: 'all' } });
  assert.deepEqual(read('stop the agents'), { k: 'change', change: { action: 'pause', agent: 'all' } });
  assert.deepEqual(read('다시 켜줘', 'dual', mine([BASKET, { ...DUAL, paused: true }]).agents), { k: 'change', change: { action: 'resume', agent: 'dual' } });
  assert.deepEqual(read('다시 켜줘'), { k: 'change', change: { action: 'resume', agent: 'all' } });
  assert.deepEqual(read('듀얼 삭제해줘'), { k: 'change', change: { action: 'remove', agent: 'dual' } });
  assert.deepEqual(read('delete the dual agent'), { k: 'change', change: { action: 'remove', agent: 'dual' } });
  assert.deepEqual(read('그거 지워줘', 'plan'), { k: 'change', change: { action: 'remove', agent: 'plan' } });
  const which = read('에이전트 삭제해줘');
  assert.equal(which?.k, 'which', 'several agents and none named: it asks which, it never deletes all');
  assert.equal(read('대화 지워줘', 'plan'), undefined, 'clearing the chat is not about an agent');
  assert.deepEqual(read('하루에 한 번만 봐', 'dual'), { k: 'change', change: { action: 'pace', agent: 'dual', every: 'day' } });
  assert.deepEqual(read('내 ETH 계획 일주일에 한 번만 사'), { k: 'change', change: { action: 'pace', agent: 'plan', every: 'week' } });
  assert.deepEqual(read('check once a week'), { k: 'change', change: { action: 'pace', agent: 'plan', every: 'week' } }, 'with none named, the one agent that has a pace');
  assert.deepEqual(read('듀얼 ETH 말고 BTC로 바꿔줘'), { k: 'coin', agent: 'dual', coin: 'BTC' });
  assert.deepEqual(read('ETH로 바꿔줘', 'bas'), { k: 'coin', agent: 'bas', coin: 'ETH' });
  assert.deepEqual(read('switch it to SOL', 'bas'), { k: 'coin', agent: 'bas', coin: 'SOL' });
  assert.deepEqual(read('더 조심스럽게', 'dual'), { k: 'careful', agent: 'dual' });
  assert.deepEqual(read('be more careful'), { k: 'careful', agent: undefined });
  assert.deepEqual(read('내 에이전트 어때?'), { k: 'show' });
  assert.deepEqual(read('뭐 들고 있어?'), { k: 'show' });
  assert.deepEqual(read('지금 얼마 벌었어?'), { k: 'show' });
  assert.deepEqual(read('show my agents'), { k: 'show' });
});

test('sentences that are about something else are left alone', () => {
  const list = mine().agents;
  for (const q of ['하루 한도 30달러로 해줘', '손절 10%로', '금고 잠가줘', 'set the daily limit to $50', 'BTC 1달러 사줘', 'buy $5 of ETH', '비트코인 어때?', '비트코인 지금 얼마야?',
    '매일 비트코인 10달러씩 사줘', '차트를 ETH로 바꿔줘', '비트코인 그만큼 올랐어?', '손절 꺼줘', '스프레드 알려줘', '비트코인 살 때 조심할 점이 뭐야?', '대화 기록 지워줘']) {
    assert.equal(readAgentAsk(q, list, 'dual'), undefined, q);
  }
  assert.equal(readAgentAsk('듀얼 멈춰', []), undefined, 'no hired agent: nothing to read');
});

test('a vault change the AI asks for is kept only if the words could have said it', () => {
  assert.deepEqual(cleanVaultChange({ kind: 'limits', perDay: 30 }), { kind: 'limits', perDay: 30 });
  assert.deepEqual(cleanVaultChange({ kind: 'limits', perTrade: null }), { kind: 'limits', perTrade: null });
  assert.deepEqual(cleanVaultChange({ kind: 'stop', pct: 0 }), { kind: 'stop', pct: 0 });
  assert.deepEqual(cleanVaultChange({ kind: 'lock', on: true }), { kind: 'lock', on: true });
  for (const bad of [null, {}, { kind: 'limits' }, { kind: 'limits', perDay: -1 }, { kind: 'limits', perDay: 10, perTrade: 5 }, { kind: 'stop', pct: 95 }, { kind: 'stop', pct: 0.5 }, { kind: 'lock', on: 'yes' }, { kind: 'withdraw', to: '0x1' }]) {
    assert.equal(cleanVaultChange(bad), undefined, JSON.stringify(bad));
  }
});

test('amounts the vault also keeps on chain need the owner’s wallet, so the chat sends them to the sheet', () => {
  const day = 86_400;
  const net = { chainId: 177, explorer: '', usdt: '0x', tokens: [], agent: '0xa' };
  const v3 = (over: Partial<VaultInfo> = {}): VaultInfo => ({ configured: true, version: 3, net, session: { agent: '0xa', until: NOW / 1000 + 60 * day, maxTradeUsdt: '50', assets: ['BTC', 'ETH', 'HSK'], ours: true }, ...over });
  assert.deepEqual(editSteps(null, DUAL, { perBuyUsd: 10, budgetUsd: 30 }, NOW), { session: false, budget: false }, 'the demo: saved at once');
  assert.deepEqual(editSteps(v3(), DUAL, { perBuyUsd: 10, budgetUsd: 30 }, NOW), { session: false, budget: false });
  assert.deepEqual(editSteps(v3({ budgetsOn: true }), DUAL, { perBuyUsd: 10, budgetUsd: 30 }, NOW), { session: false, budget: true });
  assert.deepEqual(editSteps(v3({ budgetsOn: true }), DUAL, { perBuyUsd: 5, budgetUsd: 60 }, NOW), { session: false, budget: false }, 'the budget itself did not change');
  assert.deepEqual(editSteps(v3(), DUAL, { perBuyUsd: 60, budgetUsd: 60 }, NOW), { session: true, budget: false }, 'a buy above the session’s cap');
  assert.equal(editSteps(v3({ session: undefined }), DUAL, { perBuyUsd: 10, budgetUsd: 30 }, NOW).session, true);
  // a collect agent that may double a day's buy needs room for twice the amount
  const smart = { ...DCA, source: { type: 'market' as const, agentId: 'smart-HSK', kind: 'collect' as const, rule: 'smart' as const, base: 'HSK' } };
  assert.equal(editSteps(v3(), smart, { perBuyUsd: 30, budgetUsd: 60 }, NOW).session, true);
  assert.equal(walletSteps(v3({ version: 2 }), { coin: 'BTC', per: 500, budgetUsd: 1 }, NOW).session, false, 'an older vault has no session');
});

/* ---------- round 9: requests with several parts, none dropped ---------- */
import { clausesOf, paceStep, readParts } from './chatAgents.ts';

const HUNT = hired({ id: 'hunt', asset: 'BTC', perBuyUsd: 10, budgetUsd: 100, source: { type: 'market', agentId: 'spread-BTC', kind: 'position', rule: 'spread', base: 'BTC' } });
const AIP = hired({ id: 'aip', asset: 'BTC', perBuyUsd: 100, budgetUsd: 100, source: { type: 'market', agentId: 'aiPilot-BTC', kind: 'position', rule: 'aiPilot', base: 'BTC' } });
const LIVE_NAMES: Record<string, { name: string; aka: string[] }> = { hunt: { name: 'BTC 스프레드 헌터', aka: ['BTC Spread Hunter'] }, aip: { name: 'BTC Moa AI', aka: ['BTC Moa AI'] } };
const live = () => mineSummary([HUNT, AIP], priceOf, NOW, (h) => LIVE_NAMES[h.id], true).agents;

test('"한 번에 5달러만 쓰고, 덜 자주 거래하게 해줘": both parts are read, the second for the agent the first named', () => {
  const parts = readParts('스프레드 헌터 한 번에 5달러만 쓰고, 덜 자주 거래하게 해줘', live());
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map((p) => p.k), ['agent', 'agent']);
  assert.deepEqual(parts[0].k === 'agent' && parts[0].ask, { k: 'change', change: { action: 'amounts', agent: 'hunt', perBuyUsd: 5 } });
  const second = parts[1].k === 'agent' ? parts[1].ask : null;
  assert.ok(second && second.k === 'change' && second.change.action === 'pace' && second.change.agent === 'hunt', 'less often, for the spread hunter');
  // ... and the check says plainly that its pace cannot change (the chat then offers the nearest real things).
  const r = checkChange(second!.k === 'change' ? second!.change : null, live());
  assert.deepEqual(r.ok ? null : r.why, 'fixedPace');
});

test('"손절 10%로 걸고 ETH도 같이 봐줘": the vault part and the coin part, in order', () => {
  const parts = readParts('손절 10%로 걸고 ETH도 같이 봐줘', live(), 'hunt');
  assert.deepEqual(parts.map((p) => p.k), ['vault', 'agent']);
  assert.deepEqual(parts[1].k === 'agent' && parts[1].ask, { k: 'coin', agent: 'hunt', coin: 'ETH' }, 'the agent talked about last, on ETH as well');
  // With two agents and none named or talked about, the coin part asks which one.
  const which = readParts('손절 10%로 걸고 ETH도 같이 봐줘', live());
  assert.equal(which[1].k === 'agent' && which[1].ask.k, 'coinWhich');
});

test('"거래 좀 덜 자주 해줘" is a pace wish, not a generic question', () => {
  const one = readAgentAsk('거래 좀 덜 자주 해줘', [byId('dual')]);
  assert.deepEqual(one, { k: 'change', change: { action: 'pace', agent: 'dual', every: 'week' } });
  const r = checkChange(one!.k === 'change' ? one!.change : null, [byId('dual')]);
  assert.equal(r.ok ? null : r.why, 'fixedPace', 'a market agent decides on its own candles: refused with the reason');
  // A plan made in the chat steps one slower.
  assert.deepEqual(readAgentAsk('trade less often', [byId('plan')]), { k: 'change', change: { action: 'pace', agent: 'plan', every: 'week' } });
  assert.deepEqual([paceStep('hour', 'less'), paceStep('day', 'more'), paceStep('week', 'less'), paceStep('4h', 'less')], ['day', 'hour', 'week', 'week']);
});

test('one-part sentences are still read whole; a part that only names an agent joins the next', () => {
  assert.deepEqual(readParts('듀얼 멈춰', [byId('dual')]), []);
  assert.deepEqual(clausesOf('듀얼, 멈춰'), ['듀얼', '멈춰']);
  assert.deepEqual(readParts('듀얼, 멈춰', [byId('dual'), byId('bas')]), [], 'joined into one part: read whole');
  const parts = readParts('듀얼 멈추고 바구니 예산 50달러로 줄여줘', [byId('dual'), byId('bas')]);
  assert.deepEqual(parts.map((p) => (p.k === 'agent' && p.ask.k === 'change' ? [p.ask.change.action, p.ask.change.agent] : p.k)), [['pause', 'dual'], ['amounts', 'bas']]);
  const other = readParts('듀얼 멈추고 차트도 열어줘', [byId('dual')]);
  assert.deepEqual(other.map((p) => p.k), ['agent', 'other'], 'a part the reader cannot do is kept, to be said back, not dropped');
});
