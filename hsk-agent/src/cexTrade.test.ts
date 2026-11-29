// The calls the screens will use for exchange orders (src/cexTrade.ts): where each one goes, what it sends, and that
// an answer that is not the server's own JSON becomes a plain refusal instead of an error or a guess.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arb, carryClose, carryOpen, CEX_WHYS, orders, placeOrder, propose, setTrading, type CexTradeWhy } from './cexTrade.ts';
import { STRINGS } from './i18n.ts';

type Reply = { status: number; body: string } | Error;
async function withServer<T>(reply: Reply, f: () => Promise<T>): Promise<{ out: T; asked: { url: string; method?: string; body?: unknown; headers: Record<string, string> }[] }> {
  const had = globalThis.fetch;
  const asked: { url: string; method?: string; body?: unknown; headers: Record<string, string> }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: init?.headers as Record<string, string> });
    if (reply instanceof Error) throw reply;
    return new Response(reply.body, { status: reply.status });
  }) as typeof fetch;
  try { return { out: await f(), asked }; } finally { globalThis.fetch = had; }
}
const json = (status: number, body: unknown): Reply => ({ status, body: JSON.stringify(body) });

test('each call goes to its own route with only what the route takes', async () => {
  const ok = json(200, { ok: true });
  const cases: [() => Promise<unknown>, string, string, unknown][] = [
    [() => setTrading(true, { maxOrderUsd: 20, maxDayUsd: 40 }), 'POST', '/api/cex/trading', { on: true, maxOrderUsd: 20, maxDayUsd: 40 }],
    [() => setTrading(false), 'POST', '/api/cex/trading', { on: false }],
    [() => propose({ kind: 'spot', asset: 'BTC', side: 'buy', usd: 5 }), 'POST', '/api/cex/propose', { kind: 'spot', asset: 'BTC', side: 'buy', usd: 5 }],
    [() => placeOrder('t1'), 'POST', '/api/cex/order', { token: 't1' }],
    [() => arb('t2'), 'POST', '/api/cex/arb', { token: 't2' }],
    [() => carryOpen('t3'), 'POST', '/api/cex/carry/open', { token: 't3' }],
    [() => carryClose('t4'), 'POST', '/api/cex/carry/close', { token: 't4' }],
    [() => orders(), 'GET', '/api/cex/orders', undefined],
  ];
  for (const [call, method, url, body] of cases) {
    const { asked } = await withServer(ok, call);
    assert.deepEqual([asked.length, asked[0].method, asked[0].url, asked[0].body], [1, method, url, body], url);
    assert.equal(asked[0].headers['content-type'], body ? 'application/json' : undefined);
  }
});

test('the server’s answer is passed on as it is: a result, a refusal with its kind, an unknown', async () => {
  const filled = { ok: true, state: 'filled', order: { id: 'moa1' } };
  assert.deepEqual((await withServer(json(200, filled), () => placeOrder('t'))).out, filled);
  const unknown = { ok: false, state: 'unknown', order: { id: 'moa2', state: 'unknown', seen: 'notFound' } };
  assert.deepEqual((await withServer(json(200, unknown), () => placeOrder('t'))).out, unknown, 'unknown stays unknown');
  const off = { ok: false, state: 'refused', why: 'serverOff' };
  assert.deepEqual((await withServer(json(503, off), () => setTrading(true))).out, off);
  const list = { orders: [], usedTodayUsd: 0, carry: {} };
  assert.deepEqual((await withServer(json(200, list), () => orders())).out, list);
});

test('no answer, or an answer that is not the server’s, is a plain refusal: never an error thrown, never an order guessed', async () => {
  assert.deepEqual((await withServer(new Error('offline'), () => placeOrder('t'))).out, { ok: false, state: 'refused', why: 'unreachable' });
  assert.deepEqual((await withServer({ status: 502, body: '<html>bad gateway</html>' }, () => arb('t'))).out, { ok: false, state: 'refused', why: 'unreachable' });
  assert.deepEqual((await withServer(json(500, { error: 'Server error.' }), () => carryOpen('t'))).out, { ok: false, state: 'refused', why: 'unreachable' });
  assert.deepEqual((await withServer({ status: 401, body: 'no' }, () => orders())).out, { ok: false, state: 'refused', why: 'login' });
  assert.deepEqual((await withServer(json(429, { error: 'slow down' }), () => propose({ kind: 'carryClose', asset: 'ETH' }))).out, { ok: false, state: 'refused', why: 'rate' });
  assert.deepEqual((await withServer(json(200, null), () => orders())).out, { ok: false, state: 'refused', why: 'unreachable' });
});

/** What is wrong with a map of refusal sentences, if anything: a kind without one, one for no kind, one that is not a sentence. */
function badSentences(map: Record<string, string>, lang: 'en' | 'ko'): string[] {
  const out: string[] = [];
  for (const kind of CEX_WHYS) {
    const s = map[kind];
    if (typeof s !== 'string' || s.trim().length < 8) { out.push(`${kind}: no sentence`); continue; }
    if (!/[.?!]$/.test(s)) out.push(`${kind}: not a sentence`);
    if ((lang === 'ko') !== /[가-힣]/.test(s)) out.push(`${kind}: not in ${lang}`);
    if (s.length > 160) out.push(`${kind}: too long for one line`);
  }
  for (const k of Object.keys(map)) if (!(CEX_WHYS as readonly string[]).includes(k)) out.push(`${k}: a sentence for no kind`);
  const seen = new Map<string, string>();
  for (const [k, s] of Object.entries(map)) { if (seen.has(s)) out.push(`${k} says the same as ${seen.get(s)}`); seen.set(s, k); }
  return out;
}

test('every kind of refusal has its own short sentence, in English and in Korean', () => {
  assert.equal(CEX_WHYS.length, 47);
  for (const lang of ['en', 'ko'] as const) assert.deepEqual(badSentences(STRINGS[lang].cwWhy, lang), [], lang);
  // the check itself: a kind without a sentence, an empty one, the wrong language, a stray one and a copy are each caught
  const en = STRINGS.en.cwWhy as Record<string, string>;
  const without = (k: CexTradeWhy) => Object.fromEntries(Object.entries(en).filter(([x]) => x !== k));
  assert.deepEqual(badSentences(without('noEdge'), 'en'), ['noEdge: no sentence']);
  assert.deepEqual(badSentences({ ...en, unknown: 'Something happened.' }, 'en'), ['unknown: a sentence for no kind']);
  assert.deepEqual(badSentences({ ...en, rate: '' }, 'en'), ['rate: no sentence']);
  assert.deepEqual(badSentences({ ...en, key: STRINGS.ko.cwWhy.key }, 'en'), ['key: not in en']);
  assert.deepEqual(badSentences({ ...en, busy: en.rate }, 'en'), ['busy says the same as rate']);
});

test('the runner’s line for an exchange agent that rests has words for every reason the server gives', () => {
  // server/cexTrade.ts `gate`: the reasons an exchange agent is skipped for
  for (const lang of ['en', 'ko'] as const) {
    const map = STRINGS[lang].rnCexOff as Record<string, string>;
    for (const why of ['serverOff', 'walletOff', 'noKey', 'noStore', 'futuresOff', 'other']) assert.ok(map[why]?.length > 8, `${lang} ${why}`);
    assert.match(map.walletOff, lang === 'ko' ? /쉬는 중 · 이 지갑의 거래소 거래가 꺼져 있어요/ : /Paused · exchange trading is off for this wallet/);
  }
});
