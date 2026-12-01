// The pages, round 9 (team D2): the market's controls in at most two rows (a Filters sheet holds the rest), the
// ranking of shared agents in two columns on a wide window, My agents as one compact row per agent with nothing cut
// short and no second strip of the same agents, the share sheet's login, the public vault page's history in words,
// and the coin marks' glyphs. Mocked responses here are test data only.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, close, launch, noOverflow } from './helpers.mjs';

after(close);

const SHOWCASE = '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6';
const NOW = Date.now(), HOUR = 3_600_000;
const mk = (id, rule, base, o = {}) => ({
  id, createdAt: NOW - (o.age ?? 26) * HOUR, source: { type: 'market', agentId: `${rule}-${base}USDT-PERPETUAL`, kind: 'position', rule, base }, asset: base,
  perBuyUsd: 10, budgetUsd: o.budget ?? 100, mode: 'ask', paused: !!o.paused, fired: [], fills: o.fills ?? [],
  log: [{ at: NOW - (o.age ?? 26) * HOUR, k: 'hired', to: { perBuyUsd: 10, budgetUsd: o.budget ?? 100 } }],
});
const FILL = { at: NOW - 2 * HOUR, side: 'buy', usd: 33.3, qty: 0.0005615 };
const EIGHT = [
  mk('h1', 'basket', 'BTC', { budget: 50, age: 30, fills: [FILL] }), mk('h2', 'aiPilot', 'BTC', { age: 29 }), mk('h3', 'rsih', 'ETH', { age: 28 }), mk('h4', 'dualMom', 'BTC', { age: 27, paused: true }),
  mk('h5', 'golden', 'BTC', { age: 26 }), mk('h6', 'trend', 'ETH', { age: 25 }), mk('h7', 'ema', 'BTC', { age: 24 }), mk('h8', 'tsmom', 'ETH', { age: 23 }),
];

async function at(viewport, lang = 'ko', storage = {}) {
  const ctx = await (await launch()).newContext({ viewport });
  await ctx.addInitScript((s) => { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, { 'moa.lang': lang, 'moa.level': 'some', ...storage });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '/');
  return { page, errors, done: () => ctx.close() };
}
const nav = (page, label) => page.locator('.nav-item:visible, .tab:visible').filter({ hasText: label }).first().click();
/** The distinct rows the visible controls of the market's panel sit on (by their vertical middle). */
const controlRows = (page) => page.evaluate(() => {
  const panel = document.querySelector('.mp-panel');
  const els = [...panel.querySelectorAll('.mp-filters > *')].filter((el) => el.getBoundingClientRect().width > 0);
  const mids = els.map((el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); });
  return [...new Set(mids.map((m) => Math.round(m / 12)))].length;
});

describe('the market: two rows of controls at most', () => {
  test('1210x935, Korean: side, coin and period on one row; how long it holds, the search and 필터 on the next', async () => {
    const { page, errors, done } = await at({ width: 1210, height: 935 });
    await nav(page, '에이전트 마켓');
    await page.locator('.mp-tabs [data-tab="market"]').click();
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 120_000 });
    assert.equal(await controlRows(page), 2, 'two rows of controls');
    const [coins, period] = await Promise.all([page.locator('.mp-bar .mp-coins').boundingBox(), page.locator('.mp-bar .pf-switch').boundingBox()]);
    assert.ok(Math.abs(coins.y - period.y) < 4, 'the period sits beside the coins');
    // the list, the sort and saved ones are in the sheet; picking one there says so on the button
    assert.equal(await page.locator('.mp-panel #mp-tier').count(), 0);
    await page.locator('.mp-fbtn').click();
    await page.locator('.modal .mp-sheet #mp-tier').waitFor({ timeout: 5_000 });
    await page.selectOption('#mp-tier', 'all');
    await page.locator('.modal [data-act="done"]').click();
    assert.match(await page.locator('.mp-fbtn').innerText(), /필터 · 1/);
    const first = await page.locator('.mp-list .mc[data-agent]').first().boundingBox();
    assert.ok(first.y < 935 - 200, `the first card starts high on the screen (y=${Math.round(first.y)})`);
    assert.deepEqual(errors, []);
    await done();
  });

  test('390x844, Korean: the side and 필터, then the coins; the first card is up; the sheet holds period, horizon, list, sort, search', async () => {
    const { page, errors, done } = await at({ width: 390, height: 844 });
    await nav(page, '에이전트 마켓');
    await page.locator('.mp-tabs [data-tab="market"]').click();
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 120_000 });
    assert.equal(await controlRows(page), 2, 'two rows of controls');
    const first = await page.locator('.mp-list .mc[data-agent]').first().boundingBox();
    assert.ok(first.y < 440, `the first card is near the top (y=${Math.round(first.y)}; it was ~600 before)`);
    await page.locator('.mp-fbtn').click();
    const sheet = page.locator('.modal .mp-sheet');
    await sheet.waitFor({ timeout: 5_000 });
    for (const sel of ['.pf-switch', '.mp-hz', '#mp-tier', '#mp-sort', '#mp-search']) assert.equal(await sheet.locator(sel).count(), 1, `${sel} in the sheet`);
    await sheet.locator('.mp-hz [data-hz="long"]').click();
    await page.locator('.modal [data-act="done"]').click();
    await page.locator('.modal').waitFor({ state: 'detached' });
    assert.match(await page.locator('.mp-fbtn').innerText(), /필터 · 1/);
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the ranking of shared agents', () => {
  test('1210 wide: two columns; each example wears its family mark and its worst drop; no zero is printed', async () => {
    const { page, errors, done } = await at({ width: 1210, height: 935 });
    await nav(page, '에이전트 마켓');
    await page.locator('.mp-tabs [data-tab="people"]').click();
    await page.locator('.rk-list[data-sort] .rk-row').first().waitFor({ timeout: 180_000 });
    const xs = await page.locator('.rk-list[data-sort] .rk-row').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
    assert.equal(new Set(xs).size, 2, `two columns: ${xs}`);
    const marks = await page.locator('.rk-list[data-sort] .rk-row').evaluateAll((els) => els.map((el) => el.dataset.mark));
    assert.ok(marks.every((m) => m && m !== 'made'), `family marks: ${marks}`);
    assert.equal(await page.locator('.rk-row .rk-drop').count(), xs.length);
    assert.equal(await page.locator('.rk .like b, .rk .rk-hires').count(), 0);
    assert.match(await page.locator('.rk .mp-sub').innerText(), /지금은 Moa 팀 예시만 있어요/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('My agents: one compact row per agent', () => {
  for (const viewport of [{ width: 1210, height: 935 }, { width: 390, height: 844 }, { width: 2000, height: 1100 }]) {
    test(`${viewport.width}: eight agents, each once, nothing cut short, the portfolio with them, no strip of chips`, async () => {
      const { page, errors, done } = await at(viewport, 'ko', { 'moa.hired.v1': JSON.stringify(EIGHT) });
      await nav(page, '내 에이전트');
      await page.locator('.mine-page .slot.mine').first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      assert.equal(await page.locator('.mine-page .slot.mine').count(), 8);
      assert.equal(await page.locator('.agent-bar:visible').count(), 0, 'the bar of chips would list the same agents again');
      assert.equal(await page.locator('.pf-rows, .pf-row').count(), 0, 'no second list of the agents in the portfolio');
      assert.equal(await page.locator('.mine-page .pf .pf-ring').count(), 1);
      // nothing in a row is cut: no text wider than its box, and every row's parts stay inside the row
      const cut = await page.locator('.mine-page .slot.mine').evaluateAll((rows) => rows.flatMap((row) => {
        const box = row.getBoundingClientRect();
        return [...row.querySelectorAll('.slot-row *')].filter((el) => {
          const r = el.getBoundingClientRect();
          // nothing shown, or a word kept for screen readers only (1px, clipped on purpose: the narrow row's labels)
          if (!r.width || (r.width <= 1 && r.height <= 1)) return false;
          const clipped = el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible';
          return clipped || r.right > box.right + 1 || r.left < box.left - 1;
        }).map((el) => `${row.dataset.hired}: ${el.className.baseVal ?? el.className} "${el.textContent.slice(0, 20)}"`);
      }));
      assert.deepEqual(cut, []);
      // round 10: compact rows (one per agent, as in the tab under the chart), the portfolio beside them from 1200px up,
      // and the page using the width of a wide monitor
      const geo = await page.evaluate(() => {
        const box = (el) => el.getBoundingClientRect();
        const rows = [...document.querySelectorAll('.mine-page .slot.mine')].map((el) => ({ h: Math.round(box(el).height), traded: !el.querySelector('.slot-none') }));
        const list = box(document.querySelector('.mine-page .slots')), pf = box(document.querySelector('.mine-page .pf'));
        return { rows, grid: Math.round(box(document.querySelector('.mine-page .mine-grid')).height), list: { x: list.x, right: list.right, y: list.y, w: list.width }, pf: { x: pf.x, y: pf.y, bottom: pf.bottom } };
      });
      const quiet = Math.max(...geo.rows.filter((r) => !r.traded).map((r) => r.h)), tallest = Math.max(...geo.rows.map((r) => r.h));
      if (viewport.width >= 1200) {
        assert.ok(geo.pf.x >= geo.list.right - 1 && Math.abs(geo.pf.y - geo.list.y) <= 1, 'the portfolio stands beside the rows, level with the first');
      } else {
        assert.ok(geo.pf.bottom <= geo.list.y + 1, 'a phone: the portfolio over the rows');
      }
      const said = geo.rows.map((r) => r.h).join(', ');
      assert.ok(quiet <= (viewport.width === 2000 ? 76 : 96), `rows before a first trade: ${said}px (they were 130–172px cards)`);
      assert.ok(tallest <= (viewport.width === 2000 ? 92 : 120), `a row that holds coins takes one more line at most: ${said}px`);
      if (viewport.width === 1210) assert.ok(geo.grid < 1982 / 2, `the eight rows and the portfolio take ${geo.grid}px: under half of the 1,982px page before`);
      if (viewport.width === 2000) assert.ok(geo.list.w >= 880, `the rows use the wide window: ${Math.round(geo.list.w)}px (a narrow pile in the middle before)`);
      // two controls in sight on each row (pause or resume, and ⋯); the rest is named in the menu. Where the row is
      // narrow (beside the portfolio at 1210, a phone) pause is its icon, named for screen readers and on hover.
      const first = page.locator('.mine-page .slot.mine').first();
      assert.equal(await first.locator('.slot-act').count(), 1);
      const pause = page.locator('.mine-page .slot.mine .slot-act').filter({ hasText: '멈추기' }).first();
      assert.equal(await pause.getAttribute('data-tip'), '멈추기');
      assert.equal(await pause.locator('.slot-act-txt').evaluate((el) => el.getBoundingClientRect().width > 8), viewport.width === 2000, 'the word shows on the wide rows only');
      assert.equal(await pause.evaluate((el) => el.textContent.trim()), '멈추기', 'its name, also where only the icon shows');
      await first.locator('.menu-trigger').click();
      assert.deepEqual(await first.locator('[role="menuitem"]').allInnerTexts(), ['금액 바꾸기', '기록 보기 (1)', 'Moa에게 묻기', '삭제']);
      await first.locator('[role="menuitem"]', { hasText: '기록 보기' }).click();
      await first.locator('.tbl-log').waitFor({ timeout: 5_000 });
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    });
  }
});

describe('the share sheet', () => {
  test('logged out, its main button logs in; with no wallet in the browser it says so in the sheet', async () => {
    const made = JSON.stringify([{ id: 'm1', name: 'ETH trend', market: 'ETHUSDT-PERPETUAL', buy: [{ a: { k: 'price' }, op: 'above', b: { k: 'sma', n: 200 } }], sell: [{ a: { k: 'price' }, op: 'below', b: { k: 'sma', n: 200 } }], createdAt: 1 }]);
    const { page, errors, done } = await at({ width: 1440, height: 900 }, 'en', { 'moa.made.v1.guest': made });
    await nav(page, 'Make an agent');
    await page.locator('.bd-mine-act .btn', { hasText: 'Share' }).first().click({ timeout: 30_000 });
    const sheet = page.locator('.modal');
    await sheet.locator('.sh-sheet').waitFor({ timeout: 10_000 });
    const login = sheet.locator('.modal-actions .sh-login');
    assert.equal(await login.innerText(), 'Log in');
    assert.equal(await sheet.locator('.modal-actions .btn-primary:disabled').count(), 0, 'no dead button: the one there logs in');
    await login.click();
    await sheet.locator('.bd-alert', { hasText: 'No wallet found' }).waitFor({ timeout: 10_000 });
    assert.match(await sheet.locator('.bd-alert', { hasText: 'No wallet found' }).innerText(), /Get MetaMask/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the public vault page', () => {
  test('the showcase vault: the trade reads in words with a short linked hash, and the address is printed once', async () => {
    const { page, errors, done } = await at({ width: 1210, height: 935 }, 'ko');
    await page.goto(`${BASE}/?vault=${SHOWCASE}`);
    await page.waitForSelector('.vv-events', { timeout: 120_000 });
    const text = await page.locator('.vv-events').innerText();
    assert.doesNotMatch(text, /0x[0-9a-f]{64}/i, 'no raw 64-hex hash');
    assert.doesNotMatch(text, /rebalance|basket:|, auto/, 'no English note');
    const trade = page.locator('.vv-ev.trade').first();
    assert.match(await trade.locator('.vv-ev-main small').innerText(), /^BTC 든든 바구니 · 비중 \d+%로 맞춤 · 자동 · 0x[0-9a-f]{4}…[0-9a-f]{4}$/i);
    assert.match(await trade.locator('.vv-hash').getAttribute('href'), /\/tx\/0x[0-9a-f]{64}$/i);
    // the words take the row's width: wider than the date column, not squeezed into ~140px
    const w = await trade.locator('.vv-ev-main').evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(w > 380, `the history text is ${Math.round(w)}px wide`);
    const head = await page.locator('.vv-id').innerText();
    assert.equal((head.match(/0xCe9E…EcB6/g) ?? []).length, 1, `the address once in the header: ${head}`);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('coin marks', () => {
  test('each of the three coins wears a drawn glyph on its colour, not a blank dot', async () => {
    const { page, errors, done } = await at({ width: 1440, height: 900 }, 'en');
    await nav(page, 'Agent market');
    await page.locator('.mp-coins [data-coin="BTC"] .coin').waitFor({ timeout: 60_000 });
    const bg = await page.locator('.mp-coins .coin').evaluateAll((els) => els.map((el) => getComputedStyle(el, '::before').backgroundImage));
    assert.equal(bg.length, 3);
    for (const b of bg) { assert.match(b, /^url\("data:image\/svg\+xml/); assert.match(b, /linear-gradient/); }
    assert.equal(new Set(bg).size, 3, 'three different glyphs');
    assert.deepEqual(errors, []);
    await done();
  });
});
