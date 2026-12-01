import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { autoBlock, MIN_REST_MS, newRunnerState, nextPassAt, pauseForMove, signalTtl, startRunner, tick, TICK_MS, vaultCaps, withDeadline, type Deps } from './autoRunner.ts';
import { fitToHeld } from './executor.ts';
import { openStore } from './autoStore.ts';
import { book, type HiredAgent, type Signal } from '../src/runner.ts';

const OWNER = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const NOW = 1_800_000_000_000, DAY = 86_400_000;
const agent = (over: Partial<HiredAgent> = {}): HiredAgent => ({
  id: 'a1', createdAt: NOW - DAY, asset: 'ETH', perBuyUsd: 10, budgetUsd: 100, mode: 'auto', paused: false, fired: [], fills: [], log: [],
  source: { type: 'market', agentId: 'trend200:ETHUSDT-PERPETUAL', kind: 'position', rule: 'trend200', base: 'ETH' }, ...over,
});

/** A stand-in chain and market: fills every order at $2,000 per ETH and remembers what it was asked. */
function world(signal: Signal, vault: Partial<Awaited<ReturnType<Deps['status']>>> = {}) {
  const sent: { side: string; amount: number; note: string; partial?: boolean }[] = [];
  const stops: string[] = [];
  const state = { signal, fail: false, vault: { configured: true, maxTradeUsdt: '50', maxDailyUsdt: '100', holdings: [] as { symbol: string; amount: string; stopDue?: boolean }[], ...vault } as Awaited<ReturnType<Deps['status']>> & { holdings: { symbol: string; amount: string; stopDue?: boolean }[] } };
  const deps: Deps = {
    status: async () => state.vault,
    signal: async () => state.signal,
    trade: async (_owner, req) => {
      sent.push(req);
      if (state.fail) return { ok: false, reason: 'DailyCapExceeded(110000000, 100000000)' };
      const eth = req.side === 'buy' ? req.amount / 2000 : req.amount;
      // the vault's coin: what was there, plus a buy or minus a sale
      const had = Number(state.vault.holdings[0]?.amount ?? 0);
      state.vault.holdings = [{ symbol: 'WETH', amount: String(Math.max(0, had + (req.side === 'buy' ? eth : -eth))) }];
      return { ok: true, txHash: '0xabc', explorerUrl: 'https://x/tx/0xabc', amountIn: String(req.amount), amountOut: String(req.side === 'buy' ? eth : eth * 2000), tokenIn: '', tokenOut: '', block: '1' };
    },
    stop: async (_owner, asset) => { stops.push(asset); state.vault.holdings = []; return { ok: true, txHash: '0xstop', explorerUrl: 'https://x/tx/0xstop', amountOut: '17' }; },
  };
  return { deps, sent, stops, state };
}

test('an agent on auto buys when its signal is on, with no one asked, and fills its budget one slice a pass', async () => {
  const store = openStore();
  store.put(OWNER, agent());
  const w = world({ kind: 'position', live: true });
  await tick(store, w.deps, NOW);
  assert.equal(w.sent.length, 1);
  assert.deepEqual({ side: w.sent[0].side, amount: w.sent[0].amount }, { side: 'buy', amount: 10 });
  assert.match(w.sent[0].note, /standing order from the owner/);
  const h = store.list(OWNER)[0];
  assert.equal(h.fills.length, 1);
  assert.equal(h.pending, undefined);
  assert.equal(h.log.at(-1)?.k, 'filled');
  // Changed on purpose (round 9, R1): with the signal still on it tops up, one $10 slice a pass, until it holds its
  // $100 budget at cost; then nothing more (it used to stop at the first $10).
  for (let k = 1; k <= 12; k++) await tick(store, w.deps, NOW + k * 300_000);
  assert.deepEqual(w.sent.map((x) => x.amount), Array(10).fill(10), 'ten slices of $10, then full');
  assert.equal(book(store.list(OWNER)[0]).basis, 100);
});

test('it sells what it holds when the signal goes off, and never more than the vault has', async () => {
  const store = openStore();
  store.put(OWNER, agent());
  const w = world({ kind: 'position', live: true });
  await tick(store, w.deps, NOW);
  w.state.signal = { kind: 'position', live: false };
  w.state.vault.holdings = [{ symbol: 'WETH', amount: '0.003' }];   // the owner withdrew some
  await tick(store, w.deps, NOW + DAY);
  assert.equal(w.sent[1].side, 'sell');
  assert.equal(w.sent[1].amount, 0.003);
  assert.equal(store.list(OWNER)[0].fills.length, 2);
});

test('with a locked vault, a paused agent or no vault, nothing is sent', async () => {
  for (const [vault, over] of [[{ paused: true }, {}], [{}, { paused: true }], [{ configured: false }, {}]] as const) {
    const store = openStore();
    store.put(OWNER, agent(over));
    const w = world({ kind: 'position', live: true }, vault);
    await tick(store, w.deps, NOW);
    assert.equal(w.sent.length, 0, JSON.stringify([vault, over]));
  }
  assert.equal(autoBlock({ configured: false }), 'noVault');
  assert.equal(autoBlock({ configured: true }), undefined);
});

test('limits are the owner\'s choice: with none set on the vault, an agent on auto still works inside its own budget', async () => {
  const store = openStore();
  store.put(OWNER, agent({ budgetUsd: 15 }));
  const w = world({ kind: 'position', live: true }, { maxDailyUsdt: undefined, maxTradeUsdt: undefined });
  await tick(store, w.deps, NOW);
  await tick(store, w.deps, NOW + 300_000);
  await tick(store, w.deps, NOW + 600_000);
  assert.deepEqual(w.sent.map((x) => x.amount), [10, 5], 'it fills its $15 budget and stops there');
  // Changed on purpose (round 9, R1): sold, signal on again: its budget is free again (it is the most it holds at
  // cost, not its lifetime buys), so it fills it again.
  w.state.signal = { kind: 'position', live: false };
  await tick(store, w.deps, NOW + 900_000);
  w.state.signal = { kind: 'position', live: true };
  await tick(store, w.deps, NOW + 1_200_000);
  await tick(store, w.deps, NOW + 1_500_000);
  assert.deepEqual(w.sent.map((x) => [x.side, x.amount]).slice(-2), [['buy', 10], ['buy', 5]]);
});

test('it never asks for more than the vault allows now: the smaller of its limits and the session’s, and what is left of the day', async () => {
  const store = openStore();
  store.put(OWNER, agent());
  const w = world({ kind: 'position', live: true }, { maxTradeUsdt: '50', sessionMaxTradeUsdt: '7', remainingTodayUsdt: '12' });
  await tick(store, w.deps, NOW);
  w.state.vault.remainingTodayUsdt = '5';
  await tick(store, w.deps, NOW + 300_000);
  w.state.vault.remainingTodayUsdt = '0';
  await tick(store, w.deps, NOW + 600_000);
  assert.deepEqual(w.sent.map((x) => x.amount), [7, 5], 'the session caps a slice at $7; then $5 is all that is left of the day; then nothing is sent');
  assert.ok(w.sent.every((x) => x.partial === true), 'an agent buy asks the vault to buy what it can if it holds less');
  assert.equal(store.list(OWNER)[0].log.at(-1)?.k, 'filled', 'a used-up day is waited out, not a refused order');
  assert.deepEqual(vaultCaps({ configured: true, maxTradeUsdt: '50', sessionMaxTradeUsdt: '20', remainingTodayUsdt: '30' }), { maxTradeUsd: 20, dayLeftUsd: 30 });
  assert.deepEqual(vaultCaps({ configured: true }), {}, 'a limit not read is no cap here (the vault still checks it)');
});

test('a vault that holds less USDT than a buy asks for buys what it holds, at least $1 (R3)', () => {
  assert.equal(fitToHeld(true, 10_000_000n, 25_000_000n, true), 10_000_000n, 'enough: all of it');
  assert.equal(fitToHeld(true, 10_000_000n, 6_500_000n, true), 6_500_000n, 'short: what the vault holds');
  // Selling all: a quantity that rounds a hair above the balance is that rounding; a real shortfall is still refused.
  assert.equal(fitToHeld(false, 1241337855110502000000n, 1241337855110501972273n), 1241337855110501972273n, 'sell all: the rounding is dropped');
  assert.equal(fitToHeld(false, 1_000_000n, 900_000n), null, 'a real shortfall on a sale is refused');
  assert.equal(fitToHeld(true, 10_000_000n, 900_000n, true), null, 'under $1: not sent');
  assert.equal(fitToHeld(true, 10_000_000n, 6_500_000n), null, 'a chat order or an arbitrage leg is exact');
  assert.equal(fitToHeld(false, 10n ** 18n, 10n ** 17n, true), null, 'a sale is never resized here (the runner sells what the vault holds)');
});

test('an order the vault refuses is logged and not sent again every five minutes', async () => {
  const store = openStore();
  store.put(OWNER, agent());
  const w = world({ kind: 'position', live: true });
  w.state.fail = true;
  await tick(store, w.deps, NOW);
  await tick(store, w.deps, NOW + 300_000);
  await tick(store, w.deps, NOW + 600_000);
  assert.equal(w.sent.length, 1);
  const last = store.list(OWNER)[0].log.at(-1);
  assert.ok(last?.k === 'failed' && /DailyCapExceeded/.test(last.reason));
  // It tries again at its next check (a daily rule: the next UTC midnight), not only after its signal has flipped.
  const midnight = Math.floor(NOW / DAY) * DAY + DAY;
  assert.deepEqual(store.list(OWNER)[0].rest, { until: midnight, why: 'failed' });
  w.state.fail = false;
  await tick(store, w.deps, midnight + 300_000);
  assert.equal(w.sent.length, 2);
  assert.equal(store.list(OWNER)[0].fills.length, 1);
});

test('a collect agent buys once a day, by its multiplier, and skips a day the rule says to sit out', async () => {
  const store = openStore();
  store.put(OWNER, agent({ source: { type: 'market', agentId: 'smart:ETH', kind: 'collect', rule: 'smart', base: 'ETH' } }));
  const w = world({ kind: 'collect', mult: 2 });
  await tick(store, w.deps, NOW);
  await tick(store, w.deps, NOW + 3_600_000);
  assert.deepEqual(w.sent.map((x) => x.amount), [20]);
  w.state.signal = { kind: 'collect', mult: 0 };
  await tick(store, w.deps, NOW + DAY + 1000);
  assert.equal(w.sent.length, 1);
  assert.equal(store.list(OWNER)[0].log.at(-1)?.k, 'skipped');
});

test('a stop-loss that is due is carried out, and the agent on that coin gets the sale on its books', async () => {
  const store = openStore();
  store.put(OWNER, agent());
  const w = world({ kind: 'position', live: true });
  await tick(store, w.deps, NOW);
  w.state.vault.holdings = [{ symbol: 'WETH', amount: '0.005', stopDue: true }];
  await tick(store, w.deps, NOW + 300_000);
  assert.deepEqual(w.stops, ['ETH']);
  const h = store.list(OWNER)[0];
  assert.equal(book(h).qty, 0);
  assert.equal(h.fills.at(-1)?.usd, 17);
  assert.equal(h.fills.at(-1)?.txHash, '0xstop');
  // Changed on purpose (round 9, R2): the signal is still on, but it does not buy straight back in: it rests until its
  // next scheduled check (a daily rule: the next UTC midnight) and says so; then it decides afresh and buys again.
  // (It used to wait for its signal to go off and on again; a weight agent waited for a target that never came.)
  const midnight = Math.floor(NOW / DAY) * DAY + DAY;
  assert.deepEqual(h.rest, { until: midnight, why: 'stop' });
  assert.deepEqual(h.log.at(-1), { at: NOW + 300_000, k: 'skipped', why: { k: 'afterStop', until: midnight } });
  await tick(store, w.deps, NOW + 600_000);
  w.state.signal = { kind: 'position', live: false };
  await tick(store, w.deps, NOW + 900_000);
  w.state.signal = { kind: 'position', live: true };
  await tick(store, w.deps, NOW + 1_200_000);
  assert.equal(w.sent.length, 1, 'nothing before the next check, whatever the signal does');
  await tick(store, w.deps, midnight + 300_000);
  assert.deepEqual(w.sent.map((x) => [x.side, x.amount]).at(-1), ['buy', 10], 're-armed: it buys at its next check');
});

test('after a stop-loss, a weight agent (the default basket) buys back at its next monthly check; a collect agent the next day', async () => {
  const store = openStore();
  store.put(OWNER, agent({ id: 'b1', perBuyUsd: 100, source: { type: 'market', agentId: 'basket:ETH', kind: 'position', rule: 'basket', base: 'ETH' } }));
  store.put(OWNER, agent({ id: 'c1', source: { type: 'market', agentId: 'smart:ETH', kind: 'collect', rule: 'smart', base: 'ETH' } }));
  const w = world({ kind: 'weight', target: 0.67, band: 0.25, price: 2000 });
  w.deps.signal = async (h) => (h.id === 'b1' ? { kind: 'weight', target: 0.67, band: 0.25, price: 2000 } : { kind: 'collect', mult: 1 });
  await tick(store, w.deps, NOW);
  assert.deepEqual(w.sent.map((x) => x.amount).sort((x, y) => y - x), [50, 10], 'the basket buys up to the vault’s $50 limit, the collect agent its $10');
  w.state.vault.holdings = [{ symbol: 'WETH', amount: '0.03', stopDue: true }];
  await tick(store, w.deps, NOW + 300_000);
  const [b, c] = ['b1', 'c1'].map((id) => store.list(OWNER).find((x) => x.id === id)!);
  assert.deepEqual([book(b).qty, book(c).qty, b.paused, c.paused], [0, 0, false, false], 'both sold out by the stop; neither is paused');
  const month = new Date(NOW), nextMonth = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1);
  assert.equal(b.rest?.until, nextMonth);
  await tick(store, w.deps, NOW + DAY + 600_000);
  assert.deepEqual(w.sent.slice(2).map((x) => x.amount), [10], 'the next day: only the collect agent buys');
  await tick(store, w.deps, nextMonth + 300_000);
  assert.ok(w.sent.slice(3).some((x) => x.side === 'buy' && x.amount === 50), 'the basket buys back at its next monthly check');
  assert.equal(book(store.list(OWNER).find((x) => x.id === 'b1')!).basis, 50);
});

test('an owner with a vault and no auto agent still has stop-losses watched', async () => {
  const store = openStore();
  store.seen(OWNER);
  const w = world({ kind: 'position', live: false }, { holdings: [{ symbol: 'WBTC', amount: '0.001', stopDue: true }] });
  await tick(store, w.deps, NOW);
  assert.deepEqual(w.stops, ['BTC']);
});

test('the store survives a restart', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'moa-')), 'auto.json');
  const a = openStore(file);
  a.put(OWNER, agent());
  a.put(OWNER, agent({ id: 'a2' }));
  a.remove(OWNER, 'a1');
  const b = openStore(file);
  assert.deepEqual(b.list(OWNER.toLowerCase()).map((x) => x.id), ['a2']);
  assert.deepEqual(b.owners(), [OWNER.toLowerCase()]);
});

test('a made agent on hourly candles is re-read within one pass of each candle closing; daily ones as before', () => {
  const spec = { id: 's', name: 'S', market: 'ETHUSDT-PERPETUAL', createdAt: 0, buy: [], sell: [] };
  assert.equal(signalTtl({}), 10 * 60_000, 'market agents: unchanged');
  assert.equal(signalTtl({ spec }), 10 * 60_000, 'a made agent saved before intervals: daily');
  assert.ok(signalTtl({ spec: { ...spec, interval: '1h' } }) <= TICK_MS, 'hourly: never older than one pass');
  assert.ok(signalTtl({ spec: { ...spec, interval: '4h' } }) <= TICK_MS);
  assert.ok(signalTtl({ source: { type: 'market', agentId: 'rsi2h-ETHUSDT-PERPETUAL', kind: 'position', rule: 'rsi2h', base: 'ETH' } }) <= TICK_MS, 'a short-term market agent too');
  assert.equal(signalTtl({ source: { type: 'market', agentId: 'trend200-ETHUSDT-PERPETUAL', kind: 'position', rule: 'trend200', base: 'ETH' } }), 10 * 60_000);
});

const OTHERS = ['0x70997970C51812dc3A010C7d01b50e0d17dc79C8', '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', '0x90F79bf6EB2c4f870365E785982E1f101E93b906'];

test('every vault is read side by side: a pass takes one slow read, not one per wallet', async () => {
  const store = openStore();
  [OWNER, ...OTHERS].forEach((o, i) => store.put(o, agent({ id: `a${i}` })));
  const w = world({ kind: 'position', live: false });
  let open = 0, most = 0;
  const deps: Deps = { ...w.deps, status: async () => { open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 40)); open--; return w.state.vault; } };
  const t0 = Date.now(), state = newRunnerState(300_000, NOW);
  await tick(store, deps, NOW, state);
  assert.equal(most, 4, 'all four vaults were being read at once');
  assert.ok(Date.now() - t0 < 4 * 40, 'and the pass did not wait for them one after another');
  assert.equal(state.agents.size, 4);
});

test('one vault that cannot be read does not stop the others; none readable fails the pass and says so', async () => {
  const store = openStore();
  store.put(OWNER, agent());
  store.put(OTHERS[0], agent({ id: 'b1' }));
  const w = world({ kind: 'position', live: true });
  const state = newRunnerState(300_000, NOW);
  const lines = await tick(store, { ...w.deps, status: async (o) => { if (o === OWNER.toLowerCase()) throw new Error('timed out'); return w.state.vault; } }, NOW, state);
  assert.match(lines.join('\n'), /vault not readable \(timed out\)/);
  assert.equal(w.sent.length, 1, 'the other wallet’s agent still traded');
  assert.match(state.owners.get(OWNER.toLowerCase())?.error ?? '', /not readable/);
  await assert.rejects(tick(store, { ...w.deps, status: async () => { throw new Error('timed out'); } }, NOW + 1, state), /vaults not readable: timed out/);
  assert.equal(w.sent.length, 1);
});

test('the runner says how long its last pass took, and a slow pass delays the next one instead of skipping it', async () => {
  assert.equal(nextPassAt(0, 4_000, 300_000), 300_000, 'a short pass: the next one an interval after this one began');
  assert.equal(nextPassAt(0, 295_000, 300_000), 295_000 + MIN_REST_MS, 'a pass that took nearly the interval: a short rest, then the next');
  assert.equal(nextPassAt(0, 900_000, 300_000), 900_000 + MIN_REST_MS, 'never back to back');
  const store = openStore();
  store.put(OWNER, agent());
  const w = world({ kind: 'position', live: false });
  const state = newRunnerState(20, Date.now());
  const stop = startRunner({} as never, store, state, { ...w.deps, status: async () => { await new Promise((r) => setTimeout(r, 30)); return w.state.vault; } });
  await new Promise((r) => setTimeout(r, 200));
  stop();
  assert.ok(state.passes >= 2, 'passes keep coming although each one takes longer than the interval');
  assert.ok((state.lastPassMs ?? 0) >= 25, `the last pass took ${state.lastPassMs} ms`);
  assert.ok(state.lastPassAt !== undefined && state.nextAt !== undefined && state.nextAt >= state.lastPassAt + (state.lastPassMs ?? 0));
});

test('a signal that never comes back costs its deadline, not the pass: the agent says so and the next one is looked at', async () => {
  await assert.rejects(withDeadline(new Promise(() => {}), 20, 'market data'), /market data timed out/);
  assert.equal(await withDeadline(Promise.resolve(7), 20, 'x'), 7);
  const store = openStore();
  store.put(OWNER, agent({ id: 'stuck' }));
  store.put(OWNER, agent({ id: 'fine' }));
  const w = world({ kind: 'position', live: true });
  const state = newRunnerState(300_000, NOW);
  const t0 = Date.now();
  await tick(store, { ...w.deps, signal: (h) => withDeadline(h.id === 'stuck' ? new Promise(() => {}) : Promise.resolve(w.state.signal), 30, 'market data') }, NOW, state);
  assert.ok(Date.now() - t0 < 1_000);
  assert.deepEqual(state.agents.get('stuck'), { at: NOW, k: 'noSignal', error: 'market data timed out' });
  assert.equal(state.agents.get('fine')?.k, 'order');
});

test('the spread hunter on auto: the runner reads this server’s gap record, buys on the record’s buy and sells on its sell', async () => {
  const { liveDeps } = await import('./autoRunner.ts');
  const { setGapSource, hunterRun } = await import('../src/spread.ts');
  // 5-minute records against an exchange at 100: a 2% dip that closes (the proof), then a second dip from `dipAt`
  // that is still open at `hours`, or has closed by then when `closeAt` is given.
  const H = 3_600_000, T0 = NOW - 40 * H;
  const rec = (hours: number, dipAt: number, closeAt = Infinity) => Array.from({ length: hours * 12 + 1 }, (_, k) => {
    const h = k / 12;
    return { t: T0 + h * H, pool: 100 * ((h >= 10 && h < 11) || (h >= dipAt && h < closeAt) ? 0.98 : 1), hk: 100, buy: 0.001, sell: 0.001 };
  });
  let record = rec(30, 99);
  let reads = 0;
  // exactly what server/api.ts does with its store: the hunter's records come from this server, not from the network
  setGapSource(async (asset) => { reads++; return asset === 'BTC' ? record : []; });
  const cfg = { rpcUrl: 'http://127.0.0.1:9', chainId: 177, explorer: '', minOutBufferBps: 100, maxVaultsPerDay: 5 } as Parameters<typeof liveDeps>[0];
  const signal = liveDeps(cfg).signal;
  const w = world({ kind: 'position', live: false });
  // the stand-in vault books every fill as WETH: here the coin is BTC
  const deps: Deps = { ...w.deps, signal, trade: async (o, req) => { const r = await w.deps.trade(o, req); w.state.vault.holdings = w.state.vault.holdings.map((x) => ({ ...x, symbol: 'WBTC' })); return r; } };
  const store = openStore();
  const hunter = agent({ id: 'h1', asset: 'BTC', createdAt: T0 + 29 * H, source: { type: 'market', agentId: 'spread-BTC', kind: 'position', rule: 'spread', base: 'BTC' } });
  store.put(OWNER, hunter);
  const state = newRunnerState();

  // no discount in the record: nothing is sent
  await tick(store, deps, T0 + 30 * H, state);
  assert.equal(w.sent.length, 0);
  assert.deepEqual(state.agents.get('h1'), { at: T0 + 30 * H, k: 'idle', signal: { kind: 'position', live: false } });

  // the next record shows the discount (after the hire): the very next pass buys, with no ten-minute wait
  record = rec(31, 30.5);
  assert.equal(hunterRun(record).holding, true);
  const before = reads;
  await tick(store, deps, T0 + 31 * H, state);
  assert.ok(reads > before, 'the record was read again, not answered from a cache');
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].side, 'buy');
  assert.equal(w.sent[0].amount, 10);
  assert.ok(book(store.list(OWNER)[0]).qty > 0);

  // someone who hires while that discount is already held does not join it (the first one tops up its own hold)
  store.put(OWNER, { ...hunter, id: 'h2', createdAt: T0 + 30.9 * H });
  await tick(store, deps, T0 + 31 * H + 60_000, state);
  assert.equal(store.list(OWNER).find((a) => a.id === 'h2')!.fills.length, 0, 'the late hire bought nothing');
  assert.equal(state.agents.get('h2')?.k, 'idle');
  assert.deepEqual(w.sent.map((x) => [x.side, x.amount]), [['buy', 10], ['buy', 10]], 'the first one fills its budget: one more $10 slice');

  // the pool comes back to the exchange price: the record sells, and so does the vault
  record = rec(33, 30.5, 32);
  assert.equal(hunterRun(record).holding, false);
  await tick(store, deps, T0 + 33 * H, state);
  assert.equal(w.sent.length, 3);
  assert.equal(w.sent[2].side, 'sell');
  assert.equal(book(store.list(OWNER).find((a) => a.id === 'h1')!).qty, 0);
  setGapSource(async () => []);
});

/* ---------- agents hired on the exchange (venue: 'cex'); the orders themselves are tested in cexTrade.test.ts ---------- */

test('an agent hired on the exchange sends its order to the exchange side and never to the vault; a vault agent is unchanged', async () => {
  const store = openStore();
  store.put(OWNER, agent({ id: 'onDex' }));
  store.put(OWNER, agent({ id: 'onCex', venue: 'cex', perBuyUsd: 40 }));
  const w = world({ kind: 'position', live: true });
  const asked: { owner: string; side: string; amount: number; agent?: string }[] = [];
  const cex: NonNullable<Deps['cex']> = { off: () => undefined, maxOrderUsd: () => 25, trade: async (owner, req) => { asked.push({ owner, ...req }); return { ok: true, amountIn: '24.9', amountOut: '0.0083' }; } };
  const state = newRunnerState();
  await tick(store, { ...w.deps, cex }, NOW, state);
  assert.deepEqual(asked, [{ owner: OWNER.toLowerCase(), asset: 'ETH', side: 'buy', amount: 25, agent: 'onCex' }], 'sized by the exchange side’s limit ($25), not the vault’s ($50)');
  assert.deepEqual(w.sent.map((x) => x.amount), [10], 'the vault got only the vault agent’s order');
  const byId = Object.fromEntries(store.list(OWNER).map((h) => [h.id, h]));
  assert.deepEqual([byId.onCex.fills[0].usd, byId.onCex.fills[0].qty, byId.onCex.fills[0].txHash], [24.9, 0.0083, undefined]);
  assert.equal(byId.onDex.fills[0].txHash, '0xabc');
  // off: skipped with the reason, nothing asked of either side
  const off = { ...cex, off: () => 'walletOff' };
  store.put(OWNER, agent({ id: 'second', venue: 'cex' }));
  await tick(store, { ...w.deps, cex: off }, NOW + 1, state);
  assert.deepEqual(state.agents.get('second'), { at: NOW + 1, k: 'paused', why: 'cex', cex: 'walletOff' });
  assert.equal(asked.length, 1);
});

test('a vault’s stop-loss and a move to a new vault leave the agents hired on the exchange alone', async () => {
  const store = openStore();
  const held = { fills: [{ at: NOW - DAY, side: 'buy' as const, usd: 10, qty: 0.005 }] };
  store.put(OWNER, agent({ id: 'onDex', ...held }));
  store.put(OWNER, agent({ id: 'onCex', venue: 'cex', ...held }));
  const w = world({ kind: 'position', live: true }, { holdings: [{ symbol: 'WETH', amount: '0.005', stopDue: true }] });
  await tick(store, { ...w.deps, cex: { off: () => 'serverOff', maxOrderUsd: () => 0, trade: async () => ({ ok: false, reason: 'not asked' }) } }, NOW);
  const byId = Object.fromEntries(store.list(OWNER).map((h) => [h.id, h]));
  assert.equal(w.stops.length, 1);
  assert.equal(book(byId.onDex).qty, 0, 'the vault agent has the stop-loss sale on its books');
  assert.deepEqual([book(byId.onCex).qty, byId.onCex.fills.length], [0.005, 1], 'the exchange agent’s coins are not in the vault: its books are untouched');
  assert.deepEqual(pauseForMove(store, OWNER, NOW), ['onDex'], 'only the vault agent is paused for a move to a new vault');
  assert.deepEqual([store.list(OWNER).find((h) => h.id === 'onCex')?.paused, store.list(OWNER).find((h) => h.id === 'onCex')?.pausedWhy], [false, undefined]);
});
