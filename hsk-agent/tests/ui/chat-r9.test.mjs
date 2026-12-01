// Round 9 (team A): the chat's state and its slow answers.
//  - the AI badge says what the server said (this test server has no AI key: 'off'), never green by default;
//  - orders waiting for an answer sit in one tray above the input, not inside the greeting, and leave it when
//    answered or when the agent's amounts change;
//  - a request with two parts gets both answered by the fixed reader;
//  - while the AI works, the seconds and the answer as it is written show; a plan with open questions is a card.
// Replies of the model are stubbed (test data only): this server has no key and no model is called.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, go, open } from './helpers.mjs';

after(close);
const NOW = Date.now();
const ORDER = { id: 'o1', at: NOW - 60_000, side: 'buy', usd: 5, why: { k: 'plan' } };
// A plan made in the chat, waiting for an answer on a $5 buy (a plan keeps its question until it is answered).
const PLAN = { id: 'plan', createdAt: NOW - 86_400_000, source: { type: 'custom', goal: 'buy a little ETH', plan: { steps: [{ kind: 'accumulate', asset: 'ETH', perBuyUsd: 5, every: 'day' }], missing: [] } }, asset: 'ETH', perBuyUsd: 5, budgetUsd: 40, mode: 'ask', paused: false, fired: [], fills: [], log: [{ at: NOW - 60_000, k: 'asked', order: ORDER }], pending: ORDER };
const HUNT = { id: 'hunt', createdAt: NOW - 86_400_000, source: { type: 'market', agentId: 'spread-BTC', kind: 'position', rule: 'spread', base: 'BTC' }, asset: 'BTC', perBuyUsd: 10, budgetUsd: 100, mode: 'ask', paused: true, fired: [], fills: [], log: [] };
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('moa.hired.v1') ?? '[]'));
const feedText = (page) => page.evaluate(() => document.querySelector('.feed')?.innerText ?? '');
async function ask(page, text) {
  await page.waitForSelector('.moa-col textarea', { timeout: 30_000 });
  await page.fill('.moa-col textarea', text);
  await page.keyboard.press('Enter');
}
const healthOn = (page) => page.route('**/api/health', (r) => r.fulfill({ json: { ok: true, vaults: 'demo', factory: 'not configured', ai: 'on', anchor: 'off' } }));

describe('the chat, round 9', () => {
  test('with no AI on the server the badge says so from the start, in grey, and answers are marked as the app’s own', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko' });
    const badge = page.locator('.feed-head .ai-badge');
    await page.waitForFunction(() => document.querySelector('.feed-head .ai-badge')?.dataset.ai === 'off', null, { timeout: 15_000 });
    assert.match(await badge.innerText(), /기본 답변/);
    assert.equal(await badge.evaluate((el) => getComputedStyle(el).color), await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--ink-2)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }), 'grey, not the green-blue of a working AI');
    assert.deepEqual(errors, []);
    await done();
  });

  test('an order waiting for an answer is in the tray above the input, not in the greeting; answering it moves the outcome into the conversation', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko', 'moa.hired.v1': JSON.stringify([PLAN]) });
    const tray = page.locator('.feed-tray');
    await tray.waitFor({ timeout: 30_000 });
    assert.match(await tray.locator('.tray-head').innerText(), /승인 대기 1건/);
    assert.equal(await tray.locator('.order-card.open').count(), 1, 'the question is in the tray');
    // The greeting runs on; the question never lands between its lines.
    await page.waitForTimeout(4000);
    assert.equal(await page.locator('.feed .order-card').count(), 0, 'nothing of the order inside the conversation while it waits');
    const box = await tray.boundingBox(), composer = await page.locator('.feed-composer').boundingBox();
    assert.ok(box && composer && box.y + box.height <= composer.y + 1, 'the tray sits right above the input');
    // Folding keeps the count in sight.
    await tray.locator('.tray-head').click();
    assert.equal(await tray.locator('.order-card').count(), 0);
    await tray.locator('.tray-head').click();
    await tray.locator('.order-card .btn-ghost').click();
    await page.waitForSelector('.feed .order-card', { timeout: 10_000 });
    assert.equal(await page.locator('.feed-tray').count(), 0, 'answered: the tray is gone');
    assert.match(await page.locator('.feed .order-card').innerText(), /건너뛰|skip/i);
    assert.deepEqual(errors, []);
    await done();
  });

  test('cutting the budget drops the order that was asked on the old amounts', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.hired.v1': JSON.stringify([PLAN]) });
    await page.locator('.feed-tray').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2500);
    await ask(page, 'lower the budget to $20');
    await page.waitForSelector('.agx', { timeout: 30_000 });
    assert.match(await page.locator('.agx').innerText(), /asks again on the new amounts/);
    await page.locator('.agx .btn-primary').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('moa.hired.v1'))[0].budgetUsd === 20, null, { timeout: 10_000 });
    const h = (await stored(page))[0];
    assert.notEqual(h.pending?.id, 'o1', 'the old question is gone');
    assert.ok(h.log.some((e) => e.k === 'expired' && e.orderId === 'o1'), 'and its record says it was dropped');
    assert.deepEqual(errors, []);
    await done();
  });

  test('two parts in one request: both answered (the amount as a card, the pace that cannot change in words with buttons)', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko', 'moa.hired.v1': JSON.stringify([HUNT]) });
    await page.waitForTimeout(2500);
    await ask(page, '스프레드 헌터 한 번에 5달러만 쓰고, 덜 자주 거래하게 해줘');
    await page.waitForSelector('.agx[data-action="amounts"]', { timeout: 30_000 });
    await page.waitForFunction(() => /규칙에 들어 있는 간격이라 바꿀 수 없어요/.test(document.querySelector('.feed')?.innerText ?? ''), null, { timeout: 10_000 });
    const text = await feedText(page);
    assert.match(text, /2가지를 부탁하셨어요/);
    assert.match(await page.locator('.agx').innerText(), /\$10\s*→\s*\$5/);
    assert.ok(await page.locator('.feed .choice').filter({ hasText: /맡긴 돈 줄이기|예산/ }).count() >= 1, 'the nearest real thing is a button');
    assert.deepEqual(errors, []);
    await done();
  });

  test('a slow answer shows its seconds and the words as they come; a plan with open questions is a card under the reply', async () => {
    const { page, errors, done } = await open('desktop', '');
    await healthOn(page);
    await page.reload();
    await page.route('**/api/moa', async (r) => {
      await new Promise((ok) => setTimeout(ok, 3500));
      const result = { reply: 'A plan is under this reply. Which coin?', executions: [], proposals: [], plan: { steps: [], missing: ['Which coin (BTC, ETH or HSK)?'] } };
      const lines = [{ type: 'step', step: 'thinking' }, { type: 'text', round: 0, delta: 'A plan is ' }, { type: 'text', round: 0, delta: 'under this reply.' }, { type: 'done', result }];
      return r.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((x) => JSON.stringify(x)).join('\n') + '\n' });
    });
    await page.waitForTimeout(2500);
    await ask(page, 'I want to start small, low risk');
    await page.waitForFunction(() => /^\d+s$/.test(document.querySelector('.thoughts-time')?.textContent ?? ''), null, { timeout: 10_000 });
    assert.match(await page.locator('.thoughts-time').innerText(), /^[23]s$/, 'the seconds go by while it works');
    await page.waitForSelector('.feed .plan-mini', { timeout: 15_000 });
    const plan = await page.locator('.feed .plan-mini').last().innerText();
    assert.match(plan, /Still needed: Which coin/);
    assert.equal(await page.locator('.feed .plan-mini .btn-primary').count(), 0, 'nothing to hire before the questions are answered');
    assert.equal(await page.locator('.thoughts-live').count(), 0, 'the words written so far give way to the reply');
    assert.match(await feedText(page), /A plan is under this reply\. Which coin\?/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('Moa AI’s scorecard says first how many decisions changed the share and how many calls failed; no green for a count', async () => {
    const { page, errors, done } = await open('desktop', '');
    const H = 14_400_000, t0 = NOW - 20 * H;
    const decisions = Array.from({ length: 19 }, (_, i) => {
      const failed = i >= 2 && i <= 6;
      return { at: t0 + i * H, candle: Math.floor((t0 + i * H) / 1000) - 14_400, asset: 'BTC', model: 'test', target: 0, prev: i ? 0 : null, ...(failed ? { held: 'callFailed' } : { proposed: 0 }), reason: failed ? 'The AI could not be reached: the target stays as it was.' : 'Below its averages.', reasonKo: failed ? 'AI에 연결하지 못했어요.' : '평균 아래예요.', signals: [], price: 60_000 - i * 10, hash: `0x${String(i).padStart(64, '0')}` };
    });
    const score = { made: 14, changes: 0, failed: 5, graded: 0, ahead: 0, behind: 0, same: 0, waiting: 0, noPrice: 0, diff: 0 };
    await page.route('**/api/ai/decisions**', (r) => {
      const asset = new URL(r.request().url()).searchParams.get('asset');
      return r.fulfill({ json: { asset, state: 'on', every: H, model: 'test', decisions: decisions.map((d) => ({ ...d, asset })), paper: null, score, scoreNext: score, count: decisions.length } });
    });
    await page.reload();
    await go(page, 'agents');
    const card = page.locator('.aip-card').first();
    await card.waitFor({ timeout: 60_000 });
    await card.locator('.mp-run.ghost').click();
    const head = page.locator('.aip-score strong');
    await head.waitFor({ timeout: 10_000 });
    assert.equal(await head.innerText(), 'Changed the share 0 times · 5 failed calls');
    assert.equal(await page.locator('.aip-score table').count(), 0, 'no table of verdicts when nothing changed');
    assert.equal(await page.locator('.aip-score .pos, .aip-grade.ahead').count(), 0);
    assert.deepEqual(errors, []);
    await done();
  });
});
