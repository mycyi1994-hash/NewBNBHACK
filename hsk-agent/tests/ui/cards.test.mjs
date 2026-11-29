// The v2 cards, lists and detail view (src/Perf.tsx): the agent's own money as the hero with just holding under it,
// one page-level period, the market grouped by tier with no ranks, and a detail view whose extra numbers stay closed
// under "More".
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, go, open, settled } from './helpers.mjs';

after(close);

describe('cards and lists', () => {
  test('a market card leads with money and holding under it, and the period switch drives every card', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    const card = page.locator('.mp-grid .mc:not(.mp-skel)').first();
    await card.waitFor({ timeout: 90_000 });
    await settled(page);   // the amount has finished counting up
    assert.match(await card.locator('.pf-hero > b').innerText(), /^\$[\d,]+/, 'the hero is money');
    assert.match(await card.locator('.pf-hold').innerText(), /^Just holding \$[\d,]+/);
    // The three marks against holding are in the detail view now; a card carries the money, the curve and two actions.
    assert.equal(await card.locator('.pf-mark').count(), 0);
    assert.equal(await card.locator('.mc-chart svg').count(), 1, 'a small curve');
    assert.equal(await card.locator('.mc-foot button').count(), 2, 'details and hire');
    const label = async () => card.locator('.pf-hero small').innerText();
    const before = await label();
    await page.locator('.pf-switch button').first().click();
    await settled(page);
    assert.notEqual(await label(), before, 'the card follows the period switch');
    assert.match(await page.locator('.pf-switch button').first().getAttribute('aria-pressed'), /true/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('the marketplace lists agents in tier order with the tier on each card, says holding on every card, and shows no ranks', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await page.locator('.mp-grid .mc:not(.mp-skel)').first().waitFor({ timeout: 90_000 });
    // (changed on purpose: the tiers are no longer sections of one page; the marketplace tab lists every agent in
    // Moa's order, each card wearing its tier)
    await page.locator('.mp-tabs [data-tab="market"]').click();
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 90_000 });
    await page.selectOption('#mp-tier', 'all');
    for (let i = 0; i < 40 && await page.locator('.mp-more').count(); i++) await page.locator('.mp-more').click();
    const tiers = await page.locator('.mp-list .mc[data-agent] .mc-tag[data-tier]').evaluateAll((xs) => xs.map((x) => x.dataset.tier));
    const seen = [...new Set(tiers)];
    assert.ok(seen.length >= 2, `tiers: ${seen.join(', ')}`);
    const ORDER = ['default', 'ahead', 'calmer', 'classic', 'lab'];
    assert.deepEqual(tiers, [...tiers].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)), 'in Moa\'s order');
    const cards = page.locator('.mc[data-agent]');
    const n = await cards.count();
    assert.ok(n >= 3);
    for (let i = 0; i < n; i++) assert.equal(await cards.nth(i).locator('.pf-hold').count(), 1, 'just holding under each card\'s money');
    assert.equal(await page.locator('.tp-n, .lg-n, .rank-n').count(), 0, 'no rank numbers');
    assert.doesNotMatch(await page.locator('.mp-head h1').innerText(), /top/i, 'the title does not claim "top"');
    assert.deepEqual(errors, []);
    await done();
  });

  test('the detail view: three period cells, extra numbers closed under "More"', async () => {
    const { page, errors, done } = await open('desktop');
    await page.waitForSelector('.chart-card', { timeout: 30_000 });
    const row = page.locator('.hz-col[data-horizon="long"] .hz-row[data-agent] .hz-open').first();
    await row.waitFor({ timeout: 90_000 });
    await row.click();
    await page.waitForSelector('.bt.v2', { timeout: 30_000 });
    await settled(page);   // the bars have grown and the amounts have counted up
    assert.equal(await page.locator('.dt-cell').count(), 3);
    assert.equal(await page.locator('.dt-more').getAttribute('open'), null, '"More" starts closed');
    assert.equal(await page.locator('.dt-bar').count(), 2, 'agent and holding as two bars');
    assert.deepEqual(errors, []);
    await done();
  });
});
