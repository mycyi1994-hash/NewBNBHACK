// A user's exchange API key on the server (server/cexKeys.ts), with the exchange stubbed: what is on disk, who can
// read or delete a record, what the browser is told, what is refused, and that the key and the secret show up
// nowhere they should not (the file, an answer, a log line).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { cexFile, maskKey, openCex, openCexStore, stableSecret, type KeyRecord } from './cexKeys.ts';
import { EXCHANGE_HOST, READ_PATHS } from './cexExchange.ts';
import { createApi } from './api.ts';
import { openStore } from './autoStore.ts';
import { issue } from './session.ts';

const ANN = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const BOB = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
// Made up for this test: not keys of any account.
const KEY = 'MoaTestKeyAAAA1111bbbb2222CCCC3333dddd4444EEEE5555ffff6666GGGG7777';
const SECRET = 'MoaTestSecretZZZZ9999yyyy8888XXXX7777wwww6666VVVV5555uuuu4444TTTT';
const record = (over: Partial<KeyRecord> = {}): KeyRecord => ({ key: KEY, secret: SECRET, connectedAt: 1000, checkedAt: 2000, balances: [{ asset: 'USDT', total: '1250.75' }], ...over });
const tmp = () => mkdtempSync(join(tmpdir(), 'moa-cex-'));
/** Every way the text could sit in a file in the clear: as it is, and in the encodings the store uses. */
// What the status adds since exchange trading exists (server/cexTrade.ts): on this server it is off, and it has never
// been run against the real exchange. Trading itself has its own tests (server/cexTrade.test.ts).
const TRADING = { trading: 'off', tradingVerified: false, tradingVerifiedWhy: 'never run against the real exchange', futures: 'off', mine: { on: false, maxOrderUsd: 50, maxDayUsd: 100, usedTodayUsd: 0 }, hardMax: { orderUsd: 200, dayUsd: 500 }, bound: 0.005 };
const forms = (s: string) => [s, Buffer.from(s).toString('base64'), Buffer.from(s).toString('base64url'), Buffer.from(s).toString('hex')];

/* ---------- the sealed store ---------- */

test('the file on disk holds neither the key nor the secret in clear text, nor anything else readable', () => {
  const file = join(tmp(), 'cex-keys.json');
  const s = openCexStore(file, 'server-secret-one');
  s.put(ANN, record());
  const raw = readFileSync(file, 'utf8');
  for (const text of [...forms(KEY), ...forms(SECRET), ...forms(maskKey(KEY)), KEY.slice(0, 12), SECRET.slice(-12), '1250.75', 'USDT', 'balances', 'secret']) assert.ok(!raw.includes(text), `the file contains ${text}`);
  // what is there: the wallet (lower case) and three sealed fields
  const onDisk = JSON.parse(raw) as { v: number; keys: Record<string, Record<string, string>> };
  assert.deepEqual(Object.keys(onDisk.keys), [ANN.toLowerCase()]);
  assert.deepEqual(Object.keys(onDisk.keys[ANN.toLowerCase()]).sort(), ['data', 'iv', 'tag']);
  assert.equal(Buffer.from(onDisk.keys[ANN.toLowerCase()].iv, 'base64').length, 12);
  // written through a temporary file that is gone, readable by the server's user only
  assert.deepEqual(readdirSync(join(file, '..')), ['cex-keys.json']);
  assert.equal(statSync(file).mode & 0o077, 0);
  // and it opens again after a restart with the same secret
  assert.deepEqual(openCexStore(file, 'server-secret-one').get(ANN), { state: 'ok', record: record() });
});

test('every record has its own random IV: the same key saved twice is sealed differently', () => {
  const file = join(tmp(), 'cex-keys.json');
  const s = openCexStore(file, 'server-secret-one');
  const sealed = () => (JSON.parse(readFileSync(file, 'utf8')) as { keys: Record<string, { iv: string; data: string }> }).keys;
  s.put(ANN, record()); s.put(BOB, record());
  const a = sealed();
  assert.notEqual(a[ANN.toLowerCase()].iv, a[BOB.toLowerCase()].iv);
  assert.notEqual(a[ANN.toLowerCase()].data, a[BOB.toLowerCase()].data);
  s.put(ANN, record());
  assert.notEqual(sealed()[ANN.toLowerCase()].iv, a[ANN.toLowerCase()].iv);
});

test('a record cannot be read with another server secret', () => {
  const file = join(tmp(), 'cex-keys.json');
  openCexStore(file, 'server-secret-one').put(ANN, record());
  assert.deepEqual(openCexStore(file, 'server-secret-two').get(ANN), { state: 'unreadable' });
  assert.equal(openCexStore(file, 'server-secret-one').get(ANN).state, 'ok');
});

test('a record is tied to its wallet: moved under another wallet in the file, or altered, it stays closed', () => {
  const file = join(tmp(), 'cex-keys.json');
  openCexStore(file, 's').put(ANN, record());
  const disk = JSON.parse(readFileSync(file, 'utf8')) as { v: number; keys: Record<string, { iv: string; tag: string; data: string }> };
  const hers = disk.keys[ANN.toLowerCase()];
  writeFileSync(file, JSON.stringify({ v: 1, keys: { [BOB.toLowerCase()]: hers } }));
  const moved = openCexStore(file, 's');
  assert.deepEqual(moved.get(BOB), { state: 'unreadable' });
  assert.deepEqual(moved.get(ANN), { state: 'none' });
  const bent = Buffer.from(hers.data, 'base64'); bent[0] ^= 1;
  writeFileSync(file, JSON.stringify({ v: 1, keys: { [ANN.toLowerCase()]: { ...hers, data: bent.toString('base64') } } }));
  assert.deepEqual(openCexStore(file, 's').get(ANN), { state: 'unreadable' });
});

test('one wallet’s store calls never touch another’s record', () => {
  const s = openCexStore(join(tmp(), 'cex-keys.json'), 's');
  s.put(ANN, record());
  assert.deepEqual(s.get(BOB), { state: 'none' });
  assert.equal(s.remove(BOB), false);
  assert.equal(s.get(ANN).state, 'ok');
  assert.equal(s.remove(ANN.toLowerCase()), true, 'the same wallet, however its address is written');
  assert.deepEqual(s.get(ANN), { state: 'none' });
});

test('only a secret that survives a restart counts as one to seal with', () => {
  assert.equal(stableSecret({}), null);
  assert.equal(stableSecret({ MOA_SESSION_SECRET: '', MOA_AGENT_PRIVATE_KEY: '' }), null);
  assert.equal(stableSecret({ MOA_SESSION_SECRET: 'x' }), 'x');
  assert.match(stableSecret({ MOA_AGENT_PRIVATE_KEY: '0xabc' }) ?? '', /^[0-9a-f]{64}$/);
});

/* ---------- over HTTP, through server/api.ts ---------- */

interface Sent { url: string; init: RequestInit | undefined }
const ACCOUNT = { balances: [{ asset: 'USDT', total: '1250.75', free: '1250.75', locked: '0' }, { asset: 'HSK', total: '300', free: '300', locked: '0' }, { asset: 'DOGE', total: '5', free: '5', locked: '0' }] };

/** The API on a free port, its exchange answered by `answer` (which may change between calls). */
async function serve(env: Record<string, string> = { MOA_SESSION_SECRET: 'test-secret' }, limits: { connectsPerMinute?: number } = {}) {
  const dir = tmp();
  const full = { ...env, MOA_DATA_DIR: dir };
  const sent: Sent[] = [];
  const state: { answer: { status: number; body: unknown } | Error; clock: number } = { answer: { status: 200, body: ACCOUNT }, clock: 1_800_000_000_000 };
  const exchange = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init });
    if (state.answer instanceof Error) throw state.answer;
    return new Response(JSON.stringify(state.answer.body), { status: state.answer.status });
  }) as typeof fetch;
  openCex(full, { fetch: exchange, now: () => state.clock, retryAfterMs: 0, ...limits });
  const api = createApi(full, { store: openStore() });
  const server = createServer((req, res) => void api.handler(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const secret = env.MOA_SESSION_SECRET ?? 'no-secret-here';
  const call = async (path: string, who?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(who ? { authorization: `Bearer ${issue(secret, who as `0x${string}`, Date.now() + 60_000)}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) as Record<string, unknown> };
  };
  return { call, sent, state, file: cexFile(full), close: () => server.close() };
}
/** Whatever the server printed while `f` ran. */
async function logged(f: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const had = { log: console.log, error: console.error };
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
  console.error = (...a: unknown[]) => { lines.push(a.join(' ')); };
  try { await f(); } finally { console.log = had.log; console.error = had.error; }
  return lines.join('\n');
}

test('connect checks the key with the exchange, keeps it sealed, and tells the browser only the masked key, the time and the balances', async () => {
  const { call, sent, state, file, close } = await serve();
  try {
    assert.deepEqual((await call('/api/cex/status', ANN)).json, { connected: false, canStore: true, ...TRADING });
    let r!: Awaited<ReturnType<typeof call>>;
    const log = await logged(async () => { r = await call('/api/cex/connect', ANN, { key: `  ${KEY}\n`, secret: SECRET }); });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, connected: true, canStore: true, key: 'MoaT…7777', connectedAt: state.clock, checkedAt: state.clock, balances: [{ asset: 'USDT', total: '1250.75' }, { asset: 'HSK', total: '300' }] });
    assert.equal(sent.length, 1, 'one question to the exchange');
    assert.equal((sent[0].init?.headers as Record<string, string>)['X-HK-APIKEY'], KEY, 'the pasted key, trimmed');
    // nowhere it should not be: the answer, the log, the file
    const status = await call('/api/cex/status', ANN);
    for (const text of [r.text, status.text, log, readFileSync(file, 'utf8')]) for (const x of [KEY, SECRET, SECRET.slice(0, 10)]) assert.ok(!text.includes(x), `leaked: ${text.slice(0, 200)}`);
    assert.match(log, /exchange key for 0xf39F\S+: checked and kept/);
    assert.deepEqual(status.json, { connected: true, canStore: true, key: 'MoaT…7777', connectedAt: state.clock, checkedAt: state.clock, balances: [{ asset: 'USDT', total: '1250.75' }, { asset: 'HSK', total: '300' }], ...TRADING });
    assert.equal(sent.length, 1, 'status does not ask the exchange');
  } finally { close(); }
});

test('another wallet’s session cannot read, check or delete it; its own can', async () => {
  const { call, sent, file, close } = await serve();
  try {
    await call('/api/cex/connect', ANN, { key: KEY, secret: SECRET });
    assert.deepEqual((await call('/api/cex/status', BOB)).json, { connected: false, canStore: true, ...TRADING });
    // a wallet named in the address or the body changes nothing: the session decides whose record it is
    assert.deepEqual((await call(`/api/cex/status?owner=${ANN}`, BOB)).json, { connected: false, canStore: true, ...TRADING });
    const refresh = await call('/api/cex/refresh', BOB, { owner: ANN, wallet: ANN });
    assert.deepEqual([refresh.status, refresh.json], [404, { ok: false, why: 'none' }]);
    const gone = await call('/api/cex/disconnect', BOB, { owner: ANN, wallet: ANN });
    assert.deepEqual([gone.status, gone.json], [200, { ok: true, deleted: false, connected: false, canStore: true }]);
    assert.equal((await call('/api/cex/status', ANN)).json.connected, true, 'still hers');
    assert.equal(sent.length, 1, 'nobody else’s request reached the exchange with her key');
    // nobody at all
    for (const [path, body] of [['/api/cex/status', undefined], ['/api/cex/connect', { key: KEY, secret: SECRET }], ['/api/cex/refresh', {}], ['/api/cex/disconnect', {}]] as const) {
      const r = await call(path, undefined, body);
      assert.deepEqual([r.status, r.json], [401, { ok: false, why: 'login' }], path);
    }
    // a session signed with another secret is nobody
    const forged = await call('/api/cex/disconnect', undefined, {}, { authorization: `Bearer ${issue('other-secret', ANN, Date.now() + 60_000)}` });
    assert.equal(forged.status, 401);
    // her own disconnect deletes the record from the file
    assert.ok(readFileSync(file, 'utf8').includes(ANN.toLowerCase()));
    const mine = await call('/api/cex/disconnect', ANN, {});
    assert.deepEqual(mine.json, { ok: true, deleted: true, connected: false, canStore: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { v: 1, keys: {} });
    assert.deepEqual((await call('/api/cex/status', ANN)).json, { connected: false, canStore: true, ...TRADING });
  } finally { close(); }
});

test('a key the exchange refuses is not kept, and each reason reaches the browser as its own kind', async () => {
  const { call, state, file, close } = await serve({ MOA_SESSION_SECRET: 'test-secret' }, { connectsPerMinute: 100 });
  try {
    const cases: [typeof state.answer, number, Record<string, unknown>][] = [
      [{ status: 400, body: { code: '0102', msg: 'Invalid APIKey' } }, 409, { ok: false, why: 'key', code: '0102' }],
      [{ status: 400, body: { code: '0103', msg: 'APIKey expired' } }, 409, { ok: false, why: 'expired', code: '0103' }],
      [{ status: 400, body: { code: '0001', msg: 'Incorrect signature' } }, 409, { ok: false, why: 'secret', code: '0001' }],
      [{ status: 400, body: { code: '0202', msg: 'Invalid IP' } }, 409, { ok: false, why: 'ip', code: '0202' }],
      [{ status: 400, body: { code: '-1021', msg: 'Timestamp for this request is outside of the recvWindow' } }, 409, { ok: false, why: 'clock', code: '-1021' }],
      [{ status: 400, body: { code: '-1005', msg: 'No permission' } }, 409, { ok: false, why: 'permission', code: '-1005' }],
      [{ status: 400, body: { code: '-1000', msg: `An unknown error ${SECRET}` } }, 409, { ok: false, why: 'other', code: '-1000' }],
      [{ status: 429, body: null }, 502, { ok: false, why: 'busy' }],
      [new Error(`getaddrinfo ENOTFOUND ${SECRET}`), 502, { ok: false, why: 'unreachable' }],
    ];
    for (const [answer, status, json] of cases) {
      state.answer = answer;
      let r!: Awaited<ReturnType<typeof call>>;
      const log = await logged(async () => { r = await call('/api/cex/connect', ANN, { key: KEY, secret: SECRET }); });
      assert.deepEqual([r.status, r.json], [status, json]);
      assert.ok(!r.text.includes(SECRET) && !log.includes(SECRET) && !log.includes(KEY), 'no secret in the answer or the log');
      assert.match(log, new RegExp(`not kept \\(${String(json.why)}`));
    }
    assert.equal(existsSync(file), false, 'nothing was written');
    assert.deepEqual((await call('/api/cex/status', ANN)).json, { connected: false, canStore: true, ...TRADING });
  } finally { close(); }
});

test('checking again updates the time and the balances; a check that fails keeps the key and its last good check', async () => {
  const { call, state, close } = await serve();
  try {
    await call('/api/cex/connect', ANN, { key: KEY, secret: SECRET });
    const t0 = state.clock;
    state.clock += 60_000;
    state.answer = { status: 200, body: { balances: [{ asset: 'USDT', total: '900' }] } };
    const again = await call('/api/cex/refresh', ANN, {});
    assert.deepEqual(again.json, { ok: true, connected: true, canStore: true, key: 'MoaT…7777', connectedAt: t0, checkedAt: t0 + 60_000, balances: [{ asset: 'USDT', total: '900' }] });
    state.clock += 60_000;
    state.answer = { status: 400, body: { code: '0202', msg: 'Invalid IP' } };
    const failed = await call('/api/cex/refresh', ANN, {});
    assert.deepEqual([failed.status, failed.json], [409, { ok: false, why: 'ip', code: '0202' }]);
    assert.deepEqual((await call('/api/cex/status', ANN)).json, { connected: true, canStore: true, key: 'MoaT…7777', connectedAt: t0, checkedAt: t0 + 60_000, balances: [{ asset: 'USDT', total: '900' }], ...TRADING });
  } finally { close(); }
});

test('a server without a lasting secret keeps nothing and sends nothing to the exchange', async () => {
  const { call, sent, file, close } = await serve({});
  try {
    // logged in with this run's random secret is not possible from here; the routes are asked through their own entry
    const c = openCex({ MOA_DATA_DIR: tmp() }, { fetch: (() => { throw new Error('must not be called'); }) as unknown as typeof fetch });
    assert.equal(c.canStore, false);
    const answers: [number, unknown][] = [];
    const ctx = (body: Record<string, unknown>) => ({ who: ANN, send: (status: number, json: unknown) => { answers.push([status, json]); }, posted: async () => body });
    await c.handle({ url: '/api/cex/connect', method: 'POST' } as never, ctx({ key: KEY, secret: SECRET }));
    await c.handle({ url: '/api/cex/status', method: 'GET' } as never, ctx({}));
    await c.handle({ url: '/api/cex/refresh', method: 'POST' } as never, ctx({}));
    await c.handle({ url: '/api/cex/disconnect', method: 'POST' } as never, ctx({}));
    assert.deepEqual(answers, [[503, { ok: false, why: 'noStore' }], [200, { connected: false, canStore: false, trading: 'off', tradingVerified: false, tradingVerifiedWhy: 'never run against the real exchange' }], [404, { ok: false, why: 'none' }], [200, { ok: true, deleted: false, connected: false, canStore: false }]]);
    // and over HTTP nobody is logged in on such a server with a token from elsewhere
    assert.equal((await call('/api/cex/status', ANN)).status, 401);
    assert.equal(sent.length, 0);
    assert.equal(existsSync(file), false);
  } finally { close(); }
});

test('what is not a key is refused before the exchange is asked; tries are rationed per wallet', async () => {
  const { call, sent, close } = await serve();
  try {
    for (const body of [{ key: '', secret: '' }, { key: 'short', secret: SECRET }, { key: KEY, secret: 'short' }, { key: `${KEY.slice(0, 20)}\r\nX-Evil: 1`, secret: SECRET }, { key: `${KEY} ${KEY}`, secret: SECRET }, { key: 5, secret: {} }, { key: KEY }]) {
      const r = await call('/api/cex/connect', ANN, body);
      assert.deepEqual([r.status, r.json], [400, { ok: false, why: 'format' }], JSON.stringify(body));
    }
    assert.equal(sent.length, 0);
    for (let i = 0; i < 3; i++) assert.equal((await call('/api/cex/connect', ANN, { key: KEY, secret: SECRET })).status, 200);
    const fourth = await call('/api/cex/connect', ANN, { key: KEY, secret: SECRET });
    assert.deepEqual([fourth.status, fourth.json], [429, { ok: false, why: 'rate' }]);
    assert.equal(sent.length, 3, 'the fourth try in a minute never reached the exchange');
    assert.equal((await call('/api/cex/connect', BOB, { key: KEY, secret: SECRET })).status, 200, 'another wallet has its own ration');
  } finally { close(); }
});

test('another website cannot post a key here, and a form post is not taken', async () => {
  const { call, sent, close } = await serve();
  try {
    const r = await call('/api/cex/connect', ANN, { key: KEY, secret: SECRET }, { origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    const form = await call('/api/cex/disconnect', ANN, {}, { 'content-type': 'text/plain' });
    assert.equal(form.status, 415);
    assert.equal((await call('/api/cex/nothing', ANN)).status, 404);
    assert.equal(sent.length, 0);
  } finally { close(); }
});

test('through every route, the exchange is only ever asked for the account, with a GET', async () => {
  const { call, sent, state, close } = await serve();
  try {
    await call('/api/cex/status', ANN);
    await call('/api/cex/connect', ANN, { key: KEY, secret: SECRET, path: '/api/v1/account/withdraw', method: 'POST' });
    await call('/api/cex/refresh', ANN, { path: '/api/v1/spot/order', method: 'POST' });
    state.answer = new Error('down');
    await call('/api/cex/refresh', ANN, {});
    await call('/api/cex/status', ANN);
    await call('/api/cex/disconnect', ANN, {});
    assert.equal(sent.length, 4, 'connect, check again, and the failed check with its one retry');
    for (const { url, init } of sent) {
      const u = new URL(url);
      assert.equal(init?.method, 'GET');
      assert.equal(init?.body, undefined);
      assert.equal(u.origin, EXCHANGE_HOST);
      assert.ok((READ_PATHS as readonly string[]).includes(u.pathname), u.pathname);
    }
  } finally { close(); }
});
