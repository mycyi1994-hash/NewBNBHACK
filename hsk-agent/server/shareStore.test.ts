import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { openShares } from './shareStore.ts';
import { cleanAgent, createApi } from './api.ts';
import { openStore } from './autoStore.ts';
import { issue } from './session.ts';
import { tick, type Deps } from './autoRunner.ts';
import { fromTemplate } from '../src/spec.ts';
import { MAX_EVER_PER_WALLET, MAX_LIVE_PER_WALLET } from '../src/share.ts';
import { SEED_CREATOR, seedAgents } from '../src/sharedSeeds.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import type { HiredAgent } from '../src/runner.ts';

const MARKETS = ['BTCUSDT-PERPETUAL', 'ETHUSDT-PERPETUAL', 'HSKUSDT'];
const ANN = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const BOB = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const CAROL = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const spec = (id = 'm1', name = 'ETH trend') => ({ id, name, market: 'ETHUSDT-PERPETUAL', ...fromTemplate('trend200')!, createdAt: 1 });

test('publishing keeps the rule, the creator given by the caller, the fee and the time', () => {
  const s = openShares(undefined, MARKETS);
  const r = s.publish(ANN, { spec: spec(), feeBps: 50, nick: 'Calm Otter' }, 1000);
  assert.ok(r.ok);
  assert.equal(r.agent.creator, ANN);
  assert.equal(r.agent.feeBps, 50);
  assert.equal(r.agent.createdAt, 1000);
  assert.equal(r.agent.spec.id, r.agent.id);
  assert.equal(r.agent.hires, 0);
  assert.deepEqual(s.list().map((a) => a.id), [r.agent.id]);
  // the same agent again gives the same link back
  const again = s.publish(ANN, { spec: spec(), feeBps: 10 });
  assert.ok(again.ok && again.again && again.agent.id === r.agent.id && again.agent.feeBps === 50);
});

test('a bad rule or fee is refused, and one wallet can share only so many', () => {
  const s = openShares(undefined, MARKETS);
  assert.deepEqual(s.publish(ANN, { spec: { ...spec(), buy: [] }, feeBps: 0 }), { ok: false, why: 'invalid' });
  assert.deepEqual(s.publish(ANN, { spec: spec(), feeBps: 101 }), { ok: false, why: 'fee' });
  assert.deepEqual(s.publish(ANN, { spec: spec(), feeBps: '50' }), { ok: false, why: 'fee' });
  for (let i = 0; i < MAX_LIVE_PER_WALLET; i++) assert.ok(s.publish(ANN, { spec: spec(`m${i}`), feeBps: 0 }).ok);
  assert.deepEqual(s.publish(ANN, { spec: spec('one-more'), feeBps: 0 }), { ok: false, why: 'tooMany' });
  assert.ok(s.publish(BOB, { spec: spec('bob'), feeBps: 0 }).ok, 'another wallet is not held up');
  // stopping one frees a place, but not forever: there is a cap on everything ever shared
  for (let i = 0; i < MAX_EVER_PER_WALLET; i++) {
    const live = s.mine(ANN).find((a) => !a.removedAt);
    if (live) s.unpublish(ANN, live.id);
    const r = s.publish(ANN, { spec: spec(`n${i}`), feeBps: 0 });
    if (!r.ok) { assert.equal(r.why, 'tooManyEver'); return; }
  }
  assert.fail('the cap on everything shared was never reached');
});

test('hires are counted once per wallet, never the creator\'s own, and never after it is stopped', () => {
  const s = openShares(undefined, MARKETS);
  const r = s.publish(ANN, { spec: spec(), feeBps: 25 });
  assert.ok(r.ok);
  const id = r.agent.id;
  assert.equal(s.hire(id, BOB)?.hires, 1);
  assert.equal(s.hire(id, BOB.toLowerCase())?.hires, 1, 'the same wallet twice is one hire');
  assert.equal(s.hire(id, ANN)?.hires, 1, 'the creator hiring their own agent does not count');
  assert.equal(s.hire(id, CAROL)?.hires, 2);
  assert.equal(s.unpublish(BOB, id), undefined, 'only the creator can stop sharing it');
  const gone = s.unpublish(ANN, id, 5000);
  assert.equal(gone?.removedAt, 5000);
  assert.deepEqual(s.list(), []);
  assert.equal(s.get(id)?.removedAt, 5000, 'the link still opens and says it was stopped');
  assert.equal(s.hire(id, '0x90F79bf6EB2c4f870365E785982E1f101E93b906')?.hires, 2);
  assert.equal(s.hire('nope', BOB), undefined);
});

test('the file survives a restart', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'moa-share-')), 'shared.json');
  const a = openShares(file, MARKETS);
  const r = a.publish(ANN, { spec: spec(), feeBps: 100 });
  assert.ok(r.ok);
  a.hire(r.agent.id, BOB);
  const b = openShares(file, MARKETS);
  assert.equal(b.get(r.agent.id)?.hires, 1);
  assert.equal(b.get(r.agent.id)?.feeBps, 100);
});

test('an auto agent carries the creator and fee of the server\'s record, whatever the browser sent', () => {
  const s = openShares(undefined, MARKETS);
  const r = s.publish(ANN, { spec: spec(), feeBps: 50 });
  assert.ok(r.ok);
  const base = { id: 'h1', asset: 'ETH', perBuyUsd: 10, budgetUsd: 50, source: { type: 'market', agentId: `shared:${r.agent.id}`, kind: 'position', rule: 'made', base: 'ETH' }, spec: r.agent.spec };
  const forged = cleanAgent({ ...base, shared: { id: r.agent.id, creator: CAROL, feeBps: 100 } }, s);
  assert.deepEqual(forged?.shared, { id: r.agent.id, creator: ANN, feeBps: 50 });
  assert.equal(cleanAgent({ ...base, shared: { id: 'unknown', creator: CAROL, feeBps: 100 } }, s)?.shared, undefined);
});

test('the auto runner names the creator on a shared agent\'s order, and nobody on others', async () => {
  const store = openStore();
  const NOW = 1_800_000_000_000;
  const mk = (id: string, shared?: HiredAgent['shared']): HiredAgent => ({ id, createdAt: NOW - 1, asset: 'ETH', perBuyUsd: 10, budgetUsd: 100, mode: 'auto', paused: false, fired: [], fills: [], log: [], source: { type: 'market', agentId: `x-${id}`, kind: 'position', rule: 'made', base: 'ETH' }, ...(shared ? { shared } : {}) });
  store.put(ANN, mk('own'));
  store.put(ANN, mk('theirs', { id: 's1', creator: BOB, feeBps: 50 }));
  const sent: { creator?: unknown }[] = [];
  const deps: Deps = {
    status: async () => ({ configured: true, holdings: [] }),
    signal: async () => ({ kind: 'position', live: true }),
    trade: async (_o, req) => { sent.push(req); return { ok: true, txHash: '0x1', explorerUrl: '', amountIn: '10', amountOut: '0.005', tokenIn: 'USDT', tokenOut: 'WETH', block: '1' }; },
    stop: async () => ({ ok: false, reason: 'none' }),
  };
  await tick(store, deps, NOW);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((x) => x.creator).filter(Boolean), [{ address: BOB, feeBps: 50 }]);
});

/* ---------- over HTTP: the creator is the session's wallet ---------- */

async function serve() {
  const dir = mkdtempSync(join(tmpdir(), 'moa-share-api-'));
  const env = { MOA_SESSION_SECRET: 'test-secret', MOA_DATA_DIR: dir };
  const api = createApi(env, { store: openStore() });
  const server = createServer((req, res) => void api.handler(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = (who: string) => issue(env.MOA_SESSION_SECRET, who as `0x${string}`, Date.now() + 60_000);
  const call = async (path: string, who?: string, body?: unknown) => {
    const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(who ? { authorization: `Bearer ${token(who)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };
  return { call, close: () => server.close() };
}

test('over HTTP: login needed to share, creator from the session, hires counted, fees unavailable in a demo', async () => {
  const { call, close } = await serve();
  try {
    assert.equal((await call('/api/shared', undefined, { spec: spec(), feeBps: 10 })).status, 401);
    // a demo server makes no vault that could pay a creator fee, so a share that asks one is refused; a free one is taken
    const withFee = await call('/api/shared', ANN, { spec: spec(), feeBps: 10, nick: 'Ann' });
    assert.deepEqual([withFee.status, withFee.json.why], [400, 'fee']);
    const pub = await call('/api/shared', ANN, { spec: spec(), feeBps: 0, nick: 'Ann', creator: CAROL });
    assert.equal(pub.status, 200);
    const agent = pub.json.agent as { id: string; creator: string };
    assert.equal(agent.creator, ANN, 'the creator is the logged-in wallet, not what the body says');
    assert.equal((await call(`/api/shared/${agent.id}`)).json.agent && 'ok', 'ok');
    assert.equal((await call('/api/shared/hire', BOB, { id: agent.id })).json.ok, true);
    const list = await call('/api/shared');
    assert.equal((list.json.agents as { hires: number }[])[0].hires, 1);
    assert.equal((await call('/api/shared/unpublish', BOB, { id: agent.id })).status, 404);
    const mine = await call('/api/shared/mine', ANN);
    assert.deepEqual((await call('/api/shared/fees', ANN)).json.fees, { state: 'unavailable', reason: 'demo' });
    assert.equal((await call('/api/shared/fees')).status, 401);
    assert.equal((mine.json.agents as unknown[]).length, 1);
    assert.equal((await call('/api/shared/unpublish', ANN, { id: agent.id })).status, 200);
    // (changed on purpose: the list now always carries the built-in examples, so "nothing shared" is "only examples")
    assert.deepEqual(((await call('/api/shared')).json.agents as { seed?: unknown }[]).filter((a) => !a.seed), []);
    assert.equal((await call('/api/shared/nothing')).status, 404);
  } finally { close(); }
});

/* ---------- likes: one per wallet, counted by the server, never more than the wallets that liked ---------- */

const DAVE = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';

test('a like is one per wallet and toggles; the count is the number of wallets that like it, never more', () => {
  const s = openShares(undefined, MARKETS);
  const r = s.publish(ANN, { spec: spec(), feeBps: 0 });
  assert.ok(r.ok);
  const id = r.agent.id;
  assert.equal(r.agent.likes, 0, 'a new share starts at zero');
  assert.deepEqual([s.like(id, BOB)?.likes, s.like(id, BOB)?.liked], [1, false], 'the second press takes it back');
  assert.equal(s.get(id)?.likes, 0);
  // `on` sets it: pressing "like" again and again is still one like
  for (let i = 0; i < 5; i++) assert.equal(s.like(id, BOB, true)?.likes, 1);
  assert.equal(s.like(id, BOB.toLowerCase(), true)?.likes, 1, 'the same wallet in another case is the same wallet');
  assert.equal(s.like(id, CAROL, true)?.likes, 2);
  assert.equal(s.like(id, ANN, true)?.likes, 2, 'the creator liking their own agent does not count');
  assert.equal(s.like(id, DAVE, false)?.likes, 2, 'taking back a like that was never given changes nothing');
  // whatever anyone does, the count never passes the number of different wallets that asked for a like
  const liked = new Set<string>([BOB.toLowerCase(), CAROL.toLowerCase()]);
  const wallets = [BOB, CAROL, DAVE, ANN];
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 400; i++) {
    const w = wallets[Math.floor(rnd() * wallets.length)], on = rnd() < 0.5 ? undefined : rnd() < 0.6;
    const before = liked.has(w.toLowerCase()), want = on ?? !before;
    if (w !== ANN) { if (want) liked.add(w.toLowerCase()); else liked.delete(w.toLowerCase()); }
    const a = s.like(id, w, on);
    assert.equal(a?.likes, liked.size, `step ${i}`);
    assert.equal(a?.liked, w === ANN ? false : want);
    assert.ok(a!.likes <= wallets.length - 1);
  }
  // the list says who likes it only to that wallet
  s.like(id, BOB, true);
  assert.equal(s.list()[0].liked, undefined, 'no login, no "liked"');
  assert.equal(s.list(BOB)[0].liked, true);
  assert.equal(s.list(DAVE)[0].liked, liked.has(DAVE.toLowerCase()));
  assert.equal(s.like('nope', BOB), undefined);
  // once stopped: no new like, but a like can still be taken back
  s.like(id, CAROL, false); s.like(id, DAVE, false);
  s.unpublish(ANN, id);
  assert.equal(s.like(id, CAROL, true)?.likes, 1);
  assert.equal(s.like(id, BOB, false)?.likes, 0);
});

test('likes survive a restart, and a count in the file that is not a list of wallets counts for nothing', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'moa-like-')), 'shared.json');
  const a = openShares(file, MARKETS, seedAgents());
  const r = a.publish(ANN, { spec: spec(), feeBps: 0 });
  assert.ok(r.ok);
  a.like(r.agent.id, BOB); a.like('moaex01', BOB); a.like('moaex01', CAROL); a.hire('moaex02', BOB);
  const b = openShares(file, MARKETS, seedAgents());
  assert.equal(b.get(r.agent.id)?.likes, 1);
  assert.deepEqual([b.get('moaex01')?.likes, b.get('moaex02')?.hires, b.get('moaex03')?.likes], [2, 1, 0]);
  // someone edits the file by hand: numbers, repeats and junk do not become likes or hires
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  raw.agents[0].likers = [BOB.toLowerCase(), BOB.toLowerCase(), BOB, 12, null];
  raw.seeds = { moaex01: { likers: 9999, hirers: [CAROL, CAROL.toLowerCase(), {}] }, moaex02: { likes: 500, hires: 500 }, moaex03: 77 };
  writeFileSync(file, JSON.stringify(raw));
  const c = openShares(file, MARKETS, seedAgents());
  assert.equal(c.get(r.agent.id)?.likes, 1, 'one wallet, one like');
  assert.deepEqual([c.get('moaex01')?.likes, c.get('moaex01')?.hires], [0, 1]);
  assert.deepEqual([c.get('moaex02')?.likes, c.get('moaex02')?.hires, c.get('moaex03')?.likes, c.get('moaex03')?.hires], [0, 0, 0, 0]);
});

/* ---------- the built-in examples: served beside what people shared, with real counts from zero ---------- */

test('the examples are listed after what people shared, start at zero, and nobody can stop sharing them', () => {
  const seeds = seedAgents();
  const s = openShares(undefined, MARKETS, seeds);
  assert.deepEqual(s.list().map((a) => a.id), seeds.map((a) => a.id));
  for (const a of s.list()) assert.deepEqual([a.hires, a.likes, a.feeBps, a.creator, a.nick, !!a.seed], [0, 0, 0, SEED_CREATOR, undefined, true]);
  const r = s.publish(ANN, { spec: spec(), feeBps: 0 });
  assert.ok(r.ok);
  assert.deepEqual(s.list().map((a) => a.id), [r.agent.id, ...seeds.map((a) => a.id)], 'a person\'s share comes first, the examples stay');
  assert.equal(s.mine(ANN).length, 1, 'an example is nobody\'s own');
  assert.equal(s.mine(SEED_CREATOR).length, 0);
  for (const who of [ANN, BOB, SEED_CREATOR]) assert.equal(s.unpublish(who, 'moaex01'), undefined);
  assert.equal(s.get('moaex01')?.removedAt, undefined);
  assert.equal(s.list().length, seeds.length + 1);
  // hired and liked like any shared agent: one per wallet
  assert.equal(s.hire('moaex01', BOB)?.hires, 1);
  assert.equal(s.hire('moaex01', BOB)?.hires, 1);
  assert.equal(s.hire('moaex01', CAROL)?.hires, 2);
  assert.deepEqual([s.like('moaex01', BOB)?.likes, s.like('moaex01', CAROL)?.likes, s.like('moaex01', BOB)?.likes], [1, 2, 1]);
  assert.deepEqual([s.get('moaex01', CAROL)?.liked, s.get('moaex01', BOB)?.liked, s.get('moaex02')?.likes], [true, false, 0]);
  // an auto agent hired from an example carries no creator to pay
  const hired = cleanAgent({ id: 'h1', asset: 'BTC', perBuyUsd: 10, budgetUsd: 50, source: { type: 'market', agentId: 'shared:moaex01', kind: 'position', rule: 'made', base: 'BTC' }, spec: seeds[0].spec, shared: { id: 'moaex01', creator: BOB, feeBps: 100 } }, s);
  assert.deepEqual(hired?.shared, { id: 'moaex01', creator: SEED_CREATOR, feeBps: 0 });
});

test('over HTTP: the examples are on every server, a like needs a login, and the list tells a wallet its own likes', async () => {
  const { call, close } = await serve();
  try {
    const list = (await call('/api/shared')).json.agents as { id: string; likes: number; hires: number; liked?: boolean; seed?: unknown }[];
    assert.equal(list.length, 10);
    assert.ok(list.every((a) => a.seed && a.likes === 0 && a.hires === 0 && a.liked === undefined));
    assert.equal((await call('/api/shared/like', undefined, { id: 'moaex01' })).status, 401);
    const liked = await call('/api/shared/like', BOB, { id: 'moaex01', on: true });
    assert.deepEqual([liked.status, (liked.json.agent as { likes: number }).likes, (liked.json.agent as { liked: boolean }).liked], [200, 1, true]);
    await call('/api/shared/like', BOB, { id: 'moaex01', on: true });
    const after = (await call('/api/shared', BOB)).json.agents as typeof list;
    assert.deepEqual(after.filter((a) => a.liked).map((a) => [a.id, a.likes]), [['moaex01', 1]]);
    assert.equal(((await call('/api/shared', CAROL)).json.agents as typeof list).find((a) => a.id === 'moaex01')?.liked, false);
    assert.equal((await call('/api/shared/like', BOB, { id: 'nope' })).status, 404);
    assert.equal((await call('/api/shared/unpublish', BOB, { id: 'moaex01' })).status, 404);
    const toggled = await call('/api/shared/like', BOB, { id: 'moaex01' });
    assert.equal((toggled.json.agent as { likes: number }).likes, 0, 'without "on" the like is toggled');
  } finally { close(); }
});

test('round 10: a demo’s "모의" fills never reach the server’s books', () => {
  const a = cleanAgent({ id: 'p1', createdAt: 1, asset: 'BTC', perBuyUsd: 10, budgetUsd: 100, mode: 'auto', paused: false, fired: [], log: [],
    source: { type: 'market', agentId: 'ema-BTCUSDT-PERPETUAL', kind: 'position', rule: 'ema', base: 'BTC' },
    fills: [{ at: 1, side: 'buy', usd: 10, qty: 0.1, paper: true }, { at: 2, side: 'buy', usd: 5, qty: 0.05, txHash: '0x' + '1'.repeat(64) }] });
  assert.deepEqual(a?.fills.map((f) => f.usd), [5]);
});
