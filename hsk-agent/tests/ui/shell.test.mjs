// The first screen, the app shell and the flows (round 9, team F):
//  - at 1210x935 in Korean the promise line and the first agents with an enabled 맡기기 are in the first screen; the
//    HSKSwap chart is the default; the pool strip is folded behind its switch;
//  - the mouse wheel over the chart scrolls the page; Ctrl + wheel, or the wheel after a click into the chart, zooms it;
//  - every screen has an address (#market, #mine, #build, #trade): Back and Forward move between them, a reload lands on
//    the one that was open, ?vault= still opens a vault, and the sidebar's vault opens the real vault when logged out;
//  - the market's 자세히 → ✕ comes back to the market with its tab, filter and scroll;
//  - the hire sheet does not hire on an empty or zero budget, says why, and says the budget in won;
//  - pause, resume and new amounts each say so in a toast; the phone's More sheet; logging in without a wallet;
//    the builder's saved agents can be hired (the save button no longer narrates where it is stored).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, close, go, launch, noOverflow, open } from './helpers.mjs';

after(close);

const SHOWCASE = '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6';
const OWNER_SIZE = { width: 1210, height: 935 };

/** A page at a window size and language, with storage set before the app starts. */
async function openAt(viewport, lang = 'ko', storage = {}, path = '/') {
  const ctx = await (await launch()).newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '/');
  await page.evaluate((s) => { localStorage.clear(); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, { 'moa.lang': lang, 'moa.level': 'some', ...storage });
  // A new document even when only the hash differs (a hash change alone keeps the app as it was loaded).
  await page.goto('about:blank');
  await page.goto(BASE + path);
  return { page, errors, done: () => ctx.close() };
}
const firstHire = (page) => page.locator('.hz-row[data-agent] .hz-act:not([disabled])').first();

describe('the first screen at 1210x935', () => {
  test('in Korean: the promise, the HSKSwap chart and the first agents with 맡기기 are all in view without scrolling', async () => {
    const { page, errors, done } = await openAt(OWNER_SIZE);
    await firstHire(page).waitFor({ timeout: 120_000 });
    await page.waitForTimeout(800);
    const promise = await page.locator('.topbar .promise').boundingBox();
    assert.ok(promise && promise.y >= 0 && promise.y + promise.height <= 70, 'the promise is in the top bar');
    assert.equal(await page.locator('.topbar .promise-text').innerText(), '에이전트에게 맡기면, 내 금고에서 정해 둔 만큼만 대신 사고팔아요');
    assert.match(await page.locator('.topbar .promise-vault').innerText(), /실제 금고 보기 · 직접 시험/);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    const hire = await firstHire(page).boundingBox();
    assert.ok(hire && hire.y > 0 && hire.y + hire.height <= OWNER_SIZE.height, `the first enabled 맡기기 stands whole in the first screen (${hire && Math.round(hire.y + hire.height)} of ${OWNER_SIZE.height})`);
    // Moa trades on HSKSwap: that chart is first; the pool strip waits behind its switch.
    assert.match(await page.locator('.segmented.venue button[aria-selected="true"]').innerText(), /DEX/);
    assert.equal(await page.locator('.pr').count(), 0, 'the pool strip is folded');
    await page.locator('.pool-switch').click();
    await page.waitForSelector('.pr', { timeout: 30_000 });
    assert.equal(await page.locator('.pool-switch').getAttribute('aria-pressed'), 'true');
    await page.locator('.pool-switch').click();
    await page.waitForSelector('.pr', { state: 'detached', timeout: 5_000 });
    // The exchange side is one press away and is remembered.
    await page.locator('.segmented.venue button').first().click();
    await page.waitForSelector('.mk-trigger', { timeout: 30_000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('moa.venue')), 'cex');
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });

  test('the tall window and the phone keep their layouts', async () => {
    for (const [size, lang] of [[{ width: 2000, height: 1100 }, 'ko'], [{ width: 390, height: 844 }, 'ko']]) {
      const { page, errors, done } = await openAt(size, lang);
      await page.waitForSelector('.chart-main', { timeout: 60_000 });
      await page.waitForTimeout(800);
      assert.ok(await noOverflow(page), `${size.width}: no sideways scroll`);
      const share = await page.evaluate(() => document.querySelector('.chart-main').getBoundingClientRect().height / window.innerHeight);
      assert.ok(share >= 0.25, `${size.width}: the chart keeps its room (${share.toFixed(2)})`);
      if (size.width < 1000) assert.ok(await page.locator('.promise-phone').isVisible(), 'the promise is over the chart on a phone');
      assert.deepEqual(errors, []);
      await done();
    }
  });
});

describe('the wheel over the chart', () => {
  test('scrolls the page; Ctrl + wheel zooms; after a click the wheel zooms until the pointer leaves', async () => {
    const { page, errors, done } = await openAt(OWNER_SIZE);
    await page.waitForSelector('.chart-wrap[data-bars]', { timeout: 60_000 });
    await page.waitForTimeout(1000);
    const bars = () => page.locator('.chart-wrap').getAttribute('data-bars').then(Number);
    const centre = async () => { const b = await page.locator('.chart-main').boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    let c = await centre();
    await page.mouse.move(c.x, c.y);
    const before = await bars();
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => window.scrollY > 100, null, { timeout: 5_000 });
    assert.equal(await bars(), before, 'the plain wheel does not zoom');
    assert.ok(await page.locator('.chart-wheel-hint').isVisible(), 'the first time, a hint says how to zoom');
    // Ctrl + wheel: the chart zooms out and the page stays.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    c = await centre();
    await page.mouse.move(c.x, c.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 200);
    await page.keyboard.up('Control');
    await page.waitForTimeout(300);
    const out = await bars();
    assert.ok(out > before + 1, `Ctrl + wheel zoomed out (${before} → ${out})`);
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'and the page did not move');
    // A click into the chart: the plain wheel zooms (in) until the pointer leaves the chart.
    await page.mouse.click(c.x, c.y);
    assert.equal(await page.locator('.chart-wrap').getAttribute('data-wheel'), 'chart');
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(300);
    assert.ok(await bars() < out - 1, 'the wheel zoomed in after the click');
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await page.mouse.move(c.x, 10);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.chart-wrap').getAttribute('data-wheel'), 'page');
    const now = await bars();
    await page.mouse.move(c.x, c.y);
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => window.scrollY > 100, null, { timeout: 5_000 });
    assert.equal(await bars(), now, 'after leaving, the wheel scrolls the page again');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('addresses, Back and Forward', () => {
  test('each screen has its own address; Back and Forward move between them; a reload lands on the one open', async () => {
    const { page, errors, done } = await open('desktop');
    await page.waitForSelector('.chart-card', { timeout: 30_000 });
    await go(page, 'agents');
    assert.match(page.url(), /#market$/);
    await go(page, 'mine');
    assert.match(page.url(), /#mine$/);
    await page.goBack();
    await page.waitForSelector('.market-page', { timeout: 10_000 });
    await page.goBack();
    await page.waitForSelector('.chart-card', { timeout: 10_000 });
    await page.goForward();
    await page.waitForSelector('.market-page', { timeout: 10_000 });
    await page.goForward();
    await page.waitForSelector('.mine-page', { timeout: 10_000 });
    await page.reload();
    await page.waitForSelector('.mine-page', { timeout: 30_000 });
    assert.match(page.url(), /#mine$/);
    assert.equal(await page.locator('.nav-item[aria-current="page"]').innerText(), 'My agents');
    // ?vault= keeps opening a vault; leaving it drops the address.
    await page.goto(`${BASE}/?vault=${SHOWCASE}`);
    await page.waitForSelector('.vv-top', { timeout: 30_000 });
    await go(page, 'agents');
    assert.equal(new URL(page.url()).search, '');
    assert.deepEqual(errors, []);
    await done();
  });

  test('logged out, the sidebar vault is a button that opens the real vault, to look inside and test', async () => {
    const { page, errors, done } = await openAt(OWNER_SIZE);
    const btn = page.locator('button.vault-mini');
    await btn.waitFor({ timeout: 30_000 });
    assert.match(await btn.innerText(), /실제 금고 둘러보기/);
    await btn.click();
    await page.waitForSelector('.vv-top', { timeout: 30_000 });
    assert.equal(new URL(page.url()).searchParams.get('vault'), SHOWCASE);
    assert.equal(await btn.getAttribute('aria-current'), 'page');
    await page.goBack();
    await page.waitForSelector('.chart-card', { timeout: 10_000 });
    // The line under the promise goes to the same vault.
    await page.locator('.topbar .promise-vault').click();
    await page.waitForSelector('.vv-top', { timeout: 30_000 });
    assert.equal(new URL(page.url()).searchParams.get('vault'), SHOWCASE);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the market and back', () => {
  test('자세히 opens the agent on the trade screen; ✕ comes back to the market with its tab, coin and scroll', async () => {
    // A shorter window: the marketplace is short since round 9 (two control rows, compact cards), and this needs a list to scroll.
    const { page, errors, done } = await open('desktop', '', {}, { viewport: { width: 1440, height: 560 } });
    await page.waitForSelector('.chart-card', { timeout: 30_000 });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('moa:market', { detail: { tab: 'market', filter: { coin: 'ETH' } } })));
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 120_000 });
    const state = () => page.evaluate(() => ({ tab: document.querySelector('.mp-tabs [aria-selected="true"]')?.dataset.tab, coin: document.querySelector('.mp-coins [aria-pressed="true"]')?.dataset.coin }));
    const was = await state();
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(300);
    const y = await page.evaluate(() => window.scrollY);
    assert.ok(y > 50, `the list was scrolled (${y})`);
    // The first 자세히 on screen now.
    const n = await page.locator('.mp-list .mc[data-agent] .mp-run').evaluateAll((xs) => xs.findIndex((x) => { const r = x.getBoundingClientRect(); return r.top > 80 && r.bottom < innerHeight; }));
    assert.ok(n >= 0, 'a 자세히 is on screen');
    // Pressed where it is, as a person would: Playwright's own click may first scroll the button further into view on
    // a busy machine, and the scroll the market keeps is then that one, not the one measured above.
    await page.locator('.mp-list .mc[data-agent] .mp-run').nth(n).evaluate((b) => b.click());
    await page.waitForSelector('.bt-chip', { timeout: 60_000 });
    await page.locator('.bt-chip .icon-btn').last().click();
    await page.waitForSelector('.market-page', { timeout: 10_000 });
    await page.waitForTimeout(400);
    assert.deepEqual(await state(), was, 'the same tab and coin');
    const back = await page.evaluate(() => window.scrollY);
    assert.ok(Math.abs(back - y) < 40, `the same scroll (${y} → ${back})`);
    assert.match(page.url(), /#market$/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the hire sheet budget', () => {
  test('an empty field, 0 or too much does not hire and says why; the budget is said in won', async () => {
    const { page, errors, done } = await openAt(OWNER_SIZE);
    await firstHire(page).click({ timeout: 120_000 });
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    const hire = page.locator('.modal .btn-primary.hire');
    assert.equal(await page.locator('.modal .hire-won').innerText(), '≈ 14만원', '$100 in won');
    for (const [typed, words] of [['', '$1 이상 넣어 주세요'], ['0', '$1 이상 넣어 주세요'], ['99999999', '$1,000,000 이하로 넣어 주세요']]) {
      await page.fill('#hire-budget', typed);
      await page.waitForFunction(() => document.querySelector('.modal .btn-primary.hire')?.disabled, null, { timeout: 5_000 }).catch(async () => assert.fail(`"${typed}": 맡기기 waits (field "${await page.inputValue('#hire-budget')}", said ${JSON.stringify(await page.locator('.modal .hire-bad').allInnerTexts())}, sheet ${await page.locator('.modal-head').innerText()})`));
      assert.equal(await page.locator('.modal .hire-bad').first().innerText(), words);
      // Leaving the field keeps what was typed (it does not quietly go back to $100).
      await page.locator('.modal-head').click();
      await page.waitForTimeout(200);
      assert.equal(await page.inputValue('#hire-budget'), typed);
      assert.ok(await hire.isDisabled());
    }
    await page.fill('#hire-budget', '50');
    assert.equal(await page.locator('.modal .hire-bad').count(), 0);
    assert.equal(await page.locator('.modal .hire-won').innerText(), '≈ 7만원');
    await page.waitForFunction(() => !document.querySelector('.modal .btn-primary.hire')?.disabled, null, { timeout: 5_000 });
    await hire.click();
    await page.waitForSelector('.modal', { state: 'detached', timeout: 10_000 });
    const hired = await page.evaluate(() => JSON.parse(localStorage.getItem('moa.hired.v1') ?? '[]'));
    assert.equal(hired.length, 1);
    assert.equal(hired[0].budgetUsd, 50, 'hired at the amount on screen, not at the $100 it opened on');
    assert.match(await page.locator('.toast').first().innerText(), /맡겼어요/);
    assert.equal(await page.locator('.toast.info').count(), 0);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('toasts and the shell', () => {
  const NOW = Date.now();
  const agent = { id: 'h1', createdAt: NOW - 3_600_000, source: { type: 'market', agentId: 'basket-BTCUSDT-PERPETUAL', kind: 'position', rule: 'basket', base: 'BTC' }, asset: 'BTC', perBuyUsd: 10, budgetUsd: 100, mode: 'ask', paused: false, fired: [], fills: [], log: [{ at: NOW - 3_600_000, k: 'hired', to: { perBuyUsd: 10, budgetUsd: 100 } }] };

  test('pause, resume and new amounts each say so in one toast', async () => {
    // Paused at first: while it is paused it asks nothing, so its row keeps its plain buttons for the change of amounts.
    const { page, errors, done } = await open('desktop', '', { 'moa.hired.v1': JSON.stringify([{ ...agent, paused: true }]) });
    const toast = (re) => page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((x) => new RegExp(src).test(x.textContent)), re.source, { timeout: 5_000 });
    await page.locator('.tdock-tabs [role=tab]').filter({ hasText: 'My agents' }).click({ timeout: 60_000 });
    await page.locator('.md-row[data-hired="h1"] .md-resume').click({ timeout: 30_000 });
    await toast(/working again/);
    await page.locator('.md-row[data-hired="h1"] .md-pause').click({ timeout: 10_000 });
    await toast(/paused/);
    await page.locator('.md-row[data-hired="h1"] .md-edit').click({ timeout: 10_000 });
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    await page.fill('#hire-budget', '60');
    await page.locator('.modal .btn-primary').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((x) => /settings changed/.test(x.textContent)), null, { timeout: 5_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('phone: More holds making an agent, fees and risks, the vault and the language', async () => {
    const { page, errors, done } = await openAt({ width: 390, height: 844 });
    await page.locator('.tab[data-tab="more"]').click({ timeout: 30_000 });
    await page.waitForSelector('.modal .more-list', { timeout: 5_000 });
    assert.deepEqual((await page.locator('.more-row b').allInnerTexts()).map((x) => x.trim()), ['에이전트 만들기', '수익 구조와 위험', '실제 금고 둘러보기']);
    await page.locator('.more-lang button', { hasText: 'English' }).click();
    await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5_000 });
    await page.locator('.more-row', { hasText: 'Make an agent' }).click();
    await page.waitForSelector('.build-page', { timeout: 30_000 });
    assert.match(page.url(), /#build$/);
    await page.locator('.tab[data-tab="more"]').click();
    await page.locator('.more-row', { hasText: 'Look inside a real vault' }).click();
    await page.waitForSelector('.vv-top', { timeout: 30_000 });
    assert.equal(new URL(page.url()).searchParams.get('vault'), SHOWCASE);
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });

  test('logging in without a wallet says what logging in changes, and the demo goes on without one', async () => {
    const { page, errors, done } = await openAt(OWNER_SIZE);
    await page.locator('.acct-login').click({ timeout: 30_000 });
    await page.waitForSelector('.acct-pop.note', { timeout: 10_000 });
    assert.equal(await page.locator('.acct-why small').innerText(), '로그인하면');
    // Copy sweep (changed on purpose): two reasons; the third ("the vault keeps the limits") was stacked reassurance.
    assert.deepEqual(await page.locator('.acct-why li').allInnerTexts(), ['내 금고가 생겨요', '실제로 거래해요']);
    await page.locator('.acct-demo').click();
    await page.waitForSelector('.acct-pop.note', { state: 'detached', timeout: 5_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('the builder: a saved agent can be hired from its row', async () => {
    const made = [{ id: 'm1', name: 'ETH trend', market: 'ETHUSDT-PERPETUAL', buy: [{ a: { k: 'price' }, op: 'above', b: { k: 'sma', n: 200 } }], sell: [{ a: { k: 'price' }, op: 'below', b: { k: 'sma', n: 200 } }], createdAt: 1 }];
    const { page, errors, done } = await openAt(OWNER_SIZE, 'ko', { 'moa.made.v1.guest': JSON.stringify(made) }, '/#build');
    await page.waitForSelector('.bd-mine-list li', { timeout: 30_000 });
    await page.locator('.bd-mine-list li .bd-hire').click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 60_000 });
    assert.match(await page.locator('.modal-head').innerText(), /ETH trend/);
    assert.deepEqual(errors, []);
    await done();
  });
});
