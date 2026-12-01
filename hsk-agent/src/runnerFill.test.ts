// What a hired agent really does over time (round 9, R1–R3): the decide functions run over a simulated price path,
// one runner pass per step, with every order filled at that step's price. Per kind of agent:
//  - in/out: fills its budget at cost in slices while its signal is on, sells all of it when the signal turns off,
//    and fills again next time (its budget is the most it holds at cost, not its lifetime buys);
//  - weight: keeps its target share of the budget inside its band;
//  - collect (DCA): one buy a day of its per-buy amount × the rule's multiple, until the budget is spent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterStop, book, budgetUsed, decide, leftToSpend, nextCheck, settle, shortBuy, statusOf, DAY, type DecideOpts, type HiredAgent, type Signal } from './runner.ts';
import { fillPlan, inOutPer, startAmounts, suggestedDay } from './hireSteps.ts';
import { parseIntent } from './intent.ts';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 8, 0);   // 1 Dec 2026, 08:00 UTC
const hired = (p: Partial<HiredAgent> = {}): HiredAgent => ({
  id: 'h1', createdAt: T0, asset: 'BTC', perBuyUsd: 10, budgetUsd: 100, mode: 'auto', paused: false, fired: [], fills: [], log: [],
  source: { type: 'market', agentId: 'ema-BTCUSDT-PERPETUAL', kind: 'position', rule: 'ema', base: 'BTC' }, ...p,
});

/** A price path that trends, swings and crashes: 300 runs. */
const PATH = Array.from({ length: 300 }, (_, t) => 100 * (1 + 0.25 * Math.sin(t / 12)) * (1 + 0.001 * t) * (t > 200 && t < 230 ? 0.7 : 1));
const sma = (t: number, n: number) => { const xs = PATH.slice(Math.max(0, t - n + 1), t + 1); return xs.reduce((a, b) => a + b, 0) / xs.length; };

/** One runner pass: decide, and fill any order at the price of the step (no fee: the books are what is tested here). */
function pass(h: HiredAgent, s: Signal, at: number, price: number, opts: DecideOpts = {}): HiredAgent {
  const d = decide(h, s, at, opts);
  if (d.type !== 'order') return h;
  const o = { ...d.order, id: `o${at}`, at };
  const r = o.side === 'buy' ? { ok: true as const, amountIn: String(o.usd), amountOut: String(o.usd! / price) } : { ok: true as const, amountIn: String(o.qty), amountOut: String(o.qty! * price) };
  return settle({ ...h, log: [...h.log, { at, k: 'asked', order: o }] }, o, r, at);
}

test('in/out agent over a price path: fills to its budget in slices while on, sells all when off, fills again (R1)', () => {
  const { perBuyUsd, budgetUsd } = startAmounts('ema', 100);
  assert.deepEqual({ perBuyUsd, budgetUsd }, { perBuyUsd: 10, budgetUsd: 100 }, 'the default hire: $10 a slice, $100 budget');
  for (const maxTradeUsd of [Infinity, 8]) {
    let h = hired({ perBuyUsd, budgetUsd });
    let onRuns = 0, cycles = 0, full = 0, wasOn = false, slices = 0;
    const need = Math.ceil(100 / Math.min(10, maxTradeUsd));
    for (let t = 20; t < PATH.length; t++) {
      const live = PATH[t] > sma(t, 20);
      if (live && !wasOn) cycles++;
      onRuns = live ? onRuns + 1 : 0;
      wasOn = live;
      const before = h.fills.length;
      h = pass(h, { kind: 'position', live }, T0 + t * 5 * 60_000, PATH[t], { maxTradeUsd });
      const added = h.fills.slice(before);
      assert.ok(added.length <= 1, 'one order per run');
      for (const f of added) if (f.side === 'buy') { slices++; assert.ok(f.usd <= Math.min(10, maxTradeUsd) + 1e-9, `a slice is never above the per-trade amount or the vault limit: ${f.usd}`); }
      const b = book(h);
      assert.ok(b.basis <= 100 + 1e-6, `never holds more than the budget at cost (${b.basis})`);
      if (!live) assert.equal(b.qty, 0, `the signal is off at run ${t}: it holds nothing`);
      if (onRuns === need) full++;
      if (onRuns >= need) assert.ok(b.basis >= 99.99, `on for ${onRuns} runs: it holds its whole budget at cost (${b.basis.toFixed(2)})`);
      assert.equal(statusOf(h, T0 + t * 5 * 60_000), b.qty > 0 ? 'working' : 'waiting', 'an in/out agent is never "done"');
    }
    const b = book(h);
    assert.ok(cycles >= 4, `the path turns the signal on several times (${cycles})`);
    assert.ok(b.spent > 3 * 100, `its lifetime buys pass its budget several times over (${b.spent.toFixed(0)}): sales free the budget`);
    assert.ok(full >= 3, `it was on long enough to fill several times (${full})`);
    assert.ok(slices >= full * need, 'each time, in slices');
  }
});

test('in/out agent: what counts against its budget is what it holds at cost, freed again by a sale', () => {
  const h = hired({ fills: [{ at: T0, side: 'buy', usd: 100, qty: 1 }, { at: T0 + H, side: 'sell', usd: 80, qty: 1 }] });
  assert.equal(budgetUsed(h), 0);
  assert.equal(leftToSpend(h), 100);
  assert.deepEqual(decide(h, { kind: 'position', live: true }, T0 + 2 * H), { type: 'order', order: { side: 'buy', usd: 10, why: { k: 'signalOn' } } });
  const dca = hired({ source: { type: 'market', agentId: 'smart-BTC', kind: 'collect', rule: 'smart', base: 'BTC' }, fills: h.fills });
  assert.equal(budgetUsed(dca), 100, 'a collect agent spends its budget once');
  assert.equal(leftToSpend(dca), 0);
});

test('weight agent over a price path: keeps its target share inside its band, never above the budget at cost', () => {
  // The default basket: targets 50, 67, 83 or 100%, a 25-point band, bought within the vault's $40 per-trade limit.
  const basket = hired({ source: { type: 'market', agentId: 'basket-BTCUSDT-PERPETUAL', kind: 'position', rule: 'basket', base: 'BTC' }, ...startAmounts('basket', 100) });
  assert.equal(basket.perBuyUsd, 100, 'no per-buy amount: saved as the budget');
  let h = basket;
  const steps = [0.5, 0.67, 0.83, 1];
  for (let t = 0; t < PATH.length; t++) {
    const target = steps[Math.floor(t / 60) % 4], price = PATH[t];
    h = pass(h, { kind: 'weight', target, band: 0.25, price }, T0 + t * 5 * 60_000, price, { maxTradeUsd: 40 });
    const b = book(h), held = (b.qty * price) / 100;
    assert.ok(b.basis <= 100 + 1e-6, 'never above the budget at cost');
    // two runs after a target change it has caught up (unless its budget at cost is used: it only buys what is left)
    if (t % 60 >= 2 && 100 - b.basis >= 1) assert.ok(Math.abs(held - target) < 0.25 + 1e-6, `run ${t}: share ${held.toFixed(2)} vs target ${target}`);
  }
});

test('collect (DCA) agent over 40 days: one buy a day of its amount × the rule, stops when the budget is spent', () => {
  let h = hired({ source: { type: 'market', agentId: 'smart-BTC', kind: 'collect', rule: 'smart', base: 'BTC' } });
  const days = new Map<number, number>();
  for (let k = 0; k < 40 * 4; k++) {
    const at = T0 + k * 6 * H, mult = [1, 2, 0.5, 0][Math.floor(k / 4) % 4];
    const d = decide(h, { kind: 'collect', mult }, at);
    if (d.type === 'skip') { h = { ...h, lastRunAt: at }; continue; }
    const before = h.fills.length;
    h = pass(h, { kind: 'collect', mult }, at, PATH[k]);
    if (h.fills.length > before) {
      const f = h.fills.at(-1)!, day = Math.floor((at - T0) / DAY);
      days.set(day, (days.get(day) ?? 0) + 1);
      assert.ok(Math.abs(f.usd - Math.min(10 * mult, 100 - (book(h).spent - f.usd))) < 0.011, `the buy is the amount × the multiple (${f.usd} at ×${mult})`);
    }
  }
  assert.ok([...days.values()].every((n) => n === 1), 'never more than one buy a day');
  assert.ok(Math.abs(book(h).spent - 100) < 0.01, `its budget is spent once (${book(h).spent})`);
  assert.equal(statusOf(h, T0 + 41 * DAY), 'done');
  assert.equal(decide(h, { kind: 'collect', mult: 2 }, T0 + 41 * DAY).type, 'idle', 'nothing after the budget is spent');
});

test('the next scheduled check, per agent: its next candle, the basket’s next month, Moa AI’s next 4 hours, a plan’s period', () => {
  const at = Date.UTC(2026, 11, 15, 8, 20);
  assert.equal(nextCheck(hired(), at), Date.UTC(2026, 11, 16), 'a daily rule: the next UTC midnight');
  assert.equal(nextCheck(hired({ source: { type: 'market', agentId: 'basket-BTC', kind: 'position', rule: 'basket', base: 'BTC' } }), at), Date.UTC(2027, 0, 1), 'the basket: the first day of next month');
  assert.equal(nextCheck(hired({ source: { type: 'market', agentId: 'ai-BTC', kind: 'position', rule: 'aiPilot', base: 'BTC' } }), at), Date.UTC(2026, 11, 15, 12), 'Moa AI: the next 4-hour candle');
  assert.equal(nextCheck(hired({ source: { type: 'market', agentId: 'rsi2h-BTC', kind: 'position', rule: 'rsi2h', base: 'BTC' } }), at), Date.UTC(2026, 11, 15, 9), 'an hourly rule: the next hour');
  const plan = parseIntent('Collect $10 of BTC every week');
  assert.equal(nextCheck(hired({ source: { type: 'custom', goal: 'g', plan } }), at), at + 7 * DAY, 'a weekly plan: a week on');
});

test('after the vault’s stop-loss: it rests until its next check, says when, then buys again (R2)', () => {
  const at = Date.UTC(2026, 11, 15, 8, 20), midnight = Date.UTC(2026, 11, 16);
  // an in/out agent, sold out by the vault's stop
  const sold = hired({ fills: [{ at: at - H, side: 'buy', usd: 100, qty: 1 }, { at, side: 'sell', usd: 85, qty: 1 }] });
  const resting = afterStop(sold, at);
  assert.deepEqual(resting.rest, { until: midnight, why: 'stop' });
  assert.deepEqual(resting.log.at(-1), { at, k: 'skipped', why: { k: 'afterStop', until: midnight } }, 'its log says when it decides again');
  assert.deepEqual(decide(resting, { kind: 'position', live: true }, at + 10 * 60_000), { type: 'idle' }, 'not straight back in');
  assert.deepEqual(decide(resting, { kind: 'position', live: true }, midnight + 5 * 60_000), { type: 'order', order: { side: 'buy', usd: 10, why: { k: 'signalOn' } } }, 're-armed at the next check');
  // the default basket: it used to wait until target and holding met inside the band, which after a stop never happens
  const basket = afterStop(hired({ source: { type: 'market', agentId: 'basket-BTC', kind: 'position', rule: 'basket', base: 'BTC' }, perBuyUsd: 100, fills: sold.fills }), at);
  const w: Signal = { kind: 'weight', target: 0.67, band: 0.25, price: 80 };
  assert.deepEqual(decide(basket, w, Date.UTC(2026, 11, 31, 23)), { type: 'idle' });
  assert.deepEqual(decide(basket, w, Date.UTC(2027, 0, 1, 0, 5)), { type: 'order', order: { side: 'buy', usd: 67, why: { k: 'weight', pct: 67 } } }, 'the basket buys back at its next monthly check');
  // a collect agent is re-armed the next day instead of being paused until its owner looks
  const dca = afterStop(hired({ source: { type: 'market', agentId: 'smart-BTC', kind: 'collect', rule: 'smart', base: 'BTC' }, lastRunAt: at - 2 * DAY, fills: [{ at: at - 2 * DAY, side: 'buy', usd: 30, qty: 0.3 }, { at, side: 'sell', usd: 25, qty: 0.3 }] }), at);
  assert.equal(dca.paused, false);
  assert.equal(decide(dca, { kind: 'collect', mult: 1 }, at + 5 * H).type, 'idle');
  assert.equal(decide(dca, { kind: 'collect', mult: 1 }, midnight + 60_000).type, 'order');
});

test('a refused order on auto: an in/out agent tries again at its next check (a sale within the hour), not after the signal flips', () => {
  const at = Date.UTC(2026, 11, 15, 8, 20);
  const h = hired({ fills: [{ at: at - H, side: 'buy', usd: 30, qty: 0.3 }] });
  const buy = { id: 'o1', at, side: 'buy' as const, usd: 10, why: { k: 'signalOn' as const, held: 30 } };
  const failed = settle(h, buy, { ok: false, reason: 'DailyCapExceeded' }, at);
  assert.deepEqual(failed.rest, { until: Date.UTC(2026, 11, 16), why: 'failed' });
  assert.equal(failed.declined, undefined, 'no declined side: it does not wait for the signal to flip');
  assert.equal(decide(failed, { kind: 'position', live: true }, Date.UTC(2026, 11, 16, 0, 5)).type, 'order', 'the next day it fills on');
  const sell = { id: 'o2', at, side: 'sell' as const, qty: 0.3, why: { k: 'signalOff' as const } };
  assert.deepEqual(settle(h, sell, { ok: false, reason: 'PriceMoving' }, at).rest, { until: at + H, why: 'failed' });
  const dca = hired({ source: { type: 'market', agentId: 'smart-BTC', kind: 'collect', rule: 'smart', base: 'BTC' } });
  const f2 = settle(dca, buy, { ok: false, reason: 'x' }, at);
  assert.equal(f2.rest, undefined);
  assert.equal(f2.lastRunAt, at, 'a collect agent waits for its next day, as before');
});

test('a buy the vault could not pay in full is told apart from a full one (R3)', () => {
  const o = { id: 'o1', at: T0, side: 'buy' as const, usd: 10, why: { k: 'signalOn' as const } };
  const h = settle(hired({ log: [{ at: T0, k: 'asked', order: o }] }), o, { ok: true, amountIn: '6.5', amountOut: '0.065' }, T0);
  const e = h.log.at(-1)!;
  assert.ok(e.k === 'filled' && shortBuy(h, e), 'asked $10, the vault held $6.50');
  const full = settle(hired({ log: [{ at: T0, k: 'asked', order: o }] }), o, { ok: true, amountIn: '10', amountOut: '0.1' }, T0);
  const e2 = full.log.at(-1)!;
  assert.ok(e2.k === 'filled' && !shortBuy(full, e2));
  assert.ok(e.k === 'filled' && !shortBuy({ ...h, venue: 'cex' }, e), 'an exchange fill a little under its order is not "short"');
});

test('the hire sheet says what the runner does: slices, how many, and a daily limit that lets it fill', () => {
  assert.deepEqual(fillPlan(10, 100), { slice: 10, parts: 10 });
  assert.deepEqual(fillPlan(10, 100, 8), { slice: 8, parts: 13 }, 'the vault’s per-trade limit makes the slice');
  assert.deepEqual(fillPlan(150, 100), { slice: 100, parts: 1 });
  assert.equal(suggestedDay(10, 100, true), 100, 'an in/out agent may fill its budget in a day');
  assert.equal(suggestedDay(10, 100, false), 30, 'a collect agent: three buys');
  // and the runner fills in exactly that many slices
  let h = hired();
  let n = 0;
  for (let k = 0; k < 20; k++) { const before = h.fills.length; h = pass(h, { kind: 'position', live: true }, T0 + k * 300_000, 100, { maxTradeUsd: 8 }); n += h.fills.length - before; }
  assert.equal(n, fillPlan(10, 100, 8).parts);
});

test('round 10: an in/out agent asking first fills its budget in one yes (or the vault’s per-trade limit); on its own, $10 slices', () => {
  assert.equal(inOutPer('ask', 100), 100, 'one approval for $100, not ten');
  assert.equal(inOutPer('ask', 100, 40), 40, 'never above the vault’s per-trade limit');
  assert.equal(inOutPer('auto', 100), 10);
  assert.equal(inOutPer('auto', 5), 5);
  assert.deepEqual(startAmounts('ema', 100, Infinity, { mode: 'ask', inOut: true }), { perBuyUsd: 100, budgetUsd: 100 });
  assert.deepEqual(startAmounts('ema', 100, 30, { mode: 'ask', inOut: true }), { perBuyUsd: 30, budgetUsd: 100 });
  assert.deepEqual(startAmounts('basket', 100, 30, { mode: 'ask', inOut: true }), { perBuyUsd: 100, budgetUsd: 100 }, 'a weight agent is saved as its budget');
  assert.deepEqual(startAmounts('daily', 100, Infinity, { mode: 'ask' }), { perBuyUsd: 10, budgetUsd: 100 }, 'a collect agent still buys $10 a day');
  // the runner then asks for the whole budget at once: one order, one approval
  const h = hired({ mode: 'ask', ...startAmounts('ema', 100, Infinity, { mode: 'ask', inOut: true }) });
  const d = decide(h, { kind: 'position', live: true, price: 50 }, T0);
  assert.equal(d.type, 'order');
  assert.equal(d.type === 'order' ? d.order.usd : 0, 100);
  assert.equal(fillPlan(h.perBuyUsd, h.budgetUsd).parts, 1);
});

test('round 10: a demo approval becomes a "모의" fill at the pool price, less the fee; a sell never sells more than held', async () => {
  const { paperFill, hasPaper } = await import('./runner.ts');
  const h = hired({ mode: 'ask' });
  const buy = paperFill(h, { side: 'buy', usd: 50 }, 100, T0, 0.003)!;
  assert.deepEqual(buy, { at: T0, side: 'buy', usd: 50, qty: (50 * 0.997) / 100, paper: true });
  assert.equal(paperFill(h, { side: 'buy', usd: 50 }, undefined, T0, 0.003), undefined, 'no price read: nothing is filled');
  const held = { ...h, fills: [buy] };
  assert.ok(hasPaper(held) && !hasPaper(h));
  assert.equal(book(held).qty, buy.qty, 'the books show the position');
  const sell = paperFill(held, { side: 'sell', qty: 99 }, 110, T0 + 1, 0.003)!;
  assert.equal(sell.qty, buy.qty, 'never more than it holds');
  assert.ok(Math.abs(sell.usd - buy.qty * 110 * 0.997) < 1e-12);
  assert.equal(paperFill(h, { side: 'sell', qty: 1 }, 110, T0, 0.003), undefined, 'nothing held: nothing sold');
});
