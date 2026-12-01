import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carryMoney, carryOf, perDay, perYear } from './carry.ts';
import * as cex from './cex.ts';

const H8 = 8 * 3_600_000;
const flat = (n: number, rate: number, t0 = 1_793_000_000_000) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * H8, rate }));
const near = (a: number, b: number, eps = 1e-12) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('+0.01% every 8 hours is 0.03% a day, about 11% a year, and about $0.30 a day on $1,000', () => {
  const c = carryOf(flat(100, 0.0001))!;
  assert.equal(c.n, 100);
  assert.equal(c.every, H8);
  near(c.per, 0.0001);
  near(c.day, 0.0003);
  near(c.year, 0.1095);
  const m = carryMoney(c, 1000);
  assert.equal(m.side, 'earn');
  near(m.day, 0.3); near(m.year, 109.5);
  assert.equal(c.paid, 100); assert.equal(c.cost, 0);
  assert.equal(c.from, 1_793_000_000_000); assert.equal(c.to, 1_793_000_000_000 + 99 * H8);
});

test('a rate below zero is a cost: the side says pay and the amount is never negative or a gain', () => {
  const c = carryOf(flat(30, -0.0002))!;
  near(c.day, -0.0006);
  const m = carryMoney(c, 1000);
  assert.equal(m.side, 'pay');
  near(m.day, 0.6);
  assert.ok(m.day > 0 && m.year > 0, 'amounts are sizes; the side carries the direction');
  assert.equal(c.paid, 0); assert.equal(c.cost, 30);
});

test('a mixed window is the plain average of its settlements, with its lowest and highest', () => {
  const xs = [{ t: 3 * H8, rate: 0.0001 }, { t: H8, rate: -0.0005 }, { t: 2 * H8, rate: 0.0001 }];
  const c = carryOf(xs)!;
  near(c.per, -0.0001);
  assert.equal(c.from, H8); assert.equal(c.to, 3 * H8);
  assert.equal(c.low, -0.0005); assert.equal(c.high, 0.0001);
  assert.equal(c.paid, 2); assert.equal(c.cost, 1);
  assert.equal(carryMoney(c, 1000).side, 'pay');
  assert.equal(carryMoney({ day: 0, year: 0 }, 1000).side, 'flat');
});

test('the time between settlements is read off the settlements; nothing read gives nothing', () => {
  const h4 = Array.from({ length: 10 }, (_, i) => ({ t: 1000 + i * 4 * 3_600_000, rate: 0.0001 }));
  near(carryOf(h4)!.day, 0.0006);
  assert.equal(carryOf([]), null);
  assert.equal(carryOf([{ t: 1, rate: NaN }]), null);
  near(carryOf([{ t: 5, rate: 0.0001 }])!.day, 0.0003);   // one settlement: the exchange's 8 hours
  near(perDay(0.0001), 0.0003); near(perYear(0.0001), 0.1095);
});

test('funding is read from the exchange once and kept; a refused symbol and a failed read are errors, never numbers', async () => {
  const real = globalThis.fetch;
  const calls: string[] = [];
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  try {
    cex.clearFunding();
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      if (String(url).includes('historyFundingRate')) return answer([{ id: '2', symbol: 'BTCUSDT-PERPETUAL', settleTime: String(2 * H8), settleRate: '0.0001' }, { id: '1', symbol: 'BTCUSDT-PERPETUAL', settleTime: String(H8), settleRate: '-0.00005' }, { id: '0', symbol: 'BTCUSDT-PERPETUAL', settleTime: '0', settleRate: 'x' }]);
      return answer([{ symbol: 'BTCUSDT-PERPETUAL', rate: '0.0001', nextSettleTime: String(3 * H8) }]);
    }) as typeof fetch;
    const btc = cex.perpOf('BTC')!;
    const h = await cex.fundingHistory(btc);
    assert.deepEqual(h, [{ t: H8, rate: -0.00005 }, { t: 2 * H8, rate: 0.0001 }], 'oldest first, the unreadable row left out');
    await cex.fundingHistory(btc);
    assert.equal(calls.filter((u) => u.includes('historyFundingRate')).length, 1, 'the second read is the kept one');
    assert.match(calls[0], /symbol=BTCUSDT-PERPETUAL&limit=100$/);
    assert.deepEqual(await cex.fundingNow(btc), { rate: 0.0001, next: 3 * H8 });
    assert.equal(cex.perpOf('HSK'), undefined, 'HSK has no perpetual on HashKey Global');
    await assert.rejects(cex.fundingHistory(cex.MARKETS.find((m) => m.symbol === 'HSKUSDT')!), /not a perpetual/);

    cex.clearFunding();
    globalThis.fetch = (async () => answer({ code: '-1121', msg: 'Illegal parameter symbol' }, 400)) as typeof fetch;
    await assert.rejects(cex.fundingHistory(btc));
    await assert.rejects(cex.fundingNow(btc));
    globalThis.fetch = (async () => answer([{ symbol: 'BTCUSDT-PERPETUAL', settleTime: String(H8), settleRate: '0.0001' }])) as typeof fetch;
    assert.equal((await cex.fundingHistory(btc)).length, 1, 'a failed read was not kept: the next one asks again');
  } finally { globalThis.fetch = real; cex.clearFunding(); }
});

test('what the chat is told about funding: the rate now, the average of the settlements, per $1,000, and a cost named as a cost', async () => {
  const { fundingForModel } = await import('./carry.ts');
  const real = globalThis.fetch;
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  try {
    cex.clearFunding();
    globalThis.fetch = (async (url: string) => {
      const u = String(url), eth = u.includes('ETHUSDT');
      if (u.includes('historyFundingRate')) return answer(flat(100, eth ? -0.0002 : 0.0001).map((x) => ({ settleTime: String(x.t), settleRate: String(x.rate) })));
      if (eth) return answer({ code: '0001', msg: 'down' }, 500);
      return answer([{ symbol: 'BTCUSDT-PERPETUAL', rate: '0.0001', nextSettleTime: String(1_793_000_000_000 + 100 * H8) }]);
    }) as typeof fetch;
    const f = await fundingForModel();
    const [btc, eth] = f.perpetuals as { asset: string; ratePctNow: number | null; lastSettlements: { count: number; averagePct: number; perDayPct: number; perYearPct: number }; per1000Usd: { perDayUsd: number; direction: string } }[];
    assert.equal(btc.asset, 'BTC');
    assert.equal(btc.ratePctNow, 0.01);
    assert.deepEqual([btc.lastSettlements.count, btc.lastSettlements.averagePct, btc.lastSettlements.perDayPct, btc.lastSettlements.perYearPct], [100, 0.01, 0.03, 10.95]);
    assert.equal(btc.per1000Usd.perDayUsd, 0.3);
    assert.match(btc.per1000Usd.direction, /is paid/);
    assert.equal(eth.ratePctNow, null, 'a rate that was not read is null, not zero');
    assert.equal(eth.per1000Usd.perDayUsd, 0.6);
    assert.match(eth.per1000Usd.direction, /a cost, not a gain/);
    assert.match(f.note, /does not send yet/);
    cex.clearFunding();
    globalThis.fetch = (async () => answer({ msg: 'down' }, 500)) as typeof fetch;
    const none = await fundingForModel();
    assert.ok(none.perpetuals.every((p) => 'unavailable' in p), 'nothing read: said so for each coin');
  } finally { globalThis.fetch = real; cex.clearFunding(); }
});

test('the funding card\'s break-even: the pool round trip at the amount ÷ the funding per day; never when funding costs', async () => {
  const { breakEvenDays } = await import('./carry.ts');
  const { poolOnly, roundTripCost } = await import('./fills.ts');
  // A full-range pool with 40,000 USDT a side (as in spread.test.ts).
  const depth = { sqrtPrice: 2, tick: 13_863, liquidity: 40_000e6 / 2, ticks: [] };
  const c = carryOf(flat(100, 0.0001))!;   // 0.03% a day
  const be = breakEvenDays(c, depth, 1000)!;
  near(be.cost, roundTripCost(poolOnly(depth, 1000), 1000));
  near(be.days, be.cost / 0.0003, 1e-9);
  assert.ok(be.days > 150 && be.days < 220, `about half a year on a $40k pool: ${be.days}`);
  assert.equal(breakEvenDays(carryOf(flat(10, -0.0001))!, depth, 1000), null, 'a negative average is a cost: no break-even');
  assert.equal(breakEvenDays(carryOf(flat(10, 0))!, depth, 1000), null);
  assert.equal(breakEvenDays(c, { ...depth, liquidity: 1, ticks: [] }, 1e9), undefined, 'a pool that cannot carry the size: not known');
});
