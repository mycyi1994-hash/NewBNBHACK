import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { parseEther, type Hex } from 'viem';
import { ANCHOR_PER_DAY, SENDING_STALE_MS, SENT_LATE_MS, anchorConfig, anchorOnce, anchorRefs, anchorStatus, sentOn, type AnchorConfig, type AnchorDeps } from './aiAnchor.ts';
import { aiFile, openAiStore, type AiStore } from './aiStore.ts';
import { createApi } from './api.ts';
import { ANCHOR_COINS, anchorHolds, decodeAnchor } from '../src/aiAnchor.ts';
import { AI_EVERY_MS, heldDecision, madeDecision, verifyDecision } from '../src/aiPilot.ts';
import type { Asset } from '../src/intent.ts';

const H4 = AI_EVERY_MS / 1000;
const C = 1_799_956_800;                         // a 4-hour boundary; closes at C + H4
const after = (candle: number, min = 6) => (candle + H4) * 1000 + min * 60_000;
const ON: AnchorConfig = { on: true, perDay: ANCHOR_PER_DAY, floorWei: parseEther('2'), maxFeeWei: parseEther('0.05') };
const TX = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;

/** Every coin decides for `candle` (a call was made), a few minutes after it closed. */
function decideAll(store: AiStore, candle: number, coins: readonly Asset[] = ANCHOR_COINS) {
  for (const asset of coins) store.add(madeDecision({ at: after(candle, 5), asset, prev: null, model: 'test-model', snapshot: { asset, candle, price: 100 } }, { target: 0.25, reason: 'r', reasonKo: 'r', signals: [] }));
}
/** A stand-in for the executor's send: counts, remembers the data, lands in a block. */
function chain(over: Partial<AnchorDeps> = {}) {
  const sent: Hex[] = [];
  const deps: AnchorDeps = {
    send: async (data) => { sent.push(data); return { ok: true, tx: TX(sent.length), block: 1000 + sent.length, gasUsed: '25160', feeWei: '12580000000000000' }; },
    receipt: async () => null,
    ...over,
  };
  return { deps, sent };
}

test('off by default: MOA_AI_ANCHOR must be exactly "on"; limits fall back to the safe defaults', () => {
  for (const v of [undefined, '', '1', 'true', 'yes', 'off', 'onn']) assert.equal(anchorConfig({ MOA_AI_ANCHOR: v }).on, false, String(v));
  assert.equal(anchorConfig({ MOA_AI_ANCHOR: 'on' }).on, true);
  assert.equal(anchorConfig({ MOA_AI_ANCHOR: ' ON ' }).on, true);
  const d = anchorConfig({});
  assert.deepEqual([d.perDay, d.floorWei, d.maxFeeWei], [8, parseEther('2'), parseEther('0.05')]);
  const set = anchorConfig({ MOA_AI_ANCHOR_PER_DAY: '6', MOA_AI_ANCHOR_FLOOR_HSK: '3.5', MOA_AI_ANCHOR_MAX_FEE_HSK: '0.02' });
  assert.deepEqual([set.perDay, set.floorWei, set.maxFeeWei], [6, parseEther('3.5'), parseEther('0.02')]);
  const junk = anchorConfig({ MOA_AI_ANCHOR_PER_DAY: '0', MOA_AI_ANCHOR_FLOOR_HSK: '-1', MOA_AI_ANCHOR_MAX_FEE_HSK: 'lots' });
  assert.deepEqual([junk.perDay, junk.floorWei, junk.maxFeeWei], [8, parseEther('2'), parseEther('0.05')], 'a limit that cannot be read is never "no limit"');
  assert.equal(anchorConfig({ MOA_AI_ANCHOR_PER_DAY: '1000' }).perDay, 8);
});

test('switched off, nothing is sent and nothing is written', async () => {
  const store = openAiStore();
  decideAll(store, C);
  const { deps, sent } = chain();
  assert.deepEqual(await anchorOnce(store, { ...ON, on: false }, deps, after(C)), []);
  assert.equal(sent.length, 0);
  assert.deepEqual(store.anchors(), []);
});

test('one transaction per round, holding the three hashes; a second look sends nothing', async () => {
  const store = openAiStore();
  decideAll(store, C);
  const { deps, sent } = chain();
  const [a] = await anchorOnce(store, ON, deps, after(C));
  assert.equal(a.status, 'ok');
  assert.equal(sent.length, 1);
  const p = decodeAnchor(sent[0])!;
  assert.equal(p.candle, C);
  for (const c of ANCHOR_COINS) { const d = store.list(c)[0]; assert.equal(p.hashes[c], d.hash); assert.equal(anchorHolds(sent[0], d), true); assert.equal(verifyDecision(d), true, 'the decision itself is untouched'); }
  for (let i = 1; i < 6; i++) assert.deepEqual(await anchorOnce(store, ON, deps, after(C, 6 + 5 * i)), []);
  assert.equal(sent.length, 1, 'the hard cap: one per candle');
  // the feed names the transaction for each decision of the round
  const f = store.feed('ETH', 'on', 'm');
  assert.deepEqual(f.anchors, { [store.list('ETH')[0].hash]: { tx: TX(1), block: 1001, at: after(C) } });
});

test('a round is not anchored until every coin has decided and it can no longer change', async () => {
  const store = openAiStore();
  const { deps, sent } = chain();
  decideAll(store, C, ['BTC', 'ETH']);
  assert.deepEqual(await anchorOnce(store, ON, deps, after(C)), [], 'HSK has no decision yet');
  // HSK holds without a call (old data): it may still decide for this candle, so the round waits
  store.add(heldDecision({ at: after(C, 7), candle: C, asset: 'HSK', prev: null, model: null }, 'stale'));
  assert.deepEqual(await anchorOnce(store, ON, deps, after(C, 8)), []);
  assert.equal(sent.length, 0);
  // the data came back and HSK decided in the same candle: the round carries that decision, not the hold
  store.add(madeDecision({ at: after(C, 20), asset: 'HSK', prev: null, model: 'test-model', snapshot: { asset: 'HSK', candle: C, price: 1 } }, { target: 0.5, reason: 'r', reasonKo: 'r', signals: [] }));
  const [a] = await anchorOnce(store, ON, deps, after(C, 21));
  assert.equal(a.status, 'ok');
  assert.equal(decodeAnchor(sent[0])!.hashes.HSK, store.list('HSK')[1].hash);
  assert.equal(store.feed('HSK', 'on', 'm').anchors?.[store.list('HSK')[0].hash], undefined, 'the earlier hold is not on chain and is not said to be');
});

test('a hold that never got its call is anchored once its candle is over (a kept share is a decision too)', async () => {
  const store = openAiStore();
  const { deps, sent } = chain();
  decideAll(store, C, ['BTC', 'ETH']);
  store.add(heldDecision({ at: after(C, 7), candle: C, asset: 'HSK', prev: null, model: null }, 'noData'));
  assert.deepEqual(await anchorOnce(store, ON, deps, after(C, 30)), []);
  const out = await anchorOnce(store, ON, deps, after(C + H4, 1));
  assert.deepEqual(out.map((a) => [a.candle, a.status]), [[C, 'ok']]);
  assert.equal(decodeAnchor(sent[0])!.hashes.HSK, store.list('HSK')[0].hash);
});

test('old rounds are left alone: only the last closed candle and the one before it', async () => {
  const store = openAiStore();
  const { deps, sent } = chain();
  for (const c of [C - 3 * H4, C - 2 * H4, C - H4, C]) decideAll(store, c);
  const out = await anchorOnce(store, ON, deps, after(C));
  assert.deepEqual(out.map((a) => a.candle), [C - H4, C], 'switched on late: two rounds, never the whole history');
  assert.equal(sent.length, 2);
  assert.equal(store.feed('BTC', 'on', 'm').anchors?.[store.list('BTC')[0].hash], undefined);
});

test('a failed send is recorded with its reason and never retried; the next round gets its own one attempt', async () => {
  const store = openAiStore();
  decideAll(store, C);
  const broken = chain({ send: async () => ({ ok: false, reason: 'the transaction was not accepted: nonce too low' }) });
  const [a] = await anchorOnce(store, ON, broken.deps, after(C));
  assert.deepEqual([a.status, a.reason], ['failed', 'the transaction was not accepted: nonce too low']);
  const ok = chain();
  for (let i = 1; i < 10; i++) assert.deepEqual(await anchorOnce(store, ON, ok.deps, after(C, 6 + 5 * i)), []);
  assert.equal(ok.sent.length, 0, 'no retry, however many looks follow');
  assert.deepEqual(anchorStatus(ON, store.anchors(), { hasKey: true }, after(C, 60)), { state: 'failing', reason: 'the transaction was not accepted: nonce too low' });
  assert.equal(store.feed('BTC', 'on', 'm').anchors, undefined, 'a round that did not land is not said to be on chain');
  // the next candle: one new attempt, and the state is on again
  decideAll(store, C + H4);
  const [b] = await anchorOnce(store, ON, ok.deps, after(C + H4));
  assert.deepEqual([b.candle, b.status], [C + H4, 'ok']);
  assert.equal(ok.sent.length, 1);
  assert.deepEqual(anchorStatus(ON, store.anchors(), { hasKey: true }, after(C + H4, 1)), { state: 'on' });
});

test('a send that throws is a failure like any other, and the attempt was written down before sending', async () => {
  const store = openAiStore();
  decideAll(store, C);
  let seen: string | undefined;
  const { deps } = chain({ send: async () => { seen = store.anchors()[0]?.status; throw new Error('socket hang up'); } });
  const [a] = await anchorOnce(store, ON, deps, after(C));
  assert.equal(seen, 'sending', 'written first, so a crash here cannot send this candle twice');
  assert.deepEqual([a.status, a.reason], ['failed', 'socket hang up']);
});

test('a refusal (the wallet under its floor, a fee too high) sends nothing, is recorded, and does not count as a send', async () => {
  const store = openAiStore();
  decideAll(store, C);
  const low = chain({ send: async () => ({ ok: false, refused: true, reason: 'the agent wallet holds 1.9000 HSK; records stop under 2.0000 HSK so trades keep their gas' }) });
  const [a] = await anchorOnce(store, ON, low.deps, after(C));
  assert.equal(a.status, 'refused');
  assert.equal(sentOn(store.anchors(), after(C)), 0);
  assert.equal(anchorStatus(ON, store.anchors(), { hasKey: true }, after(C)).state, 'failing');
  assert.match(anchorStatus(ON, store.anchors(), { hasKey: true }, after(C)).reason!, /under 2\.0000 HSK/);
  assert.deepEqual(await anchorOnce(store, ON, chain().deps, after(C, 30)), [], 'not asked again for this candle');
});

test('the daily cap counts sends and stops at the limit', async () => {
  const store = openAiStore();
  const { deps, sent } = chain();
  const day0 = Math.floor(C / 86_400) * 86_400;         // 00:00 UTC; candles open at 00, 04, … 20
  const cfg = { ...ON, perDay: 3 };
  const got: string[] = [];
  // each round is looked at an hour after its candle closed: the looks fall at 01, 05, 09, 13, 17, 21 UTC of one day
  for (let i = 0; i < 6; i++) {
    const candle = day0 - H4 + i * H4;
    decideAll(store, candle);
    got.push(...(await anchorOnce(store, cfg, deps, after(candle, 60))).map((a) => a.status));
  }
  assert.deepEqual(got, ['ok', 'ok', 'ok', 'refused', 'refused', 'refused']);
  assert.equal(sent.length, 3);
  assert.match(store.anchors()[3].reason!, /daily limit \(3\)/);
  // the next UTC day starts a new count
  const next = day0 + 5 * H4;                             // 20:00–24:00, looked at 01:00 the next day
  decideAll(store, next);
  assert.deepEqual((await anchorOnce(store, cfg, deps, after(next, 60))).map((a) => a.status), ['ok']);
});

test('sent with no receipt in time: looked up on later looks, never sent again', async () => {
  const store = openAiStore();
  decideAll(store, C);
  const slow = chain({ send: async () => ({ ok: false, tx: TX(7), reason: 'sent, but its receipt did not come in time' }) });
  const [a] = await anchorOnce(store, ON, slow.deps, after(C));
  assert.deepEqual([a.status, a.tx], ['sent', TX(7)]);
  assert.equal(anchorStatus(ON, store.anchors(), { hasKey: true }, after(C, 7)).state, 'on', 'a moment without a receipt is not a failure yet');
  assert.equal(anchorStatus(ON, store.anchors(), { hasKey: true }, after(C) + SENT_LATE_MS + 1).state, 'failing');
  const asked: Hex[] = [];
  const later = chain({ receipt: async (tx) => { asked.push(tx); return { ok: true, block: 4242, gasUsed: '25160', feeWei: '1' }; } });
  const [b] = await anchorOnce(store, ON, later.deps, after(C, 11));
  assert.deepEqual([b.status, b.block, asked], ['ok', 4242, [TX(7)]]);
  assert.equal(later.sent.length, 0);
  assert.equal(anchorRefs(store.anchors()).get(store.list('BTC')[0].hash)?.block, 4242);
});

test('an attempt cut off while sending (the server stopped) is closed after a while and not sent again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moa-anchor-'));
  const file = aiFile({ MOA_DATA_DIR: dir });
  const store = openAiStore(file);
  decideAll(store, C);
  store.putAnchor({ candle: C, at: after(C), status: 'sending', hashes: ANCHOR_COINS.map((c) => store.list(c)[0].hash) });
  // a new process reads the same file
  const again = openAiStore(file);
  const { deps, sent } = chain();
  assert.deepEqual(await anchorOnce(again, ON, deps, after(C, 8)), [], 'too soon to call it cut off');
  const [a] = await anchorOnce(again, ON, deps, after(C) + SENDING_STALE_MS + 1);
  assert.equal(a.status, 'failed');
  assert.match(a.reason!, /stopped while sending/);
  assert.equal(sent.length, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).anchors.length, 1, 'attempts are kept in the same file, beside the decisions');
  assert.equal(openAiStore(file).list('BTC').length, 1);
});

test('the state: off, on, failing with the reason; no key is failing, not on', () => {
  assert.deepEqual(anchorStatus({ on: false }, [], { hasKey: true, explorer: 'https://x' }), { state: 'off' });
  assert.deepEqual(anchorStatus(ON, [], { hasKey: true, explorer: 'https://x' }), { state: 'on', explorer: 'https://x' }, 'on before the first round');
  assert.deepEqual(anchorStatus(ON, [], { hasKey: false }), { state: 'failing', reason: 'no agent key on this server' });
  assert.deepEqual(anchorStatus(ON, [], { hasKey: true, local: true }), { state: 'on', local: true });
});

test('the API: the feed carries the anchors and the state; /api/health says off, on or failing with why', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moa-anchor-api-'));
  const ai = openAiStore(aiFile({ MOA_DATA_DIR: dir }));
  // "now" for the server under test: the candle that closed last by the real clock
  const candle = Math.floor(Date.now() / AI_EVERY_MS) * H4 - H4;
  decideAll(ai, candle);
  await anchorOnce(ai, ON, chain().deps, Date.now());
  const serve = async (env: Record<string, string>, store = ai) => {
    const api = createApi({ MOA_SESSION_SECRET: 'secret', MOA_DATA_DIR: dir, ...env }, { ai: store });
    const server = createServer((req, res) => void api.handler(req, res, () => { res.statusCode = 404; res.end(); }));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const get = async (path: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`)).json() as Promise<Record<string, unknown>>;
    return { get, close: () => server.close() };
  };
  const KEY = `0x${'1'.repeat(64)}`;   // a made-up test key; nothing is sent in this test
  const off = await serve({});
  const on = await serve({ MOA_AI_ANCHOR: 'on', MOA_AGENT_PRIVATE_KEY: KEY });
  const noKey = await serve({ MOA_AI_ANCHOR: 'on' });
  const failed = openAiStore();
  decideAll(failed, candle);
  await anchorOnce(failed, ON, chain({ send: async () => ({ ok: false, refused: true, reason: 'the agent wallet holds 1.2000 HSK; records stop under 2.0000 HSK so trades keep their gas' }) }).deps, Date.now());
  const failing = await serve({ MOA_AI_ANCHOR: 'on', MOA_AGENT_PRIVATE_KEY: KEY }, failed);
  try {
    const hash = ai.list('BTC')[0].hash;
    const feed = await on.get('/api/ai/decisions?asset=BTC') as { anchors?: Record<string, { tx: string; block: number }>; anchor?: { state: string; explorer?: string } };
    assert.deepEqual([feed.anchors?.[hash]?.tx, feed.anchors?.[hash]?.block], [TX(1), 1001]);
    assert.deepEqual(feed.anchor, { state: 'on', explorer: 'https://hsk.blockscout.com' });
    assert.deepEqual((await off.get('/api/ai/decisions?asset=BTC')).anchor, { state: 'off' }, 'off unless MOA_AI_ANCHOR=on');
    assert.equal((await off.get('/api/health')).anchor, 'off');
    assert.equal((await off.get('/api/health')).anchorWhy, undefined);
    assert.equal((await on.get('/api/health')).anchor, 'on');
    assert.deepEqual([(await noKey.get('/api/health')).anchor, (await noKey.get('/api/health')).anchorWhy], ['failing', 'no agent key on this server']);
    const h = await failing.get('/api/health');
    assert.equal(h.anchor, 'failing');
    assert.match(String(h.anchorWhy), /under 2\.0000 HSK/);
    assert.ok(!JSON.stringify(h).includes(KEY.slice(2, 12)), 'nothing of the key in the public health');
    assert.equal(((await failing.get('/api/ai/decisions?asset=BTC')) as { anchors?: unknown }).anchors, undefined);
  } finally { off.close(); on.close(); noKey.close(); failing.close(); }
});
