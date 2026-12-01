// The trade screen and the shell (round 10, team T):
//  - the first agent with its 맡기기 stands whole in the first screen at 1440x900 and on a 390x844 phone (over the tab bar);
//  - switching the coin under an open agent opens the same rule on the new coin (never the old coin's agent);
//  - 자세히 from the market's DEX strategies opens on the HSKSwap chart; ✕ and Back return to the market with the tab and
//    coin picked by hand (the market was unmounted for a frame and came back on its first tab);
//  - #trade?agent=<id> opens that agent; the address follows the agent open, so Forward opens it again;
//  - on a phone Back closes the chat sheet and a sheet first, and moving to another tab closes the chat sheet;
//  - prices do not roll up from zeros on first paint.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, close, launch } from './helpers.mjs';

after(close);

async function openAt(viewport, path = '/#trade', lang = 'ko') {
  const ctx = await (await launch()).newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '/');
  await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('moa.lang', l); localStorage.setItem('moa.level', 'some'); }, lang);
  await page.goto('about:blank');
  await page.goto(BASE + path);
  return { page, errors, done: () => ctx.close() };
}
const firstRow = (page) => page.locator('.hz-row[data-agent]:not(.ai)').filter({ has: page.locator('.hz-act:not([disabled])') }).first();
const sheetOpen = (page) => page.evaluate(() => document.querySelector('.app').classList.contains('moa-open'));

describe('the first agent above the fold', () => {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    test(`${w}x${h}: the first agent and its 맡기기 are whole in the first screen`, async () => {
      const { page, errors, done } = await openAt({ width: w, height: h });
      await firstRow(page).waitFor({ timeout: 180_000 });
      await page.waitForTimeout(800);
      const fold = await page.evaluate(() => { const bar = [...document.querySelectorAll('.tabbar')].find((x) => x.getClientRects().length && getComputedStyle(x).display !== 'none'); return bar ? bar.getBoundingClientRect().top : innerHeight; });
      const row = await firstRow(page).boundingBox(), act = await firstRow(page).locator('.hz-act').boundingBox();
      assert.ok(row.y > 0 && row.y + row.height <= fold, `the first agent row ends at ${Math.round(row.y + row.height)}, the fold is at ${Math.round(fold)}`);
      assert.ok(act.y + act.height <= fold, '맡기기 too');
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll');
      // The chart keeps a real size.
      const chart = await page.locator('.chart-main').boundingBox();
      assert.ok(chart.height >= (w < 600 ? 200 : 300), `the chart is ${Math.round(chart.height)}px tall`);
      // On a phone the list sits inside its card (the panel kept a desktop height there and the list ran outside it).
      if (w < 600) {
        const card = await page.locator('.trade-main').boundingBox(), list = await page.locator('.hz-grid').boundingBox();
        assert.ok(list.y + list.height <= card.y + card.height + 1, 'the list is inside the card');
      }
      assert.deepEqual(errors, []);
      await done();
    });
  }
});

describe('one agent open on the trade screen', () => {
  test('#trade?agent= opens it; switching the coin opens the same rule on that coin, and the address follows', async () => {
    const { page, errors, done } = await openAt({ width: 1210, height: 935 }, '/#trade?agent=smart-BTC');
    await page.waitForSelector('.bt-chip', { timeout: 180_000 });
    assert.match(await page.locator('.pair-name').first().innerText(), /WBTC/);
    const name = await page.locator('.bt-chip b').innerText();
    await page.locator('.coin-switch button').filter({ hasText: 'ETH' }).click();
    await page.waitForFunction(() => location.hash === '#trade?agent=smart-ETH', null, { timeout: 60_000 });
    await page.waitForSelector('.bt-chip', { timeout: 60_000 });
    assert.equal(await page.locator('.bt-chip b').innerText(), name, 'the same rule');
    assert.match(await page.locator('.pair-name').first().innerText(), /WETH/, 'on the ETH chart');
    // Closing it: plain #trade.
    await page.locator('.bt-chip .icon-btn').last().click();
    await page.waitForFunction(() => location.hash === '#trade', null, { timeout: 5_000 });
    assert.equal(await page.locator('.bt-chip').count(), 0);
    assert.deepEqual(errors, []);
    await done();
  });

  test('자세히 from DEX strategies stays on HSKSwap; ✕ and Back keep the tab and coin picked by hand; Forward opens it again', async () => {
    const { page, errors, done } = await openAt({ width: 1210, height: 935 });
    await page.waitForSelector('.chart-card', { timeout: 60_000 });
    await page.locator('.nav-item').filter({ hasText: '에이전트 마켓' }).click();
    await page.waitForSelector('.market-page');
    await page.locator('.mp-tabs [data-tab="market"]').click();
    await page.locator('.mp-coins [data-coin="ETH"]').click();
    await page.locator('.mp-list .mc[data-agent] .mp-run').first().waitFor({ timeout: 180_000 });
    const state = () => page.evaluate(() => ({ tab: document.querySelector('.mp-tabs [aria-selected="true"]')?.dataset.tab, coin: document.querySelector('.mp-coins [aria-pressed="true"]')?.dataset.coin, venue: document.querySelector('.market-page')?.dataset.venue }));
    const was = await state();
    assert.deepEqual(was, { tab: 'market', coin: 'ETH', venue: 'dex' });
    const id = await page.locator('.mp-list .mc[data-agent]').first().getAttribute('data-agent');
    await page.locator('.mp-list .mc[data-agent] .mp-run').first().click();
    await page.waitForSelector('.bt-chip', { timeout: 60_000 });
    assert.match(await page.locator('.segmented.venue button[aria-selected="true"]').innerText(), /DEX/, 'the HSKSwap side, not the exchange');
    assert.match(await page.locator('.pair-name').first().innerText(), /WETH\/USDT/);
    assert.equal(new URL(page.url()).hash, `#trade?agent=${id}`);
    await page.locator('.bt-chip .icon-btn').last().click();
    await page.waitForSelector('.market-page', { timeout: 10_000 });
    await page.waitForTimeout(400);
    assert.deepEqual(await state(), was, '✕: the same tab, coin and side');
    await page.locator('.mp-list .mc[data-agent] .mp-run').first().click();
    await page.waitForSelector('.bt-chip', { timeout: 60_000 });
    await page.goBack();
    await page.waitForSelector('.market-page', { timeout: 10_000 });
    await page.waitForTimeout(400);
    assert.deepEqual(await state(), was, 'Back: the same tab, coin and side');
    await page.goForward();
    await page.waitForSelector('.bt-chip', { timeout: 60_000 });
    assert.equal(new URL(page.url()).hash, `#trade?agent=${id}`, 'Forward opens the agent again');
    // From the exchange side, the exchange chart.
    await page.goBack();
    await page.waitForSelector('.market-page', { timeout: 10_000 });
    await page.locator('.mp-venue [data-venue="cex"]').click();
    await page.locator('.mp-list .mc[data-agent] .mp-run').first().click();
    await page.waitForSelector('.bt-chip', { timeout: 60_000 });
    assert.match(await page.locator('.segmented.venue button[aria-selected="true"]').innerText(), /CEX/);
    assert.match(new URL(page.url()).hash, /&side=cex$/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('phone: Back closes what is on top first', () => {
  test('the chat sheet and the hire sheet close on Back; a tab change closes the chat sheet', async () => {
    const { page, errors, done } = await openAt({ width: 390, height: 844 });
    await firstRow(page).waitFor({ timeout: 180_000 });
    await page.locator('.tab').filter({ hasText: 'Moa' }).click();
    await page.waitForFunction(() => document.querySelector('.app').classList.contains('moa-open'));
    await page.goBack();
    await page.waitForTimeout(500);
    assert.equal(await sheetOpen(page), false, 'Back closed the chat sheet');
    assert.match(page.url(), /#trade$/, 'and stayed on the screen');
    await page.locator('.tab').filter({ hasText: 'Moa' }).click();
    await page.waitForFunction(() => document.querySelector('.app').classList.contains('moa-open'));
    await page.locator('.tab').filter({ hasText: '내 에이전트' }).click({ force: true });
    await page.waitForSelector('.mine-page', { timeout: 10_000 });
    assert.equal(await sheetOpen(page), false, 'the chat sheet does not cover the new screen');
    await page.locator('.tab').filter({ hasText: '트레이드' }).click();
    await firstRow(page).waitFor({ timeout: 60_000 });
    await firstRow(page).locator('.hz-act').click();
    await page.waitForSelector('.modal');
    await page.goBack();
    await page.waitForSelector('.modal', { state: 'detached', timeout: 5_000 });
    assert.match(page.url(), /#trade$/);
    // Closed by its own ✕, the sheet takes its step back off: the next Back is a real move.
    await firstRow(page).locator('.hz-act').click();
    await page.waitForSelector('.modal');
    await page.locator('.modal-head .icon-btn').click();
    await page.waitForTimeout(400);
    await page.goBack();
    await page.waitForSelector('.mine-page', { timeout: 10_000 });
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('prices on first paint', () => {
  test('the first price is drawn at its digits, not rolled up from zeros', async () => {
    const { page, errors, done } = await openAt({ width: 1210, height: 935 });
    // Read the digit columns the moment a price appears: every column already stands at its own digit.
    const seen = await page.waitForFunction(() => {
      const rn = document.querySelector('.mh-main .last .rn');
      if (!rn) return null;
      const label = rn.getAttribute('aria-label') ?? '';
      const drawn = [...rn.children].map((c) => {
        const col = c.querySelector('.rn-col');
        return col ? String(Math.round(-parseFloat(col.style.transform.replace(/[^0-9.-]/g, '')) / 10)) : c.textContent;
      }).join('');
      return { label, drawn };
    }, null, { timeout: 90_000, polling: 16 }).then((h) => h.jsonValue());
    assert.equal(seen.drawn, seen.label, `drawn "${seen.drawn}" for "${seen.label}"`);
    assert.deepEqual(errors, []);
    await done();
  });
});
