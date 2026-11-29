// The exchange side of a user's API key (server/cexExchange.ts), with the exchange stubbed: the signature against
// the documentation's own example, the request as the documentation's sample sends it, each refusal as its own kind,
// the retry, and the promise that only a GET to a read-only path can ever leave this module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { balancesOf, EXCHANGE_HOST, READ_PATHS, readAccount, refusal, sign, signedGetForTest } from './cexExchange.ts';

// The key and secret of the documentation's example (authentication-1): published, never a real account.
const DOC_KEY = 'tAQfOrPIZAhym0qHISRt8EFvxPemdBm5j5WMlkm3Ke9aFp0EGWC2CGM8GHV4kCYW';
const DOC_SECRET = 'lH3ELTNiFxCQTmi9pPcWWikhsjO04Yoqw3euoHUuOLC3GYBW64ZqzQsiOEHXQS76';

interface Sent { url: string; init: RequestInit | undefined }
/** A stand-in for the exchange: records what was asked and answers from `answers`, in order (the last one repeats). */
function exchange(...answers: ({ status: number; body: unknown } | Error)[]) {
  const sent: Sent[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init });
    const a = answers[Math.min(sent.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { sent, fetch: f };
}
const ACCOUNT = { balances: [
  { asset: 'BTC', assetId: 'BTC', assetName: 'BTC', total: '0.5', free: '0.4', locked: '0.1' },
  { asset: 'USDT', assetId: 'USDT', assetName: 'USDT', total: '1250.75', free: '1250.75', locked: '0' },
  { asset: 'HKD', assetId: 'HKD', assetName: 'HKD', total: '99', free: '99', locked: '0' },
], userId: '4014986192463421361' };

test('the signature is the documentation’s: HMAC SHA256 of the parameter string with the secret, in hex', () => {
  const q = 'symbol=ETHBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1538323200000';
  assert.equal(sign(DOC_SECRET, q), '5f2750ad7589d1d40757a55342e621a44037dad23b5128cc70e18ec1d1c3f4c6');
  // example 3: query string and body joined with nothing between them
  assert.equal(sign(DOC_SECRET, 'symbol=ETHBTC&side=BUY&type=LIMIT&timeInForce=GTCquantity=1&price=0.1&recvWindow=5000&timestamp=1538323200000'), '885c9e3dd89ccd13408b25e6d54c2330703759d7494bea6dd5a3d1fd16ba3afa');
});

test('reading the account is one signed GET, as the documentation’s sample sends it', async () => {
  const x = exchange({ status: 200, body: ACCOUNT });
  const r = await readAccount(DOC_KEY, DOC_SECRET, { fetch: x.fetch, now: () => 1538323200000 });
  assert.deepEqual(r, { ok: true, balances: [{ asset: 'USDT', total: '1250.75' }, { asset: 'BTC', total: '0.5' }] });
  assert.equal(x.sent.length, 1);
  const { url, init } = x.sent[0];
  assert.equal(url, `https://api-glb.hashkey.com/api/v1/account?timestamp=1538323200000&signature=${sign(DOC_SECRET, 'timestamp=1538323200000')}`);
  assert.equal(init?.method, 'GET');
  assert.equal(init?.body, undefined);
  assert.equal(init?.redirect, 'error', 'the key never follows a redirect');
  assert.equal((init?.headers as Record<string, string>)['X-HK-APIKEY'], DOC_KEY);
  assert.ok(!url.includes(DOC_SECRET) && !JSON.stringify(init?.headers).includes(DOC_SECRET), 'the secret itself is never sent');
});

test('only USDT and the traded coins are kept, totals only, as written; a total that is not a number is left out', () => {
  assert.deepEqual(balancesOf(ACCOUNT), [{ asset: 'USDT', total: '1250.75' }, { asset: 'BTC', total: '0.5' }]);
  assert.deepEqual(balancesOf({ balances: [{ asset: 'ETH', total: 'NaN' }, { asset: 'HSK', total: 12 }, { asset: 'USDT', total: '0' }] }), [{ asset: 'USDT', total: '0' }]);
  assert.deepEqual(balancesOf({ balances: [] }), []);
  assert.equal(balancesOf({ code: '0102' }), null);
  assert.equal(balancesOf(null), null);
});

test('each refusal of the exchange is its own kind', () => {
  const kind = (status: number, body: unknown) => refusal(status, body).why;
  assert.equal(kind(400, { code: '0102', msg: 'Invalid APIKey' }), 'key');
  assert.equal(kind(400, { code: '-1002', msg: 'Unauthorized operation' }), 'key');
  assert.equal(kind(400, { code: '0103', msg: 'APIKey expired' }), 'expired');
  assert.equal(kind(400, { code: '0001', msg: 'Incorrect signature' }), 'secret');
  assert.equal(kind(400, { code: '0202', msg: 'Invalid IP' }), 'ip');
  assert.equal(kind(400, { code: '-1021', msg: 'Timestamp for this request is outside of the recvWindow' }), 'clock');
  assert.equal(kind(400, { code: '-1005', msg: 'No permission' }), 'permission');
  assert.equal(kind(400, { code: '-3117', msg: 'Invalid permission' }), 'permission');
  assert.equal(kind(400, { code: '-1205', msg: 'Account not authorized' }), 'permission');
  assert.equal(kind(400, { code: '0003', msg: 'Rate limit exceeded' }), 'busy');
  assert.equal(kind(429, null), 'busy');
  assert.equal(kind(418, 'blocked'), 'busy');
  assert.equal(kind(503, null), 'unreachable');
  assert.equal(kind(400, '<html>'), 'unreachable', 'an answer that is not the exchange’s JSON');
  // the same code 0001 is also "Required field missing": not a wrong secret
  assert.deepEqual(refusal(400, { code: '0001', msg: "Required field 'timestamp' missing or invalid" }), { ok: false, why: 'other', code: '0001' });
  assert.deepEqual(refusal(400, { code: -1000, msg: 'An unknown error occurred' }), { ok: false, why: 'other', code: '-1000' });
  // only digits are passed on as the code; the message never is
  assert.deepEqual(refusal(400, { code: 'DROP TABLE', msg: DOC_SECRET }), { ok: false, why: 'unreachable' });
});

test('a refusal is final; no answer at all is tried once more, and only once', async () => {
  const refused = exchange({ status: 400, body: { code: '0102', msg: 'Invalid APIKey' } });
  assert.deepEqual(await readAccount(DOC_KEY, DOC_SECRET, { fetch: refused.fetch, retryAfterMs: 0 }), { ok: false, why: 'key', code: '0102' });
  assert.equal(refused.sent.length, 1);

  const down = exchange(new Error('connect ECONNREFUSED'));
  assert.deepEqual(await readAccount(DOC_KEY, DOC_SECRET, { fetch: down.fetch, retryAfterMs: 0 }), { ok: false, why: 'unreachable' });
  assert.equal(down.sent.length, 2);

  const hiccup = exchange({ status: 502, body: 'bad gateway' }, { status: 200, body: ACCOUNT });
  assert.equal((await readAccount(DOC_KEY, DOC_SECRET, { fetch: hiccup.fetch, retryAfterMs: 0 })).ok, true);
  assert.equal(hiccup.sent.length, 2);

  const limited = exchange({ status: 429, body: null });
  assert.deepEqual(await readAccount(DOC_KEY, DOC_SECRET, { fetch: limited.fetch, retryAfterMs: 0 }), { ok: false, why: 'busy' });
  assert.equal(limited.sent.length, 1, 'a rate limit is never answered with another request');

  const odd = exchange({ status: 200, body: { hello: 1 } });
  assert.deepEqual(await readAccount(DOC_KEY, DOC_SECRET, { fetch: odd.fetch, retryAfterMs: 0 }), { ok: false, why: 'other' });
});

test('an exchange that does not answer in time is given up on, and tried once more', async () => {
  const sent: string[] = [];
  const hang = ((url: string, init?: RequestInit) => new Promise((_, no) => { sent.push(url); init?.signal?.addEventListener('abort', () => no(new Error('aborted'))); })) as unknown as typeof fetch;
  // The deadline's own timer does not keep a process alive (a server has other work; this test does not).
  const awake = setInterval(() => undefined, 10);
  const t0 = Date.now();
  try {
    assert.deepEqual(await readAccount(DOC_KEY, DOC_SECRET, { fetch: hang, timeoutMs: 40, retryAfterMs: 0 }), { ok: false, why: 'unreachable' });
  } finally { clearInterval(awake); }
  assert.equal(sent.length, 2);
  assert.ok(Date.now() - t0 < 2_000);
});

test('nothing that comes back carries the key or the secret, whatever the exchange or the network says', async () => {
  for (const x of [
    exchange(new Error(`fetch failed for key ${DOC_KEY} secret ${DOC_SECRET}`)),
    exchange({ status: 400, body: { code: '0001', msg: `Incorrect signature for ${DOC_SECRET}` } }),
    exchange({ status: 400, body: { code: DOC_SECRET, msg: DOC_KEY } }),
    exchange({ status: 200, body: { balances: [{ asset: 'USDT', total: DOC_SECRET }] } }),
  ]) {
    const out = JSON.stringify(await readAccount(DOC_KEY, DOC_SECRET, { fetch: x.fetch, retryAfterMs: 0 }));
    assert.ok(!out.includes(DOC_SECRET) && !out.includes(DOC_KEY), out);
  }
});

test('only a GET to a read-only path can leave: nothing that orders, cancels, transfers or withdraws', async () => {
  assert.deepEqual([...READ_PATHS], ['/api/v1/account']);
  // paths that move money or place orders (from the exchange's own reference) are refused before anything is sent
  const x = exchange({ status: 200, body: {} });
  for (const p of ['/api/v1/spot/order', '/api/v1/spot/batchOrders', '/api/v1/futures/order', '/api/v1/account/withdraw', '/api/v1/account/assetTransfer', '/api/v1/account/checkApiKey', '/api/v1/account?x=/../withdraw', '']) {
    await assert.rejects(signedGetForTest(p, DOC_KEY, DOC_SECRET, { fetch: x.fetch }), /not a read-only exchange path/, p);
  }
  assert.equal(x.sent.length, 0);
  // every request the module does send: GET, no body, the exchange's host, a listed path
  const ok = exchange({ status: 500, body: null }, { status: 200, body: ACCOUNT });
  await readAccount(DOC_KEY, DOC_SECRET, { fetch: ok.fetch, retryAfterMs: 0 });
  for (const { url, init } of ok.sent) {
    const u = new URL(url);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.body, undefined);
    assert.equal(u.origin, EXCHANGE_HOST);
    assert.ok((READ_PATHS as readonly string[]).includes(u.pathname), u.pathname);
    assert.deepEqual([...u.searchParams.keys()], ['timestamp', 'signature']);
  }
  // and the source itself: one place calls fetch, with the method written out as GET; no other method, no body
  for (const file of ['cexExchange.ts', 'cexKeys.ts']) {
    const src = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const fetches = src.match(/\bfetch\)?\(/g) ?? [];
    assert.equal(fetches.length, file === 'cexExchange.ts' ? 1 : 0, `${file}: calls to fetch`);
    assert.ok(!/method:\s*['"`](?!GET['"`])/.test(src), `${file}: a request method other than GET`);
    assert.ok(!/\bbody:/.test(src), `${file}: a request body`);
    const paths = [...src.matchAll(/['"`](\/api\/v1\/[^'"`?]*)/g)].map((m) => m[1]);
    for (const p of paths) assert.ok((READ_PATHS as readonly string[]).includes(p), `${file}: ${p} is not on the read-only list`);
    assert.ok(!/withdraw|order|transfer|cancel/i.test(src), `${file}: names an action Moa must not take`);
  }
});
