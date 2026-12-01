// The chat and my own agents: seeing them as a card, and a change proposed as a card that changes nothing until its
// Confirm. The first test stubs Moa's reply (this test server has no model key): the stub is test data only, and the
// app checks what it says against the real agents. The others use the fixed reader, as the app does with the AI off.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, go, noOverflow, open } from './helpers.mjs';

after(close);
const NOW = Date.now();
const agent = (id, rule, base, over = {}) => ({ id, createdAt: NOW - 86_400_000, source: { type: 'market', agentId: `${rule}-${base}USDT-PERPETUAL`, kind: 'position', rule, base }, asset: base, perBuyUsd: 10, budgetUsd: 100, mode: 'ask', paused: false, fired: [], fills: [], log: [], ...over });
// The basket holds a share of its budget (its amount per buy is its budget) and is paused, so no order of its own appears mid-test.
const BASKET = agent('bas', 'basket', 'BTC', { perBuyUsd: 100, paused: true });
const DUAL = agent('dual', 'dualMom', 'ETH', { budgetUsd: 60 });
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('moa.hired.v1') ?? '[]'));

async function ask(page, text) {
  await page.waitForSelector('.moa-col textarea', { timeout: 30_000 });
  await page.waitForTimeout(2500);
  await page.fill('.moa-col textarea', text);
  await page.keyboard.press('Enter');
}
/** Nothing in these flows may send a trade: every request that could is recorded. */
const tradeWatch = (page) => { const sent = []; page.on('request', (r) => { if (/\/api\/(agent-trade|moa\/confirm|moa\/propose)/.test(r.url())) sent.push(r.url()); }); return sent; };

describe('the chat and my agents', () => {
  test('a stubbed reply: "show my agents" is a card of real numbers; "lower the budget" changes My agents only after Confirm', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.hired.v1': JSON.stringify([BASKET, DUAL]) });
    const sent = tradeWatch(page);
    const seen = [];
    // Round 9: the chat reads /api/health at start and does not call a model this server says it does not have, so
    // the stubbed reply needs the server to say the AI is on (changed on purpose; the reply stub is as before).
    await page.route('**/api/health', (r) => r.fulfill({ json: { ok: true, vaults: 'demo', factory: 'not configured', ai: 'on', anchor: 'off' } }));
    await page.reload();
    await page.route('**/api/moa', (r) => {
      const body = r.request().postDataJSON();
      seen.push(body.context?.mine);
      const said = body.history.at(-1).content;
      const result = /trim/.test(said)
        ? { reply: 'Here is the change. It waits for your Confirm.', executions: [], proposals: [], changes: [{ action: 'amounts', agent: 'bas', budgetUsd: 50 }, { action: 'amounts', agent: 'nobody', budgetUsd: 5 }] }
        : { reply: 'Two agents, nothing filled yet.', executions: [], proposals: [], mine: true };
      return r.fulfill({ status: 200, contentType: 'application/x-ndjson', body: `${JSON.stringify({ type: 'done', result })}\n` });
    });
    await ask(page, 'anything I should know about what I hired?');
    await page.waitForSelector('.mnc', { timeout: 30_000 });
    const card = await page.locator('.mnc').last().innerText();
    assert.match(card, /BTC Steady Basket/);
    assert.match(card, /ETH Dual/);
    assert.match(card, /Demo/);
    assert.match(card, /\$0\s*\/\s*\$100/);
    assert.match(card, /\$0\s*\/\s*\$160/, 'the total of both budgets');
    assert.match(card, /No trade yet/, 'no profit or loss is shown before a fill, not $0');
    assert.match(card, /nothing has been sent/);
    // The browser sent what it shows; the model can only read it.
    assert.equal(seen[0].demo, true);
    assert.deepEqual(seen[0].agents.map((a) => [a.id, a.budgetUsd, a.pnlUsd]), [['bas', 100, null], ['dual', 60, null]]);

    await ask(page, 'trim the basket to fifty');
    await page.waitForSelector('.agx', { timeout: 30_000 });
    assert.equal(await page.locator('.agx').count(), 1, 'the change for an agent that does not exist is not a card');
    const change = await page.locator('.agx').innerText();
    assert.match(change, /Change BTC Steady Basket\?/);
    assert.match(change, /Budget\s*\$100\s*→\s*\$50/);
    assert.match(change, /Demo/);
    // ... and its refusal is said in words, a moment later
    await page.waitForFunction(() => /can’t find that agent/.test(document.querySelector('.feed')?.innerText ?? ''), null, { timeout: 10_000 });
    assert.equal((await stored(page)).find((h) => h.id === 'bas').budgetUsd, 100, 'nothing changed before Confirm');
    await page.locator('.agx .btn-primary').click();
    await page.waitForSelector('.agx .vcx-ok', { timeout: 10_000 });
    assert.match(await page.locator('.agx').innerText(), /Changed\./);
    const bas = (await stored(page)).find((h) => h.id === 'bas');
    assert.deepEqual([bas.budgetUsd, bas.perBuyUsd, bas.log.at(-1).k], [50, 50, 'changed'], 'saved the way the sheet saves a weight agent');
    await go(page, 'mine');
    await page.waitForSelector('.slot.mine', { timeout: 30_000 });
    assert.match(await page.locator('.slot.mine').filter({ hasText: 'BTC Steady Basket' }).locator('.slot-money').innerText(), /\$0\s*\/\s*\$50/);
    assert.deepEqual(sent, [], 'no trade was sent');
    assert.deepEqual(errors, []);
    await done();
  });

  test('without the AI, in Korean: pause, start again, a pace that cannot change, and delete, each from its card', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko', 'moa.hired.v1': JSON.stringify([DUAL]) });
    const sent = tradeWatch(page);
    await ask(page, '듀얼 멈춰');
    await page.waitForSelector('.agx[data-action="pause"]', { timeout: 30_000 });
    assert.match(await page.locator('.agx').last().innerText(), /ETH 듀얼 멈출까요\?[\s\S]*실행 중\s*→\s*멈춤/);
    assert.equal((await stored(page))[0].paused, false, 'not paused before the press');
    await page.locator('.agx').last().locator('.btn-primary').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('moa.hired.v1'))[0].paused === true, null, { timeout: 10_000 });
    assert.match(await page.locator('.agx').last().innerText(), /멈췄어요/);

    await ask(page, '다시 켜줘');
    await page.waitForSelector('.agx[data-action="resume"]', { timeout: 30_000 });
    assert.match(await page.locator('.agx').last().innerText(), /멈춤\s*→\s*실행 중/);
    await page.locator('.agx').last().locator('.btn-primary').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('moa.hired.v1'))[0].paused === false, null, { timeout: 10_000 });

    await ask(page, '하루에 한 번만 봐');
    await page.waitForFunction(() => /규칙에 들어 있는 간격이라 바꿀 수 없어요/.test(document.querySelector('.feed')?.innerText ?? ''), null, { timeout: 30_000 });
    assert.equal(await page.locator('.agx[data-action="pace"]').count(), 0, 'no card for a pace the agent does not have');

    await ask(page, '내 에이전트 어때?');
    await page.waitForSelector('.mnc', { timeout: 30_000 });
    assert.match(await page.locator('.mnc').last().innerText(), /ETH 듀얼[\s\S]*데모/);

    await ask(page, '듀얼 삭제해줘');
    await page.waitForSelector('.agx[data-action="remove"]', { timeout: 30_000 });
    const del = await page.locator('.agx').last().innerText();
    assert.match(del, /ETH 듀얼 삭제할까요\?/);
    assert.match(del, /삭제해도 아무것도 팔지 않아요/);
    assert.equal((await stored(page)).length, 1, 'still there before the press');
    await page.locator('.agx').last().locator('.btn.danger').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('moa.hired.v1')).length === 0, null, { timeout: 10_000 });
    assert.match(await page.locator('.agx').last().innerText(), /삭제했어요/);
    assert.deepEqual(sent, [], 'no trade was sent');
    assert.deepEqual(errors, []);
    await done();
  });

  test('a plan made in the chat can be told another pace, and its record says so', async () => {
    const plan = { id: 'plan', createdAt: NOW - 86_400_000, source: { type: 'custom', goal: 'buy a little ETH', plan: { steps: [{ kind: 'accumulate', asset: 'ETH', perBuyUsd: 5, every: 'day' }], missing: [] } }, asset: 'ETH', perBuyUsd: 5, budgetUsd: 40, mode: 'ask', paused: true, fired: [], fills: [], log: [] };
    const { page, errors, done } = await open('desktop', '', { 'moa.hired.v1': JSON.stringify([plan]) });
    await ask(page, 'check once a week');
    await page.waitForSelector('.agx[data-action="pace"]', { timeout: 30_000 });
    assert.match(await page.locator('.agx').innerText(), /Buys\s*once a day\s*→\s*once a week/);
    await page.locator('.agx .btn-primary').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('moa.hired.v1'))[0].source.plan.steps[0].every === 'week', null, { timeout: 10_000 });
    assert.equal((await stored(page))[0].log.at(-1).k, 'paced');
    assert.deepEqual(errors, []);
    await done();
  });

  test('amounts the vault keeps on chain are not saved from the chat: the button opens the sheet on the new amounts', async () => {
    // A stubbed version-3 vault with per-agent budgets on (test data): the budget is on chain, so the owner's wallet confirms it.
    const vault = { configured: true, service: true, signedIn: true, vault: '0x6A355aE335f06971C337c900783C2e016410b33C', usdtBalance: '29', holdings: [], maxSlippageBps: 150, stopLossBps: 1500, paused: false, version: 3, budgetsOn: true,
      session: { agent: '0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE', until: Math.floor(NOW / 1000) + 60 * 86_400, maxTradeUsdt: '200', assets: ['BTC', 'ETH', 'HSK'], ours: true },
      net: { chainId: 177, explorer: 'https://hsk.blockscout.com', usdt: '0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029', tokens: [], agent: '0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE' } };
    const { page, errors, done } = await open('desktop', '', { 'moa.hired.v1': JSON.stringify([BASKET]) });
    await page.route('**/api/vault', (r) => r.fulfill({ json: vault }));
    await page.reload();
    await ask(page, 'lower the BTC Steady Basket budget to $50');
    await page.waitForSelector('.agx', { timeout: 30_000 });
    const card = await page.locator('.agx').innerText();
    // Copy sweep (changed on purpose): the card no longer narrates the wallet step; its button says where it goes.
    assert.doesNotMatch(card, /your wallet confirms it/);
    assert.match(card, /Open the sheet/);
    assert.doesNotMatch(card, /Demo/);
    await page.locator('.agx .btn-primary').filter({ hasText: 'Open the sheet' }).click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.equal(await page.inputValue('#hire-budget'), '50', 'the sheet opens on the amount the chat proposed');
    assert.equal(await page.locator('.modal .btn-primary').isEnabled(), true, 'and it can be saved there (a smaller budget for a weight agent)');
    assert.equal((await stored(page))[0].budgetUsd, 100, 'nothing was saved from the chat');
    assert.match(await page.locator('.agx').innerText(), /The sheet is open/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('on a phone the cards fit the width', async () => {
    const { page, errors, done } = await open('phone', '', { 'moa.lang': 'ko', 'moa.hired.v1': JSON.stringify([BASKET, DUAL]) });
    await page.locator('.tab').last().click();
    await ask(page, '내 에이전트 어때?');
    await page.waitForSelector('.mnc', { timeout: 30_000 });
    await ask(page, '든든 바구니 예산을 50달러로 줄여줘');
    await page.waitForSelector('.agx', { timeout: 30_000 });
    assert.match(await page.locator('.agx').innerText(), /예산\s*\$100\s*→\s*\$50/);
    assert.ok(await noOverflow(page));
    const wide = await page.evaluate(() => [...document.querySelectorAll('.mnc, .agx')].every((el) => el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1));
    assert.ok(wide, 'neither card is wider than the screen or scrolls sideways');
    assert.deepEqual(errors, []);
    await done();
  });
});
