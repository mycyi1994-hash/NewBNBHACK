// The hire sheet's amounts say what the runner does (round 9, R1 and R4): an in/out agent fills its budget in slices
// while its signal is on and sells it all when it turns off; a weight agent holds a share; the safety lines point to
// My agents for stopping (there is no stop bar on the Trade screen). MOA_UI_SHOTS=<dir> saves screenshots.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { close, firstRow, noOverflow, openAt } from './helpers.mjs';

after(close);
const shots = process.env.MOA_UI_SHOTS;
/** An in/out agent's row under the chart (the columns' order belongs to the scoring; any in/out rule will do). */
const IN_OUT = ['ema', 'breakC', 'trend', 'macd', 'ma520', 'triple', 'turtle2C', 'donchianC', 'brkAtr', 'dualMom', 'tsmom'].map((r) => `.hz-col .hz-row[data-agent^="${r}-"] .hz-act`).join(', ');
/** The per-buy field once it shows `v` (it follows the mode and budget a frame after they change). */
const perIs = (page, v) => page.waitForFunction((x) => document.querySelector('#hire-per')?.value === x, v, { timeout: 5_000 });
const lines = (page) => page.locator('.modal .hire-times, .modal .hire-sub').allInnerTexts();
/** Press the first visible-or-revealable button that matches: on a narrow dock the columns are tabs, so open its tab first. */
async function press(page, selector) {
  const btn = page.locator(selector).first();
  await btn.waitFor({ state: 'attached', timeout: 30_000 });
  if (!(await btn.isVisible()) && (await page.locator('.hz-tabs').isVisible())) {
    const i = await btn.evaluate((el) => [...document.querySelectorAll('.hz-grid > .hz-col')].indexOf(el.closest('.hz-col')));
    await page.locator('.hz-tabs button').nth(i).click();
  }
  await btn.click();
}

describe('hire sheet amounts', () => {
  for (const vp of [{ width: 1210, height: 935 }, { width: 390, height: 844 }]) {
    test(`an in/out agent: fills its budget in one yes when asking, in slices on its own, sells when the signal turns off (${vp.width})`, async () => {
      const { page, errors, done } = await openAt(vp, 'ko');
      await firstRow(page);
      await press(page, IN_OUT);
      await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
      // Round 10 (changed on purpose; it was $10 slices, ten approvals for $100): asking first, one slice of the whole budget.
      assert.equal(await page.inputValue('#hire-per'), '100');
      assert.equal(await page.inputValue('#hire-budget'), '100');
      assert.equal(await page.locator('.modal .hire-times').innerText(), '신호가 켜지면 $100어치를 한 번에 사요.');
      let said = await lines(page);
      assert.ok(!said.includes('나눠 살 때마다 물어봐요.'), said.join(' | '));
      // Copy sweep (changed on purpose): the sell line is one sentence; the "fills again next time" tail is gone.
      assert.ok(said.includes('신호가 꺼지면 모두 팔아요.'), said.join(' | '));
      assert.ok(!said.some((x) => /최대 \d+번 나눠 사요/.test(x)), 'not the collect agent’s “up to N buys”');
      assert.deepEqual(await page.locator('.modal .hire-checks li').allInnerTexts(), ['예산보다 많이 들고 있지 않아요', '내 에이전트에서 언제든 멈춰요', '출금은 나만 할 수 있어요']);
      assert.doesNotMatch(await page.locator('.modal').innerText(), /위쪽 바/);
      if (shots) await page.locator('.modal').screenshot({ path: join(shots, `hire-inout-ko-${vp.width}.png`) });
      // On its own: $10 at a time, one buy every few minutes; another budget is said at once.
      await page.locator('.modal .hire-modes [role=radio]').nth(1).click();
      await page.locator('#hire-budget').fill('50');
      await perIs(page, '10');
      assert.equal(await page.locator('.modal .hire-times').innerText(), '신호가 켜지면 $10씩 나눠 사서 $50까지 채워요.');
      said = await lines(page);
      // Copy sweep (changed on purpose): no line about how often it buys while filling (a refresh interval).
      assert.ok(!said.some((x) => /몇 분에 한 번|물어봐요/.test(x)), said.join(' | '));
      // Back to asking: the slice follows the budget again, until the owner sets the amount by hand.
      await page.locator('.modal .hire-modes [role=radio]').nth(0).click();
      await perIs(page, '50');
      await page.locator('#hire-per').fill('20');
      await page.locator('#hire-budget').fill('80');
      assert.equal(await page.inputValue('#hire-per'), '20', 'an amount set by hand stays');
      assert.equal(await page.locator('.modal .hire-times').innerText(), '신호가 켜지면 $20씩 나눠 사서 $80까지 채워요.');
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    });
  }

  // round 10 (C2): the basket says how often it looks and trades in the one sentence its card and the chat use
  test('a weight agent (the default basket) holds a share of its budget, with its own band', async () => {
    const { page, errors, done } = await openAt({ width: 1210, height: 935 }, 'ko');
    await firstRow(page);
    await press(page, '.hz-col .hz-row[data-agent^="basket-"] .hz-act');
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.equal(await page.locator('.modal #hire-per').count(), 0, 'no per-buy amount');
    // Copy sweep (changed on purpose): "never more than the budget" is the checklist's first line, not repeated here.
    assert.equal(await page.locator('.modal .hire-times').innerText(), '이 예산 중 일부를 코인으로 들어요. 한 달에 한 번 보고, 비중이 25%p 넘게 바뀔 때만 사고팔아요.');
    assert.equal(await page.locator('.modal .hire-checks li').first().innerText(), '예산보다 많이 들고 있지 않아요');
    assert.deepEqual(errors, []);
    await done();
  });
});
