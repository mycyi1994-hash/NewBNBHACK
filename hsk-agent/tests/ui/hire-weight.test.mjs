// The hire sheet for an agent that holds a share of its budget (the basket, Moa AI): it has no per-buy amount, its
// biggest buy is its budget within the vault's per-trade limit, and every buy is capped at what is left of the day
// (runner.ts decide). The daily-limit warning used a per-buy amount left at the opening $100 after the budget changed,
// and said a $2 limit could not buy at all.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { close, firstRow, openAt } from './helpers.mjs';

after(close);

const OWNER = '0x9e5fe1a82c358e0bcc71bcbec86084616891214c';
// As the funded vault on mainnet: version 3, $2 per trade and $2 a day.
const VAULT = { configured: true, signedIn: true, owner: OWNER, vault: '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', usdtBalance: '25', walletUsdt: '0', holdings: [], stopLossBps: 1000, maxTradeUsdt: '2', maxDailyUsdt: '2', remainingTodayUsdt: '2', maxSlippageBps: 150, version: 3 };

describe('the hire sheet of a weight agent on a vault with small limits', () => {
  test('a $2 daily limit is no warning at a $1 or a $100 budget; only a limit under $1 is', async () => {
    const { page, errors, done } = await openAt({ width: 1210, height: 935 }, 'ko', { 'moa.session.v1': JSON.stringify({ address: OWNER, token: 'test', expiresAt: Date.now() + 86_400_000 }) });
    await page.route('**/api/vault', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(VAULT) }));
    await page.route('**/api/auto/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ alive: true, agents: [] }) }));
    await page.route('**/api/auto', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: [] }) }));
    await page.reload();
    await firstRow(page);
    await page.locator('.hz-col[data-horizon="long"] .hz-row[data-agent^="basket-"] .hz-act').click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    await page.locator('.modal .hire-modes button').nth(1).click();   // 알아서 하기: the safety settings show
    await page.waitForSelector('.modal .hire-safe', { timeout: 10_000 });
    const day = page.locator('.modal .hire-safe input').first();
    const warn = () => page.locator('.modal .hire-safe .hire-sub.warn').allInnerTexts();
    for (const budget of ['1', '100']) {
      await page.fill('#hire-budget', budget);
      await day.fill('2');
      await page.waitForTimeout(200);
      assert.deepEqual(await warn(), [], `budget $${budget}, $2 a day: it buys up to $2 a day, no warning`);
    }
    await day.fill('0.5');
    await page.waitForTimeout(200);
    assert.deepEqual(await warn(), ['1달러보다 작으면 에이전트가 살 수 없어요.'], 'under the $1 smallest buy it cannot buy at all');
    assert.deepEqual(errors, []);
    await done();
  });
});
