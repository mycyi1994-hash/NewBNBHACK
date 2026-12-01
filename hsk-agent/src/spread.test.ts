import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PoolState } from './depth.ts';
import { impact, poolOnly, roundTripCost, POOL_FEE as FILL_FEE } from './fills.ts';
import { breakEven, buySlip, costBand, gapStats, hunterAgent, hunterRun, hunterState, MAX_HOLD_MS, MIN_MOVES, POOL_FEE, poolMoves, roundTrip, sellImpact, sellSlip, spreadBrief, spreadOf, TAKER_FEE, usualGap, usualGross, usualTrip, vaultStats, vaultTrip, type GapPoint } from './spread.ts';

// A full-range pool: 40,000 USDT and the same value of the coin at a raw price of 4 (as in depth.test.ts).
const flat: PoolState = { sqrtPrice: 2, tick: 13_863, liquidity: 40_000e6 / 2, ticks: [] };

test('a sale moves the price down by what the pool math says, and more for more', () => {
  // Selling coin worth $400 (1% of the USDT side) into a full-range pool of $40k a side moves the price about 2%.
  const m = sellImpact(flat, 400);
  assert.ok(m > 0.019 && m < 0.021, String(m));
  assert.ok(sellImpact(flat, 10) < sellImpact(flat, 100));
  // The average price paid is about half of the move, and it is the price-impact part of the one side-cost function.
  assert.ok(Math.abs(sellSlip(flat, 400) - m / 2) < 0.001, String(sellSlip(flat, 400)));
  assert.equal(sellSlip(flat, 400), impact(flat, 400, 'sell'));
  assert.equal(buySlip(flat, 400), impact(flat, 400, 'buy'));
  assert.ok(buySlip(flat, 400) > 0 && buySlip(flat, 400) < 0.011);
});

test('the net edge is the gross gap minus the pool fee, the taker fee and the slip, and falls with size', () => {
  // The pool 2% under the exchange: buy on HSKSwap, sell on the exchange.
  const s = spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat });
  assert.equal(s.side, 'poolCheap');
  assert.ok(Math.abs(s.gross - (100 / 98 - 1)) < 1e-12);
  assert.equal(s.fees, POOL_FEE + TAKER_FEE);
  const [n10, n100, n1000] = s.sizes.map((z) => z.net);
  assert.ok(Math.abs(n10 - (s.gross - s.fees - buySlip(flat, 10))) < 1e-12);
  assert.ok(n10 > n100 && n100 > n1000);
  // break-even: the last size still above zero, and just past it below
  assert.ok(s.breakEven! > 100 && s.breakEven! < 1000, String(s.breakEven));
  const net = (usd: number) => s.gross - s.fees - buySlip(flat, usd);
  assert.ok(net(s.breakEven!) > 0 && net(s.breakEven! * 1.01) < 0);
});

test('a gap smaller than the fees is worth nothing at any size; no depth means no net number', () => {
  const s = spreadOf({ asset: 'ETH', pool: 100.2, exchange: 100, venue: 'Gate', state: flat });
  assert.equal(s.side, 'poolDear');
  assert.equal(s.breakEven, 0);
  assert.ok(s.sizes.every((z) => z.net < 0));
  const blind = spreadOf({ asset: 'ETH', pool: 100.2, exchange: 100, venue: 'Gate' });
  assert.equal(blind.breakEven, undefined);
  assert.ok(blind.sizes.every((z) => Number.isNaN(z.net)));
  assert.equal(breakEven(() => -1), 0);
  assert.equal(breakEven(() => 1, 1000), 1000);
});

const H = 3_600_000, T0 = Date.UTC(2026, 0, 1);
/** 5-minute records of a pool against an exchange at 100; `pool(t)` gives the pool price at hour t. */
function rec(hours: number, pool: (h: number) => number, ex: (h: number) => number = () => 100): GapPoint[] {
  const out: GapPoint[] = [];
  for (let k = 0; k <= hours * 12; k++) { const h = k / 12; out.push({ t: T0 + h * H, pool: pool(h), hk: ex(h), buy: 0.001, sell: 0.001 }); }
  return out;
}
/** A day and a half: at the exchange, a 2% discount for an hour at hour 10 and again at hour 20, closing each time. */
const day = (dip = -0.02) => rec(36, (h) => 100 * (1 + ((h >= 10 && h < 11) || (h >= 20 && h < 21) ? dip : 0)));

test('the cost band and the round trip come from the recorded slip', () => {
  assert.deepEqual(costBand({ buy: 0.001, sell: 0.002 }), [-(0.003 + 0.001 + 0.001), 0.003 + 0.001 + 0.002]);
  assert.equal(roundTrip({ buy: 0.001, sell: 0.001 }), 0.008);
  const st = gapStats(day());
  assert.equal(st.outside, 24);
  assert.ok(Math.abs(st.widest + 0.02) < 1e-12);
});

test('the hunter waits until the record shows the pool closing a discount, then buys the next one and sells it at the target', () => {
  const r = hunterRun(day());
  // the first dip only proves the pool reverts; the second is bought
  assert.equal(r.trades, 1);
  assert.equal(r.marks[0].time, Math.floor((T0 + 20 * H) / 1000));
  assert.deepEqual(r.exits, ['target']);
  assert.equal(r.holding, false);
  // bought at 98 × 1.001 after the fee, sold at 100 × 0.999 less the fee
  const expect = ((1 - POOL_FEE) / (98 * 1.001)) * 100 * 0.999 * (1 - POOL_FEE);
  assert.ok(Math.abs(r.equity[r.equity.length - 1].value - expect) < 1e-12);
  // a discount smaller than the round trip is left alone
  assert.equal(hunterRun(day(-0.005)).trades, 0);
});

test('a pool whose price never moves never qualifies, however wide the gap', () => {
  const stale = rec(48, () => 98, (h) => 100 + (h % 2));
  const r = hunterRun(stale);
  assert.equal(r.reverted, false);
  assert.equal(r.trades, 0);
});

test('a gap closed by the exchange falling to the pool is not counted, and does not end a position', () => {
  // the exchange drops 2% to the pool and comes back: the pool never moved, so the record shows no reversion
  const exLed = rec(24, () => 98, (h) => (h >= 2 && h < 3 ? 98 : 100));
  assert.equal(hunterRun(exLed).reverted, false);
  assert.equal(hunterRun(exLed).trades, 0);
  // a pool-led reversion first, then a buy at 98; the exchange falls to 98 (gap closed, pool flat): it stays in
  const r = hunterRun(rec(30, (h) => (h >= 1 && h < 2 ? 98 : h < 3 ? 100 : 98), (h) => (h < 5 ? 100 : 98)));
  assert.equal(r.trades, 1);
  assert.equal(r.holding, true);
  assert.deepEqual(r.exits, []);
});

test('a discount that does not close is sold after the time limit, a falling pool on the stop', () => {
  // reverts once at hour 2, then sits 2% under the exchange for four days
  const flat = rec(4 * 24 + 6, (h) => (h >= 1 && h < 2 ? 98 : h < 3 ? 100 : 98));
  const r = hunterRun(flat);
  assert.equal(r.exits[0], 'time');
  assert.ok(r.marks[1].time - r.marks[0].time >= MAX_HOLD_MS / 1000);
  // Round 10 (changed on purpose; it was 2 buys): after three days at −2% that IS this pool's usual gap, and the pool
  // has not traded for days, so it does not buy the same "discount" again.
  assert.equal(r.trades, 1);
  assert.ok(Math.abs(r.usual! + 0.02) < 1e-12, 'the usual gap is now the steady −2%');
  assert.equal(r.moves, 0, 'no price change in the last day');
  // after a buy at 98 the pool falls 6%: out on the stop
  const fall = rec(12, (h) => (h >= 1 && h < 2 ? 98 : h < 3 ? 100 : h < 4 ? 98 : 98 * 0.94), (h) => (h < 4 ? 100 : 100 * 0.94 * 1.03));
  assert.deepEqual(hunterRun(fall).exits, ['stop']);
});

test('with less than a day of records the hunter says it is still recording, shows no result, and cannot be hired', () => {
  const short = day().slice(0, 50);
  assert.deepEqual(hunterState(short), { building: true, points: 50, spanMs: 49 * 5 * 60_000 });
  const a = hunterAgent('BTC', short);
  assert.equal(a.id, 'spread-BTC');
  assert.equal(a.total, 0);
  assert.equal(a.equity.length, 0);
  assert.equal(a.runnable, false);
  assert.equal(hunterState(day()).building, false);
  const full = hunterAgent('BTC', day());
  assert.ok(full.total > 0 && full.live === false && full.kind === 'position' && full.runnable);
  // no records at all: out of the market, nothing to buy
  assert.equal(hunterAgent('ETH', []).live, false);
});

test('the brief says yes only for a trade the vault can make, and says what it cannot', () => {
  const cheap = spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat });
  const dear = spreadOf({ asset: 'ETH', pool: 100.1, exchange: 100, venue: 'HashKey Global', state: flat });
  assert.ok(cheap.vaultNet! > 0 && Math.abs(cheap.vaultNet! - (cheap.gross - cheap.roundTrip!)) < 1e-12);
  assert.equal(dear.vaultNet, undefined);
  assert.match(spreadBrief([{ s: cheap, reverted: true, moves: 5 }, { s: dear, reverted: true, moves: 5 }], 'ko'), /^있어요: BTC를 HSKSwap에서/);
  // the same gap on a pool that has never closed one: no
  const no = spreadBrief([{ s: cheap, reverted: false, moves: 5 }], 'ko');
  assert.match(no, /^지금은 금고로 할 수 있는 차익이 없어요/);
  assert.match(no, /할인을 닫은 기록이 아직 없어요/);
  assert.match(no, /거래소에서 팔 수 있을 때만/);
  assert.match(spreadBrief([{ s: dear, reverted: true, moves: 5 }], 'en'), /^Nothing your vault can act on/);
  assert.match(spreadBrief([], 'ko'), /읽지 못했어요/);
});

test('a hunter with a full record and no buy in it can be hired, and asks for the explicit tick; its rule is unchanged', async () => {
  const { needsLabConfirm, unproven } = await import('./agents.ts');
  // a day and a half of records in which the discount is never bigger than a round trip: nothing was bought
  const quiet = day(-0.005);
  const a = hunterAgent('BTC', quiet);
  assert.equal(hunterState(quiet).building, false);
  assert.equal(a.trades, 0);
  assert.equal(a.runnable, true, 'hireable once the record is long enough, buy or no buy');
  assert.equal(a.live, false, 'and it is out of the coin: hiring it buys nothing by itself');
  assert.ok(unproven(a) && needsLabConfirm(a), 'no past result to judge it by: the hire sheet asks for the tick');
  // with a buy in the record there is a result to show: no tick
  const b = hunterAgent('BTC', day());
  assert.ok(b.trades > 0 && b.runnable && !unproven(b) && !needsLabConfirm(b));
  // a stale pool with a wide gap is hireable too, and still does not buy (the rule was not loosened)
  const stale = hunterAgent('BTC', rec(48, () => 98, (h) => 100 + (h % 2)));
  assert.ok(stale.runnable && stale.trades === 0 && stale.live === false);
  // still recording: not hireable
  assert.equal(hunterAgent('BTC', day().slice(0, 50)).runnable, false);
});

test('a round trip from the vault at any amount: the $100 numbers are the spread’s own, a smaller amount costs less', async () => {
  const { vaultTrip, REF_USD } = await import('./spread.ts');
  const cheap = spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat });
  const at100 = vaultTrip(cheap, flat, REF_USD)!;
  assert.equal(at100.cost, cheap.roundTrip);
  assert.equal(at100.left, cheap.vaultNet);
  const at10 = vaultTrip(cheap, flat, 10)!, at50 = vaultTrip(cheap, flat, 50)!;
  assert.ok(at10.cost < at50.cost && at50.cost < at100.cost, 'price impact grows with the amount');
  assert.ok(at10.cost > 2 * POOL_FEE, 'never under the pool fee twice');
  assert.ok(Math.abs(at10.left - (cheap.gross - at10.cost)) < 1e-15);
  assert.ok(Math.abs(at10.cost - (2 * POOL_FEE + buySlip(flat, 10) + sellSlip(flat, 10))) < 1e-15);
  // the pool is the dearer side: nothing to buy, so no number
  const dear = spreadOf({ asset: 'ETH', pool: 100.1, exchange: 100, venue: 'HashKey Global', state: flat });
  assert.equal(vaultTrip(dear, flat, 100), undefined);
  assert.equal(vaultTrip(cheap, flat, 0), undefined);
  // a pool with no liquidity cannot carry the size: no number, never a made-up one
  assert.equal(vaultTrip(cheap, { ...flat, liquidity: 0 }, 100), undefined);
});

test('the amounts offered stay inside what the vault allows per trade', async () => {
  const { tripAmounts } = await import('./spread.ts');
  assert.deepEqual(tripAmounts(), [10, 50, 100]);
  assert.deepEqual(tripAmounts(500), [10, 50, 100]);
  assert.deepEqual(tripAmounts(100), [10, 50, 100]);
  assert.deepEqual(tripAmounts(50), [10, 50]);
  assert.deepEqual(tripAmounts(30), [10, 30]);
  assert.deepEqual(tripAmounts(5), [5], 'a $5 limit offers $5, not amounts the vault would refuse');
  assert.deepEqual(tripAmounts(0.5), [10, 50, 100], 'a limit under $1 cannot trade: the plain amounts, with the limit named beside them');
});

test('a hired hunter never joins a hold half-way: it buys on the record’s next buy and sells when the record sells', async () => {
  const { agentSignal, hunterIn } = await import('./runner.ts');
  // the record: a dip that closes (proof), then a second dip at hour 20 that stays open to the end
  const open = rec(21, (h) => 100 * (1 + ((h >= 10 && h < 11) || h >= 20 ? -0.02 : 0)));
  const run = hunterRun(open);
  assert.equal(run.holding, true);
  assert.equal(run.since, T0 + 20 * H, 'the record says when it bought');
  const a = hunterAgent('BTC', open);
  const hire = (createdAt: number, fills: { at: number; side: 'buy' | 'sell'; usd: number; qty: number }[] = []) => ({ createdAt, fills });
  // hired before the record's buy: in
  assert.equal(hunterIn(a, hire(T0 + 19 * H)), true);
  assert.deepEqual(agentSignal(a, hire(T0 + 19 * H)), { kind: 'position', live: true });
  // hired half an hour into the hold, holding nothing: it waits for the next buy
  assert.equal(hunterIn(a, hire(T0 + 20.5 * H)), false);
  assert.deepEqual(agentSignal(a, hire(T0 + 20.5 * H)), { kind: 'position', live: false });
  // ...but one that already holds the coin stays in until the record sells
  assert.equal(hunterIn(a, hire(T0 + 20.5 * H, [{ at: T0 + 20.6 * H, side: 'buy', usd: 10, qty: 0.1 }])), true);
  // the record sold (the pool came back): out, whoever holds
  const closed = hunterAgent('BTC', day());
  assert.equal(closed.live, false);
  assert.equal(hunterIn(closed, hire(T0, [{ at: T0 + 20 * H, side: 'buy', usd: 10, qty: 0.1 }])), false);
  // every other rule is as before: the hire does not change its signal
  assert.deepEqual(agentSignal({ kind: 'position', live: true, mult: 1, price: 1, rule: 'trend200', marks: [] }, hire(T0 + 99 * H)), { kind: 'position', live: true });
});

/* ---------- round 9 (team N): exits, the vault's own band, one cost function ---------- */

test('the hunter sells when the pool reaches the exchange price it bought against, not at break-even', () => {
  // a pool-led reversion at hour 1, a buy at 98 at hour 5, the pool climbs to 98.9 (a round trip over its buy: about
  // break-even after the two sides' costs) for two hours, then to 100.
  const climb = rec(12, (h) => (h >= 1 && h < 2 ? 98 : h < 5 ? 100 : h < 6 ? 98 : h < 8 ? 98.9 : 100));
  const r = hunterRun(climb);
  assert.equal(r.trades, 1);
  assert.deepEqual(r.exits, ['target']);
  const sell = r.marks.find((m) => m.side === 'sell')!;
  assert.equal(sell.price, 100, 'held through 98.9 and sold at the exchange price of the moment it bought');
  const bought = ((1 - POOL_FEE) / (98 * 1.001)), atBreakEven = bought * 98.9 * 0.999 * (1 - POOL_FEE) - 1;
  assert.ok(Math.abs(atBreakEven) < 0.002, `selling at 98.9 would have been break-even (${atBreakEven})`);
  assert.ok(sell.ret! > 0.01, 'the discount less the round trip, as the card promised');
  // the gap closing with the pool above its buy still sells (the pool rose part way, the exchange came down to it)
  const meet = rec(12, (h) => (h >= 1 && h < 2 ? 98 : h < 5 ? 100 : h < 6 ? 98 : 98.5), (h) => (h < 6 ? 100 : 98.5));
  assert.deepEqual(hunterRun(meet).exits, ['closed']);
});

test('the footer counts what the vault could act on: a discount bigger than its own round trip', () => {
  const xs = day();
  const v = vaultStats(xs);
  assert.equal(v.n, xs.length);
  assert.equal(v.beat, 24, 'the two hour-long 2% dips, 12 records each');
  assert.equal(vaultStats(day(-0.005)).beat, 0, 'a 0.5% discount is under the 0.8% round trip');
  // the cross-venue band counts a dearer pool too, which the vault cannot trade
  const dear = rec(2, () => 102);
  assert.equal(gapStats(dear).outside, dear.length);
  assert.equal(vaultStats(dear).beat, 0);
});

test('the vault\'s round trip is the one side-cost function on the pool\'s own model', () => {
  const s = spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat });
  for (const usd of [10, 100, 1000]) {
    const trip = vaultTrip(s, flat, usd)!;
    assert.ok(Math.abs(trip.cost - roundTripCost(poolOnly(flat, usd), usd)) < 1e-15);
    assert.ok(Math.abs(trip.cost - (2 * POOL_FEE + buySlip(flat, usd) + sellSlip(flat, usd))) < 1e-15);
  }
  assert.equal(POOL_FEE, FILL_FEE, 'one pool fee');
});

/* ---------- round 10 (team S): the pool's usual gap, and a pool that trades ---------- */

/** A pool that tracks the exchange `base` under it, both moving a little every record (so the pool trades). */
const steady = (hours: number, base: number, dip: (h: number) => number = () => 0) => rec(hours, (h) => (100 + Math.sin(h * 7)) * (1 + base) * (1 + dip(h)), (h) => 100 + Math.sin(h * 7));

test('the usual gap is the pool’s own median over the last days, and a pool’s moves are its price changes', () => {
  const xs = steady(30, -0.005);
  assert.ok(Math.abs(usualGap(xs)! + 0.005) < 1e-9, 'a pool that sits 0.5% under the exchange: that is its usual');
  assert.equal(usualGap(xs.slice(0, 5)), undefined, 'under an hour of records: not known, never zero');
  assert.ok(poolMoves(xs) >= 280, 'it trades in every record');
  const frozen = rec(30, () => 98, (h) => 100 + (h % 2));
  assert.equal(poolMoves(frozen), 0, 'a pool whose price never changes has no moves, whatever the exchange does');
});

test('a steady gap is not a discount: a pool that always sits 1.2% under the exchange is never bought', () => {
  // The old rule read zero as fair value, so a steady 1.2% looked like a discount past the 0.8% round trip every record.
  const r = hunterRun(steady(48, -0.012, (h) => ((h >= 10 && h < 11) ? -0.002 : 0)));
  assert.equal(r.trades, 0);
  assert.ok(Math.abs(r.usual! + 0.012) < 1e-4);
});

test('a discount from the usual gap is bought, and sold when the pool is back at its usual gap (not at the exchange price)', () => {
  // usual −0.5%; two 2% dips under it, closed by the pool rising (the first is the proof, the second is bought)
  const xs = steady(36, -0.005, (h) => ((h >= 10 && h < 11) || (h >= 20 && h < 21) ? -0.02 : 0));
  const r = hunterRun(xs);
  assert.equal(r.reverted, true);
  assert.equal(r.trades, 1);
  assert.equal(r.marks[0].time, Math.floor((T0 + 20 * H) / 1000));
  assert.equal(r.exits.length, 1);
  assert.ok(r.exits[0] === 'target' || r.exits[0] === 'closed', `out once the pool is back at its usual gap (${r.exits[0]})`);
  const sell = r.marks.find((m) => m.side === 'sell')!;
  assert.ok(sell.time <= Math.floor((T0 + 21 * H) / 1000), 'sold as the dip closed, not three days later');
  assert.ok(sell.ret! > 0.005, 'about the 2% discount less the round trip');
});

test('a discount on a pool that has not traded lately is not bought', () => {
  // the pool closes a discount at hour 1–2 (the proof), then nobody trades it for a day and a half; the exchange jumps 2%
  const xs = rec(40, (h) => (h >= 1 && h < 2 ? 98 : 100), (h) => (h >= 39 ? 102 : 100));
  const r = hunterRun(xs);
  assert.equal(r.reverted, true);
  assert.equal(r.moves, 0);
  assert.equal(r.trades, 0, 'the gap is past a round trip from usual, but the pool has not moved in a day');
  // the same with the pool trading: bought
  const live = rec(40, (h) => (h >= 1 && h < 2 ? 98 : h >= 39 ? 100 : 100 + (Math.floor(h * 12) % 2) * 0.01), (h) => (h >= 39 ? 102 : 100));
  assert.ok(hunterRun(live).moves >= MIN_MOVES);
  assert.equal(hunterRun(live).trades, 1);
});

test('the vault’s numbers are measured from the usual gap when it is known', () => {
  // the pool 2% under the exchange; usually 0.5% under: it is 1.5% cheaper than usual
  const s = spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat, base: -0.005 });
  assert.equal(s.base, -0.005);
  const g = usualGross(98 / 100 - 1, -0.005);
  assert.ok(Math.abs(g - (0.995 / 0.98 - 1)) < 1e-12);
  assert.ok(Math.abs(s.vaultNet! - (g - s.roundTrip!)) < 1e-12, 'what is left if the pool comes back to its usual gap');
  assert.ok(s.vaultNet! < spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat }).vaultNet!, 'less than the old "rises to the exchange price" figure');
  assert.equal(s.sizes[1].net, spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat }).sizes[1].net, 'the cross-venue numbers do not change');
  // usually 2.5% under and now 2% under: dearer than usual, no vault number
  assert.equal(spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat, base: -0.025 }).vaultNet, undefined);
  assert.equal(usualTrip(-0.02, -0.025, flat, 100), undefined);
  // usually 0.4% over: a pool at the exchange price is 0.4% cheaper than usual
  assert.ok(usualTrip(0, 0.004, flat, 100)!.gross > 0.0039);
});

test('Moa says yes only on a pool that trades; a record that did not load is not "it trades"', () => {
  const cheap = spreadOf({ asset: 'BTC', pool: 98, exchange: 100, venue: 'HashKey Global', state: flat, base: -0.002 });
  assert.match(spreadBrief([{ s: cheap, reverted: true, moves: 9 }], 'ko'), /^있어요/);
  assert.match(spreadBrief([{ s: cheap, reverted: true, moves: 9 }], 'ko'), /평소 차이로 돌아오면/);
  const quiet = spreadBrief([{ s: cheap, reverted: true, moves: 1 }], 'ko');
  assert.match(quiet, /^지금은 금고로 할 수 있는 차익이 없어요/);
  assert.match(quiet, /지난 24시간 동안 1번만 움직였어요/);
  const unread = spreadBrief([{ s: cheap, reverted: true }], 'en');
  assert.match(unread, /^Nothing your vault can act on/);
  assert.match(unread, /recent trades were not read/);
});
