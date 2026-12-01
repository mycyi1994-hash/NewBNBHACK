// Motion that means something (src/motion.tsx): an amount counts up to exactly the figure the still screen shows, a
// period change carries it, reduced motion shows the final values at once, Moa AI's gauge matches the share it holds
// and moves when a new decision arrives, hiring sends the agent's mark to "My agents", and the step of a vault move
// that is in progress says it is waiting. The AI feed and the vault are answered here; they are test data only.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, firstRow, go, open, settled, showDock } from './helpers.mjs';

/** A panel wide enough for four columns: Moa AI's row has room for its gauge there. */
const WIDE = { viewport: { width: 2000, height: 1100 } };

after(close);

/**
 * Before the app runs: note every figure the page counts. While an amount counts, its element carries
 * `data-counting` and the counting figure is drawn over the real one from `data-show`. For each count: the first
 * text drawn, the last one before `data-counting` was taken off, and the real figure under it at that moment.
 */
const WATCH = () => {
  window.__counts = [];
  const first = new WeakMap(), moved = new WeakSet();
  new MutationObserver((ms) => {
    for (const m of ms) {
      const el = m.target;
      if (m.attributeName === 'data-show') { if (el.dataset.show === undefined) continue; if (first.has(el)) { if (first.get(el) !== el.dataset.show) moved.add(el); } else first.set(el, el.dataset.show); continue; }
      if (m.attributeName !== 'data-counting' || !el.matches?.('.ct')) continue;
      const run = el.querySelector('.ct-run');
      if (el.hasAttribute('data-counting')) { first.set(run, run.dataset.show ?? ''); moved.delete(run); continue; }   // a count begins
      if (moved.has(run)) window.__counts.push({ first: first.get(run) ?? '', last: run.dataset.show ?? '', real: el.querySelector('.ct-v')?.textContent ?? '' });
      first.delete(run); moved.delete(run);
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-show', 'data-counting'] });
  // Rows that are counting from their first frame (the attribute is in the markup, so no mutation announces it).
  new MutationObserver((ms) => {
    for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) for (const run of n.querySelectorAll('.ct[data-counting] > .ct-run')) if (!first.has(run)) first.set(run, run.dataset.show ?? '');
  }).observe(document, { subtree: true, childList: true });
};
const counts = (page) => page.evaluate(() => window.__counts);
/** The words of each matched element on one line, however they are laid out. */
const words = (loc) => loc.evaluateAll((xs) => xs.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
/** The rows of the columns under the chart as a person reads them: name and the amount on screen. */
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('.hz-col .hz-row[data-agent]')].filter((li) => li.querySelector('.hz-money .ct') && !li.classList.contains('ai')).map((li) => {
  const ct = li.querySelector('.hz-money .ct');
  return { name: li.querySelector('.hz-name')?.textContent ?? '', amount: ct.hasAttribute('data-counting') ? ct.querySelector('.ct-run')?.dataset.show ?? '' : ct.querySelector('.ct-v')?.textContent ?? '', counting: ct.hasAttribute('data-counting') };
}));

const HASH = `0x${'0'.repeat(64)}`;
const decision = (asset, over) => ({ at: Date.now() - 3_600_000, candle: Math.floor(Date.now() / 1000) - 18_000, asset, model: 'test', target: 0.25, proposed: 0.25, prev: null, reason: 'Price is above its averages, so holding a little more than before.', reasonKo: '가격이 평균 위에 있어 조금 더 들어요.', signals: [], price: 100, hash: HASH, ...over });
/** A Moa AI feed that is deciding; `feed()` gives the decisions to answer with (it may change between calls). */
async function aiOn(page, feed) {
  await page.route('**/api/ai/decisions**', (route) => {
    const asset = new URL(route.request().url()).searchParams.get('asset');
    const ds = feed(asset);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ asset, state: 'on', every: 14_400_000, model: 'test', decisions: ds, paper: null, count: ds.length }) });
  });
}
/** Where a gauge's fill ends, as a share of its track (0..1), measured on screen. */
const fillOf = (loc, cls = '.sg-fill') => loc.evaluate((sg, c) => { const t = sg.getBoundingClientRect(), f = sg.querySelector(c).getBoundingClientRect(); return (Math.min(f.right, t.right) - t.left) / t.width; }, cls);
/**
 * The gauge's fill once it has settled at `want`: the fill slides there (a transition with a delay, running on the
 * compositor's own clock, which page.clock does not drive), so it is read again until it stops within 2% of `want`, for
 * at most 5 seconds; the last reading comes back. A gauge that never gets there still fails the assertion.
 * (Round 9, A7: the test read the fill at a fixed moment and failed once in a full run while the slide was running.)
 */
async function fillSettles(loc, want, cls = '.sg-fill') {
  let v = await fillOf(loc, cls);
  for (let i = 0; i < 50 && Math.abs(v - want) >= 0.02; i++) { await new Promise((r) => setTimeout(r, 100)); v = await fillOf(loc, cls); }
  return v;
}

describe('amounts count up, and end on the exact figure', () => {
  for (const [lang, stake] of [['en', '$1,000'], ['ko', '100만원']]) {
    test(`${lang}: a row counts from ${stake} to the figure the still screen shows, and a period change carries it there`, async () => {
      // The still screen: the same list with reduced motion, where nothing counts.
      const stillRows = async () => {
        const still = await open('desktop', '', { 'moa.lang': lang }, { reducedMotion: 'reduce' });
        await firstRow(still.page);
        const out = await rows(still.page);
        await still.done();
        return out;
      };
      const want = await stillRows();

      const { page, errors, done } = await open('desktop', '', { 'moa.lang': lang });
      await page.addInitScript(WATCH);
      await page.reload();
      await firstRow(page);
      await showDock(page);   // at 900 high the list is below the chart: amounts count when it comes into view
      await settled(page);
      const seen = await counts(page);
      assert.ok(seen.length >= 1, 'at least one amount counted');
      for (const c of seen) assert.equal(c.last, c.real, `the count ended on "${c.real}", not near it`);
      assert.ok(seen.some((c) => c.first === stake && c.last !== stake), `a row started from what was put in (${stake}): ${JSON.stringify(seen)}`);
      const got = await rows(page);
      assert.ok(got.every((r) => !r.counting), 'nothing is still counting');
      // The settled amounts are the still screen's, figure for figure. (The server scores the list again every few
      // minutes: if that happened in between, the still screen read afterwards is the one to match.)
      const plain = (xs) => xs.map((r) => `${r.name} ${r.amount}`);
      assert.ok(got.length >= 1 && got.every((r) => r.amount), 'every row shows an amount');
      if (plain(got).join('|') !== plain(want).join('|')) assert.deepEqual(plain(got), plain(await stillRows()));

      // A period change: the amount on screen travels from the old figure to the new one, and ends on it exactly.
      const n = seen.length;
      const before = (await rows(page))[0].amount;
      await page.locator('.tdock .pf-switch button').first().click();
      await page.waitForTimeout(60);
      await settled(page);
      const after = (await rows(page))[0].amount;
      const carried = (await counts(page)).slice(n);
      for (const c of carried) assert.equal(c.last, c.real);
      if (after !== before) assert.ok(carried.some((c) => c.first === before || c.last === after), `the first row travelled from ${before} to ${after}: ${JSON.stringify(carried)}`);
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('market cards: only the cards on screen count, and each ends on its own figure', async () => {
    const { page, errors, done } = await open('desktop');
    await page.addInitScript(WATCH);
    await page.reload();
    await go(page, 'agents');
    await page.locator('.mp-grid .mc:not(.mp-skel)').first().waitFor({ timeout: 90_000 });
    // (changed on purpose: the long list is the marketplace tab now.) Every list, two pages of cards: a long page.
    await page.locator('.mp-tabs [data-tab="market"]').click();
    await page.locator('.mp-list .mc[data-agent]').first().waitFor({ timeout: 90_000 });
    await page.selectOption('#mp-tier', 'all');
    await page.locator('.mp-more').click();
    await page.waitForFunction(() => document.querySelectorAll('.mp-list .mc[data-agent]').length >= 12, null, { timeout: 10_000 });
    await page.evaluate(() => scrollTo(0, 0));
    // Cards below the fold wait in their final state; they are not animating out of sight.
    const phases = await page.evaluate(() => [...document.querySelectorAll('.mc[data-m]')].map((el) => { const top = el.getBoundingClientRect().top; return { m: el.dataset.m, on: top < innerHeight - 60, below: top >= innerHeight }; }));
    assert.ok(phases.length >= 12, 'there are many cards');
    assert.ok(phases.filter((p) => p.below).length >= 6, 'most are below the fold');
    assert.ok(phases.filter((p) => p.below && p.m === 'off').length >= 6, 'cards that were never on screen have not played');
    assert.ok(phases.filter((p) => p.on).every((p) => p.m === 'run' || p.m === 'done'), 'the cards on screen play');
    await settled(page);
    const first = await counts(page);
    for (const c of first) assert.equal(c.last, c.real);
    // Scrolling one into view plays it once (one whose money is not exactly what was put in: that one has nothing to count).
    const below = page.locator('.mc[data-m="off"]').filter({ has: page.locator('.pf-hero .ct-v') }).filter({ hasNot: page.locator('.pf-hero .ct-v', { hasText: /^\$1,000$/ }) }).first();
    if (await below.count()) {
      const id = await below.getAttribute('data-agent');
      await page.locator(`.mc[data-agent="${id}"]`).scrollIntoViewIfNeeded();
      await page.waitForFunction((n) => window.__counts.length > n, first.length, { timeout: 10_000 });
      await settled(page);
      const all = await counts(page);
      assert.ok(all.length > first.length, 'the card that came into view counted');
      for (const c of all) assert.equal(c.last, c.real);
    }
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('reduced motion', () => {
  test('final values at once: nothing counts, nothing waits to play, the gauge is full length from the start', async () => {
    const { page, errors, done } = await open('desktop', '', {}, { reducedMotion: 'reduce', ...WIDE });
    await page.addInitScript(WATCH);
    await aiOn(page, (asset) => [decision(asset, { target: 0.5, proposed: 0.8, prev: 0.25, guard: { stepped: true }, limits: { band: 0.1, step: 0.25, cut: 0.5 } })]);
    await page.reload();
    await firstRow(page);
    await page.locator('.hz-row.ai .sg').waitFor({ timeout: 30_000 });
    // Read at once, without waiting for anything to settle.
    const now = await page.evaluate(() => ({
      counting: document.querySelectorAll('.ct[data-counting]').length,
      phases: [...new Set([...document.querySelectorAll('[data-m]')].map((el) => el.dataset.m))],
      badge: [...document.querySelectorAll('.hz .pf-vs')].map((el) => getComputedStyle(el).opacity),
    }));
    assert.equal(now.counting, 0, 'no amount is counting');
    assert.deepEqual(now.phases, ['done'], 'every card and row is in its final state');
    assert.ok(now.badge.length >= 1 && now.badge.every((o) => o === '1'), 'the badges are there');
    assert.ok(Math.abs(await fillOf(page.locator('.hz-row.ai .sg')) - 0.5) < 0.02, 'the gauge is at the share');
    assert.equal(await page.locator('.hz-row.ai .hz-money .ct-v').innerText(), '50% now');
    // A period change swaps the figures: still nothing counts.
    await page.locator('.tdock .pf-switch button').first().click();
    assert.equal(await page.locator('.ct[data-counting]').count(), 0);
    // Opening a row shows the detail view with its bars at full length.
    await page.locator('.hz-col[data-horizon="long"] .hz-open').first().click();
    await page.waitForSelector('.bt.v2', { timeout: 30_000 });
    const bars = await page.locator('.dt-bar i').evaluateAll((xs) => xs.map((x) => ({ w: x.getBoundingClientRect().width, t: getComputedStyle(x).transform })));
    assert.equal(bars.length, 2);
    assert.ok(bars.every((b) => b.w > 4 && (b.t === 'none' || b.t === 'matrix(1, 0, 0, 1, 0, 0)')), `bars at full length: ${JSON.stringify(bars)}`);
    assert.deepEqual(await counts(page), [], 'no counting figure was ever drawn');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('Moa AI: the share as a gauge', () => {
  test('the gauge matches the share, shows what the model asked for behind it, and moves when a new decision arrives', async () => {
    const { page, errors, done } = await open('desktop', '', {}, WIDE);
    const first = (asset) => decision(asset, { target: 0.5, proposed: 0.8, prev: 0.25, guard: { stepped: true }, limits: { band: 0.1, step: 0.25, cut: 0.5 }, hash: `0x${'1'.repeat(64)}` });
    const second = (asset) => decision(asset, { at: Date.now(), target: 0.75, proposed: 0.9, prev: 0.5, guard: { stepped: true }, limits: { band: 0.1, step: 0.25, cut: 0.5 }, hash: `0x${'2'.repeat(64)}`, reason: 'The trend held, so holding more again.' });
    let arrived = false;
    await aiOn(page, (asset) => (arrived ? [first(asset), second(asset)] : [first(asset)]));
    await page.clock.install();
    await page.reload();
    await firstRow(page);
    // The row under the chart: number, gauge and its label say the same share.
    const row = page.locator('.hz-row.ai');
    await row.locator('.sg').waitFor({ timeout: 30_000 });
    await settled(page);
    assert.equal(await row.locator('.hz-money .ct-v').innerText(), '50% now');
    assert.equal(await row.locator('.sg').getAttribute('aria-valuenow'), '50');
    assert.ok(Math.abs(await fillSettles(row.locator('.sg'), 0.5) - 0.5) < 0.02, 'the fill ends at 50% of the track');

    // The market card: the same share, with the 80% the model asked for as the lighter fill behind it, and the
    // three beats in order: asked, the limit that applied, what is held.
    await go(page, 'agents');
    const card = page.locator('.aip-card').first();
    await card.locator('.sg').waitFor({ timeout: 60_000 });
    await settled(page);
    assert.equal(await card.locator('.aip-now b .ct-v').innerText(), '50%');
    assert.ok(Math.abs(await fillSettles(card.locator('.sg'), 0.5) - 0.5) < 0.02);
    assert.ok(Math.abs(await fillSettles(card.locator('.sg'), 0.8, '.sg-ghost') - 0.8) < 0.02, 'what was asked for sits behind it');
    assert.deepEqual(await words(card.locator('.aib-steps li')), ['AI asked 80%', 'limited to 25 points', 'Holds now 50%']);
    assert.match(await card.locator('.aip-reason').innerText(), /^AI’s reason\s*Price is above its averages, so holding a little more than before\.$/);

    // Five minutes later the feed has a new decision: the gauge moves to it and the number follows.
    arrived = true;
    await page.clock.fastForward(5 * 60_000 + 1_000);
    await page.waitForFunction(() => document.querySelector('.aip-card .aip-now b .ct-v')?.textContent === '75%', null, { timeout: 15_000 });
    await page.waitForTimeout(1_500);
    await settled(page);
    assert.equal(await card.locator('.sg').getAttribute('aria-valuenow'), '75');
    assert.ok(Math.abs(await fillSettles(card.locator('.sg'), 0.75) - 0.75) < 0.02, 'the fill moved to 75%');
    assert.ok(Math.abs(await fillSettles(card.locator('.sg'), 0.9, '.sg-ghost') - 0.9) < 0.02);
    assert.deepEqual(await words(card.locator('.aib-steps li')), ['AI asked 90%', 'limited to 25 points', 'Holds now 75%']);
    assert.match(await card.locator('.aip-reason').innerText(), /The trend held/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('the decision log: a hash that matches the record draws a tick; one that does not, does not', async () => {
    const { page, errors, done } = await open('desktop');
    // A decision with its real hash (keccak256 of its canonical form, src/aiPilot.ts decisionHash), and the same
    // decision with its share changed afterwards.
    const real = { at: 1795880000000, candle: 1795867200, asset: 'BTC', model: 'test', target: 0.25, proposed: 0.25, prev: null, reason: 'Price is above its averages, so holding a little.', reasonKo: '가격이 평균 위에 있어 조금 들어요.', signals: [], price: 100, hash: '0x6aa839752b267cf14b042fc1509c2100a6e99a50394ac1ce31a7b2b4b123d3ed' };
    let ds = [real];
    await aiOn(page, () => ds);
    await page.reload();
    const row = page.locator('.hz-row.ai');
    await row.locator('.hz-money .ct').waitFor({ timeout: 60_000 });
    await row.locator('.hz-open').click();
    await page.locator('.aip-list li').first().waitFor({ timeout: 10_000 });
    await page.locator('.aip-hash .btn').first().click();
    await page.locator('.aip-hash .jr-ok').waitFor({ timeout: 5_000 });
    assert.equal(await page.locator('.aip-hash .jr-ok .tick').count(), 1, 'the tick is drawn next to "matches the record"');
    assert.match(await page.locator('.aip-hash .jr-ok').innerText(), /matches the record/);
    assert.deepEqual(errors, []);
    await done();

    const b = await open('desktop');
    ds = [{ ...real, target: 0.5 }];
    await aiOn(b.page, () => ds);
    await b.page.reload();
    await b.page.locator('.hz-row.ai .hz-money .ct').waitFor({ timeout: 60_000 });
    await b.page.locator('.hz-row.ai .hz-open').click();
    await b.page.locator('.aip-hash .btn').first().click();
    await b.page.locator('.aip-hash .jr-bad').waitFor({ timeout: 5_000 });
    assert.equal(await b.page.locator('.aip-hash .tick').count(), 0, 'no tick on a hash that does not match');
    assert.deepEqual(b.errors, []);
    await b.done();
  });
});

describe('hiring', () => {
  for (const size of ['desktop', 'phone']) {
    test(`${size}: the agent's mark travels to where My agents lives, and that place acknowledges it`, async () => {
      const { page, errors, done } = await open(size);
      await firstRow(page);
      await settled(page);
      await page.locator('.hz-col[data-horizon="long"] .hz-act').first().click();
      await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
      await page.locator('.modal .btn-primary.hire').click();
      await page.locator('.m-fly').waitFor({ state: 'attached', timeout: 5_000 });
      const home = page.locator(size === 'phone' ? '.tab[data-fly="mine"]' : '.nav-item[data-fly="mine"]');
      await page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('m-ack'), size === 'phone' ? '.tab[data-fly="mine"]' : '.nav-item[data-fly="mine"]', { timeout: 5_000 });
      assert.equal(await page.locator('.m-fly').count(), 0, 'the travelling mark is gone once it arrives');
      await page.waitForFunction((sel) => !document.querySelector(sel)?.classList.contains('m-ack'), size === 'phone' ? '.tab[data-fly="mine"]' : '.nav-item[data-fly="mine"]', { timeout: 5_000 });
      // And the agent is there.
      await home.click();
      await page.waitForSelector('.mine-page .slot.mine', { timeout: 30_000 });
      assert.equal(await page.locator('.mine-page .slot.mine').count(), 1);
      assert.deepEqual(errors, []);
      await done();
    });
  }
});

describe('moving between things', () => {
  test('a row opens into its detail view and closing returns to the list, scrolled where it was', async () => {
    const { page, errors, done } = await open('desktop');
    await firstRow(page);
    await settled(page);
    await page.locator('.hz-row.ai').waitFor({ timeout: 30_000 });   // the rows have their final height
    // Scrolled part of the way down, and a row that is whole in view there. On a tall window the panel scrolls; on
    // a short one (this test's 1440x900) the panel stands at its full height and the page scrolls.
    const body = page.locator('.tdock-body');
    const inPanel = await body.evaluate((el) => el.scrollHeight - el.clientHeight > 100);
    const target = page.locator('.hz-col[data-horizon="swing"] .hz-row[data-agent]').last();
    if (inPanel) await body.evaluate((el) => { el.scrollTop = 120; });
    else await page.evaluate(() => { const bar = document.querySelector('.vn-bar').getBoundingClientRect(); window.scrollTo(0, window.scrollY + bar.top - 120); });
    await page.waitForTimeout(200);
    const seen = await target.evaluate((el) => { const r = el.getBoundingClientRect(), bar = document.querySelector('.vn-bar').getBoundingClientRect(); return r.top >= bar.bottom && r.bottom <= window.innerHeight; });
    assert.ok(seen, 'the row is in view under the bar, so opening it does not scroll anything');
    const id = await target.getAttribute('data-agent');
    const where = () => (inPanel ? body.evaluate((el) => el.scrollTop) : page.evaluate(() => Math.round(window.scrollY)));
    const most = () => (inPanel ? body.evaluate((el) => el.scrollHeight - el.clientHeight) : page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight));
    const at = await where();
    const parts = () => page.evaluate(() => [...document.querySelector('.hz').children].map((c) => `${c.className}:${Math.round(c.getBoundingClientRect().height)}`).join(' '));
    const was = await parts();
    await target.locator('.hz-open').click();
    await page.waitForSelector('.bt.v2', { timeout: 30_000 });
    await settled(page);
    assert.equal(await page.locator('.tdock-tabs [role=tab][aria-selected=true]').count(), 1);
    await page.locator('.tdock-head .icon-btn').last().click();
    await page.waitForSelector(`.hz [data-agent="${id}"]`, { timeout: 10_000 });
    assert.equal(await page.locator('.bt.v2').count(), 0, 'the detail view is closed');
    // The list's top rows can change height for a moment after it comes back; its place is held through that
    // (and if the list itself came back shorter, it is as near to where it was as it can scroll).
    const place = async () => ({ top: await where(), want: Math.min(at, await most()) });
    for (let i = 0; i < 40; i++) { const p = await place(); if (Math.abs(p.top - p.want) <= 1) break; await page.waitForTimeout(100); }
    const now = await place();
    assert.ok(at > 0, 'the list was scrolled');
    assert.ok(Math.abs(now.top - now.want) <= 1, `the list is where it was (${now.top} for ${now.want}; its parts before: ${was}; after: ${await parts()})`);
    assert.ok(await page.locator(`.hz [data-agent="${id}"]`).isVisible(), 'and the row it opened from is on screen');
    // Nothing is left named for a transition, and the page answers clicks again.
    await page.waitForFunction(() => !document.documentElement.dataset.vt, null, { timeout: 5_000 });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('[style*="view-transition-name"]')].length), 0);
    assert.deepEqual(errors, []);
    await done();
  });
});
