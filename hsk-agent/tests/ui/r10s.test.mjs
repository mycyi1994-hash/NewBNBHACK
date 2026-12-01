// Round 10 (team S): strategy honesty on screen.
//  - S2: in demo an approved order becomes a "모의" fill at the pool price, so the agent shows a position and its
//    result, marked as demo; nothing is sent;
//  - S3: a result that rests on very few trades is grey and says how few;
//  - S6: while the server is still scoring, the board says "점수 계산 중" over its skeletons and never scores the list
//    in the browser; the list appears once the server answers.
// MOA_UI_SHOTS=<dir> saves screenshots.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { close, firstRow, noOverflow, open, openAt } from './helpers.mjs';

after(close);
const shots = process.env.MOA_UI_SHOTS;
const NOW = Date.now();
const ORDER = { id: 'o1', at: NOW - 60_000, side: 'buy', usd: 5, why: { k: 'plan' } };
const PLAN = { id: 'plan', createdAt: NOW - 86_400_000, source: { type: 'custom', goal: 'buy a little ETH', plan: { steps: [{ kind: 'accumulate', asset: 'ETH', perBuyUsd: 5, every: 'day' }], missing: [] } }, asset: 'ETH', perBuyUsd: 5, budgetUsd: 40, mode: 'ask', paused: false, fired: [], fills: [], log: [{ at: NOW - 60_000, k: 'asked', order: ORDER }], pending: ORDER };
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('moa.hired.v1') ?? '[]'));

describe('round 10, team S', () => {
  test('S2: in demo an approved buy is recorded as a "모의" fill at the pool price; the position shows, marked as demo', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko', 'moa.hired.v1': JSON.stringify([PLAN]) });
    const tray = page.locator('.feed-tray');
    await tray.waitFor({ timeout: 30_000 });
    // the pool price must have been read for a fill to be recorded (with none, nothing is filled, as before)
    await page.waitForTimeout(8000);
    await tray.locator('.order-card .btn-primary').click();
    const receipt = page.locator('.feed .order-card .receipt-mini[data-paper]');
    await receipt.waitFor({ timeout: 15_000 });
    assert.match(await receipt.innerText(), /모의로 했어요/);
    assert.match(await receipt.innerText(), /아무 주문도 보내지 않았어요/);
    assert.equal(await receipt.locator('a').count(), 0, 'no transaction link: nothing was sent');
    const [h] = await stored(page);
    assert.equal(h.fills.length, 1);
    assert.equal(h.fills[0].paper, true);
    assert.equal(h.fills[0].usd, 5);
    assert.ok(h.fills[0].qty > 0 && !h.fills[0].txHash, JSON.stringify(h.fills[0]));
    assert.equal(h.log.at(-1).k, 'filled');
    if (shots) await page.locator('.feed .order-card').last().screenshot({ path: join(shots, 's2-paper-receipt-ko.png') });
    assert.deepEqual(errors, []);
    await done();
  });

  test('S3: a result that rests on very few trades is grey and says how few', async (t) => {
    const { page, errors, done } = await openAt({ width: 2000, height: 1100 }, 'ko');
    await firstRow(page);
    const few = page.locator('.hz-row .pf-vs.few');
    const n = await few.count();
    // Which agents have under ten buys belongs to the market; on the board today some always do (BTC 롱뷰: 2 in 3 years).
    if (!n) { await done(); return t.skip('no agent on this board has under ten buys today'); }
    for (let i = 0; i < n; i++) {
      const b = few.nth(i);
      assert.match((await b.innerText()).trim(), /^거래 \d번뿐$|^거래 없음$/);
      assert.match(await b.getAttribute('title'), /동안 거래 \d번뿐이라 운일 수 있어요|동안 거래가 없었어요/);
      assert.equal(await b.evaluate((el) => getComputedStyle(el).color === getComputedStyle(document.documentElement).getPropertyValue('--pos')), false);
      assert.ok(Number(await b.getAttribute('data-few')) < 10);
    }
    const green = await few.evaluateAll((xs) => xs.filter((x) => x.classList.contains('ahead') && !x.classList.contains('down')).length);
    assert.equal(green, 0, 'never the green badge');
    if (shots) await page.locator('.hz').screenshot({ path: join(shots, 's3-board-few-2000.png') });
    assert.deepEqual(errors, []);
    await done();
  });

  for (const vp of [{ width: 1210, height: 935 }, { width: 390, height: 844 }]) {
    test(`S6: a server still scoring: "점수 계산 중", no list scored in the browser, then the server's list (${vp.width})`, async () => {
      const { page, errors, done } = await open(vp.width > 1000 ? 'desktop' : 'phone', '', { 'moa.lang': 'ko' }, { viewport: vp });
      let asked = 0;
      // the first answers are the server's "not scored yet"; the cache answers after that
      await page.route('**/api/agents**', (r) => (++asked <= 3 ? r.fulfill({ status: 503, json: { error: 'The agents could not be scored right now.' } }) : r.continue()));
      await page.reload();
      const line = page.locator('.hz .hz-scoring');
      await line.waitFor({ timeout: 30_000 });
      // Copy sweep (changed on purpose): the line no longer explains the server starting up.
      assert.equal((await line.innerText()).trim(), '점수 계산 중이에요. 몇 분 걸릴 수 있어요.');
      assert.equal(await page.locator('.hz-grid .hz-row[data-agent]').count(), 0, 'no list scored here meanwhile (the pinned Moa AI row reads its own feed)');
      assert.ok(await noOverflow(page));
      if (shots) await page.screenshot({ path: join(shots, `s6-scoring-ko-${vp.width}.png`) });
      await firstRow(page).catch(() => page.locator('.hz-row[data-agent]').first().waitFor({ timeout: 120_000 }));
      assert.equal(await line.count(), 0, 'the line leaves once the list is in');
      assert.ok(asked >= 4, `it asked the server again (${asked} asks)`);
      assert.deepEqual(errors, []);
      await done();
    });
  }
});
