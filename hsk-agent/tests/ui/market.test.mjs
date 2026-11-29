// The agent market (src/Agents.tsx, src/MarketCard.tsx): one page. DEX | CEX at the top; on the DEX side the coin's
// default up front, then the tiers, each agent once, the lab folded with its warning; the money on a card is the
// agent's own figure after the count-up; a phone has no sideways scroll.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, go, noOverflow, open, settled } from './helpers.mjs';

after(close);

const ready = (page) => page.locator('.mc.feat:not(.mp-skel)').waitFor({ timeout: 120_000 });
/** Open everything a person can open: every "Show all" and both folded tiers. */
async function openAll(page) {
  for (const sel of ['.mp-fold:not([open]) > summary', '.mp-all[aria-expanded="false"]']) {
    for (let i = 0; i < 12 && await page.locator(sel).count(); i++) await page.locator(sel).first().click();
  }
}
/** The agents the server scored that can be hired, for one coin (the list the page was given). */
const scored = (page, coin) => page.evaluate(async (c) => {
  const { sets } = await (await fetch('/api/agents')).json();
  return sets.flatMap((s) => s.agents).filter((a) => a.runnable && a.base === c).map((a) => ({ id: a.id, eq: a.eq, bn: a.bn }));
}, coin);
const ids = (page) => page.locator('.mc[data-agent]').evaluateAll((xs) => xs.map((x) => x.dataset.agent));

describe('the agent market', () => {
  test('DEX is the default side; CEX holds only the connect card and the line that no exchange order is sent', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    const side = (v) => page.locator(`.mp-venue [data-venue="${v}"]`);
    assert.equal(await side('dex').getAttribute('aria-pressed'), 'true', 'DEX first');
    assert.deepEqual(await page.locator('.mp-venue button').allInnerTexts(), ['DEX strategies', 'CEX strategies']);
    assert.ok(await page.locator('.mc[data-agent]').count() >= 3, 'the agents are on the DEX side');

    await side('cex').click();
    await page.locator('.mp-cex').waitFor({ timeout: 5_000 });
    assert.equal(await side('cex').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.mc, .mp-grid, .mp-coins, .pf-switch, .mp-search').count(), 0, 'no agent, no coin, no period on the CEX side');
    assert.match(await page.locator('.mp-cex-line').innerText(), /not sent to the HashKey exchange/i);
    assert.equal(await page.locator('.mp-cex > *').count(), 2, 'one line and one card');
    assert.equal(await page.locator('.mp-cex input').count(), 2, 'the card that takes an API key and its secret');

    await side('dex').click();
    await ready(page);
    assert.equal(await page.locator('.mp-cex').count(), 0);
    assert.deepEqual(errors, []);
    await done();
  });

  test('in Korean the two sides are named "DEX 전략" and "CEX 전략"', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko' });
    await go(page, 'agents').catch(() => page.locator('.nav-item').filter({ hasText: '에이전트 마켓' }).first().click());
    await page.locator('.mp-venue').waitFor({ timeout: 30_000 });
    assert.deepEqual(await page.locator('.mp-venue button').allInnerTexts(), ['DEX 전략', 'CEX 전략']);
    await page.locator('.mp-venue [data-venue="cex"]').click();
    assert.match(await page.locator('.mp-cex-line').innerText(), /거래소 주문은 아직 보내지 않아요/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('every agent appears once, for each coin, and the default is the first card', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    const DEFAULT = { BTC: /^basket-/, ETH: /^basket-/, HSK: /^daily-/ };
    const coins = await page.locator('.mp-coins button').allInnerTexts();
    assert.deepEqual(coins.map((c) => c.trim()), ['BTC', 'ETH', 'HSK']);
    for (const [i, coin] of coins.map((c) => c.trim()).entries()) {
      await page.locator('.mp-coins button').nth(i).click();
      await page.waitForFunction((c) => document.querySelector('.mc.feat .mc-name b')?.textContent.startsWith(c), coin, { timeout: 10_000 });
      await openAll(page);
      const shown = await ids(page);
      const want = (await scored(page, coin)).map((a) => a.id);
      assert.ok(want.length >= 10, `${coin}: the server scored ${want.length}`);
      assert.equal(new Set(shown).size, shown.length, `${coin}: no agent twice`);
      assert.deepEqual([...shown].sort(), [...want].sort(), `${coin}: every agent that can be hired is on the page`);
      assert.match(shown[0], DEFAULT[coin], `${coin}: Moa's default is the first card`);
      assert.equal(await page.locator('.mc.feat').count(), 1, 'one card up front');
      assert.match(await page.locator('.mc.feat .mc-tag').innerText(), /Moa’s default/);
    }
    assert.deepEqual(errors, []);
    await done();
  });

  test('the default basket comes before Moa AI and the tiers, on a desktop and on a phone', async () => {
    for (const size of ['desktop', 'phone']) {
      const { page, errors, done } = await open(size);
      await go(page, 'agents');
      await ready(page);
      assert.match(await page.locator('.mc.feat .mc-name b').innerText(), /BTC Steady Basket/);
      await settled(page);   // measured once the cards have come to rest
      const order = await page.evaluate(() => [...document.querySelectorAll('.market-page .mc')].map((el) => (el.classList.contains('feat') ? 'default' : el.classList.contains('ai') ? 'ai' : 'card')));
      assert.equal(order[0], 'default', `${size}: first in the page`);
      const top = (sel) => page.locator(sel).first().evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(await top('.mc.feat') < await top('.mp-grid .mc'), `${size}: above the tiers`);
      if (order.includes('ai')) assert.ok(await top('.mc.feat') <= await top('.mc.ai') + 1, `${size}: not under Moa AI`);
      // The line over it still says plainly that no agent has beaten holding for sure.
      assert.equal(await page.locator('.mp-sec[data-tier="ahead"]').count(), 0, 'no agent earns "beat holding" today');
      assert.match(await page.locator('.mp-start .mp-sub[data-kind]').innerText(), /holding|history/i);
      assert.deepEqual(errors, []);
      await done();
    }
  });

  test('the lab is folded with its warning, opens on request, and hiring from it still asks for the confirmation', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    const lab = page.locator('.mp-fold[data-tier="lab"]');
    await lab.waitFor({ timeout: 10_000 });
    assert.equal(await lab.getAttribute('open'), null, 'folded');
    assert.equal(await lab.locator('.mc').count(), 0, 'no lab card before it is opened');
    assert.match(await lab.locator('summary .mp-sub.warn').innerText(), /Moa never recommends it/);
    const before = await ids(page);
    await lab.locator('summary').click();
    await lab.locator('.mc').first().waitFor({ timeout: 10_000 });
    const mine = await lab.locator('.mc[data-agent]').evaluateAll((xs) => xs.map((x) => x.dataset.agent));
    assert.ok(mine.length >= 1 && mine.every((id) => !before.includes(id)), 'lab agents are only in the lab');
    await lab.locator('.mc .mp-run:not(.ghost)').first().click();
    await page.waitForSelector('.modal .hire-lab', { timeout: 10_000 });
    assert.equal(await page.locator('.modal .hire-lab input[type=checkbox]').isChecked(), false, 'the confirmation is not given for you');
    assert.deepEqual(errors, []);
    await done();
  });

  for (const lang of ['ko', 'en']) {
    test(`${lang}: no sideways scroll at 390, folded, opened, searching and on the CEX side`, async () => {
      const { page, errors, done } = await open('phone', '', { 'moa.lang': lang, 'moa.stars': JSON.stringify(['basket-BTCUSDT-PERPETUAL']) });
      await page.locator('.tab:visible').nth(1).click();
      await ready(page);
      assert.ok(await noOverflow(page), 'as it opens');
      const cols = await page.locator('.mp-grid').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(cols, 1, 'one column');
      await openAll(page);
      await page.waitForTimeout(300);
      assert.ok(await noOverflow(page), 'with every tier open');
      const wide = await page.evaluate(() => [...document.querySelectorAll('.market-page *')].filter((el) => el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.className).slice(0, 5));
      assert.deepEqual(wide, [], 'nothing reaches past the screen');
      await page.fill('#mp-search', 'zzzz');
      await page.locator('.mp-none').waitFor({ timeout: 5_000 });
      assert.ok(await noOverflow(page), 'with no match');
      await page.locator('.mp-none .btn').click();
      await ready(page);
      await page.locator('.mp-venue [data-venue="cex"]').click();
      await page.locator('.mp-cex').waitFor({ timeout: 5_000 });
      assert.ok(await noOverflow(page), 'on the CEX side');
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('after the count-up, the money on each card is the figure worked out from that agent\'s own curve', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    // The page's period is one year at first. The same arithmetic as the card: the last year of the agent's curve
    // and of holding's, on $1,000, in whole dollars.
    const money = (v) => `$${Math.round(v).toLocaleString('en-US')}`;
    const yearOf = (pts) => { const to = pts[pts.length - 1][0], from = to - 365 * 86_400; let i = 0; while (i < pts.length - 1 && pts[i][0] < from) i++; return pts[0][0] > from + 86_400 ? null : i; };
    const want = new Map((await scored(page, 'BTC')).map((a) => { const i = yearOf(a.eq); return [a.id, i === null ? null : { mine: money(1000 * a.eq[a.eq.length - 1][1] / a.eq[i][1]), hold: money(1000 * a.bn[a.bn.length - 1][1] / a.bn[i][1]) }]; }));
    // While a card counts, the real figure is already in the page under the counting one.
    const read = () => page.locator('.mc[data-agent]').evaluateAll((xs) => xs.map((x) => ({ id: x.dataset.agent, real: x.querySelector('.pf-hero .ct-v')?.textContent ?? null, counting: !!x.querySelector('.pf-hero .ct[data-counting]'), hold: x.querySelector('.pf-hold')?.firstChild?.textContent ?? '' })));
    const early = await read();
    await settled(page);
    const still = await read();
    assert.ok(still.length >= 3);
    let checked = 0;
    for (const c of still) {
      const w = want.get(c.id);
      if (!w) continue;   // a record shorter than the period shows "—"
      assert.equal(c.counting, false, `${c.id}: the count has ended`);
      assert.equal(c.real, w.mine, `${c.id}: the card's money`);
      assert.equal(c.hold, `Just holding ${w.hold}`, `${c.id}: holding under it`);
      assert.equal(early.find((e) => e.id === c.id)?.real ?? c.real, c.real, `${c.id}: the figure in the page did not change while it counted`);
      checked++;
    }
    assert.ok(checked >= 3, `${checked} cards checked`);
    // A change of period carries every card to its own figure for that period.
    await page.locator('.pf-switch button').nth(2).click();
    await page.waitForTimeout(200);
    await settled(page);
    for (const c of await read()) assert.equal(c.counting, false);
    assert.match(await page.locator('.mc.feat .pf-hero small').innerText(), /3 yr/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('agents people shared wear the same card, with "made by a person, not verified" on each', async () => {
    const { page, errors, done } = await open('desktop');
    const rule = (n) => ({ buy: [{ a: { k: 'price' }, op: 'above', b: { k: 'sma', n } }], sell: [{ a: { k: 'price' }, op: 'below', b: { k: 'sma', n } }] });
    const shared = (id, name, n, feeBps, hires) => ({ id, creator: '0x12ab34cd56ef7890abcdef1234567890abcd9f0c', nick: 'Calm Otter', feeBps, hires, createdAt: 1_790_000_000_000, spec: { id: `s-${id}`, name, market: 'BTCUSDT-PERPETUAL', createdAt: 1, ...rule(n) } });
    await page.route('**/api/shared', (r) => r.fulfill({ json: { agents: [shared('abc123', 'Slow 200', 200, 50, 3), shared('abc124', 'Fast 50', 50, 0, 0)] } }));
    await page.reload();
    await go(page, 'agents');
    await ready(page);
    const cards = page.locator('.sh-market .sh-card');
    await cards.locator('.pf-hero').nth(1).waitFor({ timeout: 120_000 });   // both are scored in the browser
    await settled(page);
    assert.equal(await cards.count(), 2);
    for (const c of await cards.all()) {
      assert.match(await c.locator('.sh-label').innerText(), /Made by a person · not verified/);
      assert.match(await c.locator('.sh-by').innerText(), /^by Calm Otter · 0x12ab…9f0c$/);
      assert.match(await c.locator('.pf-hero > b').innerText(), /^\$[\d,]+/, 'the same money figure as every card');
      assert.match(await c.locator('.pf-hold').innerText(), /^Just holding \$[\d,]+/);
      assert.equal(await c.locator('.mc-chart svg').count(), 1);
      assert.equal(await c.locator('.mc-foot button').count(), 2);
    }
    assert.match(await cards.first().locator('.sh-facts').innerText(), /Creator fee 0\.5%\s+Hired by 3 people/, 'the real fee and hire count');
    // Another coin: nothing shared for it, said plainly.
    await page.locator('.mp-coins button').nth(1).click();
    await page.locator('.sh-market .sh-empty').waitFor({ timeout: 10_000 });
    assert.match(await page.locator('.sh-market .sh-empty').innerText(), /No shared ETH agent yet/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('a card has one shape everywhere: the default, the tiers and Moa AI share the top and the two actions', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await page.locator('.mc.ai').waitFor({ timeout: 30_000 });
    const shapes = await page.locator('.market-page .mc:not(.mp-skel)').evaluateAll((xs) => xs.map((x) => ({ top: !!x.querySelector(':scope > .mc-top .face'), body: !!x.querySelector(':scope > .mc-body'), acts: x.querySelectorAll(':scope > .mc-foot > button').length })));
    assert.ok(shapes.length >= 4);
    for (const s of shapes) assert.deepEqual(s, { top: true, body: true, acts: 2 });
    // Cards in a row are the same height.
    const heights = await page.locator('.mp-grid').first().locator('.mc').evaluateAll((xs) => { const rows = new Map(); for (const x of xs) { const b = x.getBoundingClientRect(); rows.set(Math.round(b.top), [...(rows.get(Math.round(b.top)) ?? []), Math.round(b.height)]); } return [...rows.values()]; });
    for (const row of heights) assert.equal(new Set(row).size, 1, `a row of equal heights: ${row}`);
    // Nothing on a card is red.
    const red = await page.locator('.market-page .mc *').evaluateAll((xs) => xs.filter((x) => { const c = getComputedStyle(x); return [c.color, c.stroke, c.fill, c.backgroundColor].some((v) => /^rgba?\((2[0-5]\d), (\d{1,2}), (\d{1,2})[,)]/.test(v)); }).map((x) => x.className.baseVal ?? x.className).slice(0, 5));
    assert.deepEqual(red, [], 'no red on the cards');
    assert.deepEqual(errors, []);
    await done();
  });
});
