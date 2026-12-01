import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { SEED_CREATOR, isSeed, seedAgents } from './sharedSeeds.ts';
import { MAX_NAME, cleanSpec, linkedId, rankShared, type RankRow } from './share.ts';
import { problems, specNeed, specPositions } from './spec.ts';
import { HORIZONS, horizonOf, isRunnable, onCex, scoreMade, tradesOn, SIGNAL_MARKETS } from './agents.ts';
import * as cex from './cex.ts';

const SEEDS = seedAgents();
const MARKETS = SIGNAL_MARKETS.filter((m) => isRunnable(m.base)).map((m) => m.symbol);

test('there are ten examples, each a valid rule the server itself would accept', () => {
  assert.equal(SEEDS.length, 10);
  for (const s of SEEDS) {
    assert.deepEqual(problems(s.spec), [], s.id);
    // the same check a person's share goes through, with the markets a vault can trade
    assert.deepEqual(cleanSpec(s.spec, MARKETS, s.id, s.createdAt), s.spec, `${s.id}: nothing is changed or dropped by the cleaner`);
    assert.ok(s.spec.buy.length >= 1 && s.spec.sell.length >= 1, `${s.id}: an entry and an exit`);
    assert.equal(s.spec.interval, undefined, `${s.id}: daily candles`);
    assert.equal(s.spec.id, s.id);
  }
});

test('each is labelled as the Moa team\'s example: no nickname, no wallet, no fee, no count', () => {
  for (const s of SEEDS) {
    assert.ok(isSeed(s.id));
    assert.equal(s.nick, undefined, `${s.id}: no nickname`);
    assert.equal('nick' in s, false);
    assert.equal(s.creator, SEED_CREATOR);
    assert.match(s.creator, /^0x0{40}$/, 'nobody\'s wallet');
    assert.equal(s.feeBps, 0);
    assert.deepEqual([s.hires, s.likes, s.liked, s.removedAt], [0, 0, undefined, undefined], `${s.id}: counts start at what they are, zero`);
    assert.ok(s.seed && s.seed.name.en && s.seed.name.ko && s.seed.line.en && s.seed.line.ko, `${s.id}: a name and a line in both languages`);
    assert.ok(s.seed.name.en.length <= MAX_NAME && s.seed.name.ko.length <= MAX_NAME);
    assert.equal(s.spec.name, s.seed.name.en);
    assert.match(s.seed.line.ko, /요\.$/, `${s.id}: the house voice`);
    // a share link opens it, and a person's share (ten hex characters) can never have its id
    assert.equal(linkedId(`?agent=${s.id}`), s.id);
    assert.doesNotMatch(s.id, /^[0-9a-f]+$/);
  }
  assert.equal(isSeed('308a624c00'), false);
  assert.equal(isSeed(undefined), false);
  for (const k of ['en', 'ko'] as const) assert.equal(new Set(SEEDS.map((s) => s.seed!.name[k])).size, 10, 'ten different names');
  assert.equal(new Set(SEEDS.map((s) => JSON.stringify([s.spec.market, s.spec.buy, s.spec.sell]))).size, 10, 'ten different rules');
  assert.equal(new Set(SEEDS.map((s) => s.createdAt)).size, 10, 'an order for "newest"');
});

test('the examples cover BTC, ETH and HSK, and long, mid and short term', () => {
  const base = (m: string) => cex.MARKETS.find((x) => x.symbol === m)!.base;
  assert.deepEqual([...new Set(SEEDS.map((s) => base(s.spec.market)))].sort(), ['BTC', 'ETH', 'HSK']);
  const hz = SEEDS.map((s) => horizonOf({ rule: 'made', made: s.spec }));
  for (const h of HORIZONS) assert.ok(hz.filter((x) => x === h).length >= 2, `at least two ${h}`);
});

test('each example trades on a made-up market: it gets in and it gets out', () => {
  // A long wave with a drift: enough for every rule to see its entry and its exit.
  const bars = Array.from({ length: 1500 }, (_, i) => {
    const close = 100 * (1 + 0.0004 * i) * (1 + 0.35 * Math.sin(i / 37) + 0.08 * Math.sin(i / 5));
    return { time: 1_600_000_000 + i * 86_400, open: close, high: close * 1.01, low: close * 0.99, close, volume: 1 };
  });
  for (const s of SEEDS) {
    const pos = specPositions(s.spec, bars).slice(specNeed(s.spec));
    assert.ok(pos.some((p) => p) && pos.some((p) => !p), `${s.id} is sometimes in and sometimes out`);
    const m = cex.MARKETS.find((x) => x.symbol === s.spec.market)!;
    const a = scoreMade(s.spec, m, bars);
    assert.ok(a && a.trades > 0 && a.equity.length > 100, `${s.id} has a backtest`);
  }
});

test('no file adds to a like or hire count: the counts are only read', () => {
  // The only places allowed to produce the numbers are the server's store (the length of a list of wallets) and
  // the seed list (zeros). Everywhere else in src/ they are read, compared or shown, never added to or multiplied.
  const bad = /\b(likes|hires)\b\s*(\+=|\*=|\+\+|=\s*[^=;\n]*[+*]\s*\d)|(\+\+|--)\s*\w*\.?(likes|hires)\b|\b(likes|hires)\s*:\s*[^,}\n]*[+*]\s*[\d(]/;
  for (const f of readdirSync(new URL('.', import.meta.url)).filter((x) => /\.(ts|tsx)$/.test(x) && !x.endsWith('.test.ts'))) {
    const hit = readFileSync(new URL(f, import.meta.url), 'utf8').split('\n').find((line) => bad.test(line));
    assert.equal(hit, undefined, `${f}: ${hit}`);
  }
  const store = readFileSync(new URL('../server/shareStore.ts', import.meta.url), 'utf8');
  assert.match(store, /hires: hirers\.length, likes: likers\.length/);
  assert.match(store, /hires: c\.hirers\.length, likes: c\.likers\.length/);
});

/* ---------- the ranking ---------- */

// Holding is flat here (0), so the result against holding is the result itself; src/share.test.ts covers holding that moved.
const row = (id: string, total: number | undefined, likes = 0, hires = 0, createdAt = 0): RankRow => ({ s: { id, likes, hires, createdAt }, total, hold: 0 });
const ids = (xs: RankRow[]) => xs.map((x) => x.s.id).join('');

test('the ranking is by the result, then by what the server counted, and the same for everyone', () => {
  const rows = [row('a', 0.1, 0, 3, 1), row('b', 0.5, 2, 0, 2), row('c', undefined, 9, 9, 3), row('d', -0.2, 2, 1, 4), row('e', 0.1, 0, 3, 5)];
  assert.equal(ids(rankShared(rows, 'result')), 'beadc', 'best result first; equal results: the newer; no result: last');
  assert.equal(ids(rankShared(rows, 'likes')), 'cbdea', 'most liked first; equal likes: the better result');
  assert.equal(ids(rankShared(rows, 'hires')), 'ceadb');
  assert.equal(ids(rankShared(rows, 'new')), 'edcba');
  // the order does not depend on the order the rows arrive in, and the rows given are not changed
  const turned = [...rows].reverse();
  for (const sort of ['result', 'likes', 'hires', 'new'] as const) assert.equal(ids(rankShared(turned, sort)), ids(rankShared(rows, sort)));
  assert.equal(ids(rows), 'abcde');
  // with no likes anywhere, "most liked" falls back to the result: nothing is ranked by a made-up number
  const none = rows.map((r) => ({ ...r, s: { ...r.s, likes: 0 } }));
  assert.equal(ids(rankShared(none, 'likes')), ids(rankShared(none, 'result')));
  // an example and a person's agent are ranked by the same rule: only the numbers decide
  assert.equal(ids(rankShared([row('moaex01', 0.2), row('308a624c00', 0.3)], 'result')), '308a624c00moaex01');
});

/* ---------- which agents could run from an exchange account ---------- */

test('onCex: everything but the pool\'s spread hunter; where an agent trades today is unchanged', () => {
  assert.equal(onCex({ rule: 'spread' }), false);
  for (const rule of ['basket', 'daily', 'tsmom', 'rsi2h', 'made', 'aiPilot', 'volTarget'] as const) {
    assert.equal(onCex({ rule }), true, rule);
    assert.equal(tradesOn({ rule }), 'dex', `${rule} still trades on HSKSwap`);
  }
  assert.equal(tradesOn({ rule: 'spread' }), 'dex');
});
