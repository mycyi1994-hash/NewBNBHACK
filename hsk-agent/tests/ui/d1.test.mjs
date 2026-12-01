// Round 9, team D1: the area under the chart and colour, as a person sees it.
//   - at most three control layers before the first agent (tabs, one bar with the side and the period, one line);
//   - Moa AI in one slot (pinned over the columns) at 2000, 1440 and 390; resting here, it shows its last recorded
//     decision read-only, never a disabled hire button;
//   - colour: green only for money above what was put in (the detail's period cells, the curve, the badges);
//   - a lab agent's detail carries the lab warning and no risk dots; the tab row holds no long note at 2000 and keeps
//     ✕ on its row at 390;
//   - My agents with no vault: the 데모 badge, "주문은 어디에도 보내지 않아요", the ring labelled 예산;
//   - recent swaps in plain words; one button system; Korean headings that break between words.
// Mocked responses here are test data only.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, close, firstRow, launch, noOverflow, openAt, settled } from './helpers.mjs';

after(close);

const WIDE = { width: 2000, height: 1100 }, DESK = { width: 1440, height: 900 }, OWNER_W = { width: 1210, height: 935 }, PHONE = { width: 390, height: 844 };

/** A page with no AI mocks (this server has no AI key) in a language, at a size. */
async function plain(viewport, lang = 'ko', storage = {}, setup) {
  const ctx = await (await launch()).newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (setup) await setup(page);
  await page.goto(BASE + '/');
  await page.evaluate((s) => { localStorage.clear(); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, { 'moa.lang': lang, 'moa.level': 'some', ...storage });
  await page.goto(BASE + '/');
  return { page, errors, done: () => ctx.close() };
}

describe('the board under the chart', () => {
  for (const [name, view] of [['1210x935', OWNER_W], ['1440x900', DESK], ['2000x1100', WIDE], ['390x844', PHONE]]) {
    test(`${name}: tabs, one bar, one line, then Moa AI in its pinned slot and the columns; nothing wider than the screen`, async () => {
      const { page, errors, done } = await openAt(view, 'ko');
      await firstRow(page);
      await page.locator('.hz-pin .hz-row.ai').waitFor({ timeout: 30_000 });
      await settled(page);
      // The controls over the first agent, top to bottom: the dock's tabs, the bar, the line. Nothing else.
      const layers = await page.evaluate(() => {
        const tk = document.querySelector('.tk');
        const hz = tk.querySelector('.hz');
        const before = [...tk.children].filter((el) => el !== hz).map((el) => el.className);
        const inHz = [];
        for (const el of hz.children) { if (el.classList.contains('hz-pin')) break; inHz.push(el.className); }
        return { before, inHz };
      });
      assert.deepEqual(layers.before, ['vn-bar'], 'one bar over the board');
      assert.deepEqual(layers.inHz, ['tk-line'], 'one line, then Moa AI');
      // The bar holds the side and the period; the line holds the side's caption and the reading of the badges.
      assert.equal(await page.locator('.vn-bar .vn-switch').count(), 1);
      assert.equal(await page.locator('.vn-bar .pf-switch').count(), 1);
      assert.equal(await page.locator('.tk-line .vn-line').count(), 1);
      assert.equal(await page.locator('.hz-line:not(.tk-line .hz-line)').count(), 0, 'no second grey note');
      // Moa AI: one slot, over the columns, whatever the size.
      assert.equal(await page.locator('.hz-row.ai').count(), 1);
      const [ai, grid] = await Promise.all([page.locator('.hz-pin .hz-row.ai').boundingBox(), page.locator('.hz-grid').boundingBox()]);
      assert.ok(ai.y + ai.height <= grid.y + 1, 'Moa AI is over the columns');
      // Every row with an amount keeps a short comparison against holding.
      const bare = await page.locator('.hz-grid .hz-row[data-agent]:not([hidden])').evaluateAll((xs) => xs.filter((r) => r.getClientRects().length && r.querySelector('.hz-money .ct') && !r.querySelector('.hz-money .pf-vs')).map((r) => r.dataset.agent));
      assert.deepEqual(bare, []);
      // One button system: the hire buttons are the solid primary, all the same height.
      const heights = await page.locator('.hz-grid .hz-act:visible').evaluateAll((xs) => [...new Set(xs.map((x) => Math.round(x.getBoundingClientRect().height)))]);
      assert.equal(heights.length, 1, `one height for the row actions (${heights.join(', ')})`);
      assert.equal(await page.locator('.hz-grid .hz-row .btn-primary, .hz-grid .hz-row .btn.sm').count(), 0, 'no old button looks in the rows');
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('Moa AI resting on this server with a decision on record: that decision, read-only, and its log; no hire button', async () => {
    const at = Date.UTC(2026, 10, 30, 8, 0);
    const { page, errors, done } = await plain(DESK, 'en', {}, (p) => p.route('**/api/ai/decisions**', (route) => {
      const asset = new URL(route.request().url()).searchParams.get('asset');
      const d = { at, candle: Math.floor(at / 1000), asset, model: 'test', target: 0.35, proposed: 0.35, prev: 0.25, reason: 'Test.', reasonKo: '테스트.', signals: [], price: 100, hash: `0x${'1'.repeat(64)}` };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ asset, state: 'noKey', every: 14_400_000, model: null, decisions: [d], paper: null, count: 1 }) });
    }));
    const ai = page.locator('.hz-pin .hz-row.ai');
    await ai.waitFor({ timeout: 60_000 });
    assert.match(await ai.locator('.hz-money').innerText(), /^Last decision: 35% in the coin · /);
    assert.equal(await ai.locator('button[disabled]').count(), 0, 'nothing disabled on the row');
    assert.equal(await ai.locator('.hz-act').innerText(), 'Decision log');
    assert.ok(await ai.locator('.hz-act').evaluate((el) => el.classList.contains('b-secondary')));
    await ai.locator('.hz-act').click();
    await page.locator('.hz-log .aip-log').waitFor({ timeout: 10_000 });
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('colour: green only for money above what was put in', () => {
  test('the detail: a period that beat holding on a loss reads "lost less" in ink; the curve is never red; risk is not green', async () => {
    const { page, errors, done } = await openAt(DESK, 'en');
    await firstRow(page);
    await page.locator('.hz-col[data-horizon="long"] .hz-row[data-agent] .hz-open').first().click();
    await page.locator('.bt .dt-cells').waitFor({ timeout: 30_000 });
    await settled(page);
    const pos = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--pos').trim());
    const cells = await page.locator('.dt-cell').evaluateAll((xs) => xs.map((x) => ({ cls: x.className, pct: x.querySelector('b')?.getAttribute('aria-label') ?? x.querySelector('b')?.textContent ?? '', em: x.querySelector('em')?.textContent ?? '', color: getComputedStyle(x.querySelector('em')).color })));
    const green = (c) => /rgb\(24, 128, 56\)/.test(c);
    for (const c of cells) {
      if (/\bgain\b/.test(c.cls)) assert.match(c.pct, /^\+/, `green only above the stake: ${JSON.stringify(c)}`);
      else assert.equal(green(c.color), false, `not green: ${JSON.stringify(c)}`);
      if (/\bless\b/.test(c.cls)) assert.match(c.em, /lost less/);
    }
    assert.equal(pos.length > 0, true);
    // risk dots: never green
    const dots = await page.locator('.dt-dots i.on').evaluateAll((xs) => xs.map((x) => getComputedStyle(x).backgroundColor));
    assert.equal(dots.some((c) => /rgb\(52, 168, 83\)/.test(c)), false, 'a low risk is not a green light');
    assert.deepEqual(errors, []);
    await done();
  });

  test('the badges: behind holding is an outline in ink, not a red pill', async () => {
    const { page, errors, done } = await openAt(DESK, 'ko');
    await firstRow(page);
    await settled(page);
    const reds = await page.locator('.hz .pf-vs.behind').evaluateAll((xs) => xs.map((x) => getComputedStyle(x).backgroundColor).filter((c) => !/rgba\(0, 0, 0, 0\)|transparent/.test(c)));
    assert.deepEqual(reds, [], 'no filled red badge');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the detail under the chart', () => {
  /** Open the first agent, then step back through the list (the last in column order is a lab agent) until one is a lab agent. */
  async function labDetail(page) {
    await firstRow(page);
    await page.locator('.hz-col[data-horizon="long"] .hz-row[data-agent] .hz-open').first().click();
    await page.locator('.bt .dt-who').waitFor({ timeout: 30_000 });
    for (let i = 0; i < 16 && !(await page.locator('.dt-lab').count()); i++) {
      await page.evaluate(() => document.querySelector('.bt-step button')?.click());
      await page.waitForTimeout(400);
    }
    await page.locator('.dt-lab').waitFor({ timeout: 10_000 });
  }

  test('a lab agent: the lab warning in the detail, its mark beside the name, no risk dots', async () => {
    const { page, errors, done } = await openAt(DESK, 'ko');
    await labDetail(page);
    assert.match(await page.locator('.dt-lab').innerText(), /실험실[\s\S]*Moa는 추천하지 않아요/);
    assert.equal(await page.locator('.dt-who .hz-lab').innerText(), '실험실');
    assert.equal(await page.locator('.dt-dots').count(), 0, 'no risk dots for a lab agent');
    assert.doesNotMatch(await page.locator('.dt-risk').innerText(), /위험 낮음/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('2000: the fee note is under the detail, not in the tab row; 390: ✕ stays on the tab row and no tab is cut', async () => {
    {
      const { page, errors, done } = await openAt(WIDE, 'ko');
      await labDetail(page);
      const head = await page.locator('.tdock-head').innerText();
      assert.ok(head.length < 80, `the tab row is tabs only (${head.length} chars)`);
      assert.match(await page.locator('.bt .dt-foot').innerText(), /수수료/);
      assert.deepEqual(errors, []);
      await done();
    }
    {
      const { page, errors, done } = await openAt(PHONE, 'ko');
      await labDetail(page);
      const [tabs, x] = await Promise.all([page.locator('.tdock-tabs').boundingBox(), page.locator('.tdock-close').boundingBox()]);
      assert.ok(x.y < tabs.y + tabs.height && x.y + x.height > tabs.y, '✕ is on the tabs\' row');
      const cut = await page.locator('.tdock-tabs button').evaluateAll((xs) => xs.filter((b) => b.getClientRects().length && b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent));
      assert.deepEqual(cut, []);
      assert.equal(await page.locator('.tdock-tab-sub:visible').count(), 0, 'the tab does not repeat the clipped name');
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    }
  });
});

describe('My agents with no vault', () => {
  const NOW = Date.now(), H = 3_600_000;
  const mk = (id, rule) => ({ id, createdAt: NOW - 5 * H, source: { type: 'market', agentId: `${rule}-BTCUSDT-PERPETUAL`, kind: 'position', rule, base: 'BTC' }, asset: 'BTC', perBuyUsd: 10, budgetUsd: 100, mode: 'auto', paused: false, fired: [], fills: [], log: [{ at: NOW - 5 * H, k: 'hired', to: { perBuyUsd: 10, budgetUsd: 100 } }] });
  for (const lang of ['ko', 'en']) {
    test(`${lang}: logged out on a server that can trade, with two demo agents: the demo badge and line, 예산 on the ring, no green "running"`, async () => {
      const words = lang === 'ko' ? { tag: '데모', line: /주문은 어디에도 보내지 않아요/, ring: '예산', not: /작동 중/ } : { tag: 'Demo', line: /No order is sent anywhere/, ring: 'Budget', not: /running/ };
      const { page, errors, done } = await plain(OWNER_W, lang, { 'moa.hired.v1': JSON.stringify([mk('h1', 'basket'), mk('h2', 'trend')]) },
        (p) => p.route('**/api/vault', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ configured: false, service: true, signedIn: false }) })));
      await page.locator('.tdock .md-row').first().waitFor({ timeout: 60_000 });
      await page.locator('.md-sum .fork-badge').waitFor({ timeout: 30_000 });
      assert.equal(await page.locator('.md-sum .fork-badge').innerText(), words.tag);
      assert.match(await page.locator('.md-sum .md-demo').innerText(), words.line);
      assert.equal(await page.locator('.md-ring .pf-center > small').innerText(), words.ring);
      assert.doesNotMatch(await page.locator('.md-sum .md-head').innerText(), words.not);
      assert.equal(await page.locator('.md-sum .pf-live.on').count(), 0);
      assert.deepEqual(errors, []);
      await done();
    });
  }
});

describe('recent swaps', () => {
  test('compact rows in plain words: "10시간 전", a dollar sign on the price, and a line when the pool is quiet', async () => {
    const { page, errors, done } = await openAt(OWNER_W, 'ko');
    await page.waitForSelector('.chart-card', { timeout: 30_000 });
    await page.locator('.segmented.venue button').nth(1).click();
    await page.locator('.tdock-tabs [role=tab]', { hasText: '최근 스왑' }).click({ timeout: 60_000 });
    await page.locator('.swp[data-swaps], .swp-note[data-quiet]').first().waitFor({ timeout: 90_000 });
    const rows = await page.locator('.swp-row').evaluateAll((xs) => xs.map((x) => ({ price: x.querySelector('.swp-price').textContent, ago: x.querySelector('.swp-ago').textContent })));
    for (const r of rows) {
      assert.match(r.price, /^\$[\d,]+(\.\d+)?$/, `price with $: ${r.price}`);
      assert.match(r.ago, /^\d+(초|분|시간|일) 전$/, `when in words: ${r.ago}`);
      if (Number(r.price.replace(/[$,]/g, '')) >= 1000) assert.doesNotMatch(r.price, /\./, 'no cents above $1,000');
    }
    if (rows.length && rows.length < 5) assert.match(await page.locator('.swp-note').innerText(), /조용한 풀이에요/);
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('text', () => {
  test('Korean headings and helper lines break between words', async () => {
    const { page, errors, done } = await openAt(OWNER_W, 'ko');
    await firstRow(page);
    const styles = await page.evaluate(() => ['.hz-head', '.hz-head small', '.tk-line'].map((s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).wordBreak : 'missing'; }));
    assert.deepEqual(styles, ['keep-all', 'keep-all', 'keep-all']);
    assert.deepEqual(errors, []);
    await done();
  });
});
