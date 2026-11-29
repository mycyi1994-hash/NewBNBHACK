// The four columns under the chart (src/Horizons.tsx): 장기 / 중기 / 단기 / 추천 조합, in Korean and English, at
// 2000, 1440 and 390; no long scroll; each agent in one column, the default and Moa AI first; "더 보러가기" lands on
// the market with that horizon; the recommended mix (its rule on screen, its money as the sum of its parts, hiring
// it in the demo); and the CEX side: strategies first, the key asked for only when one is started, and a start that
// ends without creating an agent (src/cexStart.tsx).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, firstRow, noOverflow, openAt, settled } from './helpers.mjs';

after(close);

const WIDE = { width: 2000, height: 1100 }, DESK = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
const HEADS = { ko: ['장기', '중기', '단기', '추천 조합'], en: ['Long term', 'Mid term', 'Short term', 'Recommended mix'] };
const SUBS = { ko: ['몇 달씩 들고 가요', '몇 주 단위로 타요', '며칠 안에 사고팔아요'], en: ['Holds for months', 'Rides a move for weeks', 'In and out within days'] };
const MORE = { ko: /^더 보러가기 · (\d+)개$/, en: /^See more · (\d+)$/ };

/** The board is there, Moa AI's row has its feed, the market's list has arrived (the links carry their counts) and nothing is still counting. */
async function board(page) {
  await firstRow(page);
  await page.locator('.hz-row.ai').waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => [...document.querySelectorAll('.hz-more')].every((el) => /\d/.test(el.textContent)), null, { timeout: 120_000 });
  await settled(page);
}
const boxes = (page) => page.locator('.hz-col').evaluateAll((xs) => xs.filter((x) => !x.hidden).map((x) => { const r = x.getBoundingClientRect(); return { h: x.dataset.horizon, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), bottom: Math.round(r.bottom) }; }));
const panel = (page) => page.locator('.tdock-body').evaluate((el) => ({ view: el.clientHeight, all: el.scrollHeight }));
const num = (text) => Number(text.replace(/[^\d.]/g, ''));
const hiredNow = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('moa.hired.v1') ?? '[]'));

describe('four columns under the chart', () => {
  for (const lang of ['ko', 'en']) {
    test(`2000 wide, ${lang}: 장기, 중기, 단기 and the mix side by side, four rows each, and the panel does not scroll`, async () => {
      const { page, errors, done } = await openAt(WIDE, lang);
      await board(page);
      assert.equal(await page.locator('.hz').getAttribute('data-layout'), 'wide');
      assert.deepEqual(await page.locator('.hz-col .hz-head b').allInnerTexts(), HEADS[lang]);
      assert.deepEqual(await page.locator('.hz-col:not(.hz-combo) .hz-head small').allInnerTexts(), SUBS[lang]);
      const cols = await boxes(page);
      assert.deepEqual(cols.map((c) => c.h), ['long', 'swing', 'short', 'combo']);
      assert.ok(cols.every((c) => Math.abs(c.y - cols[0].y) <= 1), 'one row of columns');
      assert.ok(cols.every((c, i) => i === 0 || c.x > cols[i - 1].x + cols[i - 1].w), 'left to right, the mix at the far right');
      assert.ok(cols.every((c) => c.w >= 260 && Math.abs(c.w - cols[0].w) <= 2), `four equal columns (${cols.map((c) => c.w).join(', ')})`);
      for (const h of ['long', 'swing', 'short']) assert.equal(await page.locator(`.hz-col[data-horizon="${h}"] .hz-row`).count(), 4, `${h}: four rows`);
      const p = await panel(page);
      assert.ok(p.all <= p.view + 1, `nothing to scroll (${p.all} in ${p.view})`);
      // Moa AI is on screen without scrolling, at the top of the short-term column.
      const ai = await page.locator('.hz-row.ai').boundingBox();
      assert.ok(ai.y + ai.height <= WIDE.height, 'Moa AI is in view');
      // The short-term column carries its warning; a row never spills out of its column.
      assert.match(await page.locator('.hz-col[data-horizon="short"] .hz-warn').innerText(), lang === 'ko' ? /자주 사고팔아 비용이 커요/ : /Costs add up fast/);
      const spill = await page.locator('.hz-col').evaluateAll((xs) => xs.flatMap((col) => { const box = col.getBoundingClientRect(); return [...col.querySelectorAll('.hz-row *, .mix *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1); }).map((el) => el.className); }));
      assert.deepEqual(spill, [], 'everything stays inside its column');
      // The action never covers the money: on every row the badge ends before the button starts.
      const covered = await page.locator('.hz-row').evaluateAll((xs) => xs.filter((row) => { const b = row.querySelector('.hz-act')?.getBoundingClientRect(), m = row.querySelector('.hz-money > :last-child')?.getBoundingClientRect(); return b && m && m.right > b.left + 1 && m.bottom > b.top + 1 && m.top < b.bottom - 1 && m.scrollWidth <= m.clientWidth; }).map((row) => row.dataset.agent));
      assert.deepEqual(covered, []);
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    });

    test(`1440 wide, ${lang}: three columns with the mix as a band under them, three rows each, at most one more screen to scroll`, async () => {
      const { page, errors, done } = await openAt(DESK, lang);
      await board(page);
      assert.equal(await page.locator('.hz').getAttribute('data-layout'), 'mid');
      assert.deepEqual(await page.locator('.hz-col .hz-head b').allInnerTexts(), HEADS[lang]);
      const cols = await boxes(page);
      const [a, b, c, mix] = cols;
      assert.ok(Math.abs(a.y - b.y) <= 1 && Math.abs(b.y - c.y) <= 1 && a.x < b.x && b.x < c.x, 'the three horizons in one row');
      assert.ok(mix.y >= Math.max(a.bottom, b.bottom, c.bottom) && mix.x === a.x && mix.w >= c.x + c.w - a.x - 2, 'the mix under them, across');
      for (const h of ['long', 'swing', 'short']) assert.equal(await page.locator(`.hz-col[data-horizon="${h}"] .hz-row`).count(), 3, `${h}: three rows`);
      const p = await panel(page);
      assert.ok(p.all <= p.view * 2, `at most one more screen (${p.all} in ${p.view})`);
      // Moa AI is whole on screen before any scrolling.
      const [ai, body] = await Promise.all([page.locator('.hz-row.ai').boundingBox(), page.locator('.tdock-body').boundingBox()]);
      assert.ok(ai.y + ai.height <= body.y + body.height, 'Moa AI is in view without scrolling');
      // Narrow columns: the action is on the name's line, and the money under it is not covered or cut.
      const cut = await page.locator('.hz-row').evaluateAll((xs) => xs.filter((row) => { const b = row.querySelector('.hz-act')?.getBoundingClientRect(), badge = row.querySelector('.hz-money .pf-vs')?.getBoundingClientRect(); return badge && (badge.right > row.getBoundingClientRect().right + 1 || (b && badge.top < b.bottom && badge.right > b.left)); }).map((row) => row.dataset.agent));
      assert.deepEqual(cut, [], 'no badge runs under a button or out of its row');
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    });
  }

  for (const lang of ['ko', 'en']) {
    test(`390 wide, ${lang}: Moa AI pinned on top, one list at a time behind a four-way switch, no sideways scroll`, async () => {
      const { page, errors, done } = await openAt(PHONE, lang);
      await board(page);
      assert.equal(await page.locator('.hz').getAttribute('data-layout'), 'phone');
      assert.deepEqual(await page.locator('.hz-tabs button').allInnerTexts(), lang === 'ko' ? HEADS.ko : ['Long term', 'Mid term', 'Short term', 'Mix']);
      assert.equal(await page.locator('.hz-pin .hz-row.ai').count(), 1, 'Moa AI over the switch');
      assert.equal(await page.locator('.hz-row.ai').count(), 1, 'and only there');
      assert.deepEqual((await boxes(page)).map((c) => c.h), ['long'], 'one list open: 장기 first');
      assert.ok(await noOverflow(page), 'as it opens: no sideways scroll');
      const height = async () => (await page.locator('.tdock').boundingBox()).height;
      assert.ok(await height() <= PHONE.height, `the whole panel is under one screen tall (${Math.round(await height())})`);
      for (const [i, h] of ['long', 'swing', 'short', 'combo'].entries()) {
        await page.locator('.hz-tabs button').nth(i).click();
        assert.deepEqual((await boxes(page)).map((c) => c.h), [h]);
        assert.equal(await page.locator('.hz-col:not([hidden]) .hz-head b').innerText(), HEADS[lang][i], 'the list says its full name');
        assert.ok(await noOverflow(page), `${h}: no sideways scroll`);
        const wide = await page.evaluate(() => [...document.querySelectorAll('.tdock *')].filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.className).slice(0, 5));
        assert.deepEqual(wide, [], `${h}: nothing reaches past the screen`);
        const cut = await page.evaluate(() => [...document.querySelectorAll('.hz-tabs button')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
        assert.deepEqual(cut, [], 'the switch\'s words are whole');
        assert.ok(await height() <= PHONE.height * 1.2, `${h}: still about one screen`);
      }
      // The CEX side on a phone: the same switch, and its two entries fit.
      await page.locator('.vn-switch button[data-venue="cex"]').click();
      await page.locator('.hz[data-side="cex"] .hz-extra [data-entry="carry"]').waitFor({ timeout: 10_000 });
      assert.ok(await noOverflow(page), 'the CEX side: no sideways scroll');
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('every listed agent is in exactly one column; the default leads 장기 and Moa AI leads 단기; lab agents keep their mark and their tick', async () => {
    const { page, errors, done } = await openAt(WIDE, 'en');
    await board(page);
    const rows = await page.locator('.hz-row[data-agent]').evaluateAll((xs) => xs.map((x) => ({ id: x.dataset.agent, col: x.closest('.hz-col')?.dataset.horizon ?? null, lab: x.classList.contains('lab') })));
    assert.ok(rows.length >= 12);
    assert.deepEqual(rows.filter((r) => !['long', 'swing', 'short'].includes(r.col)), [], 'every row is inside a horizon column');
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, 'no agent in two columns');
    const first = (h) => rows.find((r) => r.col === h).id;
    assert.match(first('long'), /^basket-/, 'Moa\'s default is the first row of 장기');
    assert.match(first('short'), /^aiPilot-/, 'Moa AI is the first row of 단기');
    assert.equal(rows.filter((r) => r.col === 'short').at(-1).id, 'spread-BTC', 'the spread hunter closes 단기');
    // The order is the tiers' order, not a ranking: no lab agent stands before a non-lab one.
    for (const h of ['long', 'swing', 'short']) {
      const mine = rows.filter((r) => r.col === h && !r.id.startsWith('spread-')).map((r) => r.lab);
      assert.deepEqual(mine, [...mine].sort((a, b) => Number(a) - Number(b)), `${h}: lab agents last`);
    }
    // HSK: plain daily buying is the default, and it leads 장기 although the exchange chart's own list has no such
    // agent; the research allows no active part there, so the mix is the default and Moa AI.
    const pick = async (coin) => { await page.locator('.mk-trigger').click(); await page.fill('.mk-search', coin); await page.locator('.mk-list [role=option]').first().click(); };
    await pick('HSK');
    await page.locator('.hz-col[data-horizon="long"] .hz-row[data-agent="daily-HSK"]').waitFor({ timeout: 120_000 });
    assert.equal(await page.locator('.hz-col[data-horizon="long"] .hz-row').first().getAttribute('data-agent'), 'daily-HSK');
    assert.deepEqual((await page.locator('.hz-combo .mix').getAttribute('data-combo')).split(',').map((x) => x.replace(/-.*:/, ':')), ['daily:90', 'aiPilot:10']);
    // A coin the vault cannot trade: signals only, no mix, and a column opens in place (the market has no page for it).
    await pick('SOL');
    await page.locator('.hz-col[data-horizon="long"] .hz-only').first().waitFor({ timeout: 120_000 });
    assert.equal(await page.locator('.hz .hz-act, .hz-row.ai, .hz-extra').count(), 0, 'nothing to hire, no Moa AI, no pool entries');
    assert.match(await page.locator('.hz-combo').innerText(), /No mix for SOL/);
    const before = await page.locator('.hz-col[data-horizon="long"] .hz-row').count();
    await page.locator('.hz-col[data-horizon="long"] .hz-more').click();
    assert.ok(await page.locator('.hz-col[data-horizon="long"] .hz-row').count() > before, 'the rest opens here');
    assert.deepEqual(errors, []);
    await done();
  });

  test('"더 보러가기 · N개" goes to the agent market and hands it the horizon, the coin and the side; N is the catalog\'s count', async () => {
    const { page, errors, done } = await openAt(DESK, 'ko');
    await board(page);
    // N: the agents of that horizon that can be hired for this coin. The three together are every agent the server scored for it.
    const counts = {};
    for (const h of ['long', 'swing', 'short']) counts[h] = Number((await page.locator(`.hz-col[data-horizon="${h}"] .hz-more`).innerText()).trim().match(MORE.ko)[1]);
    const scored = await page.evaluate(async () => { const { sets } = await (await fetch('/api/agents')).json(); return sets.flatMap((x) => x.agents).filter((a) => a.runnable && a.base === 'BTC').length; });
    assert.equal(counts.long + counts.swing + counts.short, scored, `${counts.long} + ${counts.swing} + ${counts.short} is every hireable BTC agent`);
    for (const h of ['long', 'swing', 'short']) assert.ok(counts[h] >= await page.locator(`.hz-col[data-horizon="${h}"] .hz-row .btn-primary.hz-act`).count() - (h === 'short' ? 1 : 0), `${h}: no fewer than the rows shown`);
    const market = () => page.waitForFunction(() => [...document.querySelectorAll('.nav-item')].some((el) => el.getAttribute('aria-current') === 'page' && el.textContent.includes('에이전트 마켓')), null, { timeout: 30_000 });
    const back = async () => { await page.locator('.nav-item').filter({ hasText: '트레이드' }).first().click(); await board(page); };
    for (const h of ['swing', 'short']) {
      await page.locator(`.hz-col[data-horizon="${h}"] .hz-more`).click();
      await market();
      await page.locator('.market-page').waitFor({ timeout: 30_000 });
      assert.equal(await page.locator('main.main').getAttribute('data-market-ask'), `dex:BTC:${h}`, 'the market is asked for this side, coin and horizon');
      await back();
    }
    // From the CEX side the request says so.
    await page.locator('.vn-switch button[data-venue="cex"]').click();
    await page.locator('.hz[data-side="cex"] .hz-col[data-horizon="long"] .hz-more').click();
    await market();
    assert.equal(await page.locator('main.main').getAttribute('data-market-ask'), 'cex:BTC:long');
    // Opening the market from the sidebar afterwards asks for nothing: no horizon is left over.
    await back();
    await page.locator('.nav-item').filter({ hasText: '에이전트 마켓' }).first().click();
    await market();
    await page.locator('.market-page').waitFor({ timeout: 30_000 });
    assert.equal(await page.locator('main.main').getAttribute('data-market-ask'), null);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the recommended mix', () => {
  test('its rule is on the card (the default 60, a mid-term ensemble 30, Moa AI 10) and its money is its parts added up, Moa AI left out', async () => {
    const { page, errors, done } = await openAt(WIDE, 'en');
    await board(page);
    const mix = page.locator('.hz-combo .mix');
    const parts = (await mix.getAttribute('data-combo')).split(',').map((x) => x.split(':'));
    assert.deepEqual(parts.map((p) => p[1]), ['60', '30', '10']);
    assert.match(parts[0][0], /^basket-/); assert.match(parts[1][0], /^(donchEns|maEns)-/); assert.match(parts[2][0], /^aiPilot-/);
    assert.deepEqual(await mix.locator('.mix-share').allInnerTexts(), ['60%', '30%', '10%']);
    // The split bar is drawn in the same proportions.
    const widths = await mix.locator('.mix-bar i').evaluateAll((xs) => xs.map((x) => x.getBoundingClientRect().width));
    assert.ok(Math.abs(widths[0] / widths[1] - 2) < 0.1 && Math.abs(widths[1] / widths[2] - 3) < 0.2, `60 / 30 / 10 (${widths.map(Math.round).join(', ')})`);
    // The figure: the parts' amounts on screen, added up. Moa AI has none and is named as left out.
    const shown = await mix.locator('.mix-now').allInnerTexts();
    assert.equal(shown[2], '—', 'Moa AI has no past result');
    const now = num(await mix.locator('.mix-sum b').innerText());
    assert.equal(now, num(shown[0]) + num(shown[1]), 'the sum of the two amounts on screen');
    assert.equal(await mix.locator('.mix-put').innerText(), '$900 →', 'of the $1,000, $900 went to parts with a result');
    assert.match(await mix.locator('.mix-left').innerText(), /^Moa AI \(\$100\) has no past result, so it is left out\.$/);
    // Each part is its share of what its own row shows: the default's row says what $1,000 would be.
    const row = num(await page.locator('.hz-row[data-agent^="basket-"] .hz-money .ct-v').innerText());
    assert.ok(Math.abs(num(shown[0]) - 0.6 * row) <= 1, `60% of the default's $${row} is $${num(shown[0])}`);
    // Holding with the same $900, from the figure the bar shows for $1,000.
    const hold = num(await page.locator('.vn-hold b').innerText());
    assert.ok(Math.abs(num(await mix.locator('.mix-hold > span:first-child').innerText()) - 0.9 * hold) <= 1);
    // Green only above what was put in.
    assert.equal(await mix.locator('.pf-vs.ahead:not(.down)').count() === 1, now > 900);
    // Another period carries the figure, and the sum still holds.
    await page.locator('.vn-bar .pf-switch button').first().click();
    await page.waitForTimeout(300);
    await settled(page);
    const again = await mix.locator('.mix-now').allInnerTexts();
    assert.equal(num(await mix.locator('.mix-sum b').innerText()), num(again[0]) + num(again[1]));
    assert.deepEqual(errors, []);
    await done();
  });

  test('hiring it in the demo: one sheet with the total and the split, one Confirm, three agents with the split budgets, each asking first', async () => {
    const { page, errors, done } = await openAt(DESK, 'en');
    await board(page);
    assert.deepEqual(await hiredNow(page), []);
    await page.locator('.hz-combo .mix-go').click();
    await page.waitForSelector('.modal .mixs', { timeout: 10_000 });
    assert.equal(await page.locator('.modal #combo-budget').inputValue(), '100');
    const split = () => page.locator('.modal .mixs-part').evaluateAll((xs) => xs.map((x) => [x.dataset.part.split('-')[0], Number(x.dataset.budget)]));
    assert.deepEqual((await split()).map((x) => x[1]), [60, 30, 10]);
    assert.deepEqual(await page.locator('.modal .mixs-amt b').allInnerTexts(), ['$60', '$30', '$10']);
    // The same safety lines as the hire sheet, and that this is a demo.
    assert.deepEqual(await page.locator('.modal .hire-checks li').allInnerTexts(), ['Stops when the budget is spent', 'Pause it any time from the top bar', 'Only you can withdraw']);
    assert.match(await page.locator('.modal .mixs-ask').innerText(), /asks before every trade/);
    assert.match(await page.locator('.modal .hire-note.demo').innerText(), /demo/i);
    assert.equal(await page.locator('.modal .mixs-seq').count(), 0, 'no wallet is needed in the demo');
    // Another total is cut the same way.
    await page.fill('.modal #combo-budget', '250');
    assert.deepEqual((await split()).map((x) => x[1]), [150, 75, 25]);
    assert.equal(await page.locator('.modal .mix-yes').innerText(), 'Hire 3 agents');
    await page.locator('.modal .mix-yes').click();
    await page.locator('.modal').waitFor({ state: 'detached', timeout: 10_000 });
    const hired = await hiredNow(page);
    assert.equal(hired.length, 3, 'three agents were created');
    const by = (rule) => hired.find((h) => h.source.rule === rule);
    assert.deepEqual([by('basket').budgetUsd, (by('donchEns') ?? by('maEns')).budgetUsd, by('aiPilot').budgetUsd], [150, 75, 25]);
    assert.ok(hired.every((h) => h.mode === 'ask' && !h.paused && h.source.type === 'market' && h.asset === 'BTC' && h.fills.length === 0), 'each asks first, and nothing was traded');
    assert.ok(hired.every((h) => h.perBuyUsd === h.budgetUsd), 'these hold a share of their budget: saved as the hire sheet saves them');
    assert.match(await page.locator('.toast').last().innerText(), /3 agents hired/);
    // They are in the one store every hire goes to, so My agents counts them like any other hire.
    await page.waitForFunction(() => document.querySelector('.tdock-count')?.textContent === '3', null, { timeout: 15_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('on a vault that needs the wallet for each agent, the sheet says so and the parts go through the hire sheet one at a time', async () => {
    const OWNER = '0x9e5fe1a82c358e0bcc71bcbec86084616891214c';
    const VAULT = { configured: true, signedIn: true, owner: OWNER, vault: '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', usdtBalance: '29', walletUsdt: '0', holdings: [], stopLossBps: 1500, maxTradeUsdt: '50', maxDailyUsdt: '100', remainingTodayUsdt: '100', maxSlippageBps: 150, version: 3, budgetsOn: true };
    const { page, errors, done } = await openAt(DESK, 'en', { 'moa.session.v1': JSON.stringify({ address: OWNER, token: 'test', expiresAt: Date.now() + 86_400_000 }) });
    await page.route('**/api/vault', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(VAULT) }));
    await page.route('**/api/auto/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ alive: true, agents: [] }) }));
    await page.route('**/api/auto', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: [] }) }));
    await page.reload();
    await board(page);
    await page.locator('.hz-combo .mix-go').click();
    await page.waitForSelector('.modal .mixs', { timeout: 10_000 });
    assert.match(await page.locator('.modal .mixs-seq').innerText(), /hired one at a time: 3 sheets, each with its own wallet confirmation/);
    assert.equal(await page.locator('.modal .mix-yes').innerText(), 'Hire one by one');
    await page.locator('.modal .mix-yes').click();
    // The ordinary hire sheet, for the first part, with its share filled in. Nothing is hired by opening it.
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.match(await page.locator('.modal h2').innerText(), /Steady Basket/);
    assert.equal(await page.locator('.modal #hire-budget').inputValue(), '60');
    assert.equal((await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), `moa.hired.v1.${OWNER}`)).length, 0);
    // Closing it lets the rest go, and says how far it got.
    await page.locator('.modal .btn-text').click();
    await page.locator('.modal').waitFor({ state: 'detached', timeout: 10_000 });
    assert.match(await page.locator('.toast').last().innerText(), /Stopped: 0 of 3 hired/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the CEX side: strategies first, the key when starting', () => {
  test('no key field until Start is pressed; the flow asks for the key, says the truth, and ends without creating an agent', async () => {
    const { page, errors, done } = await openAt(DESK, 'ko');
    await board(page);
    await page.locator('.vn-switch button[data-venue="cex"]').click();
    await page.locator('.hz[data-side="cex"] .hz-row[data-agent]').first().waitFor({ timeout: 10_000 });
    assert.ok(await page.locator('.hz[data-side="cex"] .hz-row[data-agent]').count() >= 9, 'strategies are listed');
    assert.equal(await page.locator('input[name="cex-api-key"], input[name="cex-api-secret"], .cex-card').count(), 0, 'no key field on the page');
    assert.doesNotMatch(await page.locator('.tk').innerText(), /API/, 'and no word about API keys');
    // Start: step 1 asks for the key, in the existing card.
    await page.locator('.hz-col[data-horizon="long"] .hz-row[data-agent^="basket-"] .hz-act').click();
    await page.waitForSelector('.modal .cs[data-step="1"] .cex-card', { timeout: 10_000 });
    assert.match(await page.locator('.modal h2').innerText(), /거래소에서 시작: BTC 든든 바구니/);
    assert.deepEqual((await page.locator('.modal .cs-steps li').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')), ['1 거래소 연결', '2 시작']);
    assert.equal(await page.locator('.modal input[name="cex-api-key"]').count(), 1);
    assert.equal(await page.locator('.modal input[name="cex-api-secret"]').count(), 1);
    assert.match(await page.locator('.modal .cs-now').innerText(), /거래소 주문은 아직 보내지 않아요/);
    // Step 2: nothing starts on the exchange, said in so many words; one button for what works.
    await page.locator('.modal .cs-next').click();
    await page.waitForSelector('.modal .cs[data-step="2"] .cs-two', { timeout: 10_000 });
    const truth = await page.locator('.modal .cs-truth').innerText();
    assert.match(truth, /거래소에서는 아직 시작할 수 없어요/);
    assert.match(truth, /아직 HashKey 거래소로 주문을 보내지 않아요\. 시작된 것도, 거기서 돌아가는 것도 없어요\./);
    assert.equal(await page.locator('.modal .cs-dex').innerText(), '같은 전략을 DEX에서 시작');
    await page.locator('.modal .cs-close').click();
    await page.locator('.modal').waitFor({ state: 'detached', timeout: 10_000 });
    assert.deepEqual(await hiredNow(page), [], 'no agent was created');
    assert.equal(await page.locator('.tdock-count').count(), 0, 'My agents is still empty');

    // The working alternative is the ordinary hire sheet; opening it creates nothing either.
    await page.locator('.hz-col[data-horizon="swing"] .hz-act').first().click();
    await page.locator('.modal .cs-next').click();
    await page.locator('.modal .cs-dex').click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.match(await page.locator('.modal .hire-reads').innerText(), /HSKSwap에서, 내 금고 돈으로 거래/);
    await page.locator('.modal .btn-text').click();
    await page.locator('.modal').waitFor({ state: 'detached', timeout: 10_000 });
    assert.deepEqual(await hiredNow(page), []);

    // The two exchange-only strategies: arbitrage offers the spread hunter (not hireable while it records), funding offers nothing.
    await page.locator('.hz-extra [data-entry="arb2"]').click();
    await page.waitForSelector('.modal .cs[data-kind="arb2"]', { timeout: 10_000 });
    assert.match(await page.locator('.modal h2').innerText(), /양쪽 아비트라지/);
    await page.locator('.modal .cs-next').click();
    await page.locator('.modal .cs-offer-text small').filter({ hasText: /기록이 아직 짧아/ }).waitFor({ timeout: 30_000 });
    assert.equal(await page.locator('.modal .cs-dex').isDisabled(), true);
    await page.locator('.modal .cs-close').click();
    await page.locator('.hz-extra [data-entry="carry"]').click();
    await page.waitForSelector('.modal .cs[data-kind="carry"]', { timeout: 10_000 });
    await page.locator('.modal .cs-next').click();
    assert.equal(await page.locator('.modal .cs-dex').count(), 0, 'funding has no DEX version');
    assert.match(await page.locator('.modal .cs-offer-text').innerText(), /DEX 버전이 없어요/);
    await page.locator('.modal .cs-close').click();
    // The mix on the CEX side starts the same flow, and offers the mix on the DEX.
    await page.locator('.hz-combo .mix-go').click();
    await page.locator('.modal .cs-next').click();
    assert.equal(await page.locator('.modal .cs-dex').innerText(), '같은 조합을 DEX에서 시작');
    await page.locator('.modal .cs-dex').click();
    await page.waitForSelector('.modal .mixs', { timeout: 10_000 });
    await page.locator('.modal .btn-text').click();
    assert.deepEqual(await hiredNow(page), [], 'still no agent');
    assert.deepEqual(errors, []);
    await done();
  });

  test('a wallet whose key is already connected skips to step 2 with step 1 ticked; exchange orders are never said to work', async () => {
    const OWNER = '0x9e5fe1a82c358e0bcc71bcbec86084616891214c';
    const VAULT = { configured: true, signedIn: true, owner: OWNER, vault: '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', usdtBalance: '29', walletUsdt: '0', holdings: [], stopLossBps: 1500, maxTradeUsdt: '50', maxDailyUsdt: '100', remainingTodayUsdt: '100', maxSlippageBps: 150, version: 2 };
    const AT = Date.UTC(2026, 10, 29, 3, 30);
    const { page, errors, done } = await openAt(DESK, 'en', { 'moa.session.v1': JSON.stringify({ address: OWNER, token: 'test', expiresAt: Date.now() + 86_400_000 }) });
    let reads = 0;
    await page.route('**/api/vault', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(VAULT) }));
    await page.route('**/api/auto/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ alive: true, agents: [] }) }));
    await page.route('**/api/auto', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: [] }) }));
    await page.route('**/api/cex/status', (route) => { reads++; return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ connected: true, canStore: true, key: 'MoaT…7777', connectedAt: AT, checkedAt: AT, balances: [{ asset: 'USDT', total: '1250.75' }] }) }); });
    await page.reload();
    await board(page);
    assert.equal(reads, 0, 'the key is not even asked about before a start');
    await page.locator('.vn-switch button[data-venue="cex"]').click();
    await page.locator('.hz[data-side="cex"] .hz-col[data-horizon="long"] .hz-act').first().click();
    await page.waitForSelector('.modal .cs[data-step="2"][data-linked="true"] .cs-two', { timeout: 15_000 });
    assert.match(await page.locator('.modal .cs-steps li').first().innerText(), /Exchange connected/);
    const text = await page.locator('.modal').innerText();
    assert.match(text, /It cannot start on the exchange yet\./);
    assert.match(text, /Moa does not send orders to HashKey Global yet\. Nothing was started, and nothing is running there\./);
    assert.equal(await page.locator('.modal .cs-two').getAttribute('data-trading'), 'off');
    // Step 1 is still there to look at: the card shows the key as connected.
    await page.locator('.modal .cs-back').click();
    await page.waitForSelector('.modal .cs[data-step="1"] .cex-card[data-state="connected"]', { timeout: 10_000 });
    assert.equal(await page.locator('.modal .cs-next').innerText(), 'Next');
    await page.locator('.modal .btn-text').click();
    assert.equal((await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), `moa.hired.v1.${OWNER}`)).length, 0);
    assert.deepEqual(errors, []);
    await done();
  });
});
