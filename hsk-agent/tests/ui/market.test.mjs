// The agent market (src/Agents.tsx, src/MarketCard.tsx): three tabs under one heading.
//  - Recommended: the coin's default up front, Moa AI beside it, one row of others, two links onward.
//  - Marketplace: every agent once per coin, filters (coin, how long it holds, which list, saved, search), a sort said
//    in words, a page of cards and "Show more"; the lab only with its warning, and hiring from it still asks.
//  - DEX | CEX: the exchange side shows the same strategies with the venue's chip and "Start", the two exchange-only
//    cards, and no API key field anywhere; "Start" hands over to the exchange start flow.
//  - The page opens from outside on a tab with a filter (src/marketStart.ts), also when it is already on screen.
// The ranking of what people made has its own file (people.test.mjs).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, go, noOverflow, open, settled } from './helpers.mjs';

after(close);

const ready = (page) => page.locator('.mc.feat:not(.mp-skel)').waitFor({ timeout: 120_000 });
const tab = (page, name) => page.locator(`.mp-tabs [data-tab="${name}"]`);
/** Open the marketplace tab and wait for its first card. */
async function market(page) {
  await tab(page, 'market').click();
  await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 120_000 });
}
/** Press "Show more" until the whole list is on the page. */
async function showAll(page) {
  for (let i = 0; i < 40 && await page.locator('.mp-more').count(); i++) await page.locator('.mp-more').click();
}
/** The agents the server scored that can be hired (the list the page was given), for one coin or all. */
const scored = (page, coin) => page.evaluate(async (c) => {
  const { sets } = await (await fetch('/api/agents')).json();
  return sets.flatMap((s) => s.agents).filter((a) => a.runnable && (!c || a.base === c)).map((a) => ({ id: a.id, rule: a.rule, kind: a.kind, eq: a.eq, bn: a.bn, marks: a.marks, price: a.price, cost: a.fill?.cost ?? 0, holdDays: a.holdDays }));
}, coin);
const ids = (page) => page.locator('.mp-list .mc[data-agent]').evaluateAll((xs) => xs.map((x) => x.dataset.agent));
const pressed = (page, sel) => page.locator(`${sel}[aria-pressed="true"]`).innerText().then((s) => s.trim());
/** The page's arithmetic over the last `days` of a wire curve ([time, value] points). */
const from = (pts, days) => { const to = pts[pts.length - 1][0], cut = to - days * 86_400; let i = 0; while (i < pts.length - 1 && pts[i][0] < cut) i++; return pts[0][0] > cut + 86_400 ? null : i; };
/** A DCA agent's period is a fresh DCA from the period's first day (agents.ts periodResult): its own buys, valued at the last close. */
const dcaTotal = (a, i) => { const last = a.bn[a.bn.length - 1][1], start = a.bn[i][0]; let q = 0, put = 0; for (const m of a.marks) if (m.side === 'buy' && m.time >= start) { const usd = m.mult ?? 1; q += (usd * (1 - a.cost)) / m.price; put += usd; } return put > 0 ? (q * a.price * (a.bn[a.bn.length - 1][1] / last)) / put - 1 : 0; };
const totalOf = (a, days = 365) => { const i = from(a.eq, days); return i === null ? -Infinity : a.kind === 'collect' ? dcaTotal(a, i) : a.eq[a.eq.length - 1][1] / a.eq[i][1] - 1; };
/** The column an agent is in: its measured median holding time (≤ 10 days short, ≤ 60 mid, longer long), as agents.ts horizonOf. */
const columnOfWire = (a) => (a.holdDays === undefined ? undefined : a.holdDays <= 10 ? 'short' : a.holdDays <= 60 ? 'swing' : 'long');
const dropOf = (a, days = 365) => { const cut = a.eq[a.eq.length - 1][0] - days * 86_400; let peak = 0, worst = 0; for (const [t, v] of a.eq) { if (t < cut) continue; peak = Math.max(peak, v); if (peak > 0) worst = Math.max(worst, 1 - v / peak); } return worst; };

describe('the agent market: tabs', () => {
  test('three tabs, "Recommended" first; the first tab is short and ends with links into the other two', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    assert.deepEqual(await page.locator('.mp-tabs [role="tab"]').allInnerTexts(), ['Recommended', 'Marketplace', 'Made by people']);
    assert.equal(await tab(page, 'start').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.mp-panel').count(), 1, 'one tab is open at a time');
    // the first tab: the default card, Moa AI, a few more, and no long list
    assert.equal(await page.locator('.mc.feat').count(), 1);
    assert.match(await page.locator('.mc.feat .mc-tag').first().innerText(), /Moa’s default/);
    await settled(page);
    const n = await page.locator('.mp-picks .mc[data-agent]').count();
    assert.ok(n >= 1 && n <= 6, `a short selection: ${n}`);
    assert.equal(await page.locator('.mp-list, .rk, #mp-search, .mp-more').count(), 0, 'no marketplace and no ranking on the first tab');
    assert.deepEqual(await page.locator('.mp-next button').evaluateAll((xs) => xs.map((x) => x.dataset.to)), ['market', 'people']);
    // the link opens the marketplace on the coin that was on screen
    await page.locator('.mp-coins [data-coin="ETH"]').click();
    await page.waitForFunction(() => document.querySelector('.mc.feat .mc-name b')?.textContent.startsWith('ETH'), null, { timeout: 10_000 });
    await page.locator('.mp-next [data-to="market"]').click();
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 30_000 });
    assert.equal(await tab(page, 'market').getAttribute('aria-selected'), 'true');
    assert.equal(await pressed(page, '.mp-coins button'), 'ETH');
    assert.equal(await page.locator('.mc.feat, .mp-picks, .mp-next').count(), 0);
    // the third tab is the ranking
    await tab(page, 'people').click();
    await page.locator('.rk').waitFor({ timeout: 10_000 });
    assert.equal(await tab(page, 'people').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.mp-list, .mc.feat, .mp-venue').count(), 0);
    await tab(page, 'start').click();
    await ready(page);
    assert.deepEqual(errors, []);
    await done();
  });

  test('in Korean: "추천 / 마켓플레이스 / 사람들이 만든 에이전트", "DEX 전략 | CEX 전략", and 장기 / 중기 / 단기', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko' });
    await page.locator('.nav-item').filter({ hasText: '에이전트 마켓' }).first().click();
    await ready(page);
    assert.deepEqual(await page.locator('.mp-tabs [role="tab"]').allInnerTexts(), ['추천', '마켓플레이스', '사람들이 만든 에이전트']);
    assert.deepEqual(await page.locator('.mp-venue button').allInnerTexts(), ['DEX 전략', 'CEX 전략']);
    await market(page);
    assert.deepEqual(await page.locator('.mp-hz button').allInnerTexts(), ['전체', '장기', '중기', '단기']);
    assert.match(await page.locator('.mp-sortsay').innerText(), /Moa 순서예요/);
    await page.locator('.mp-venue [data-venue="cex"]').click();
    // Exchange orders are off on this server: the strip says that one thing, as the dock does (round 10, C5).
    assert.equal((await page.locator('.mp-cex-line').innerText()).trim(), '이 서버에서는 거래소 주문이 꺼져 있어요 · 미리보기만 돼요');
    assert.equal(await page.locator('.mp-cex-line').getAttribute('data-trading'), 'off');
    // Exchange orders are off on this server: the CEX side's action previews (round 9, D1-1).
    assert.match(await page.locator('.mp-list .mc .mp-run[data-act="start"]').first().innerText(), /미리보기/);
    assert.deepEqual(await page.locator('.mc.only .mc-name b').allInnerTexts(), ['BTC 양쪽 아비트라지', 'BTC 펀비 받기']);
    assert.deepEqual(errors, []);
    await done();
  });

  test('the default basket comes before Moa AI and the others, on a desktop and on a phone', async () => {
    for (const size of ['desktop', 'phone']) {
      const { page, errors, done } = await open(size);
      await go(page, 'agents');
      await ready(page);
      assert.match(await page.locator('.mc.feat .mc-name b').innerText(), /BTC Steady Basket/);
      await settled(page);   // measured once the cards have come to rest
      const order = await page.evaluate(() => [...document.querySelectorAll('.market-page .mc')].map((el) => (el.classList.contains('feat') ? 'default' : el.classList.contains('ai') ? 'ai' : 'card')));
      assert.equal(order[0], 'default', `${size}: first in the page`);
      const top = (sel) => page.locator(sel).first().evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(await top('.mc.feat') < await top('.mp-grid .mc'), `${size}: above the others`);
      if (order.includes('ai')) assert.ok(await top('.mc.feat') <= await top('.mc.ai') + 1, `${size}: not under Moa AI`);
      // The line over it still says plainly that no agent has beaten holding for sure.
      assert.match(await page.locator('.mp-start .mp-sub[data-kind]').innerText(), /holding|history/i);
      assert.deepEqual(errors, []);
      await done();
    }
  });
});

describe('the agent market: the marketplace', () => {
  test('every agent appears once for each coin; the main list leads with Moa\'s default; the lab shows only under its warning', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await market(page);
    assert.deepEqual((await page.locator('.mp-coins button').allInnerTexts()).map((c) => c.trim()), ['All', 'BTC', 'ETH', 'HSK']);
    assert.equal(await pressed(page, '.mp-coins button'), 'All', 'every coin at first');
    const DEFAULT = { BTC: /^basket-/, ETH: /^basket-/, HSK: /^daily-/ };
    for (const coin of ['BTC', 'ETH', 'HSK']) {
      await page.locator(`.mp-coins [data-coin="${coin}"]`).click();
      // the main list: Moa's order, the default first, no lab card and no warning
      await page.selectOption('#mp-tier', 'main');
      await page.waitForFunction((c) => [...document.querySelectorAll('.mp-list .mc[data-agent] .mc-name b')].every((b) => b.textContent.startsWith(c)), coin, { timeout: 10_000 });
      await showAll(page);
      const main = await ids(page);
      assert.match(main[0], DEFAULT[coin], `${coin}: Moa's default is the first card`);
      assert.match(await page.locator('.mp-list .mc[data-agent]').first().locator('.mc-tag').first().innerText(), /Moa’s default/);
      assert.equal(await page.locator('.mp-list .mc-tag[data-tier="lab"]').count(), 0, `${coin}: no lab card in the main list`);
      assert.equal(await page.locator('.mp-labwarn').count(), 0);
      // everything: each agent the server scored, once
      await page.selectOption('#mp-tier', 'all');
      await showAll(page);
      const shown = await ids(page);
      const want = (await scored(page, coin)).map((a) => a.id);
      assert.ok(want.length >= 10, `${coin}: the server scored ${want.length}`);
      assert.equal(new Set(shown).size, shown.length, `${coin}: no agent twice`);
      assert.deepEqual([...shown].sort(), [...want].sort(), `${coin}: every agent that can be hired is in the marketplace`);
      assert.equal(Number(await page.locator('.mp-list .mp-h2 small').innerText()), want.length, 'the count beside the heading');
      // the lab's cards are there now, each labelled, under the warning
      const lab = await page.locator('.mp-list .mc-tag[data-tier="lab"]').count();
      assert.ok(lab >= 1, `${coin}: lab cards under "Everything"`);
      assert.match(await page.locator('.mp-labwarn').innerText(), /Moa never recommends it/);
      assert.ok(main.every((id) => shown.includes(id)));
    }
    assert.deepEqual(errors, []);
    await done();
  });

  test('a page of cards, then "Show more"; all coins together hold each agent once and the default basket can be found', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await market(page);
    await page.selectOption('#mp-tier', 'all');
    await page.locator('.mp-more').waitFor({ timeout: 10_000 });
    const all = (await scored(page, null)).map((a) => a.id);
    const cols = await page.locator('.mp-list .mp-grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    const first = await page.locator('.mp-list .mc[data-agent]').count();
    assert.ok(first < all.length && first <= Math.max(8, cols * 3), `a page, not the whole list: ${first} of ${all.length}`);
    assert.equal(first % cols, 0, 'the page ends on a full row');
    assert.match(await page.locator('.mp-more').innerText(), new RegExp(`Show more · ${all.length - first} left`));
    await page.locator('.mp-more').click();
    assert.equal(await page.locator('.mp-list .mc[data-agent]').count(), Math.min(all.length, first * 2), 'one more page');
    await showAll(page);
    const shown = await ids(page);
    assert.equal(new Set(shown).size, shown.length);
    assert.deepEqual([...shown].sort(), [...all].sort(), 'with every coin and every list: each agent once');
    // the default basket by name
    await page.fill('#mp-search', 'steady basket');
    await page.waitForFunction(() => document.querySelectorAll('.mp-list .mc[data-agent]').length <= 4, null, { timeout: 10_000 });
    const found = await ids(page);
    assert.ok(found.includes('basket-BTCUSDT-PERPETUAL') && found.every((id) => id.startsWith('basket-')), `found ${found}`);
    // no match: said plainly, with the way back
    await page.fill('#mp-search', 'zzzz');
    await page.locator('.mp-none').waitFor({ timeout: 5_000 });
    await page.locator('.mp-none [data-act="clear"]').click();
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 10_000 });
    assert.equal(await page.inputValue('#mp-search'), '');
    assert.deepEqual(errors, []);
    await done();
  });

  test('how long it holds: long, mid and short term split the list in three; a search in the wrong list says where the matches are', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await market(page);
    assert.deepEqual(await page.locator('.mp-hz button').allInnerTexts(), ['All', 'Long term', 'Mid term', 'Short term']);
    await page.locator('.mp-coins [data-coin="BTC"]').click();
    await page.selectOption('#mp-tier', 'all');
    await showAll(page);
    const whole = await ids(page);
    const parts = {};
    for (const h of ['long', 'swing', 'short']) {
      await page.locator(`.mp-hz [data-hz="${h}"]`).click();
      await page.waitForTimeout(150);
      await showAll(page);
      parts[h] = await ids(page);
      assert.ok(parts[h].length >= 2, `${h}: ${parts[h].length}`);
    }
    assert.deepEqual([...parts.long, ...parts.swing, ...parts.short].sort(), [...whole].sort(), 'each agent in exactly one of the three');
    const rule = (id) => id.split('-')[0];
    assert.ok(parts.long.some((id) => rule(id) === 'basket') && !parts.short.some((id) => rule(id) === 'basket'), 'the basket holds long');
    // Each card is in the list of how long it held the coin in its backtest (the median round trip), not of its look-back.
    const wire = new Map((await scored(page, 'BTC')).map((a) => [a.id, a]));
    for (const h of ['long', 'swing', 'short']) for (const id of parts[h]) { const c = columnOfWire(wire.get(id) ?? {}); if (c) assert.equal(c, h, `${id} held a median ${wire.get(id).holdDays?.toFixed(1)} days`); }
    // short term in the main list: few or none; the page says how many the other lists hold and opens them
    await page.selectOption('#mp-tier', 'main');
    await page.waitForTimeout(150);
    const inMain = (await ids(page)).length;
    const hint = page.locator('.mp-none [data-act="everything"], .mp-else [data-act="everything"]');
    assert.equal(await hint.count(), 1);
    assert.match(await page.locator('.mp-none, .mp-else').innerText(), new RegExp(`${parts.short.length - inMain} more in the other lists`));
    await hint.click();
    await page.waitForFunction((n) => document.querySelectorAll('.mp-list .mc[data-agent]').length >= Math.min(n, 6), parts.short.length, { timeout: 10_000 });
    assert.equal(await page.inputValue('#mp-tier'), 'all');
    assert.equal(await page.locator('.mp-labwarn').count(), 1, 'the short-term lab cards came with the warning');
    assert.deepEqual(errors, []);
    await done();
  });

  test('the sort is said in words, and each order is the one worked out again from the server\'s own data', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await market(page);
    await page.locator('.mp-coins [data-coin="BTC"]').click();
    await page.selectOption('#mp-tier', 'all');
    const wire = new Map((await scored(page, 'BTC')).map((a) => [a.id, a]));
    const order = async (sort) => { await page.selectOption('#mp-sort', sort); await page.waitForFunction((s) => document.querySelector('.mp-sortsay')?.dataset.sort === s, sort); await showAll(page); return ids(page); };
    assert.match(await page.locator('.mp-sortsay').innerText(), /In Moa’s order: its default first/);
    assert.deepEqual(await page.locator('#mp-sort option').allInnerTexts(), ['Moa’s order', 'Best result', 'Smallest drop', 'Name']);

    const byResult = await order('result');
    assert.match(await page.locator('.mp-sortsay').innerText(), /Best result over the last year first\. Past results\./);
    assert.equal(byResult.length, wire.size);
    for (let i = 1; i < byResult.length; i++) assert.ok(totalOf(wire.get(byResult[i - 1])) >= totalOf(wire.get(byResult[i])) - 1e-12, `result: ${byResult[i - 1]} before ${byResult[i]}`);

    const byDrop = await order('drop');
    assert.match(await page.locator('.mp-sortsay').innerText(), /Smallest worst drop over the last year first/);
    for (let i = 1; i < byDrop.length; i++) assert.ok(dropOf(wire.get(byDrop[i - 1])) <= dropOf(wire.get(byDrop[i])) + 1e-12, `drop: ${byDrop[i - 1]} before ${byDrop[i]}`);
    assert.notDeepEqual(byDrop, byResult);

    await order('name');
    const names = await page.locator('.mp-list .mc[data-agent] .mc-name b').allInnerTexts();
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')), 'by name');

    // the period is the page's: three months gives the three-month order
    await page.locator('.pf-switch button').first().click();
    const by90 = await order('result');
    assert.match(await page.locator('.mp-sortsay').innerText(), /the last 3 months/);
    for (let i = 1; i < by90.length; i++) assert.ok(totalOf(wire.get(by90[i - 1]), 90) >= totalOf(wire.get(by90[i]), 90) - 1e-12);
    assert.equal(await page.locator('.tp-n, .lg-n, .rank-n, .rk-n').count(), 0, 'a sort, not a ranking: no place numbers in the marketplace');
    assert.deepEqual(errors, []);
    await done();
  });

  test('a saved agent can be filtered for, and the lab list asks for the confirmation before hiring', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await market(page);
    assert.equal(await page.locator('.mp-saved').count(), 0, 'nothing saved yet');
    const second = page.locator('.mp-list .mc[data-agent]').nth(1), id = await second.getAttribute('data-agent');
    await second.locator('.mp-star').click();
    await page.locator('.mp-saved').click();
    await page.waitForFunction(() => document.querySelectorAll('.mp-list .mc[data-agent]').length === 1, null, { timeout: 5_000 });
    assert.deepEqual(await ids(page), [id]);
    await page.locator('.mp-saved').click();
    // the lab
    await page.selectOption('#mp-tier', 'lab');
    await page.waitForFunction(() => document.querySelector('.mp-labwarn') && [...document.querySelectorAll('.mp-list .mc[data-agent]')].every((c) => c.querySelector('.mc-tag[data-tier="lab"]')), null, { timeout: 10_000 });
    assert.ok(await page.locator('.mp-list .mc[data-agent]').count() >= 1);
    assert.match(await page.locator('.mp-list .mc .mc-tag').first().innerText(), /Lab/);
    const labHire = page.locator('.mp-list .mc .mp-run[data-act="hire"]').first();
    assert.ok(await labHire.evaluate((el) => el.classList.contains('ghost')), 'a lab agent’s hire is an outline button (round 10)');
    await labHire.click();
    await page.waitForSelector('.modal .hire-lab', { timeout: 10_000 });
    assert.equal(await page.locator('.modal .hire-lab input[type=checkbox]').isChecked(), false, 'the confirmation is not given for you');
    assert.deepEqual(errors, []);
    await done();
  });

  test('after the count-up, the money on each card is the figure worked out from that agent\'s own curve', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await market(page);
    await page.locator('.mp-coins [data-coin="BTC"]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.mp-list .mc[data-agent] .mc-name b')].every((b) => b.textContent.startsWith('BTC')), null, { timeout: 10_000 });
    // The page's period is one year at first. The same arithmetic as the card: the last year of the agent's curve
    // and of holding's, on $1,000, in whole dollars.
    const money = (v) => `$${Math.round(v).toLocaleString('en-US')}`;
    const want = new Map((await scored(page, 'BTC')).map((a) => { const i = from(a.eq, 365); return [a.id, i === null ? null : { mine: money(1000 * a.eq[a.eq.length - 1][1] / a.eq[i][1]), hold: money(1000 * a.bn[a.bn.length - 1][1] / a.bn[i][1]) }]; }));
    // While a card counts, the real figure is already in the page under the counting one.
    const read = () => page.locator('.mp-list .mc[data-agent]').evaluateAll((xs) => xs.map((x) => ({ id: x.dataset.agent, real: x.querySelector('.pf-hero .ct-v')?.textContent ?? null, counting: !!x.querySelector('.pf-hero .ct[data-counting]'), hold: x.querySelector('.pf-hold')?.firstChild?.textContent ?? '' })));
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
    assert.match(await page.locator('.mp-list .mc .pf-hero small').first().innerText(), /3 yr/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('a card has one shape everywhere: the default, the others and Moa AI share the top and the two actions', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await page.locator('.mc.ai').waitFor({ timeout: 30_000 });
    const shape = () => page.locator('.market-page .mc:not(.mp-skel)').evaluateAll((xs) => xs.map((x) => ({ top: !!x.querySelector(':scope > .mc-top .face'), body: !!x.querySelector(':scope > .mc-body'), acts: x.querySelectorAll(':scope > .mc-foot > button').length, resting: x.matches('.aip-card.off') })));
    const start = await shape();
    assert.ok(start.length >= 3);
    for (const { resting, ...s } of start) assert.deepEqual(s, { top: true, body: true, acts: resting ? 1 : 2 });
    assert.ok(start.some((s) => s.resting), 'this server has no AI key: Moa AI rests, with its record as its one action (round 10)');
    await market(page);
    for (const { resting, ...s } of await shape()) assert.deepEqual(s, { top: true, body: true, acts: resting ? 1 : 2 });
    // Cards in a row are the same height.
    await settled(page);
    const heights = await page.locator('.mp-list .mp-grid .mc').evaluateAll((xs) => { const rows = new Map(); for (const x of xs) { const b = x.getBoundingClientRect(); rows.set(Math.round(b.top), [...(rows.get(Math.round(b.top)) ?? []), Math.round(b.height)]); } return [...rows.values()]; });
    for (const row of heights) assert.equal(new Set(row).size, 1, `a row of equal heights: ${row}`);
    // Nothing on a card is red.
    const red = await page.locator('.market-page .mc *').evaluateAll((xs) => xs.filter((x) => { const c = getComputedStyle(x); return [c.color, c.stroke, c.fill, c.backgroundColor].some((v) => /^rgba?\((2[0-5]\d), (\d{1,2}), (\d{1,2})[,)]/.test(v)); }).map((x) => x.className.baseVal ?? x.className).slice(0, 5));
    assert.deepEqual(red, [], 'no red on the cards');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the agent market: the exchange side', () => {
  /** Hear what the page hands to the exchange start flow (src/Agents.tsx `beginCex`). */
  const listen = (page) => page.evaluate(() => { window.__cex = []; addEventListener('moa:cex-start', (e) => window.__cex.push(e.detail)); });
  const heard = (page) => page.evaluate(() => window.__cex);
  /** The start flow's own window is another team's: close whatever it opened. */
  const dismiss = async (page) => { await page.keyboard.press('Escape'); await page.waitForTimeout(150); };

  test('CEX shows strategies, not a key form: the same cards with the venue\'s chip, "Preview" while orders are off, and no API key field anywhere', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    const side = (v) => page.locator(`.mp-venue [data-venue="${v}"]`);
    assert.equal(await side('dex').getAttribute('aria-pressed'), 'true', 'DEX first');
    assert.deepEqual(await page.locator('.mp-venue button').allInnerTexts(), ['DEX strategies', 'CEX strategies']);
    assert.equal(await page.locator('.mc-tag.venue').count(), 0, 'no exchange chip on the DEX side');
    assert.match(await page.locator('.mc.feat .mp-run:not(.ghost)').innerText(), /^Hire$/);
    const dexLead = await page.locator('.mc.feat').getAttribute('data-agent');

    await side('cex').click();
    await page.locator('.mc.feat[data-venue="cex"]').waitFor({ timeout: 10_000 });
    assert.equal(await side('cex').getAttribute('aria-pressed'), 'true');
    // the first tab on the exchange side: the same default, the two exchange-only strategies where Moa AI was
    assert.equal(await page.locator('.mc.feat').getAttribute('data-agent'), dexLead, 'the same default agent');
    assert.match(await page.locator('.mc.feat .pf-hero > b').innerText(), /^\$[\d,]+/, 'with its past result');
    assert.equal(await page.locator('.mc.ai').count(), 0);
    assert.deepEqual(await page.locator('.mc.only').evaluateAll((xs) => xs.map((x) => x.dataset.only)), ['arb2', 'carry']);
    assert.deepEqual(await page.locator('.mc.only .mc-name b').allInnerTexts(), ['BTC Two-Sided Arbitrage', 'BTC Funding Collector']);
    assert.equal(await page.locator('.mc.only .pf-hero, .mc.only .mc-chart').count(), 0, 'no number on them: their numbers are in the Arbitrage tab');
    for (const c of await page.locator('.mc.only').all()) { assert.match(await c.locator('.mc-only-note').innerText(), /Arbitrage tab/); assert.deepEqual(await c.locator('.mc-foot button').allInnerTexts(), ['See the numbers', 'Preview']); }   // orders are off on this server: the action previews (round 9)
    // one plain line while exchange orders are off here (round 10, C5); the key and the costs are said where a start happens
    assert.equal((await page.locator('.mp-cex-line').innerText()).trim(), 'Exchange orders are off on this server · preview only');
    assert.equal(await page.locator('.market-page input, .market-page form, .market-page .cx-card').count(), 0, 'no key field, no form');
    assert.doesNotMatch(await page.locator('.market-page').innerText(), /secret|read-only key|connect/i);

    // the marketplace on the exchange side: the catalog, every card marked, "Start" on each
    await market(page);
    assert.equal(await side('cex').getAttribute('aria-pressed'), 'true', 'the side is kept across tabs');
    await page.selectOption('#mp-tier', 'all');
    await showAll(page);
    const shown = await ids(page);
    const want = (await scored(page, null)).map((a) => a.id).filter((id) => !id.startsWith('spread-'));
    assert.deepEqual([...shown].sort(), [...want].sort(), 'the same catalog, minus what needs the pool itself');
    assert.ok(shown.length >= 30);
    const cards = page.locator('.mp-list .mc[data-agent]');
    assert.equal(await cards.locator('.mc-tag.venue').count(), shown.length, 'the venue on every card');
    assert.deepEqual([...new Set(await cards.locator('.mc-tag.venue').allInnerTexts())], ['HashKey exchange']);
    assert.deepEqual([...new Set(await cards.locator('.mp-run[data-act="start"]').allInnerTexts())], ['Preview'], 'orders are off here: the action previews');
    assert.equal(await cards.locator('.pf-hero').count(), shown.length, 'each still shows its past result');
    assert.deepEqual(await page.locator('.market-page input').evaluateAll((xs) => xs.map((x) => x.id)), ['mp-search'], 'the only field is the search');
    assert.equal(await page.locator('.mp-onlysec .mc.only').count(), 2);

    await side('dex').click();
    await page.waitForFunction(() => !document.querySelector('.mc-tag.venue, .mc.only, .mp-cex-line'), null, { timeout: 10_000 });
    assert.match(await cards.first().locator('.mp-run:not(.ghost)').innerText(), /^Hire$/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('"Start" hands the agent, or the exchange-only strategy and its coin, to the exchange start flow, and never opens the vault\'s hire sheet', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await listen(page);
    await page.locator('.mp-venue [data-venue="cex"]').click();
    await page.locator('.mc.feat[data-venue="cex"]').waitFor({ timeout: 10_000 });
    const lead = await page.locator('.mc.feat').getAttribute('data-agent');
    await page.locator('.mc.feat .mp-run[data-act="start"]').click();
    assert.deepEqual(await heard(page), [{ kind: 'agent', agent: lead }]);
    assert.equal(await page.locator('.modal .hire-two, .modal .hire-one, #hire-budget').count(), 0, 'not the vault\'s hire sheet');
    await dismiss(page);
    // the two that exist only on the exchange, for the coin on screen
    await page.locator('.mp-coins [data-coin="ETH"]').click();
    await page.waitForFunction(() => document.querySelector('.mc.only .mc-name b')?.textContent.startsWith('ETH'), null, { timeout: 10_000 });
    await page.locator('.mc.only[data-only="arb2"] .mp-run[data-act="start"]').click();
    await dismiss(page);
    await page.locator('.mc.only[data-only="carry"] .mp-run[data-act="start"]').click();
    await dismiss(page);
    assert.deepEqual((await heard(page)).slice(1), [{ kind: 'arb2', asset: 'ETH' }, { kind: 'carry', asset: 'ETH' }]);
    // from the marketplace too
    await market(page);
    const first = await page.locator('.mp-list .mc[data-agent]').first().getAttribute('data-agent');
    await page.locator('.mp-list .mc[data-agent]').first().locator('.mp-run[data-act="start"]').click();
    assert.deepEqual((await heard(page)).at(-1), { kind: 'agent', agent: first });
    await dismiss(page);
    // on the DEX side the same button hires from the vault and tells the exchange flow nothing
    const n = (await heard(page)).length;
    await page.locator('.mp-venue [data-venue="dex"]').click();
    await page.locator('.mp-list .mc[data-venue="dex"] .mp-run[data-act="hire"]').first().click();
    await page.waitForSelector('#hire-budget', { timeout: 10_000 });
    assert.equal((await heard(page)).length, n);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the agent market: opened from outside', () => {
  const ask = (page, detail) => page.evaluate((d) => window.dispatchEvent(new CustomEvent('moa:market', { detail: d })), detail);
  const state = (page) => page.evaluate(() => ({
    tab: document.querySelector('.mp-tabs [aria-selected="true"]')?.dataset.tab,
    coin: document.querySelector('.mp-coins [aria-pressed="true"]')?.dataset.coin,
    hz: document.querySelector('.mp-hz [aria-pressed="true"]')?.dataset.hz,
  }));

  test('from the Trade screen onto the marketplace with a horizon and a coin; again while it is on screen; and onto the ranking', async () => {
    const { page, errors, done } = await open('desktop');
    await page.waitForSelector('.chart-card', { timeout: 30_000 });
    assert.equal(await page.locator('.market-page').count(), 0, 'the market is not on screen');
    await ask(page, { tab: 'market', filter: { horizon: 'short', coin: 'ETH' } });
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 120_000 });
    assert.deepEqual(await state(page), { tab: 'market', coin: 'ETH', hz: 'short' });
    await showAll(page);
    const short = await ids(page);
    assert.ok(short.length >= 2 && short.every((id) => /ETH/.test(id)), `short-term ETH agents: ${short}`);
    const ethWire = new Map((await scored(page, 'ETH')).map((a) => [a.id, a]));
    assert.ok(short.every((id) => [undefined, 'short'].includes(columnOfWire(ethWire.get(id) ?? {}))) && !short.some((id) => id.startsWith('basket-')), 'agents that hold for days, measured');
    assert.equal(await page.inputValue('#mp-tier'), 'all', 'the horizon is asked of every list');
    assert.equal(await page.locator('.mp-labwarn').count(), 1, 'so the lab cards come with their warning');

    // already on screen: another filter replaces the first, and what the person typed since is cleared
    await page.fill('#mp-search', 'zzzz');
    await ask(page, { tab: 'market', filter: { horizon: 'long', coin: 'BTC' } });
    await page.waitForFunction(() => document.querySelector('.mp-hz [aria-pressed="true"]')?.dataset.hz === 'long', null, { timeout: 10_000 });
    assert.deepEqual(await state(page), { tab: 'market', coin: 'BTC', hz: 'long' });
    assert.equal(await page.inputValue('#mp-search'), '');
    await showAll(page);
    const long = await ids(page);
    assert.ok(long.includes('basket-BTCUSDT-PERPETUAL') && long.every((id) => /BTC/.test(id)) && !long.some((id) => short.includes(id)));

    // the same request twice still works after the person changed the filters by hand
    await page.locator('.mp-coins [data-coin="HSK"]').click();
    await page.locator('.mp-hz [data-hz="all"]').click();
    assert.deepEqual(await state(page), { tab: 'market', coin: 'HSK', hz: 'all' });
    await ask(page, { tab: 'market', filter: { horizon: 'long', coin: 'BTC' } });
    await page.waitForFunction(() => document.querySelector('.mp-coins [aria-pressed="true"]')?.dataset.coin === 'BTC', null, { timeout: 10_000 });
    assert.deepEqual(await state(page), { tab: 'market', coin: 'BTC', hz: 'long' });

    // a tab alone
    await ask(page, { tab: 'people' });
    await page.locator('.rk').waitFor({ timeout: 10_000 });
    assert.equal((await state(page)).tab, 'people');
    await ask(page, { tab: 'start' });
    await ready(page);
    assert.equal((await state(page)).tab, 'start');
    // a filter with no tab named opens the marketplace; a coin alone leaves the horizon open and the main list on
    await ask(page, { filter: { coin: 'eth' } });
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 10_000 });
    assert.deepEqual(await state(page), { tab: 'market', coin: 'ETH', hz: 'all' });
    assert.equal(await page.inputValue('#mp-tier'), 'main');
    // the side can be asked for too; left out, the side on screen stays
    await ask(page, { tab: 'market', filter: { coin: 'BTC', venue: 'cex' } });
    await page.locator('.mp-list .mc[data-venue="cex"]').first().waitFor({ timeout: 10_000 });
    assert.equal(await page.locator('.mp-venue [aria-pressed="true"]').getAttribute('data-venue'), 'cex');
    await ask(page, { tab: 'market', filter: { coin: 'ETH' } });
    await page.waitForFunction(() => document.querySelector('.mp-coins [aria-pressed="true"]')?.dataset.coin === 'ETH', null, { timeout: 10_000 });
    assert.equal(await page.locator('.mp-venue [aria-pressed="true"]').getAttribute('data-venue'), 'cex');
    await ask(page, { tab: 'market', filter: { coin: 'ETH', venue: 'dex' } });
    await page.locator('.mp-list .mc[data-venue="dex"]').first().waitFor({ timeout: 10_000 });
    // junk is ignored, not shown
    await ask(page, { tab: 'nope', filter: { horizon: 'forever', coin: 'DOGE' } });
    await page.waitForTimeout(300);
    assert.deepEqual(await state(page), { tab: 'market', coin: 'all', hz: 'all' });
    assert.deepEqual(errors, []);
    await done();
  });

  test('from another screen while the market was open before: the page comes back on the tab asked for', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await ready(page);
    await go(page, 'mine');
    await ask(page, { tab: 'people' });
    await page.locator('.rk').waitFor({ timeout: 30_000 });
    assert.equal((await state(page)).tab, 'people');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the agent market: a phone', () => {
  for (const lang of ['ko', 'en']) {
    test(`${lang}: no sideways scroll at 390 on any tab, on either side, with every card open, with no match`, async () => {
      const { page, errors, done } = await open('phone', '', { 'moa.lang': lang, 'moa.stars': JSON.stringify(['basket-BTCUSDT-PERPETUAL']) });
      await page.locator('.tab:visible').nth(1).click();
      await ready(page);
      const fits = async (what) => {
        assert.ok(await noOverflow(page), what);
        const wide = await page.evaluate(() => [...document.querySelectorAll('.market-page *')].filter((el) => !el.closest('.mp-tabs') && el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.className.baseVal ?? el.className).slice(0, 5));
        assert.deepEqual(wide, [], `${what}: nothing reaches past the screen`);
      };
      await fits('the first tab');
      const cols = await page.locator('.mp-grid').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(cols, 1, 'one column');
      await page.locator('.mp-venue [data-venue="cex"]').click();
      await page.locator('.mc.only').first().waitFor({ timeout: 10_000 });
      await fits('the first tab, exchange side');
      await market(page);
      await fits('the marketplace, exchange side');
      await page.locator('.mp-venue [data-venue="dex"]').click();
      // On a phone the list, saved ones and the search are in the Filters sheet (round 9: two rows of controls at most).
      const sheet = async (f) => { await page.locator('.mp-fbtn').click(); await page.locator('.modal .mp-sheet').waitFor({ timeout: 5_000 }); await f(); await page.locator('.modal [data-act="done"]').click(); await page.locator('.modal').waitFor({ state: 'detached', timeout: 5_000 }); };
      await sheet(() => page.selectOption('#mp-tier', 'all'));
      await showAll(page);
      await page.waitForTimeout(300);
      await fits('the marketplace with every list open');
      await sheet(() => page.locator('.mp-saved').click());
      await fits('saved only');
      await sheet(() => page.fill('#mp-search', 'zzzz'));
      await page.locator('.mp-none').waitFor({ timeout: 5_000 });
      await fits('with no match');
      await tab(page, 'people').click();
      await page.locator('.rk-list[data-sort] .rk-row').first().waitFor({ timeout: 120_000 });
      await fits('the ranking');
      assert.deepEqual(errors, []);
      await done();
    });
  }
});
