import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSpec, feeOn, feeText, linkedId, plainText, shareLink, validFee, FEE_CHOICES, MAX_FEE_BPS } from './share.ts';
import { fromTemplate } from './spec.ts';

const MARKETS = ['BTCUSDT-PERPETUAL', 'ETHUSDT-PERPETUAL', 'HSKUSDT'];
const good = () => ({ id: 'mine1', name: '  My ETH trend  ', market: 'ETHUSDT-PERPETUAL', ...fromTemplate('trend200')!, createdAt: 1, from: 'trend200' });

test('a clean rule comes back rebuilt, with the server id and time, its name trimmed', () => {
  const s = cleanSpec(good(), MARKETS, 'abc123', 99);
  assert.ok(s);
  assert.equal(s.id, 'abc123');
  assert.equal(s.createdAt, 99);
  assert.equal(s.name, 'My ETH trend');
  assert.equal(s.from, 'trend200');
  assert.deepEqual(s.buy, [{ a: { k: 'price' }, op: 'above', b: { k: 'sma', n: 200 } }]);
});

test('a rule that does not pass problems(), or carries anything unknown, is refused, not repaired', () => {
  const bad: unknown[] = [
    { ...good(), buy: [] },                                                   // nothing to buy on
    { ...good(), name: '   ' },                                               // no name
    { ...good(), market: 'SOLUSDT' },                                         // a coin no vault can trade
    { ...good(), buy: [{ a: { k: 'price' }, op: 'above', b: { k: 'sma', n: 5000 } }] },   // out of range
    { ...good(), buy: [{ a: { k: 'eval' }, op: 'above', b: { k: 'num', n: 1 } }] },       // unknown kind
    { ...good(), buy: [{ a: { k: 'price' }, op: 'xor', b: { k: 'sma', n: 20 } }] },       // unknown comparison
    { ...good(), buy: [{ a: { k: 'rsi', n: 14 }, op: 'above', b: { k: 'sma', n: 20 } }] }, // RSI against a price
    { ...good(), buy: [{ a: { k: 'price' }, op: 'above', b: { k: 'sma', n: Infinity } }] },
    { ...good(), interval: '5m' },
    { ...good(), buy: Array(4).fill({ a: { k: 'price' }, op: 'above', b: { k: 'sma', n: 20 } }) },
    null, 'trend', { ...good(), sell: 'x' },
  ];
  for (const x of bad) assert.equal(cleanSpec(x, MARKETS, 'id', 1), null, JSON.stringify(x));
});

test('extra fields never travel: only the rule is kept', () => {
  const s = cleanSpec({ ...good(), creator: '0xbad', code: 'alert(1)', buy: [{ a: { k: 'price', n: 7, x: 1 }, op: 'above', b: { k: 'sma', n: 200, y: 2 } }] }, MARKETS, 'id', 1)!;
  assert.deepEqual(Object.keys(s).sort(), ['buy', 'createdAt', 'from', 'id', 'market', 'name', 'sell']);
  assert.deepEqual(s.buy[0], { a: { k: 'price' }, op: 'above', b: { k: 'sma', n: 200 } });
});

test('names and nicknames lose control characters and are cut to length', () => {
  assert.equal(plainText('a\u0000b‮c\n', 10), 'abc');
  assert.equal(plainText('x'.repeat(60), 40).length, 40);
  assert.equal(plainText(42, 10), '');
});

test('fees: whole basis points from 0 to the contract cap of 1%', () => {
  assert.equal(MAX_FEE_BPS, 100);
  for (const f of FEE_CHOICES) assert.ok(validFee(f));
  for (const f of [-1, 101, 2.5, '50', NaN]) assert.equal(validFee(f), false);
  assert.equal(feeText(50), '0.5%');
  assert.equal(feeText(100), '1%');
  assert.equal(feeText(25), '0.25%');
  assert.equal(feeOn(10, 50), 0.05);
});

test('the link carries the id and is read back from the address', () => {
  const link = shareLink('https://moa.example/', 'a1b2c3d4');
  assert.equal(link, 'https://moa.example/?agent=a1b2c3d4');
  assert.equal(linkedId(new URL(link).search), 'a1b2c3d4');
  assert.equal(linkedId('?agent=../../x'), null);
  assert.equal(linkedId(''), null);
});

/* ---------- the ranking against holding, and the examples' marks (round 9) ---------- */
import { excessOf, familyRuleOf, rankShared, type RankRow } from './share.ts';
import { seedAgents } from './sharedSeeds.ts';

const rr = (id: string, total?: number, hold?: number, likes = 0, hires = 0): RankRow => ({ s: { id, likes, hires, createdAt: 0 }, total, hold });
const order = (xs: RankRow[]) => xs.map((x) => x.s.id).join(' ');

test('"result" ranks by the return minus holding the same coin over the same days, not by the raw return', () => {
  // An ETH agent that made +24% while ETH itself made +60% did worse than a BTC agent that lost 10% while BTC lost 30%.
  const eth = rr('eth', 0.24, 0.6), btc = rr('btc', -0.1, -0.3), hsk = rr('hsk', -0.5, -0.74), none = rr('none', undefined, 0.2);
  assert.equal(order(rankShared([eth, btc, hsk, none], 'result')), 'hsk btc eth none');
  assert.ok(Math.abs(excessOf(eth)! - -0.36) < 1e-12);
  assert.equal(excessOf(none), undefined, 'no result for the period: no place');
  assert.equal(excessOf(rr('x', 0.1, undefined)), undefined, 'no holding figure: no place either, never a made-up zero');
  assert.equal(excessOf(rr('x', NaN, 0)), undefined);
});

test('likes and hires rank by the counts exactly as given; ties fall back to the result against holding', () => {
  const rows = [rr('a', 0.1, 0.2, 0, 4), rr('b', 0.3, 0.1, 5, 0), rr('c', 0.0, -0.4, 5, 4)];
  assert.equal(order(rankShared(rows, 'likes')), 'c b a');
  assert.equal(order(rankShared(rows, 'hires')), 'c a b');
  assert.deepEqual(rows.map((r) => [r.s.likes, r.s.hires]), [[0, 4], [5, 0], [5, 4]], 'the counts are not touched');
});

test('each example wears its family\'s mark, read from what it buys on', () => {
  const fam = Object.fromEntries(seedAgents().map((s) => [s.id, familyRuleOf(s.spec)]));
  assert.deepEqual(fam, {
    moaex01: 'ema', moaex02: 'rsi', moaex03: 'break', moaex04: 'tsmom', moaex05: 'tsmom',
    moaex06: 'ema', moaex07: 'rsi', moaex08: 'trend', moaex09: 'ema', moaex10: 'rsi',
  });
  assert.equal(familyRuleOf({ buy: [] }), 'made');
});
