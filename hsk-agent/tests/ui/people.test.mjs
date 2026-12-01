// "Made by people" (src/Shared.tsx `PeopleBoard`): the ranking of shared agents.
//  - On a fresh server the list is the ten examples the Moa team wrote: each labelled as an example, none with a
//    nickname or a wallet, each with a real backtest, and every count zero (a zero is not printed).
//  - The tab opens on the coin on screen. "Result" ranks by the return against just holding the same coin over the
//    same days (round 9: was the raw return); the order is recomputed here from the figures each row carries
//    (data-total, data-hold), the server's counts (likes, hires) and its dates (newest). A person's agent is ranked by
//    the same rule, with its own label.
//  - Every like and hire count on screen is the number the server sent; a like shows the server's answer, never a
//    number the page made up.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, close, go, launch, open, settled, SIZES } from './helpers.mjs';

after(close);

const rows = (page) => page.locator('.rk-list[data-sort] .rk-row');
/** Open the ranking and wait until every backtest is in (the order waits for them). `all`: every coin, not the one on screen. */
async function board(page, all = true) {
  await page.locator('.mp-tabs [data-tab="people"]').click();
  await rows(page).first().waitFor({ timeout: 180_000 });
  if (all) {
    await page.locator('.rk-tools .mp-coins [data-coin="all"]').click();
    await page.waitForFunction(() => document.querySelector('.rk-how')?.dataset.coin === 'all');
    await rows(page).first().waitFor({ timeout: 180_000 });
  }
  await settled(page);
}
/** What each row shows, top to bottom. `money` is the figure in the page (whole dollars in English). */
const read = (page) => rows(page).evaluateAll((xs) => xs.map((x) => ({
  id: x.dataset.shared, rank: x.dataset.rank, seed: x.dataset.seed === '1', top: x.classList.contains('top'),
  n: x.querySelector('.rk-n').textContent.trim(), name: x.querySelector('.rk-name b').textContent, line: x.querySelector('.rk-name small').textContent,
  label: x.querySelector('.sh-label').textContent.trim(), maker: x.querySelector('.rk-maker')?.textContent ?? null,
  money: x.querySelector('.pf-hero .ct-v')?.textContent ?? null, hold: x.querySelector('.pf-hold')?.firstChild?.textContent ?? null,
  likes: x.querySelector('.like b')?.textContent ?? '', likesAttr: x.querySelector('.like').dataset.likes, liked: x.querySelector('.like').getAttribute('aria-pressed'),
  hires: x.querySelector('.rk-hires')?.textContent.trim() ?? null, hiresAttr: x.dataset.hires,
  total: x.dataset.total === '' ? null : Number(x.dataset.total), holdAt: x.dataset.hold === '' ? null : Number(x.dataset.hold),
  drop: x.querySelector('.rk-drop')?.textContent ?? null, mark: x.dataset.mark,
  acts: [...x.querySelectorAll('.rk-acts button')].map((b) => b.textContent),
})));
const dollars = (s) => Number(s.replace(/[$,]/g, ''));
/** What "result" ranks by: the return minus holding over the same days (null: no result for the period). */
const excess = (r) => (r.total === null || r.holdAt === null ? null : r.total - r.holdAt);
/** Placed rows best first, then the rows with no result. */
function byExcess(shown) {
  const placed = shown.filter((r) => excess(r) !== null), none = shown.filter((r) => excess(r) === null);
  return { placed, none, sorted: [...placed].sort((a, b) => excess(b) - excess(a)) };
}
const wire = (page) => page.evaluate(async () => (await (await fetch('/api/shared')).json()).agents);
/** Every like and hire number on the rows is the server's, digit for digit. */
function sameCounts(shown, sent) {
  const by = new Map(sent.map((a) => [a.id, a]));
  for (const r of shown) {
    const a = by.get(r.id);
    assert.ok(a, `${r.id} is on the wire`);
    assert.equal(r.likes, a.likes ? String(a.likes) : '', `${r.id}: the like count shown is the one sent (a zero is not printed)`);
    assert.equal(r.likesAttr, String(a.likes));
    assert.equal(r.hiresAttr, String(a.hires), `${r.id}: the hire count is the one sent`);
    assert.equal(r.hires, a.hires ? `${a.hires} hired` : null, 'a hire count is printed only when someone hired it');
    assert.equal(r.liked, String(!!a.liked));
  }
}
const sortBy = (page, s) => page.locator(`.rk-sort [data-sort="${s}"]`).click().then(() => page.waitForFunction((x) => document.querySelector('.rk-list[data-sort]')?.dataset.sort === x, s));

describe('made by people: the examples and the ranking', () => {
  test('a fresh server shows the ten examples by the Moa team: labelled, nobody\'s nickname, real results, every count zero', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await board(page);
    const sent = await wire(page);
    assert.equal(sent.length, 10);
    const shown = await read(page);
    assert.equal(shown.length, 10);
    assert.deepEqual([...shown.map((r) => r.id)].sort(), [...sent.map((a) => a.id)].sort(), 'the ten on the wire, each once');
    for (const r of shown) {
      const a = sent.find((x) => x.id === r.id);
      assert.equal(r.seed, true);
      assert.equal(r.label, 'Example by the Moa team', `${r.id}: labelled as an example`);
      assert.equal(r.maker, null, `${r.id}: no "by someone" line`);
      assert.equal(r.name, a.seed.name.en);
      assert.equal(r.line, a.seed.line.en);
      assert.equal(a.nick, undefined, 'no nickname on the wire');
      assert.match(a.creator, /^0x0{40}$/, 'no wallet on the wire');
      assert.match(r.money, /^\$[\d,]+$/, `${r.id}: its own money for the year`);
      assert.match(r.hold, /^Just holding \$[\d,]+/);
      assert.deepEqual(r.acts, ['Details', 'Hire']);
      assert.deepEqual([r.likes, r.hires, r.liked], ['', null, 'false'], 'counts are zero: the heart alone, no number');
      assert.notEqual(r.mark, 'made', `${r.id}: an example wears its family's mark, not the plain one`);
      assert.match(r.drop, /^Worst drop −\d+\.\d%$/, `${r.id}: its worst drop over the same days`);
    }
    assert.doesNotMatch(await page.locator('.rk').innerText(), /0x[0-9a-f]{4}…|by .* · 0x|Made by a person/i, 'no person, no wallet anywhere on the tab');
    sameCounts(shown, sent);
    // only the examples so far: the line under the heading says so; every like is a heart with no number
    assert.match(await page.locator('.rk .mp-sub').innerText(), /^Only examples by the Moa team for now\. Share one and it shows up here\.$/);
    assert.equal(await page.locator('.rk .like.zero').count(), 10);
    assert.equal(await page.locator('.rk .like b, .rk .rk-hires').count(), 0, 'no zero printed anywhere');
    // the places: 1, 2, 3… with the first three set apart
    assert.deepEqual(shown.map((r) => r.n), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    assert.deepEqual(shown.map((r) => r.top), [true, true, true, false, false, false, false, false, false, false]);
    // the order is the result against holding each agent's own coin, best first, worked out again from the rows' figures
    // Copy sweep (changed on purpose): "past results" is said once, in the bold half; no second "promises nothing".
    assert.match(await page.locator('.rk-how').innerText(), /Best against just holding over the last year first · past results\. Each one is compared with just holding its own coin over the same days\.$/);
    const ex = byExcess(shown);
    assert.equal(ex.none.length, 0, 'every example has a year');
    assert.deepEqual(shown.map((r) => r.id), ex.sorted.map((r) => r.id), `best against holding first: ${shown.map((r) => excess(r).toFixed(3))}`);
    // the money on each row is its own figure for the year: $1,000 grown by its return
    for (const r of shown) assert.equal(dollars(r.money), Math.round(1000 * (1 + r.total)), `${r.id}: the money shown is its result`);
    const money = shown.map((r) => dollars(r.money));
    assert.ok(new Set(money).size >= 5, 'real results differ');
    // not the raw money order: the examples on a coin that fell are not pushed to the bottom by their coin
    assert.notDeepEqual(shown.map((r) => r.id), [...shown].sort((a, b) => b.total - a.total).map((r) => r.id), 'ranked against holding, not by raw return');
    // another period re-ranks by that period's figures; where an agent has no result it has no place and comes last
    await page.locator('.rk-tools .pf-switch button').nth(2).click();
    await page.waitForTimeout(300);
    await settled(page);
    const three = await read(page);
    const { placed, none, sorted } = byExcess(three);
    assert.deepEqual(placed.map((r) => r.id), sorted.map((r) => r.id));
    assert.deepEqual(three.map((r) => excess(r) !== null), [...placed.map(() => true), ...none.map(() => false)], 'no result: last');
    assert.ok(none.every((r) => !r.money && !r.drop), 'no result: no money and no drop shown');
    assert.deepEqual(placed.map((r) => r.n), placed.map((_, i) => String(i + 1)));
    assert.ok(none.every((r) => r.n === '–' && r.rank === ''));
    assert.match(await page.locator('.rk-how').innerText(), /the last 3 years/);
    // one coin: only its agents, ranked among themselves from 1, against holding that coin
    await page.locator('.rk-tools .mp-coins [data-coin="HSK"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.rk-list[data-sort] .rk-row').length === 2, null, { timeout: 10_000 });
    assert.ok((await read(page)).every((r) => r.name.startsWith('HSK')));
    assert.match(await page.locator('.rk-how').innerText(), /Compared with just holding HSK over the same days/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('in Korean the examples are named in Korean and labelled "Moa 팀 예시"', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko' });
    await page.locator('.nav-item').filter({ hasText: '에이전트 마켓' }).first().click();
    await board(page, false);
    // it opens on the coin on screen (bitcoin), not on every coin at once
    assert.equal(await page.locator('.rk-tools .mp-coins [aria-pressed="true"]').getAttribute('data-coin'), 'BTC');
    assert.match(await page.locator('.rk-how').innerText(), /같은 기간 BTC를 그냥 들고 있었을 때와 비교해요/);
    const sent = await wire(page);
    const shown = await read(page);
    for (const r of shown) {
      const a = sent.find((x) => x.id === r.id);
      assert.equal(r.label, 'Moa 팀 예시');
      assert.equal(r.name, a.seed.name.ko);
      assert.match(r.name, /[가-힣]/);
      assert.equal(r.hires, null, '맡긴 사람이 없으면 숫자를 쓰지 않아요');
      assert.match(r.drop, /^최대 하락 −\d+\.\d%$/);
    }
    assert.match(await page.locator('.rk-how').innerText(), /지난 1년, 그냥 보유보다 나은 순 · 과거 결과예요\./);
    assert.match(await page.locator('.rk .mp-sub').innerText(), /지금은 Moa 팀 예시만 있어요\. 공유하면 여기 올라와요\./);
    assert.deepEqual(await page.locator('.rk-sort button').allInnerTexts(), ['결과', '좋아요', '맡긴 사람', '최신']);
    assert.match(await page.locator('.rk .sh-make').innerText(), /만들어서 공유하기/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('an example opens, is hired like any shared agent, and the hire sheet says whose it is', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'agents');
    await board(page);
    const first = (await read(page))[0];
    await rows(page).first().locator('.rk-acts .mp-run:not(.ghost)').click();
    await page.waitForSelector('#hire-budget', { timeout: 10_000 });
    assert.match(await page.locator('.modal').innerText(), new RegExp(first.name));
    assert.match(await page.locator('.modal .hire-maker').innerText(), /the Moa team[\s\S]*Example by the Moa team[\s\S]*No creator fee/);
    assert.doesNotMatch(await page.locator('.modal .hire-maker').innerText(), /0x0000|Made by a person/);
    await page.keyboard.press('Escape');
    // "Details" opens the agent in full, on this page: its rule in words, its money and curve, the marks against holding
    await rows(page).first().locator('.rk-acts .mp-run.ghost').click();
    const full = page.locator('.modal .sh-card');
    await full.locator('.pf-hero').waitFor({ timeout: 10_000 });
    assert.equal(await full.locator('.mc-name b').innerText(), first.name);
    assert.match(await full.locator('.sh-label').innerText(), /Example by the Moa team/);
    assert.deepEqual((await full.locator('.sh-rule li').allInnerTexts()).map((x) => x.split(':')[0]), ['Buy', 'Sell'], 'when it buys and when it sells');
    assert.equal(await full.locator('.mc-chart svg').count(), 1);
    assert.equal(await full.locator('.pf-mark').count(), 3, '3 months, 1 year, 3 years against holding');
    await settled(page);
    assert.equal(await full.locator('.pf-hero .ct-v').innerText(), first.money, 'the same figure as its row');
    assert.equal(await full.locator('.like').getAttribute('data-likes'), '0');
    await page.locator('.modal .btn-primary.hire').click();
    await page.waitForSelector('#hire-budget', { timeout: 10_000 });
    await page.keyboard.press('Escape');
    // a share link opens the same example, with the same label and the server's counts
    await page.goto(`${BASE}/?agent=${first.id}`);
    await page.locator('.sh-link .sh-card .pf-hero').waitFor({ timeout: 120_000 });
    assert.match(await page.locator('.sh-link .sh-label').innerText(), /Example by the Moa team/);
    assert.equal(await page.locator('.sh-link [data-likes]').count(), 0, 'no like count while it is zero');
    assert.equal(await page.locator('.sh-link [data-hires]').getAttribute('data-hires'), '0');
    assert.match(await page.locator('.sh-link .sh-facts').innerText(), /^No creator fee\s+No hires yet$/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('made by people: the order and the counts against the wire', () => {
  const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const rule = (n) => ({ buy: [{ a: { k: 'price' }, op: 'above', b: { k: 'sma', n } }], sell: [{ a: { k: 'price' }, op: 'below', b: { k: 'sma', n } }] });
  const person = (id, name, n, more) => ({ id, creator: '0x12ab34cd56ef7890abcdef1234567890abcd9f0c', nick: 'Calm Otter', feeBps: 0, hires: 0, likes: 0, createdAt: 1_790_000_000_000, spec: { id, name, market: 'BTCUSDT-PERPETUAL', createdAt: 1, ...rule(n) }, ...more });
  /** A page whose /api/shared is answered here: three of the real examples and two people's agents, with counts that all differ. */
  async function stubbed({ session = false, like } = {}) {
    const ctx = await (await launch()).newContext({ viewport: SIZES.desktop });
    await ctx.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, { 'moa.lang': 'en', 'moa.level': 'some', ...(session ? { 'moa.session.v1': JSON.stringify({ address: ME, token: 'ui-test', expiresAt: Date.now() + 3_600_000 }) } : {}) });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const real = await (await fetch(`${BASE}/api/shared`)).json();
    const ex = (id, more) => ({ ...real.agents.find((a) => a.id === id), ...more });
    const sent = [
      person('aaaa000001', 'Slow 200', 200, { likes: 4, hires: 7, createdAt: 1_790_000_300_000, feeBps: 50 }),
      ex('moaex01', { likes: 11, hires: 2 }),
      person('aaaa000002', 'Fast 50', 50, { likes: 0, hires: 9, createdAt: 1_790_000_900_000, ...(session ? { liked: false } : {}) }),
      ex('moaex06', { likes: 6, hires: 0, ...(session ? { liked: true } : {}) }),
      ex('moaex09', { likes: 1, hires: 3 }),
    ];
    const asked = [];
    await page.route('**/api/shared', (r) => r.fulfill({ json: { agents: sent } }));
    await page.route('**/api/shared/like', async (r) => { const body = JSON.parse(r.request().postData() ?? '{}'); asked.push({ ...body, auth: r.request().headers().authorization }); return like ? like(r, body, sent) : r.fulfill({ status: 500, json: {} }); });
    // The session here is made up: the vault check must not log it out.
    if (session) await page.route('**/api/vault', (r) => r.fulfill({ json: { configured: false, signedIn: true } }));
    await page.goto(BASE + '/');
    await go(page, 'agents');
    await board(page);
    return { page, errors, sent, asked, done: () => ctx.close() };
  }

  test('each order is the one recomputed from what the server sent, and every count on screen is the server\'s', async () => {
    const { page, errors, sent, done } = await stubbed();
    const id = (xs) => xs.map((x) => x.id);
    // result (the default): against holding each agent's own coin, best first, from the rows' own figures
    let shown = await read(page);
    assert.equal(shown.length, 5);
    assert.deepEqual(shown.map((r) => r.id), byExcess(shown).sorted.map((r) => r.id));
    assert.deepEqual(shown.map((r) => r.n), ['1', '2', '3', '4', '5']);
    sameCounts(shown, sent);
    assert.equal(await page.locator('.rk-zero').count(), 0, 'there are likes: no "no likes yet"');
    // a person's agent beside the examples, ranked by the same rule, with its own label and maker
    for (const r of shown) {
      if (r.id.startsWith('moaex')) { assert.equal(r.label, 'Example by the Moa team'); assert.equal(r.maker, null); }
      else { assert.equal(r.label, 'Made by a person · not verified'); assert.match(r.maker, /^by Calm Otter · 0x12ab…9f0c/); }
    }
    assert.match(shown.find((r) => r.id === 'aaaa000001').maker, /Creator fee 0\.5%$/);
    // likes, hires, newest: recomputed here from the wire
    await sortBy(page, 'likes');
    shown = await read(page);
    assert.deepEqual(id(shown), id([...sent].sort((a, b) => b.likes - a.likes)), 'most liked first');
    // Copy sweep (changed on purpose): the sort is said; the note on how likes are counted is gone.
    assert.match(await page.locator('.rk-how').innerText(), /^Most liked first\.$/);
    sameCounts(shown, sent);
    // a count of zero earns no place and no medal (round 10: four agents tied at 0 likes wore gold, silver and bronze)
    assert.deepEqual(shown.map((r) => r.n), shown.map((r) => (sent.find((x) => x.id === r.id).likes > 0 ? String(shown.filter((y) => sent.find((x) => x.id === y.id).likes > 0).indexOf(r) + 1) : '–')));
    assert.equal(shown.find((r) => r.id === 'aaaa000002').n, '–');
    assert.equal(await page.locator('.rk-row[data-likes="0"].top').count(), 0);
    await sortBy(page, 'hires');
    shown = await read(page);
    assert.deepEqual(id(shown), id([...sent].sort((a, b) => b.hires - a.hires)), 'most hired first');
    sameCounts(shown, sent);
    assert.equal(shown.find((r) => r.id === 'moaex06').n, '–', 'nobody hired it: no place');
    assert.equal(await page.locator('.rk-row[data-hires="0"].top').count(), 0);
    await sortBy(page, 'new');
    shown = await read(page);
    assert.deepEqual(id(shown), id([...sent].sort((a, b) => b.createdAt - a.createdAt)), 'newest first');
    assert.deepEqual(shown.map((r) => r.n), ['1', '2', '3', '4', '5']);
    sameCounts(shown, sent);
    // nothing on the tab shows a count the server did not send
    const numbers = await rows(page).evaluateAll((xs) => xs.flatMap((x) => [Number(x.dataset.likes), Number(x.dataset.hires)]));
    assert.deepEqual([...numbers].sort((a, b) => a - b), [...sent.flatMap((a) => [a.likes, a.hires])].sort((a, b) => a - b));
    const printed = await page.locator('.rk .like b, .rk .rk-hires').evaluateAll((xs) => xs.map((x) => Number(x.textContent.replace(/\D/g, ''))));
    assert.ok(printed.every((n) => n > 0) && printed.every((n) => sent.some((a) => a.likes === n || a.hires === n)), `every printed count is a non-zero count the server sent: ${printed}`);
    assert.deepEqual(errors, []);
    await done();
  });

  test('logged out, a like asks to log in: nothing is sent and the count stays the server\'s', async () => {
    const { page, errors, sent, asked, done } = await stubbed();
    const btn = page.locator('.rk-row[data-shared="moaex01"] .like');
    assert.equal(await btn.locator('b').innerText(), '11');
    await btn.click();
    await page.locator('.toast', { hasText: 'Log in to like it.' }).waitFor({ timeout: 5_000 });
    assert.equal(asked.length, 0, 'no request without a login');
    assert.equal(await btn.locator('b').innerText(), '11');
    assert.equal(await btn.getAttribute('aria-pressed'), 'false');
    sameCounts(await read(page), sent);
    assert.deepEqual(errors, []);
    await done();
  });

  test('logged in, a like shows the server\'s answer (not a number of the page\'s own), toggles, and a failure changes nothing', async () => {
    // The server answers with counts that are deliberately not "one more": the page must show them as they are.
    const answers = [{ likes: 40, liked: true }, { likes: 39, liked: false }];
    const { page, errors, sent, asked, done } = await stubbed({
      session: true,
      like: (r, body, list) => {
        if (body.id === 'moaex09') return r.fulfill({ status: 500, json: { error: 'no' } });
        const a = list.find((x) => x.id === body.id), next = answers.shift();
        return r.fulfill({ json: { ok: true, agent: { ...a, ...next } } });
      },
    });
    sameCounts(await read(page), sent);
    const row = (id) => page.locator(`.rk-row[data-shared="${id}"] .like`);
    assert.equal(await row('moaex06').getAttribute('aria-pressed'), 'true', 'the list said this wallet likes it');
    const btn = row('aaaa000002');
    assert.deepEqual([await btn.locator('b').count(), await btn.getAttribute('data-likes'), await btn.getAttribute('aria-pressed')], [0, '0', 'false'], 'zero likes: the heart alone');
    await btn.click();
    await page.waitForFunction(() => document.querySelector('.rk-row[data-shared="aaaa000002"] .like').dataset.likes === '40', null, { timeout: 5_000 });
    assert.deepEqual(asked[0], { id: 'aaaa000002', on: true, auth: 'Bearer ui-test' });
    assert.deepEqual([await btn.locator('b').innerText(), await btn.getAttribute('aria-pressed')], ['40', 'true'], 'what the server answered');
    await btn.click();
    await page.waitForFunction(() => document.querySelector('.rk-row[data-shared="aaaa000002"] .like').dataset.likes === '39', null, { timeout: 5_000 });
    assert.deepEqual([asked[1].id, asked[1].on], ['aaaa000002', false], 'the second press takes it back');
    assert.deepEqual([await btn.locator('b').innerText(), await btn.getAttribute('aria-pressed')], ['39', 'false']);
    // a like the server did not take: said, and the count stays what the server last sent
    await row('moaex09').click();
    await page.locator('.toast', { hasText: 'The like was not saved' }).waitFor({ timeout: 5_000 });
    assert.deepEqual([await row('moaex09').locator('b').innerText(), await row('moaex09').getAttribute('aria-pressed')], ['1', 'false']);
    // every other row is untouched
    const now = await read(page);
    sameCounts(now.filter((r) => r.id !== 'aaaa000002'), sent);
    assert.deepEqual(errors, []);
    await done();
  });
});
