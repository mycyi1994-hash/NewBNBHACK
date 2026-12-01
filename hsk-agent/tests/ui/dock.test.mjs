// The area under the chart: the DEX / CEX switch (two sides in both languages, at 1440 and 390, every agent once and
// all of them trading on the DEX; the CEX side lists the same strategies and asks for no key; with exchange orders
// off, as on this demo server, the option reads "CEX · off" and every action is a grey "Preview"), the
// spread hunter's row and the liquidity entry, the hire sheet's line, and "My agents" (total first, the warning with
// what to do, delete with one confirmation that says what happens to the money). The four columns themselves, the
// recommended mix and the start flow on the exchange are in board.test.mjs. The My agents tab's layout, numbers, feed and empty
// screens are in mine-dock.test.mjs.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { aiOn, close, firstRow, go, noGaps, noOverflow, open } from './helpers.mjs';

after(close);

const WORDS = {
  // Round 9: exchange orders are off on this server, so the CEX option says so on its face and its actions only preview.
  en: { dex: 'DEX strategies', cex: 'CEX · off', hire: 'Hire', preview: 'Preview', dexLine: /trade on HSKSwap.*your vault/, cexLine: /HashKey exchange.*No orders are sent there yet/ },
  ko: { dex: 'DEX 전략', cex: 'CEX · 꺼짐', hire: '맡기기', preview: '미리보기', dexLine: /HSKSwap에서, 내 금고 돈으로 거래해요/, cexLine: /HashKey 거래소에서.*아직 주문은 보내지 않아요/ },
};

const side = (page, v) => page.locator(`.vn-switch button[data-venue="${v}"]`);
const listed = (page) => page.evaluate(() => [...document.querySelectorAll('.tk [data-agent]')].map((el) => ({ id: el.getAttribute('data-agent'), venue: el.getAttribute('data-venue') })));

describe('DEX strategies / CEX strategies under the chart', () => {
  for (const size of ['desktop', 'phone']) {
    for (const lang of ['en', 'ko']) {
      test(`${size}, ${lang}: two sides, DEX first; every agent once and trading on the DEX; the CEX side lists strategies to preview and asks for no key`, async () => {
        const w = WORDS[lang];
        const { page, errors, done } = await open(size, '', { 'moa.lang': lang });
        await aiOn(page); await noGaps(page);
        await page.reload();
        await firstRow(page);
        // The switch: two options with these exact words, DEX selected.
        assert.deepEqual(await page.locator('.vn-switch button').allInnerTexts(), [w.dex, w.cex]);
        assert.equal(await side(page, 'dex').getAttribute('aria-pressed'), 'true');
        assert.match(await page.locator('.vn-line').innerText(), w.dexLine);
        // The DEX side: each agent once, each marked as trading on the DEX, Moa AI, the default and the hunter among them.
        await page.locator('.hz-row.ai').waitFor({ timeout: 30_000 });
        const dex = await listed(page);
        assert.ok(dex.length >= 9, `the columns have their rows (${dex.length})`);
        assert.equal(new Set(dex.map((x) => x.id)).size, dex.length, 'no agent is listed twice');
        assert.deepEqual(dex.filter((x) => x.venue !== 'dex'), [], 'every agent on this side trades on the DEX');
        assert.ok(dex.some((x) => x.id.startsWith('aiPilot-')) && dex.some((x) => x.id.startsWith('basket-')) && dex.some((x) => x.id.startsWith('spread-')), 'Moa AI, the default and the spread hunter are all on the DEX side');
        assert.deepEqual([...new Set(await page.locator('.hz-grid .hz-row .b-primary.hz-act').allInnerTexts())], [w.hire]);
        assert.ok(await noOverflow(page), 'no sideways scroll on the DEX side');
        // The CEX side: the same strategies, each with a grey "Preview" (nothing that looks like a start), the line that
        // nothing is sent yet, and no key asked for.
        await side(page, 'cex').click();
        await page.locator('.hz[data-side="cex"] .hz-row[data-agent]').first().waitFor({ timeout: 10_000 });
        assert.equal(await side(page, 'cex').getAttribute('aria-pressed'), 'true');
        assert.match(await page.locator('.vn-line').innerText(), w.cexLine);
        const cex = await listed(page);
        assert.ok(cex.length >= 9, 'the CEX side shows strategies');
        assert.equal(cex.some((x) => x.id.startsWith('spread-')), false, 'the pool-only spread hunter is not on the CEX side');
        assert.deepEqual(dex.map((x) => x.id).filter((id) => !id.startsWith('spread-') && !cex.some((c) => c.id === id)), [], 'the same catalog: every other agent of the DEX side is here too');
        assert.deepEqual(cex.filter((x) => x.venue !== 'dex'), [], 'listing an agent here does not say it trades on the exchange');
        assert.deepEqual([...new Set(await page.locator('.hz-grid .hz-row .hz-act').allInnerTexts())], [w.preview]);
        assert.equal(await page.locator('.hz-grid .hz-row .b-primary, .hz-combo .b-primary').count(), 0, 'no solid button on the CEX side while orders are off');
        assert.equal(await page.locator('.hz-grid .hz-row .b-secondary.hz-act[data-preview]').count(), await page.locator('.hz-grid .hz-row .hz-act').count());
        assert.equal(await page.locator('.tk input, .tk .cex-card').count(), 0, 'no API key is asked for before a start');
        assert.equal(await page.locator('.hz-extra [data-entry]').count(), 2, 'the two strategies that exist only on an exchange');
        assert.ok(await noOverflow(page), 'no sideways scroll on the CEX side');
        // Back on the DEX side nothing moved over and nothing went missing.
        await side(page, 'dex').click();
        await page.locator('.hz[data-side="dex"] .hz-row[data-agent]').first().waitFor({ timeout: 10_000 });
        assert.deepEqual((await listed(page)).map((x) => x.id), dex.map((x) => x.id));
        assert.deepEqual(errors, []);
        await done();
      });
    }
  }

  test('the bar: the side, then the period beside it, and what just holding would be said once', async () => {
    const { page, errors, done } = await open('desktop');
    await aiOn(page); await noGaps(page);
    await page.reload();
    await firstRow(page);
    const [sw, pf] = await Promise.all([page.locator('.vn-switch').boundingBox(), page.locator('.vn-bar .pf-switch').boundingBox()]);
    assert.ok(sw.y <= pf.y + 2 && (pf.y > sw.y + sw.height || pf.x - (sw.x + sw.width) < 40), 'the period switch is next to (or right under) the side switch');
    assert.equal(await page.locator('.tdock-head .pf-switch').count(), 0);
    assert.equal(await page.locator('.vn-hold').count(), 1);
    assert.match((await page.locator('.vn-hold').innerText()).replace(/\s+/g, ' '), /^Just holding BTC \$[\d,]+$/);
    assert.equal((await page.locator('.tk').innerText()).match(/Just holding BTC/g).length, 1, 'holding is the comparison once, not a row in every list');
    // The line over the columns still says plainly that no agent has beaten holding for sure.
    assert.match(await page.locator('.hz-line[data-kind]').innerText(), /holding|history/i);
    assert.deepEqual(errors, []);
    await done();
  });

  test('the spread hunter is a short-term row that leads to its own tab; one entry opens the liquidity studio', async () => {
    const { page, errors, done } = await open('desktop');
    await noGaps(page);
    await page.reload();
    await firstRow(page);
    const hunter = page.locator('.hz-col[data-horizon="short"] .hz-row[data-agent="spread-BTC"]');
    assert.match(await hunter.innerText(), /Spread Hunter/);
    assert.equal(await hunter.locator('.pf-vs, .b-primary').count(), 0, 'no past result and no Hire on the row: both live in its tab');
    const pool = page.locator('.hz-extra[data-only="dex"]');
    assert.match(await pool.innerText(), /Only on the DEX/);
    assert.match(await pool.locator('[data-entry="lp"]').innerText(), /6 liquidity strategies\s*Put in from your own wallet, not from the vault\./);
    assert.equal(await page.locator('.tk .tk-lp-tile').count(), 0, 'the six strategies are not a pile under the list any more');
    await hunter.locator('.hz-act').click();
    await page.locator('.hz').waitFor({ state: 'detached', timeout: 15_000 });
    assert.doesNotMatch(await page.locator('.tdock-tabs [role=tab][aria-selected=true]').innerText(), /^Agents$/, 'another tab is open: the hunter\'s own');
    // Back to the list: the entry opens the studio, on the HSKSwap side.
    await page.locator('.tdock-tabs [role=tab]').filter({ hasText: /^Agents$/ }).click();
    await page.locator('.hz-extra [data-entry="lp"]').click({ timeout: 30_000 });
    await page.waitForSelector('.lps', { timeout: 30_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('the hire sheet says what the agent looks at and where it trades', async () => {
    const { page, errors, done } = await open('desktop');
    await firstRow(page);
    await page.locator('.hz-col[data-horizon="long"] .hz-act').first().click();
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
    test(`${size}: the portfolio and its warning come first, the warning says what to do, and every agent is one compact row`, async () => {
      const { page, errors, done } = await withAgents(size);
      // The portfolio zone holds the total; the warning is the first thing in it. On a phone the agents follow under
      // it; on a desktop they are the column beside it.
      const [total, warn, ring, first] = await Promise.all([page.locator('.md-sum').boundingBox(), page.locator('.md-sum .md-warn').boundingBox(), page.locator('.md-ring').boundingBox(), page.locator('.md-row').first().boundingBox()]);
      assert.ok(total.y < warn.y && warn.y < ring.y, 'the portfolio: the warning, then the ring with the total');
      assert.ok(size === 'phone' ? warn.y + warn.height <= first.y : total.x + total.width <= first.x + 1, 'the agents come after the portfolio');
      const head = await page.locator('.md-sum').innerText();
      assert.equal(await page.locator('.md-agents .md-count').innerText(), '3'); assert.match(head, /\$20\s*\/ \$200/); assert.match(head, /USDT in the vault\s*\$29/);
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
      assert.match(await page.locator('.md-row[data-hired="h-auto"] .md-nums').innerText(), /No trade yet/);
      assert.match(await page.locator('.md-row[data-hired="h-held"] .md-nums').innerText(), /\$20\s*\/ \$50/);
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
    // Copy sweep (changed on purpose): an agent that holds coins says once that they stay (no second "sells nothing",
    // no how-to-sell tail); an agent that holds nothing says that deleting sells nothing.
    assert.match(text, /0\.0004 BTC it bought stays in your vault\.$/m);
    assert.doesNotMatch(text, /Deleting sells nothing/);
    assert.doesNotMatch(text, /on auto/);
    await page.locator('.modal .btn-text').click();   // cancel: nothing is removed
    assert.equal(await page.locator('.md-row').count(), 3);
    // The agent on auto: the confirmation says it stops, and the server is told.
    await page.locator('.md-row[data-hired="h-auto"] .md-del').click();
    await page.waitForSelector('.modal .rm-body', { timeout: 10_000 });
    text = await page.locator('.modal').innerText();
    assert.match(text, /It is on auto: it stops trading on its own\./);
    assert.doesNotMatch(text, /stays in your vault/, 'it bought nothing, so nothing is said to stay');
    assert.match(text, /Deleting sells nothing\./);
    await page.locator('.modal .rm-yes').click();
    await page.locator('.md-row[data-hired="h-auto"]').waitFor({ state: 'detached', timeout: 10_000 });
    assert.equal(await page.locator('.md-row').count(), 2);
    assert.equal(await page.locator('.md-agents .md-count').innerText(), '2', 'the count follows');
    assert.match(await page.locator('.md-sum .md-spent').innerText(), /\$20\s*\/ \$100/, 'and so does the total');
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
    // round 9: delete sits in the row's ⋯ menu
    await page.locator('.mine-page .slot.mine .menu-trigger').click();
    await page.locator('.mine-page .slot.mine [role="menuitem"]', { hasText: 'Remove' }).click();
    await page.waitForSelector('.modal .rm-body', { timeout: 10_000 });
    // Copy sweep (changed on purpose): the agent left here holds coins, so the confirmation says they stay.
    assert.match(await page.locator('.modal').innerText(), /BTC it bought stays in your vault\./);
    await page.locator('.modal .rm-yes').click();
    await page.locator('.mine-page .slot.mine').waitFor({ state: 'detached', timeout: 10_000 });
    assert.deepEqual(errors, []);
    await done();
  });
});
