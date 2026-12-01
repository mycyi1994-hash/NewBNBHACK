// Every screen loads with no page error and no sideways scroll, on a desktop and a phone; then the key flows.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, go, MAINNET_VAULT, noOverflow, open } from './helpers.mjs';

after(close);

const SCREENS = [
  { name: 'trade', ready: '.chart-card' },
  { name: 'agents', ready: '.market-page' },
  { name: 'build', ready: '.build-page' },
  { name: 'mine', ready: '.mine-page' },
];

for (const size of ['desktop', 'phone']) {
  describe(`screens at ${size} width`, () => {
    for (const s of SCREENS) {
      test(`${s.name} loads cleanly`, async () => {
        const { page, errors, done } = await open(size);
        await page.waitForSelector('.app', { timeout: 30_000 });
        if (s.name !== 'trade') await go(page, s.name);
        await page.waitForSelector(s.ready, { timeout: 30_000 });
        await page.waitForTimeout(1500);
        assert.deepEqual(errors, [], 'no page errors');
        assert.ok(await noOverflow(page), 'no horizontal overflow');
        await done();
      });
    }
    for (const [name, query, ready] of [['vault list', '?vault', '.vv-page'], ['one vault', `?vault=${MAINNET_VAULT}`, '.vv-top'], ['fees and risks', '?trust', '.trust-page']]) {
      test(`${name} page loads cleanly`, async () => {
        const { page, errors, done } = await open(size, query);
        await page.waitForSelector(ready, { timeout: 30_000 });
        await page.waitForTimeout(1500);
        assert.deepEqual(errors, []);
        assert.ok(await noOverflow(page));
        await done();
      });
    }
  });
}

describe('key flows', () => {
  test('the ready agent on My agents opens the hire sheet', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'mine');
    await page.locator('.slot.ready .btn-primary').click({ timeout: 60_000 });
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.ok(await page.locator('.modal .btn-primary.hire').isVisible(), 'the confirm button is there');
    assert.deepEqual(errors, []);
    await done();
  });

  test('the builder walks from the coin to the next step', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'build');
    await page.waitForSelector('.bd-steps li.now', { timeout: 30_000 });
    const first = await page.locator('.bd-steps li.now').innerText();
    await page.locator('.bd-nav .btn-primary').click({ timeout: 30_000 });
    await page.waitForTimeout(800);
    assert.notEqual(await page.locator('.bd-steps li.now').innerText(), first, 'the current step moved on');
    assert.equal(await page.locator('.bd-steps li.done').count(), 1);
    assert.deepEqual(errors, []);
    await done();
  });

  test('the LP studio opens from the entry under the columns', async () => {
    const { page, errors, done } = await open('desktop');
    await page.waitForSelector('.chart-card', { timeout: 30_000 });
    await page.locator('.segmented.venue button').nth(1).click();
    await page.locator('.hz-extra [data-entry="lp"]').click({ timeout: 60_000 });
    await page.waitForSelector('.lps', { timeout: 30_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('on HSKSwap at 1440x900 the chart keeps at least 38% of the window, and the panel under it stands whole down the page', async () => {
    const { page, done } = await open('desktop');
    await page.waitForSelector('.chart-card', { timeout: 30_000 });
    await page.locator('.segmented.venue button').nth(1).click();
    // The pool strip is folded behind its switch (round 9, F1): open it, so the chart is measured with it above.
    await page.locator('.pool-switch').click({ timeout: 30_000 });
    await page.waitForSelector('.pr', { timeout: 60_000 });
    // The pool's candles arrive a moment after its row (0.4 to 1.5 s measured): measure the chart once it is drawn.
    await page.waitForSelector('.chart-main', { timeout: 60_000 });
    await page.waitForTimeout(1000);
    const share = await page.evaluate(() => document.querySelector('.chart-main').getBoundingClientRect().height / window.innerHeight);
    // (changed on purpose in round 10, T2: the chart takes about 40% here so the first agent and its 맡기기 are above the fold; tests/ui/trade-r10.test.mjs)
    assert.ok(share >= 0.38, `chart share of the window ${share.toFixed(2)}`);
    // A short window: the panel is not a box with its own scroll; the page scrolls instead.
    const panel = await page.evaluate(() => { const b = document.querySelector('.tdock-body'); return { inner: b.scrollHeight - b.clientHeight, page: document.documentElement.scrollHeight - window.innerHeight }; });
    assert.ok(panel.inner <= 1, `the panel does not scroll inside itself (${panel.inner})`);
    assert.ok(panel.page > 100, `the page scrolls down to it (${panel.page})`);
    await done();
  });

  test('the market has its three tabs again, and the DEX | CEX switch changes sides', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    // (changed on purpose: the three tabs are back, as a tablist under the heading)
    assert.equal(await page.locator('.market-page .mp-tabs [role="tab"]').count(), 3);
    for (const name of ['market', 'people', 'start']) {
      await page.locator(`.mp-tabs [data-tab="${name}"]`).click();
      await page.waitForFunction((n) => document.querySelector('.mp-tabs [aria-selected="true"]')?.dataset.tab === n && document.querySelector('.market-page')?.dataset.tab === n, name, { timeout: 5_000 });
    }
    const sides = page.locator('.mp-venue button');
    assert.equal(await sides.count(), 2);
    for (const i of [1, 0]) {
      await sides.nth(i).click();
      await page.waitForFunction((k) => document.querySelectorAll('.mp-venue button')[k].getAttribute('aria-pressed') === 'true', i, { timeout: 5_000 });
      assert.match((await sides.nth(i).getAttribute('class')) ?? '', /\bon\b/);
    }
    assert.deepEqual(errors, []);
    await done();
  });

  test('the vault view reads a mainnet vault without logging in', async () => {
    const { page, errors, done } = await open('desktop', `?vault=${MAINNET_VAULT}`);
    await page.waitForSelector('.vv-rules', { timeout: 60_000 });
    assert.match(await page.locator('.vv-id').innerText(), /0x6A35/);
    await page.waitForSelector('.vv-events, .vv-empty', { timeout: 60_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('offline, "how is bitcoin?" gets a market answer, not a request for a goal', async () => {
    const { page, done } = await open('desktop');
    await page.waitForSelector('.moa-col textarea', { timeout: 30_000 });
    await page.waitForTimeout(3000);
    await page.fill('.moa-col textarea', 'how is bitcoin?');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.note-offline', { timeout: 30_000 });
    const last = page.locator('.note').last();
    assert.ok(await last.locator('.sky-card, table').count() > 0 || /bitcoin/i.test(await last.innerText()), 'answers about bitcoin');
    await done();
  });
});

describe('agent list', () => {
  test('the columns under the chart open with the default basket, and no lab agent stands in the long or mid-term column', async () => {
    const { page, errors, done } = await open('desktop');
    // 장기 and 중기 hold daily rules only; a lab agent can only be in 단기, after the others and wearing its mark.
    const rows = page.locator('.hz-col:not(.hz-combo):not([data-horizon="short"]) .hz-row[data-agent]');
    await rows.first().waitFor({ timeout: 120_000 });
    assert.match(await rows.first().innerText(), /Steady Basket/);
    const all = await rows.allInnerTexts();
    assert.ok(!all.some((x) => /1h|4h|Tempo/.test(x)), 'no lab agent in the picks');
    assert.equal(await page.locator('.hz-col:not([data-horizon="short"]) .hz-row.lab').count(), 0);
    for (const row of await page.locator('.hz-col[data-horizon="short"] .hz-row.lab').all()) assert.equal(await row.locator('.hz-lab').count(), 1, 'a lab row wears the lab mark');
    assert.deepEqual(errors, []);
    await done();
  });
});
