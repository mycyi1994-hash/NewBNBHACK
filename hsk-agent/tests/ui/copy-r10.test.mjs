// Round 10, team C: copy and consistency. Moa AI's calm state on the market page (no key or API talk, no dead
// button), the market's exchange strip, the 내 에이전트 page in demo (데모 badge, 예산, no green count), the builder
// (step labels, one baseline number, known strategies), the hire sheet under an invalid budget, the chat's chip per
// page, and the basket's one sentence in the chat. The demo server has no AI key, so Moa AI rests here for real.
// MOA_UI_SHOTS=<dir> saves screenshots.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BASE, close, firstRow, launch, noOverflow, openAt } from './helpers.mjs';

after(close);
const shots = process.env.MOA_UI_SHOTS;
const DESK = { width: 1210, height: 935 };
/** Go to a screen by its address (works in either language and at any width). */
const go = async (page, screen) => { await page.evaluate((h) => { location.hash = h; }, { agents: 'market', mine: 'mine', build: 'build' }[screen]); };

/** A page in a language with no stubbed Moa AI (it rests: this server has no key) and, optionally, agents already hired. */
async function plain(viewport, lang, hired = null) {
  const ctx = await (await launch()).newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '/');
  await page.evaluate(({ lang, hired }) => {
    localStorage.clear(); localStorage.setItem('moa.lang', lang); localStorage.setItem('moa.level', 'some');
    if (hired) localStorage.setItem('moa.hired.v1', JSON.stringify(hired));
  }, { lang, hired });
  await page.goto(BASE + '/');
  return { page, errors, done: () => ctx.close() };
}
const NOW = Date.now(), HOUR = 3_600_000;
const mk = (id, rule, base, o = {}) => ({
  id, createdAt: NOW - 20 * HOUR, source: { type: 'market', agentId: `${rule}-${base}USDT-PERPETUAL`, kind: 'position', rule, base }, asset: base,
  perBuyUsd: o.per ?? 10, budgetUsd: o.budget ?? 100, mode: 'ask', paused: !!o.paused, fired: [], fills: [], log: [{ at: NOW - 20 * HOUR, k: 'hired', to: { perBuyUsd: o.per ?? 10, budgetUsd: o.budget ?? 100 } }],
});

describe('Moa AI on the market page while it rests (C4)', () => {
  for (const lang of ['ko', 'en']) {
    test(`the calm state, as in the dock: no AI key, no API path, no disabled button (${lang})`, async () => {
      const { page, errors, done } = await plain(DESK, lang);
      await go(page, 'agents');
      const card = page.locator('.aip-card');
      await card.waitFor({ timeout: 60_000 });
      const text = await card.innerText();
      assert.doesNotMatch(text, /AI 키|AI key|AI 연결 필요|AI connection needed|\/api\/|고용/);
      assert.equal(await card.locator('.mp-live').innerText(), lang === 'ko' ? '지금은 판단을 쉬어요' : 'not deciding now');
      assert.match(await card.locator('.aip-wait').innerText(), lang === 'ko' ? /이 서버에서는 쉬고 있어요|마지막 판단/ : /Resting on this server|Last decision/);
      assert.equal(await card.locator('button:disabled').count(), 0, 'no dead button');
      assert.equal(await card.locator('.mc-foot button').count(), 1, 'only its record');
      await card.locator('.mc-foot button').click();
      const log = page.locator('.aip-log');
      await log.waitFor({ timeout: 10_000 });
      const sub = await log.locator('.aip-log-sub').innerText();
      assert.doesNotMatch(sub, /\/api\/|AI 키|AI key/, sub);
      assert.match(await log.locator('.aip-log-raw').getAttribute('href'), /^\/api\/ai\/decisions\?asset=(BTC|ETH|HSK)$/, 'the raw record is a link, not words');
      if (shots) await page.screenshot({ path: join(shots, `c10-ai-market-${lang}.png`), fullPage: false });
      assert.deepEqual(errors, []);
      await done();
    });
  }
});

describe('내 에이전트 page in demo (C6)', () => {
  for (const [lang, w] of [['ko', { badge: '데모', count: '데모 2개', ring: '예산', line: /^주문을 보내지 않아요\.$/ }], ['en', { badge: 'Demo', count: '2 in the demo', ring: 'Budget', line: /^Orders are not sent\.$/ }]]) {
    test(`the 데모 badge and line, "예산", no green count, the dock's status words (${lang})`, async () => {
      const { page, errors, done } = await plain(DESK, lang, [mk('h-basket', 'basket', 'BTC', { budget: 100 }), mk('h-dual', 'dualMom', 'BTC', { paused: true })]);
      await page.locator('.tdock .md-row').first().waitFor({ timeout: 60_000 });
      // the paused one: its words do not change while the page is read (the basket may ask to buy at any moment)
      const dockSt = await page.locator('.tdock .md-row[data-hired="h-dual"] .st-pill').innerText();
      await go(page, 'mine');
      await page.locator('.mine-page .pf').waitFor({ timeout: 30_000 });
      const pf = page.locator('.mine-page .pf');
      assert.equal(await pf.locator('.fork-badge').innerText(), w.badge);
      assert.equal(await pf.locator('.pf-live').innerText(), w.count);
      assert.equal(await pf.locator('.pf-live.on').count(), 0, 'no green "running" in demo');
      // Copy sweep (changed on purpose): the portfolio wears the 데모 badge; that nothing is sent is said once on the
      // page, in the vault card, not again beside the ring.
      assert.equal(await pf.locator('.pf-demo').count(), 0);
      assert.match(await page.locator('.mine-page .vc-demo').innerText(), w.line);
      assert.equal(await pf.locator('.pf-center > small').innerText(), w.ring);
      assert.equal(await page.locator('.mine-page .slot[data-hired="h-dual"] .st-pill').innerText(), dockSt, 'the same status words as the tab under the chart');
      assert.equal(await page.locator('.mine-page .slot[data-hired="h-dual"] .st-pill.off').count(), 1, 'and the same pill');
      assert.equal(await page.locator('.mine-page .run-pill').count(), 0, 'no second, green "실행 중"');
      assert.ok(await noOverflow(page));
      if (shots) await page.screenshot({ path: join(shots, `c10-mine-${lang}.png`), fullPage: true });
      assert.deepEqual(errors, []);
      await done();
    });
  }
});

describe('the builder (C3)', () => {
  test('every step has its label, the start says "잘 알려진 전략", and the coin card and the baseline card give one number', async () => {
    const { page, errors, done } = await plain(DESK, 'ko');
    await go(page, 'build');
    const labels = page.locator('.bd-steps li b');
    await labels.first().waitFor({ timeout: 30_000 });
    assert.deepEqual(await labels.allInnerTexts(), ['코인', '시작', '규칙', '저장']);
    for (const b of await labels.all()) assert.ok((await b.boundingBox())?.width > 10, 'each label is shown');
    // one baseline: the BTC card and the "line to beat" card read the same closed daily candles
    await page.waitForFunction(() => /%/.test(document.querySelector('.bd-coin.on .bd-coin-foot b')?.textContent ?? '') && /%/.test(document.querySelector('.bd-proof .bd-big em')?.textContent ?? ''), null, { timeout: 60_000 });
    assert.equal(await page.locator('.bd-coin.on .bd-coin-foot b').innerText(), await page.locator('.bd-proof .bd-big em').innerText());
    await page.locator('.bd-nav .btn-primary').click();
    assert.equal(await page.locator('.bd-modes button').first().innerText(), '잘 알려진 전략에서 시작');
    assert.doesNotMatch(await page.locator('.build-page').innerText(), /검증된/);
    if (shots) await page.screenshot({ path: join(shots, 'c10-build-ko.png') });
    assert.deepEqual(errors, []);
    await done();
  });
  test('at phone width the four labels still fit', async () => {
    const { page, errors, done } = await plain({ width: 390, height: 844 }, 'ko');
    await go(page, 'build');
    await page.locator('.bd-steps li b').first().waitFor({ timeout: 30_000 });
    for (const b of await page.locator('.bd-steps li b').all()) assert.equal(await b.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.clientWidth > 0), true, 'whole, not cut');
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the hire sheet and the chat (C2, C9)', () => {
  test('an invalid budget shows no past result worked out for another budget', async () => {
    const { page, errors, done } = await openAt(DESK, 'ko');
    await firstRow(page);
    const row = page.locator('.hz-col .hz-row[data-agent]:not([data-agent^="basket-"]):not([data-agent^="daily-"]) .hz-act').first();
    await row.click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.modal .hire-sub')].some((el) => /다시 계산/.test(el.textContent)), null, { timeout: 30_000 }).catch(() => undefined);
    await page.locator('#hire-budget').fill('abc');
    await page.waitForTimeout(500);
    const subs = await page.locator('.modal .hire-sub').allInnerTexts();
    assert.ok(!subs.some((x) => /다시 계산/.test(x)), subs.join(' | '));
    assert.deepEqual(errors, []);
    await done();
  });
  test('the chat chip names the page: the risks page and the vault page are not "내 에이전트"', async () => {
    const { page, errors, done } = await plain(DESK, 'ko');
    await page.locator('.ctx-chip').waitFor({ timeout: 30_000 });
    await page.goto(BASE + '/?trust');
    await page.waitForFunction(() => document.querySelector('.ctx-chip')?.textContent?.includes('수익 구조와 위험'), null, { timeout: 30_000 });
    await page.goto(BASE + '/?vault');
    await page.waitForFunction(() => document.querySelector('.ctx-chip')?.textContent?.includes('금고 보기'), null, { timeout: 30_000 });
    assert.deepEqual(errors, []);
    await done();
  });
  test('asked how often the basket trades, the chat says what its card says', async () => {
    const { page, errors, done } = await plain(DESK, 'ko', [mk('h-basket', 'basket', 'BTC', { budget: 100, per: 100 })]);
    const box = page.locator('.compose textarea, .moa-compose textarea, textarea').first();
    await box.waitFor({ timeout: 30_000 });
    await box.fill('든든 바구니 매주 사게 해줘');
    await box.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.note-text')].some((el) => /한 달에 한 번 보고, 비중이 25%p 넘게 바뀔 때만 사고팔아요/.test(el.textContent)), null, { timeout: 30_000 });
    assert.doesNotMatch(await page.locator('.feed').innerText(), /하루에 한 번, 캔들이 닫힐 때/);
    if (shots) await page.screenshot({ path: join(shots, 'c10-chat-basket-ko.png') });
    assert.deepEqual(errors, []);
    await done();
  });
});
