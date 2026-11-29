import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, stringToHex, type Hex } from 'viem';
import { ANCHOR_BYTES, ANCHOR_COINS, ANCHOR_TAG, anchorCandles, anchorHolds, checkOnChain, decodeAnchor, encodeAnchor, roundFinal, roundOf } from './aiAnchor.ts';
import { AI_EVERY_MS, heldDecision, lastClosedCandle, madeDecision, type AiDecision } from './aiPilot.ts';
import type { Asset } from './intent.ts';

const H4 = AI_EVERY_MS / 1000;
const C = 1_799_956_800;                       // a 4-hour boundary
const h = (x: string): Hex => keccak256(stringToHex(x));
const made = (asset: Asset, candle = C, at = (candle + H4) * 1000 + 60_000) =>
  madeDecision({ at, asset, prev: null, model: 'test-model', snapshot: { asset, candle, price: 100 } }, { target: 0.25, reason: 'r', reasonKo: 'r', signals: [] });
const noCall = (asset: Asset, candle = C, at = (candle + H4) * 1000 + 60_000) => heldDecision({ at, candle, asset, prev: null, model: null }, 'stale');

test('the payload is the tag, the candle time and the three hashes in BTC, ETH, HSK order: 104 bytes', () => {
  const data = encodeAnchor(C, [h('btc'), h('eth'), h('hsk')]);
  assert.equal((data.length - 2) / 2, ANCHOR_BYTES);
  assert.equal(ANCHOR_BYTES, 104);
  // written out by hand, so the format in the comment and the code cannot drift apart unnoticed
  assert.equal(data, `0x4d4f4101${C.toString(16).padStart(8, '0')}${h('btc').slice(2)}${h('eth').slice(2)}${h('hsk').slice(2)}`);
  assert.equal(ANCHOR_TAG, '0x4d4f4101', '"MOA" and version 1');
  assert.deepEqual([...ANCHOR_COINS], ['BTC', 'ETH', 'HSK']);
  assert.deepEqual(decodeAnchor(data), { version: 1, candle: C, hashes: { BTC: h('btc'), ETH: h('eth'), HSK: h('hsk') } });
  assert.deepEqual(decodeAnchor(data.toUpperCase().replace('0X', '0x')), decodeAnchor(data), 'letter case does not matter');
});

test('anything that is not a version-1 payload decodes to nothing', () => {
  const data = encodeAnchor(C, [h('a'), h('b'), h('c')]);
  for (const bad of [undefined, null, 42, '', '0x', 'hello', data.slice(0, -2), `${data}00`, data.replace('0x4d4f4101', '0x4d4f4102'), data.replace('0x4d4f41', '0x4d4f42'), '0xzz']) assert.equal(decodeAnchor(bad), null, String(bad).slice(0, 20));
});

test('the encoder refuses what it cannot state exactly', () => {
  assert.throws(() => encodeAnchor(C, [h('a'), h('b')]), /3 hashes/);
  assert.throws(() => encodeAnchor(C, [h('a'), h('b'), '0x1234']), /32 bytes/);
  assert.throws(() => encodeAnchor(0, [h('a'), h('b'), h('c')]), /candle/);
  assert.throws(() => encodeAnchor(2 ** 32, [h('a'), h('b'), h('c')]), /candle/);
  assert.throws(() => encodeAnchor(C + 0.5, [h('a'), h('b'), h('c')]), /candle/);
});

test('a decision is on chain only when its own hash sits in its own coin’s place under its own candle', () => {
  const ds = { BTC: made('BTC'), ETH: made('ETH'), HSK: noCall('HSK') };
  const data = encodeAnchor(C, ANCHOR_COINS.map((c) => ds[c].hash));
  for (const c of ANCHOR_COINS) assert.equal(anchorHolds(data, ds[c]), true, c);
  assert.equal(anchorHolds(data, { ...ds.BTC, asset: 'ETH' }), false, 'the right hash in the wrong place');
  assert.equal(anchorHolds(data, { ...ds.BTC, candle: C + H4 }), false, 'another candle');
  assert.equal(anchorHolds(data, made('BTC', C, (C + H4) * 1000 + 61_000)), false, 'a rewritten decision has another hash');
  assert.equal(anchorHolds('0x', ds.BTC), false);
});

test('a round is the last decision each coin recorded for the candle; none while a coin has none', () => {
  const lists: Record<Asset, AiDecision[]> = { BTC: [made('BTC', C - H4), made('BTC')], ETH: [made('ETH')], HSK: [] };
  const list = (a: Asset) => lists[a];
  assert.equal(roundOf(list, C), null, 'HSK has not decided: no round yet');
  const first = noCall('HSK'), second = made('HSK', C, (C + H4) * 1000 + 20 * 60_000);
  lists.HSK = [first, second];
  assert.deepEqual(roundOf(list, C)?.map((d) => d.hash), [lists.BTC[1].hash, lists.ETH[0].hash, second.hash], 'the later decision of the same candle is the one that stands');
  assert.equal(roundOf(list, C - H4), null);
});

test('a round can still change while a coin holds without a call and its candle is the latest', () => {
  const now = (C + H4) * 1000 + 10 * 60_000;
  assert.equal(lastClosedCandle(now), C);
  assert.equal(roundFinal([made('BTC'), made('ETH'), made('HSK')], C, now), true, 'every model was called: done');
  assert.equal(roundFinal([made('BTC'), made('ETH'), noCall('HSK')], C, now), false, 'HSK may still decide for this candle');
  assert.equal(roundFinal([made('BTC'), made('ETH'), noCall('HSK')], C, now + AI_EVERY_MS), true, 'the next candle closed: nothing more comes');
  assert.deepEqual(anchorCandles(now), [C - H4, C]);
});

test('checking against the chain: same, differs, none, and not read is never "differs"', async () => {
  const ds = [made('BTC'), made('ETH'), made('HSK')];
  const data = encodeAnchor(C, ds.map((d) => d.hash));
  const ref = { tx: h('tx') };
  assert.equal(await checkOnChain(ds[0], ref, async () => data), 'same');
  assert.equal(await checkOnChain(ds[0], ref, async () => encodeAnchor(C, [h('x'), ds[1].hash, ds[2].hash])), 'differs');
  assert.equal(await checkOnChain(ds[0], ref, async () => '0x'), 'differs', 'a transaction with other data does not hold it');
  assert.equal(await checkOnChain(ds[0], ref, async () => null), 'none');
  assert.equal(await checkOnChain(ds[0], ref, async () => { throw new Error('RPC down'); }), 'unread');
});
