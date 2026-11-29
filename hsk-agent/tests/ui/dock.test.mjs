// The area under the chart: the DEX / CEX switch (two sides in both languages, at 1440 and 390, every agent on
// exactly one side), the order of the DEX side, cards that keep their parts together on a very wide window, the
// honest CEX side, the pool group's entries, the hire sheet's line, and "My agents" (total first, the warning with
// what to do, delete with one confirmation that says what happens to the money).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, close, go, launch, noOverflow, open, settled } from './helpers.mjs';

after(close);

const WORDS = {
  en: { dex: 'DEX strategies', cex: 'CEX strategies', notYet: /Not yet: sending orders/, works: /Works now/, dexLine: /trade on HSKSwap.*your vault.*No money is needed on the exchange/, cexLine: /No orders are sent there yet/ },
  ko: { dex: 'DEX 전략', cex: 'CEX 전략', notYet: /아직 안 돼요: 거래소로 주문 보내기/, works: /돼요: API 키 연결/, dexLine: /HSKSwap에서, 내 금고 돈으로 거래해요.*거래소에는 돈이 없어도 돼요/, cexLine: /아직 주문은 보내지 않아요/ },
};

/** A Moa AI feed that is deciding and holds a quarter, for the coin asked about. */
async function aiOn(page) {
  await page.route('**/api/ai/decisions**', (route) => {
    const asset = new URL(route.request().url()).searchParams.get('asset');
    const d = { at: Date.now() - 3_600_000, candle: Math.floor(Date.now() / 1000) - 18_000, asset, model: 'test', target: 0.25, proposed: 0.25, prev: null, reason: 'Test reason.', reasonKo: '테스트 이유.', signals: [], price: 100, hash: `0x${'0'.repeat(64)}` };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ asset, state: 'on', every: 14_400_000, model: 'test', decisions: [d], paper: null, count: 1 }) });
  });
}
/** No gap records: the spread hunter is still recording. */
const noGaps = (page) => page.route('**/api/spread**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ points: [] }) }));
const firstRow = (page) => page.locator('.tk-agents div.tk-tier .ar-row').first().waitFor({ timeout: 120_000 });
const side = (page, v) => page.locator(`.vn-switch button[data-venue="${v}"]`);

describe('DEX strategies / CEX strategies under the chart', () => {
  for (const size of ['desktop', 'phone']) {
    for (const lang of ['en', 'ko']) {
      test(`${size}, ${lang}: two sides, DEX first and open; every agent is on exactly one side; the CEX side does not look like it trades`, async () => {
        const w = WORDS[lang];
        const { page, errors, done } = await open(size, '', { 'moa.lang': lang });
        await aiOn(page); await noGaps(page);
        await page.reload();
        await firstRow(page);
        // The switch: two options with these exact words, DEX selected.
        assert.deepEqual(await page.locator('.vn-switch button').allInnerTexts(), [w.dex, w.cex]);
        assert.equal(await side(page, 'dex').getAttribute('aria-pressed'), 'true');
        assert.match(await page.locator('.vn-line').innerText(), w.dexLine);
        // Every agent of the DEX side, folded tiers included: each once, each marked as trading on the DEX.
        await page.locator('.tk-ai .ar-row').waitFor({ timeout: 30_000 });
        const dex = await page.evaluate(() => [...document.querySelectorAll('.tk [data-agent]')].map((el) => ({ id: el.getAttribute('data-agent'), venue: el.getAttribute('data-venue') })));
        assert.ok(dex.length >= 20, `the list is there (${dex.length})`);
        assert.equal(new Set(dex.map((x) => x.id)).size, dex.length, 'no agent is listed twice');
        assert.deepEqual(dex.filter((x) => x.venue !== 'dex'), [], 'every agent on this side trades on the DEX');
        assert.ok(dex.some((x) => x.id.startsWith('aiPilot-')) && dex.some((x) => x.id.startsWith('basket-')) && dex.some((x) => x.id.startsWith('spread-')), 'Moa AI, the default and the spread hunter are all on the DEX side');
        assert.ok(await noOverflow(page), 'no sideways scroll on the DEX side');
        // The CEX side: the connect card's slot, what works and what does not, and nothing to hire.
        await side(page, 'cex').click();
        await page.locator('.vn-cex').waitFor({ timeout: 10_000 });
        assert.equal(await side(page, 'cex').getAttribute('aria-pressed'), 'true');
        assert.match(await page.locator('.vn-line').innerText(), w.cexLine);
        assert.equal(await page.locator('.vn-cex > :first-child').getAttribute('class'), 'vn-cex-slot', 'the connect card comes first');
        assert.ok(await page.locator('.vn-cex-slot > *').count() >= 1, 'the connect card is in its slot');
        const now = await page.locator('.vn-cex-now').innerText();
        assert.match(now, w.works); assert.match(now, w.notYet);
        const cex = await page.locator('.tk [data-agent]').count();
        assert.equal(cex, 0, 'no agent is listed on the CEX side');
        assert.equal(await page.locator('.tk .tk-hire, .tk .pf-switch').count(), 0, 'nothing to hire, and no past results to pick a period for');
        assert.ok(await noOverflow(page), 'no sideways scroll on the CEX side');
        // Together the two sides hold every agent once: none moved over, none went missing.
        await page.locator('.vn-cex-now .btn').click();
        await firstRow(page);
        assert.equal(await page.locator('.tk [data-agent]').count(), dex.length);
        assert.deepEqual(errors, []);
        await done();
      });
    }
  }

  test('the DEX side reads top to bottom: the switch, Moa AI, the default, the line, the tiers, the pool group', async () => {
    const { page, errors, done } = await open('desktop');
    await aiOn(page); await noGaps(page);
    await page.reload();
    await firstRow(page);
    await page.locator('.tk-ai .ar-row').waitFor({ timeout: 30_000 });
    const y = async (sel) => (await page.locator(sel).first().boundingBox()).y;
    const order = [await y('.vn-switch'), await y('.tk-ai .ar-row'), await y('.tk-lead div.tk-tier .ar-row'), await y('.tk-agents > .tk-none[data-kind]'), await y('.tk-agents > div.tk-tier .ar-row'), await y('.tk-pool')];
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `in order: ${order.map(Math.round).join(' ')}`);
    // The period switch sits beside the side switch, not at the far end of the header.
    const [sw, pf] = await Promise.all([page.locator('.vn-switch').boundingBox(), page.locator('.vn-bar .pf-switch').boundingBox()]);
    assert.ok(pf.x - (sw.x + sw.width) < 40, 'the period switch is next to the side switch');
    assert.equal(await page.locator('.tdock-head .pf-switch').count(), 0);
    assert.deepEqual(errors, []);
    await done();
  });

  for (const [name, viewport] of [['2000x1100', { width: 2000, height: 1100 }], ['2720x1100', { width: 2720, height: 1100 }]]) {
    test(`${name}: every card keeps its parts together, the lead row is one row, and the panel is not a slot`, async () => {
      const ctx = await (await launch()).newContext({ viewport });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await aiOn(page); await noGaps(page);
      await page.goto(BASE + '/');
      await page.evaluate(() => { localStorage.clear(); localStorage.setItem('moa.lang', 'ko'); localStorage.setItem('moa.level', 'some'); });
      await page.goto(BASE + '/');
      await firstRow(page);
      await page.locator('.tk-ai .ar-row').waitFor({ timeout: 30_000 });
      await settled(page);
      const cards = await page.evaluate(() => [...document.querySelectorAll('.tk-agents .ar-row, .tk-agents .pf-holdrow, .tk-agents .pl-lp')].filter((el) => el.getClientRects().length).map((el) => {
        const r = el.getBoundingClientRect(), box = (sel) => el.querySelector(sel)?.getBoundingClientRect();
        const name = box('.ar-main b, .pf-holdrow-name, .pl-main b'), amount = box('.ar-num > .ct, .pf-holdrow-v'), badge = box('.pf-vs, .ai-share, .pl-state, .pl-foot');
        return { w: Math.round(r.width), amountIn: !amount || (amount.right <= r.right && amount.left >= name.left && Math.abs(amount.top - name.top) <= 12), badgeAt: badge && name ? Math.round(badge.left - name.left) : 0 };
      }));
      assert.ok(cards.length >= 10);
      assert.ok(cards.every((c) => c.w >= 330 && c.w <= 560), `cards are 330 to 560 wide: ${[...new Set(cards.map((c) => c.w))].join(', ')}`);
      assert.ok(cards.every((c) => c.amountIn), 'the amount is on the name\'s line, inside the card');
      assert.ok(cards.every((c) => Math.abs(c.badgeAt) <= 4), 'the comparison with holding starts under the name, not across the row');
      // Moa AI and the default share the first row here; the default's cards are level with Moa AI's.
      const [ai, def] = await Promise.all([page.locator('.tk-ai .ar-row').boundingBox(), page.locator('.tk-lead div.tk-tier .ar-row').first().boundingBox()]);
      assert.ok(Math.abs(ai.y - def.y) <= 2 && def.x > ai.x, `one row: Moa AI at ${Math.round(ai.x)},${Math.round(ai.y)}, the default at ${Math.round(def.x)},${Math.round(def.y)}`);
      // On a window this tall the panel shows the lead row and at least a whole row of the next tier without scrolling.
      const body = await page.locator('.tdock-body').boundingBox();
      const next = await page.locator('.tk-agents > div.tk-tier .ar-row').first().boundingBox();
      assert.ok(next.y + next.height <= body.y + body.height, 'a row of the next tier is whole on screen');
      // The same on the HSKSwap chart, whose panel used to be 242px high here.
      await page.locator('.segmented.venue button').nth(1).click();
      await firstRow(page);
      assert.ok((await page.locator('.tdock').boundingBox()).height >= 340, 'the panel under the HSKSwap chart has room');
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }

  test('the pool group: the spread hunter says why it cannot be hired yet and leads to the Spread tab; a liquidity card opens the studio', async () => {
    const { page, errors, done } = await open('desktop');
    await noGaps(page);
    await page.reload();
    await firstRow(page);
    const hunter = page.locator('.tk-pool .pl-hunter');
    await hunter.locator('.pl-state .ar-skel').waitFor({ state: 'detached', timeout: 30_000 });
    assert.match(await hunter.innerText(), /Spread Hunter/);
    assert.match(await hunter.locator('.pl-state').innerText(), /Not for hire yet · .* recorded \(it needs a day\)/);
    assert.equal(await hunter.locator('.pf-vs, .tk-hire').count(), 0, 'no past result and no Hire here: it has none yet');
    assert.match(await page.locator('.tk-pool .pl-note').innerText(), /from your own wallet, not from the vault/);
    assert.equal(await page.locator('.tk-pool .tk-lp-tile').count(), 6);
    await hunter.locator('.pl-go').click();
    await page.waitForSelector('.tdock-body .sx', { timeout: 15_000 });
    assert.match(await page.locator('.tdock-tabs [role=tab][aria-selected=true]').innerText(), /Spread/);
    // Back to the list: a liquidity strategy opens the studio, on the HSKSwap side.
    await page.locator('.tdock-tabs [role=tab]').filter({ hasText: /^Agents$/ }).click();
    await page.locator('.tk-pool .tk-lp-tile').first().click({ timeout: 30_000 });
    await page.waitForSelector('.lps', { timeout: 30_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('the hire sheet says what the agent looks at and where it trades', async () => {
    const { page, errors, done } = await open('desktop');
    await firstRow(page);
    await page.locator('.tk-lead div.tk-tier .tk-hire').first().click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.equal(await page.locator('.modal .hire-reads').innerText(), 'Decides from exchange prices · trades on HSKSwap, from your vault');
    assert.deepEqual(errors, []);
    await done();
  });
});

const OWNER = '0x9e5fe1a82c358e0bcc71bcbec86084616891214c';
const at = Date.now() - 3_600_000;
const hire = (id, rule, mode, fills = []) => ({ id, createdAt: at, source: { type: 'market', agentId: `${rule}-BTCUSDT-PERPETUAL`, kind: 'position', rule, base: 'BTC' }, asset: 'BTC', perBuyUsd: rule === 'basket' ? 100 : 10, budgetUsd: rule === 'basket' ? 100 : 50, mode, paused: false, fired: [], fills, log: [{ at, k: 'hired', to: { perBuyUsd: 10, budgetUsd: 50 } }] });
const HIRED = [hire('h-auto', 'basket', 'auto'), hire('h-held', 'dualMom', 'ask', [{ at, side: 'buy', usd: 20, qty: 0.0004 }]), hire('h-ai', 'aiPilot', 'ask')];
const VAULT = { configured: true, signedIn: true, owner: OWNER, vault: '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', usdtBalance: '29', walletUsdt: '0', holdings: [], stopLossBps: 1500, maxTradeUsdt: '50', maxDailyUsdt: '100', remainingTodayUsdt: '100', maxSlippageBps: 150, version: 3 };

/** A logged-in wallet with a vault holding 29 USDT and three hired agents; the server's auto list is stubbed and what it is told is kept. */
async function withAgents(size, lang = 'en') {
  const { page, errors, done } = await open(size, '', { 'moa.lang': lang });
  const told = [];
  let server = HIRED.filter((h) => h.mode === 'auto');
  await page.route('**/api/vault', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(VAULT) }));
  await page.route('**/api/auto/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ alive: true, agents: [] }) }));
  await page.route('**/api/auto', (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: server }) });
    const body = JSON.parse(req.postData() ?? '{}');
    told.push(body);
    if (body.op === 'remove') { const gone = server.find((h) => h.id === body.id) ?? null; server = server.filter((h) => h.id !== body.id); return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, agent: gone }) }); }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, agent: body.agent }) });
  });
  await page.evaluate(({ OWNER, HIRED }) => {
    localStorage.setItem('moa.session.v1', JSON.stringify({ address: OWNER, token: 'test', expiresAt: Date.now() + 86_400_000 }));
    localStorage.setItem(`moa.hired.v1.${OWNER}`, JSON.stringify(HIRED));
  }, { OWNER, HIRED });
  await page.reload();
  await page.locator('.tdock .md-row').first().waitFor({ timeout: 60_000 });
  return { page, errors, done, told };
}

describe('My agents under the chart', () => {
  for (const size of ['desktop', 'phone']) {
    test(`${size}: the total and the warning come first, the warning says what to do, and every agent is one compact card`, async () => {
      const { page, errors, done } = await withAgents(size);
      const [total, warn, first] = await Promise.all([page.locator('.md-foot').boundingBox(), page.locator('.md-warn').boundingBox(), page.locator('.md-row').first().boundingBox()]);
      assert.ok(total.y < warn.y && warn.y < first.y, 'total, then the warning, then the agents');
      const head = await page.locator('.md-foot').innerText();
      assert.match(head, /Total · 3 agents/); assert.match(head, /\$20 \/ \$200/); assert.match(head, /\$29\s*USDT/);
      // Budgets left: 100 + 30 + 50 = 180 against 29 in the vault.
      const w = await page.locator('.md-warn').innerText();
      assert.match(w, /The vault is \$151 short\./); assert.match(w, /Deposit, or lower a budget\./); assert.match(w, /Budgets left \$180 · vault holds \$29 USDT/);
      assert.equal(await page.locator('.md-row').count(), 3);
      for (const row of await page.locator('.md-row').all()) {
        const box = await row.boundingBox();
        assert.ok(box.width <= 660, `a card, not a table row across the panel (${Math.round(box.width)}px)`);
        assert.equal(await row.locator('.md-del').count(), 1, 'every agent can be deleted here');
      }
      // An agent that has not traded says so once; one that has shows what it holds.
      assert.match(await page.locator('.md-row[data-hired="h-auto"] .md-facts').innerText(), /No trade yet/);
      assert.match(await page.locator('.md-row[data-hired="h-held"] .md-facts').innerText(), /\$20 \/ \$50/);
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('delete from the tab: one confirmation that says what happens to the money, then the agent is gone here, on My agents, and from the server', async () => {
    const { page, errors, done, told } = await withAgents('desktop');
    // The agent that bought coins: the confirmation says they stay in the vault, and that nothing is sold.
    await page.locator('.md-row[data-hired="h-held"] .md-del').click();
    await page.waitForSelector('.modal .rm-body', { timeout: 10_000 });
    let text = await page.locator('.modal').innerText();
    assert.match(text, /Deleting sells nothing\./);
    assert.match(text, /0\.0004 BTC it bought stays in your vault\. Ask Moa to sell it, or withdraw it from the account menu\./);
    assert.doesNotMatch(text, /on auto/);
    await page.locator('.modal .btn-text').click();   // cancel: nothing is removed
    assert.equal(await page.locator('.md-row').count(), 3);
    // The agent on auto: the confirmation says it stops, and the server is told.
    await page.locator('.md-row[data-hired="h-auto"] .md-del').click();
    await page.waitForSelector('.modal .rm-body', { timeout: 10_000 });
    text = await page.locator('.modal').innerText();
    assert.match(text, /It is on auto: it stops trading on its own\./);
    assert.doesNotMatch(text, /stays in your vault/, 'it bought nothing, so nothing is said to stay');
    await page.locator('.modal .rm-yes').click();
    await page.locator('.md-row[data-hired="h-auto"]').waitFor({ state: 'detached', timeout: 10_000 });
    assert.equal(await page.locator('.md-row').count(), 2);
    assert.match(await page.locator('.md-foot').innerText(), /Total · 2 agents/, 'the total follows');
    assert.match(await page.locator('.toast').last().innerText(), /deleted/);
    await page.waitForFunction(() => true);
    assert.deepEqual(told.filter((b) => b.op === 'remove'), [{ op: 'remove', id: 'h-auto' }], 'the server was told to drop the auto agent');
    // Moa AI can be deleted the same way; it was asking first, so the server is not told.
    await page.locator('.md-row[data-hired="h-ai"] .md-del').click();
    await page.locator('.modal .rm-yes').click();
    await page.locator('.md-row[data-hired="h-ai"]').waitFor({ state: 'detached', timeout: 10_000 });
    assert.equal(told.filter((b) => b.op === 'remove').length, 1);
    // The My agents page shows the same list, and its own delete opens the same confirmation.
    await go(page, 'mine');
    await page.waitForSelector('.mine-page .slot.mine', { timeout: 30_000 });
    assert.equal(await page.locator('.mine-page .slot.mine').count(), 1);
    await page.locator('.mine-page .slot.mine .tbl-actions .icon-btn').last().click();
    await page.waitForSelector('.modal .rm-body', { timeout: 10_000 });
    assert.match(await page.locator('.modal').innerText(), /Deleting sells nothing\./);
    await page.locator('.modal .rm-yes').click();
    await page.locator('.mine-page .slot.mine').waitFor({ state: 'detached', timeout: 10_000 });
    assert.deepEqual(errors, []);
    await done();
  });
});
