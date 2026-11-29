// The exchange-key card (src/CexConnect.tsx) on its own page (?cexcard), in each of its states, at 1440 and 390, in
// Korean and English. /api/cex/* is answered here (the server side has its own tests, server/cexKeys.test.ts); the
// last test asks the real demo server under test. MOA_UI_SHOTS=<dir> also saves a picture of every state.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, close, launch, noOverflow, open, SIZES as VIEW } from './helpers.mjs';

after(close);

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const session = { 'moa.session.v1': JSON.stringify({ address: ME, token: 'ui-test', expiresAt: Date.now() + 3_600_000 }) };
// Made up for this test: not keys of any account.
const KEY = 'MoaTestKeyAAAA1111bbbb2222CCCC3333dddd4444EEEE5555ffff6666GGGG7777';
const SECRET = 'MoaTestSecretZZZZ9999yyyy8888XXXX7777wwww6666VVVV5555uuuu4444TTTT';
const AT = Date.UTC(2026, 10, 29, 3, 30);
const NONE = { connected: false, canStore: true };
const LINKED = { connected: true, canStore: true, key: 'MoaT…7777', connectedAt: AT, checkedAt: AT, balances: [{ asset: 'USDT', total: '1250.750000' }, { asset: 'BTC', total: '0.0123456789' }, { asset: 'ETH', total: '0' }, { asset: 'HSK', total: '30000' }] };
const SIZES = ['desktop', 'phone'], LANGS = ['ko', 'en'];
const shots = process.env.MOA_UI_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

/**
 * The card on its own page. `api` answers /api/cex/<name> (an object to send as JSON, [status, object], or a function
 * of the posted body returning either); every request is recorded in `asked`.
 */
async function card(size, lang, api = {}, { loggedIn = true } = {}) {
  // Its own page from the first request on (helpers' open() loads the page once before a test can answer its
  // requests): the language and the session are in place, and /api/cex/* is answered here, before anything loads.
  const ctx = await (await launch()).newContext({ viewport: VIEW[size], timezoneId: 'Asia/Seoul' });
  await ctx.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, { 'moa.lang': lang, 'moa.level': 'some', ...(loggedIn ? session : {}) });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const o = { page, errors, done: () => ctx.close() };
  const asked = [];
  // The page's one read of the server's public switch for exchange orders (src/cexTrade.ts `cexSwitch`): it is about the
  // server, not about a key or a wallet, so it is kept apart from what the card asks. It is answered "not there", which
  // the card reads as off: everything below is the card on a server that sends no exchange orders.
  const switchReads = [];
  await ctx.route('**/api/cex/**', async (route) => {
    const req = route.request();
    const name = new URL(req.url()).pathname.split('/').pop();
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    if (name === 'switch') { switchReads.push({ method: req.method(), body }); return route.fulfill({ status: 404, json: { error: 'not found' } }); }
    asked.push({ name, method: req.method(), body, auth: req.headers().authorization });
    let a = api[name];
    if (typeof a === 'function') a = await a(body);
    if (a === undefined) return route.fulfill({ status: 404, json: { error: 'not found' } });
    const [status, json] = Array.isArray(a) ? a : [200, a];
    return route.fulfill({ status, json });
  });
  await page.goto(`${BASE}/?cexcard`);
  await o.page.waitForSelector('.cex-card', { timeout: 30_000 });
  const c = o.page.locator('.cex-card');
  const state = (s) => o.page.waitForSelector(`.cex-card[data-state="${s}"]`, { timeout: 15_000 });
  // a picture is taken once the buttons have finished changing colour
  const shot = async (name) => { if (shots) await o.page.waitForTimeout(300); if (shots) await o.page.screenshot({ path: join(shots, `cex-${name}-${lang}-${size === 'desktop' ? 1440 : 390}.png`), fullPage: true }); };
  /** The card fits its page and nothing in it is cut off or spills out of it. */
  const fits = async () => {
    assert.ok(await noOverflow(o.page), 'no sideways scroll');
    const bad = await c.evaluate((el) => { const box = el.getBoundingClientRect(); return [...el.querySelectorAll('*')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1); }).map((x) => x.className || x.tagName); });
    assert.deepEqual(bad, [], 'everything stays inside the card');
  };
  return { ...o, c, asked, switchReads, state, shot, fits };
}
const fill = async (c) => { await c.locator('input[name="cex-api-key"]').fill(KEY); await c.locator('input[name="cex-api-secret"]').fill(SECRET); };
const T = {
  ko: { title: 'HashKey Global 연결', login: '지갑으로 로그인하면 연결할 수 있어요.', demo: /^데모 서버예요\./, connect: '연결', advice: '읽기 전용 키를 넣으세요.', perm: 'Moa는 키의 권한을 확인할 수 없어요. 거래소에서 읽기 전용으로 만들어 주세요.', truth: '지금은 연결하면 거래소 잔고를 보여 줘요. 거래소 주문은 아직 보내지 않아요.', checking: /거래소에 확인하는 중/, connected: '연결됨', refresh: '다시 확인', cut: '연결 끊기', gone: '연결을 끊었어요. 키를 Moa 서버에서 지웠어요.', show: '보기', hide: '숨기기', checked: '11월 29일' },
  en: { title: 'Connect HashKey Global', login: 'Log in with your wallet to connect.', demo: /^This server is a demo\./, connect: 'Connect', advice: 'Use a read-only key.', perm: 'Moa cannot check what a key is allowed to do. Make it read-only at the exchange.', truth: 'For now, connecting shows your exchange balance. No exchange orders are sent yet.', checking: /Checking with the exchange/, connected: 'Connected', refresh: 'Check again', cut: 'Disconnect', gone: 'Disconnected. The key was deleted from Moa’s server.', show: 'Show', hide: 'Hide', checked: 'Nov 29' },
};

describe('the exchange-key card', () => {
  for (const size of SIZES) for (const lang of LANGS) {
    const t = T[lang], at = `${lang} ${size}`;

    test(`not logged in: one line, fields disabled, nothing asked (${at})`, async () => {
      const { c, asked, switchReads, state, shot, fits, errors, done } = await card(size, lang, {}, { loggedIn: false });
      await state('login');
      assert.equal(await c.locator('.cex-title b').innerText(), t.title);
      assert.equal(await c.locator('.cex-lead').innerText(), t.login);
      assert.deepEqual(await c.locator('input, .cex-eye, .cex-go').evaluateAll((xs) => xs.map((x) => x.disabled)), [true, true, true, true]);
      assert.deepEqual(asked, [], 'no request without a login');
      assert.deepEqual(switchReads, [{ method: 'GET', body: undefined }], 'but for the one public read of the server\'s switch, which carries nothing');
      await fits(); await shot('login');
      assert.deepEqual(errors, []);
      await done();
    });

    test(`a demo server: it says nothing is sent or saved, fields disabled (${at})`, async () => {
      const { c, asked, state, shot, fits, errors, done } = await card(size, lang, { status: { connected: false, canStore: false } });
      await state('demo');
      assert.match(await c.locator('.cex-lead').innerText(), t.demo);
      assert.deepEqual(await c.locator('input, .cex-eye, .cex-go').evaluateAll((xs) => xs.map((x) => x.disabled)), [true, true, true, true]);
      assert.deepEqual(asked.map((a) => a.name), ['status']);
      await fits(); await shot('demo');
      assert.deepEqual(errors, []);
      await done();
    });

    test(`logged in, not connected: two fields, the secret hidden, the advice and the truth (${at})`, async () => {
      const { page, c, asked, state, shot, fits, errors, done } = await card(size, lang, { status: NONE });
      await state('form');
      assert.equal(asked[0].auth, 'Bearer ui-test', 'the wallet session goes with the request');
      const key = c.locator('input[name="cex-api-key"]'), secret = c.locator('input[name="cex-api-secret"]'), go = c.locator('.cex-go');
      assert.equal(await secret.getAttribute('type'), 'password');
      assert.deepEqual([await key.getAttribute('autocomplete'), await secret.getAttribute('autocomplete'), await c.locator('form').getAttribute('autocomplete')], ['off', 'off', 'off']);
      assert.equal((await go.innerText()).trim(), t.connect);
      assert.equal(await go.isDisabled(), true, 'nothing to send yet');
      assert.deepEqual(await c.locator('.cex-notes li').allInnerTexts(), [`${t.advice} ${t.perm}`, t.truth]);
      await key.fill(KEY);
      assert.equal(await go.isDisabled(), true, 'a key without its secret');
      await secret.fill(SECRET);
      assert.equal(await go.isDisabled(), false);
      // the show toggle
      const eye = c.locator('.cex-eye');
      assert.deepEqual([(await eye.innerText()).trim(), await eye.getAttribute('aria-pressed')], [t.show, 'false']);
      await eye.click();
      assert.deepEqual([await secret.getAttribute('type'), (await eye.innerText()).trim(), await eye.getAttribute('aria-pressed')], ['text', t.hide, 'true']);
      assert.equal(await secret.inputValue(), SECRET);
      await fits(); await shot('form');
      await eye.click();
      assert.equal(await secret.getAttribute('type'), 'password');
      assert.equal(await page.locator('.cex-fail').count(), 0);
      assert.deepEqual(errors, []);
      await done();
    });

    test(`connecting: it says it is checking, then shows the masked key, the time and the balances (${at})`, async () => {
      let release;
      const held = new Promise((ok) => { release = ok; });
      const { page, c, asked, state, shot, fits, errors, done } = await card(size, lang, { status: NONE, connect: async () => { await held; return { ok: true, ...LINKED }; } });
      await state('form');
      await fill(c);
      await c.locator('.cex-go').click();
      await state('checking');
      assert.match(await c.locator('.cex-go').innerText(), t.checking);
      assert.deepEqual(await c.locator('input, .cex-eye, .cex-go').evaluateAll((xs) => xs.map((x) => x.disabled)), [true, true, true, true], 'nothing can be changed or sent twice while it checks');
      await fits(); await shot('checking');
      release();
      await state('connected');
      const sent = asked.find((a) => a.name === 'connect');
      assert.deepEqual([sent.method, sent.body, sent.auth], ['POST', { key: KEY, secret: SECRET }, 'Bearer ui-test']);
      assert.equal((await c.locator('.cex-on').innerText()).trim(), t.connected);
      assert.equal(await c.locator('.cex-facts .cex-mono').innerText(), 'MoaT…7777');
      assert.ok((await c.locator('.cex-facts dd').nth(1).innerText()).includes(t.checked), 'when it was checked');
      assert.deepEqual(await c.locator('.cex-bal li').evaluateAll((xs) => xs.map((x) => `${x.querySelector('span:not([class])').textContent} ${x.querySelector('b').textContent}`)), ['USDT 1,250.75', 'BTC 0.01234567', 'ETH 0', 'HSK 30,000'], 'the exchange’s own figures, totals only');
      assert.deepEqual(await c.locator('.cex-act button').allInnerTexts().then((xs) => xs.map((x) => x.trim())), [t.refresh, t.cut]);
      assert.ok((await c.locator('.cex-notes').innerText()).includes(t.truth), 'still says no orders are sent');
      // what was typed is gone from the page: no field, and neither the key nor the secret anywhere in it
      assert.equal(await c.locator('input').count(), 0);
      const html = await page.content();
      assert.ok(!html.includes(SECRET) && !html.includes(KEY), 'the secret and the full key are not on the page');
      assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => /cex/i.test(k)).length + sessionStorage.length), 0, 'nothing about the key is kept in the browser');
      await fits(); await shot('connected');
      assert.deepEqual(errors, []);
      await done();
    });

    test(`connected: check again, a check that fails, and disconnect (${at})`, async () => {
      let checks = 0;
      const { c, asked, state, shot, fits, errors, done } = await card(size, lang, {
        status: LINKED,
        refresh: () => (++checks === 1 ? { ok: true, ...LINKED, checkedAt: AT + 86_400_000, balances: [{ asset: 'USDT', total: '99.5' }] } : [409, { ok: false, why: 'ip', code: '0202' }]),
        disconnect: { ok: true, deleted: true, connected: false, canStore: true },
      });
      await state('connected');
      const [again, cut] = [c.locator('.cex-act button').nth(0), c.locator('.cex-act button').nth(1)];
      await again.click();
      await c.locator('.cex-bal li').filter({ hasText: '99.5' }).waitFor({ timeout: 10_000 });
      assert.equal(await c.locator('.cex-bal li').count(), 1);
      assert.equal(await c.locator('.cex-fail').count(), 0);
      await again.click();
      await c.locator('.cex-fail').waitFor({ timeout: 10_000 });
      assert.match(await c.locator('.cex-fail').innerText(), lang === 'ko' ? /IP 설정/ : /IP list/);
      assert.equal(await c.getAttribute('data-state'), 'connected', 'a failed check does not disconnect');
      assert.equal(await c.locator('.cex-bal li').count(), 1, 'the last good balances stay');
      await fits(); await shot('check-failed');
      await cut.click();
      await state('form');
      assert.equal(await c.locator('.cex-done').innerText(), t.gone);
      assert.deepEqual(asked.map((a) => `${a.method} ${a.name}`), ['GET status', 'POST refresh', 'POST refresh', 'POST disconnect']);
      assert.equal(await c.locator('.cex-on').count(), 0);
      assert.equal(await c.locator('input[name="cex-api-secret"]').inputValue(), '');
      await fits(); await shot('disconnected');
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('every refusal reads differently, in both languages, and none is a bare "failed"', async () => {
    const WHYS = ['key', 'expired', 'secret', 'ip', 'clock', 'permission', 'busy', 'unreachable', 'other', 'format', 'rate', 'noStore', 'login'];
    for (const lang of LANGS) {
      let why = 'key';
      const { c, state, shot, fits, errors, done } = await card('phone', lang, { status: NONE, connect: () => [409, { ok: false, why, ...(why === 'other' ? { code: '-1000' } : {}) }] });
      await state('form');
      const seen = [];
      for (why of WHYS) {
        await fill(c);
        await c.locator('.cex-go').click();
        await c.locator('.cex-fail').waitFor({ timeout: 10_000 });
        const text = (await c.locator('.cex-fail').innerText()).trim();
        assert.ok(text.length >= 12 && !/^(failed|error|실패|오류)[.!]?$/i.test(text), `${why}: "${text}"`);
        seen.push(text);
        assert.equal(await c.getAttribute('data-state'), 'failed');
        // what was typed stays, so one wrong character can be fixed
        assert.equal(await c.locator('input[name="cex-api-key"]').inputValue(), KEY);
        if (['key', 'secret', 'ip', 'clock'].includes(why)) { await fits(); await shot(`failed-${why}`); }
      }
      assert.equal(new Set(seen).size, WHYS.length, `each reason has its own words:\n${seen.join('\n')}`);
      assert.ok(seen[WHYS.indexOf('other')].includes('-1000'), 'an unknown refusal names the exchange’s code');
      assert.deepEqual(errors, []);
      await done();
    }
  });

  test('a kept key that can no longer be opened says so and can only be disconnected; a status that cannot be read is not "not connected"', async () => {
    const a = await card('desktop', 'en', { status: { connected: true, canStore: true, unreadable: true }, disconnect: { ok: true, deleted: true, connected: false, canStore: true } });
    await a.state('connected');
    assert.match(await a.c.locator('.cex-fail').innerText(), /can no longer be opened/);
    assert.deepEqual(await a.c.locator('.cex-act button').allInnerTexts().then((xs) => xs.map((x) => x.trim())), ['Disconnect']);
    await a.shot('unreadable');
    await a.c.locator('.cex-act button').click();
    await a.state('form');
    await a.done();

    let up = false;
    const b = await card('phone', 'ko', { status: () => (up ? NONE : [500, { error: 'Server error.' }]) });
    await b.state('unread');
    assert.match(await b.c.locator('.cex-lead').innerText(), /연결 상태를 읽지 못했어요/);
    assert.equal(await b.c.locator('.cex-go').isDisabled(), true);
    await b.fits(); await b.shot('unread');
    up = true;
    await b.c.locator('.cex-lead .link').click();
    await b.state('form');
    assert.deepEqual(b.errors, []);
    await b.done();
  });

  test('the card lays itself out by its own width: in a narrow column on a wide screen it stacks', async () => {
    const { page, c, state, fits, done } = await card('desktop', 'ko', { status: NONE });
    await state('form');
    const tops = () => c.locator('.cex-field').evaluateAll((xs) => xs.map((x) => Math.round(x.getBoundingClientRect().top)));
    let [a, b] = await tops();
    assert.equal(a, b, 'side by side when there is room');
    await page.evaluate(() => { document.querySelector('.cex-solo').style.maxWidth = '380px'; });
    [a, b] = await tops();
    assert.ok(b > a, 'stacked in a narrow column');
    await fits();
    await done();
  });

  test('on the demo server under test: a session it does not know is asked to log in, and nothing is kept', async () => {
    const o = await open('desktop', '?cexcard', { ...session, 'moa.lang': 'en' });
    await o.page.waitForSelector('.cex-card[data-state="login"]', { timeout: 15_000 });
    assert.equal(await o.page.locator('.cex-lead').innerText(), 'Log in with your wallet to connect.');
    const r = await o.page.evaluate(async () => { const x = await fetch('/api/cex/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); return [x.status, await x.json()]; });
    assert.deepEqual(r, [401, { ok: false, why: 'login' }]);
    assert.deepEqual(o.errors, []);
    await o.done();
  });
});
