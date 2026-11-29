// Round 6: Moa AI's decisions on chain in the decision log, and a hired agent's real trades on the price chart.
// The feed, the chain's answer and the hired agents here are test data (mocked responses and seeded storage);
// nothing is sent anywhere. The candles are live, as in the other UI tests.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { close, go, noOverflow, open } from './helpers.mjs';

after(close);

/* ---------- the decision log ---------- */

// A BTC feed with two decisions; the newer one's round is recorded in transaction `tx`, whose input is `input`
// (made with the app's own code: server/aiStore.ts and src/aiAnchor.ts).
const FIX = JSON.parse(readFileSync(new URL('./fixtures/ai-anchored.json', import.meta.url), 'utf8'));
const [OLD, NEW] = FIX.feed.decisions;

/** The page with the mocked feed; `chain` decides what the node answers for the transaction (null: no such transaction). */
async function openLog(size, chain, storage = {}, feed = FIX.feed) {
  const s = await open(size, '', storage);
  const asked = [];
  await s.page.route('**/api/ai/decisions*', (r) => (new URL(r.request().url()).searchParams.get('asset') === 'BTC' ? r.fulfill({ json: feed }) : r.fulfill({ status: 404, json: {} })));
  await s.page.route('https://mainnet.hsk.xyz/**', (r) => {
    let body; try { body = JSON.parse(r.request().postData() ?? '{}'); } catch { body = {}; }
    if (body.method !== 'eth_getTransactionByHash') return r.continue();
    asked.push(body.params?.[0]);
    const answer = chain();
    return answer === 'down' ? r.abort() : r.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: answer === null ? null : { hash: FIX.tx, input: answer, blockNumber: '0x1d5ff73' } } });
  });
  await s.page.reload();
  const row = s.page.locator('.tk-ai .ar-open').first();
  await row.waitFor({ timeout: 90_000 });
  await s.page.waitForFunction(() => !document.querySelector('.tk-ai .ar-open')?.disabled, null, { timeout: 30_000 });
  await row.click();
  await s.page.waitForSelector('.aip-log .aip-list li', { timeout: 30_000 });
  return { ...s, asked, rows: s.page.locator('.aip-log .aip-list li') };
}

describe('Moa AI decisions on chain', () => {
  test('an anchored decision links to its transaction; the header counts them; an old row says nothing', async () => {
    const { page, errors, done, rows, asked } = await openLog('desktop', () => FIX.input);
    assert.equal(await rows.count(), 2);
    assert.match(await page.locator('.aip-chain').innerText(), /^1 of the 2 shown is recorded on HSK Chain\.$/);
    const link = rows.nth(0).locator('a.aip-onchain');
    assert.match(await link.innerText(), /^On chain ↗$/);
    assert.equal(await link.getAttribute('href'), `https://hsk.blockscout.com/tx/${FIX.tx}`);
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.equal(await rows.nth(1).locator('.aip-onchain').count(), 0, 'no "not anchored" noise on the older row');
    assert.doesNotMatch(await rows.nth(1).innerText(), /chain/i);

    // "Check hash" on the anchored one: the record first, then the transaction's input read from the chain
    await rows.nth(0).getByRole('button', { name: 'Check hash' }).click();
    await page.waitForFunction(() => /same as the chain’s record/.test(document.querySelector('.aip-log .aip-list li')?.textContent ?? ''), null, { timeout: 30_000 });
    assert.match(await rows.nth(0).locator('.aip-hash').innerText(), /matches the record[\s\S]*same as the chain’s record/);
    assert.deepEqual(asked, [FIX.tx], 'one read of that transaction');
    // on the one that is not anchored: the record only, and the chain is not asked
    await rows.nth(1).getByRole('button', { name: 'Check hash' }).click();
    await rows.nth(1).locator('.jr-ok').waitFor();
    assert.equal(await rows.nth(1).locator('.aip-chk').count(), 0);
    assert.equal(asked.length, 1);
    assert.deepEqual(errors, []);
    await done();
  });

  test('a chain that holds something else, holds nothing, or does not answer is said as that, never as "same"', async () => {
    const other = FIX.input.slice(0, 18) + 'f'.repeat(64) + FIX.input.slice(82);   // another hash in BTC's place
    for (const [answer, want] of [[other, /not the same as the chain’s record/], [null, /the chain has no such transaction/], ['down', /The chain could not be read\. Press again\./]]) {
      const { page, errors, done, rows } = await openLog('desktop', () => answer);
      await rows.nth(0).getByRole('button', { name: 'Check hash' }).click();
      await rows.nth(0).locator('.aip-chk:not(.wait), .aip-chk.wait').first().waitFor();
      await page.waitForFunction(() => !/Reading the chain/.test(document.querySelector('.aip-log .aip-list li .aip-hash')?.textContent ?? ''), null, { timeout: 40_000 });
      const text = await rows.nth(0).locator('.aip-hash').innerText();
      assert.match(text, want);
      assert.doesNotMatch(text, /^same as the chain’s record$/m);
      assert.equal(await rows.nth(0).locator('.aip-chk.jr-ok').count(), 0);
      assert.deepEqual(errors, []);
      await done();
    }
  });

  test('a server with anchoring off and nothing anchored shows no line at all; a failing one says so with the reason', async () => {
    const plain = { ...FIX.feed, anchors: undefined, anchor: { state: 'off' } };
    const a = await openLog('desktop', () => null, {}, plain);
    assert.equal(await a.page.locator('.aip-chain').count(), 0);
    assert.equal(await a.page.locator('.aip-onchain').count(), 0);
    await a.done();
    const failing = { ...FIX.feed, anchor: { state: 'failing', reason: 'the agent wallet holds 1.2000 HSK; records stop under 2.0000 HSK so trades keep their gas', explorer: 'https://hsk.blockscout.com' } };
    const b = await openLog('desktop', () => null, {}, failing);
    assert.match(await b.page.locator('.aip-chain').innerText(), /1 of the 2 shown is recorded on HSK Chain\. New records are not going through right now \(the agent wallet holds 1\.2000 HSK/);
    await b.done();
  });

  test('phone, Korean: the link reads "체인에 기록됨", the check says "체인의 기록과 같아요", and nothing overflows', async () => {
    const { page, errors, done, rows } = await openLog('phone', () => FIX.input, { 'moa.lang': 'ko' });
    assert.match(await rows.nth(0).locator('a.aip-onchain').innerText(), /^체인에 기록됨 ↗$/);
    assert.match(await page.locator('.aip-chain').innerText(), /보이는 2개 중 1개가 HSK 체인에 기록됐어요\./);
    await rows.nth(0).getByRole('button', { name: '해시 확인' }).click();
    await page.waitForFunction(() => /체인의 기록과 같아요/.test(document.querySelector('.aip-log .aip-list li')?.textContent ?? ''), null, { timeout: 30_000 });
    assert.ok(await noOverflow(page));
    if (process.env.MOA_SHOTS) await page.locator('.aip-log').screenshot({ path: `${process.env.MOA_SHOTS}/anchor-log-390-ko.png` });
    assert.deepEqual(errors, []);
    await done();
  });
});

/* ---------- a hired agent's real trades on the chart ---------- */

const NOW = Date.now(), HOUR = 3_600_000;
const TX = (b) => `0x${b.repeat(32)}`;
const url = (tx) => `https://hsk.blockscout.com/tx/${tx}`;
const BUY = { at: NOW - 30 * HOUR, side: 'buy', usd: 12, qty: 0.00013, txHash: TX('1a'), explorerUrl: url(TX('1a')) };
const SELL = { at: NOW - 6 * HOUR, side: 'sell', usd: 13, qty: 0.00013, txHash: TX('2b'), explorerUrl: url(TX('2b')) };
/** A hired BTC agent, paused so it asks for nothing new while the test looks at its record. */
const hiredWith = (over) => ({ id: 'f1', createdAt: NOW - 5 * 24 * HOUR, source: { type: 'market', agentId: 'basket-BTCUSDT', kind: 'position', rule: 'basket', base: 'BTC' }, asset: 'BTC', perBuyUsd: 12, budgetUsd: 50, mode: 'ask', paused: true, fired: [], fills: [], log: [], ...over });
const seed = (...agents) => ({ 'moa.hired.v1': JSON.stringify(agents) });
const TWO = hiredWith({ fills: [BUY, SELL], log: [{ at: BUY.at, k: 'filled', orderId: 'o1', fill: BUY }, { at: SELL.at, k: 'filled', orderId: 'o2', fill: SELL }] });

/** My agents → the row's "see on the chart" → the trade screen with the marks on the candles. */
async function toChart(page) {
  await go(page, 'mine');
  await page.locator('.slot.mine .to-chart').first().click();
  await page.waitForSelector('.chart-fills .cf', { timeout: 90_000 });
}

describe('a hired agent’s real trades on the chart', () => {
  test('My agents opens the chart at the last fill: two marks, the last one’s card with its words and its transaction', async () => {
    const { page, errors, done } = await open('desktop', '', seed(TWO));
    await go(page, 'mine');
    assert.equal(await page.locator('.slot.mine .to-chart').count(), 1, 'a row with fills offers the chart');
    await page.locator('.slot.mine .to-chart').click();
    // the marks drop onto their candles the first time they are shown
    await page.waitForSelector('.chart-fills .cf.drop', { timeout: 90_000 });
    assert.equal(await page.locator('.segmented.venue button[aria-selected="true"]').innerText().then((x) => /HSKSwap|DEX/i.test(x)), true, 'the HSKSwap side, where the trade was made');
    assert.equal(await page.locator('.chart-fills .cf-buy').count(), 1);
    assert.equal(await page.locator('.chart-fills .cf-sell').count(), 1);
    assert.match(await page.locator('.chart-fills .cf-buy').getAttribute('data-tip'), /^BTC .+ · bought \$12 · \d{1,2} \w{3},? \d{2}:\d{2}$/);
    // a buy sits under its bar and a sell over it: with the same price scale, the buy mark is drawn lower when both bars are alike;
    // what is checked here is the side each mark hangs on (its offset from its anchor point)
    const hang = (sel) => page.locator(sel).evaluate((n) => new DOMMatrix(getComputedStyle(n).transform).m42);
    assert.ok((await hang('.chart-fills .cf-buy')) > 0, 'the buy hangs under its bar');
    assert.ok((await hang('.chart-fills .cf-sell')) < 0, 'the sell sits over its bar');
    // the card of the fill that was asked for is open
    const pop = page.locator('.cf-pop');
    await pop.waitFor({ timeout: 10_000 });
    assert.match(await pop.innerText(), /BTC .+ · sold for \$13 · /);
    assert.match(await pop.innerText(), /0\.00013 BTC at \$100,000 each/);
    assert.equal(await pop.locator('a').getAttribute('href'), url(TX('2b')));
    // the other mark opens its own
    await page.locator('.chart-fills .cf-buy').click();
    assert.match(await pop.innerText(), /bought \$12/);
    assert.equal(await pop.locator('a').getAttribute('href'), url(TX('1a')));
    await page.keyboard.press('Escape');
    assert.equal(await pop.count(), 0);
    if (process.env.MOA_SHOTS) { await page.locator('.chart-fills .cf-sell').click(); await page.screenshot({ path: `${process.env.MOA_SHOTS}/fills-1440-en.png` }); }
    assert.deepEqual(errors, []);
    await done();
  });

  test('the switch in the chart’s controls turns them off and on, and is remembered', async () => {
    const { page, errors, done } = await open('desktop', '', seed(TWO));
    await toChart(page);
    const sw = page.locator('.fill-switch');
    assert.match(await sw.innerText(), /My trades\s*2/);
    assert.equal(await sw.getAttribute('aria-pressed'), 'true');
    await sw.click();
    await page.waitForFunction(() => !document.querySelector('.chart-fills .cf'));
    assert.equal(await sw.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.cf-pop').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('moa.fills')), 'off');
    await sw.click();
    await page.waitForSelector('.chart-fills .cf');
    assert.equal(await page.locator('.chart-fills .cf').count(), 2);
    // the exchange chart of the same coin draws them too; another coin's chart does not
    await page.locator('.segmented.venue button').first().click();
    await page.waitForSelector('.chart-fills .cf', { timeout: 60_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('an agent with no fill offers no chart button, and the chart shows no switch', async () => {
    const { page, errors, done } = await open('desktop', '', seed(hiredWith({})));
    await go(page, 'mine');
    await page.waitForSelector('.slot.mine');
    assert.equal(await page.locator('.slot.mine .to-chart').count(), 0);
    await go(page, 'trade');
    await page.waitForSelector('.chart-card canvas', { timeout: 60_000 });
    assert.equal(await page.locator('.fill-switch').count(), 0);
    assert.equal(await page.locator('.chart-fills .cf').count(), 0, 'nothing is drawn that the record does not hold');
    assert.deepEqual(errors, []);
    await done();
  });

  test('crowded fills join one dot with a count; its card lists them', async () => {
    const near = { ...SELL, at: BUY.at + 2 * 60_000, txHash: TX('3c'), explorerUrl: url(TX('3c')) };
    const { page, errors, done } = await open('desktop', '', seed(hiredWith({ fills: [BUY, near] })));
    await toChart(page);
    const dot = page.locator('.chart-fills .cf-many');
    await dot.waitFor({ timeout: 30_000 });
    assert.equal(await dot.innerText(), '2');
    assert.match(await dot.getAttribute('data-tip'), /2 of your agents’ trades here: 1 bought, 1 sold/);
    await page.keyboard.press('Escape');
    await dot.click();
    assert.equal(await page.locator('.cf-pop li').count(), 2);
    assert.equal(await page.locator('.cf-pop a').count(), 2);
    assert.deepEqual(errors, []);
    await done();
  });

  test('demo mode, phone, Korean, reduced motion: a demo order is hollow, says demo, has no link, and does not drop in', async () => {
    const order = { id: 'o9', at: NOW - 4 * HOUR, side: 'buy', usd: 12, why: { k: 'weight', pct: 50 } };
    const demo = hiredWith({ log: [{ at: order.at, k: 'asked', order }, { at: NOW - 3 * HOUR, k: 'failed', orderId: 'o9', reason: 'No vault is connected (demo).', demo: true }] });
    const { page, errors, done } = await open('phone', '', { 'moa.lang': 'ko', ...seed(demo) }, { reducedMotion: 'reduce' });
    await page.locator('.tab:visible').filter({ hasText: '내 에이전트' }).first().click();
    await page.locator('.slot.mine .to-chart').first().click();
    await page.waitForSelector('.chart-fills .cf', { timeout: 90_000 });
    const mark = page.locator('.chart-fills .cf');
    assert.equal(await mark.count(), 1);
    assert.match(await mark.getAttribute('class'), /\bdemo\b/);
    assert.doesNotMatch(await mark.getAttribute('class'), /\bdrop\b/, 'reduced motion: the mark is simply there');
    assert.match(await mark.getAttribute('data-tip'), /^BTC .+ · 데모 \$12 사기 · \d{1,2}월 \d{1,2}일 \d{2}:\d{2}$/);
    const pop = page.locator('.cf-pop');
    await pop.waitFor({ timeout: 10_000 });
    assert.match(await pop.innerText(), /데모라서 보내지 않았어요\./);
    assert.equal(await pop.locator('a').count(), 0, 'a demo mark never links to an explorer');
    assert.ok(await noOverflow(page));
    if (process.env.MOA_SHOTS) await page.screenshot({ path: `${process.env.MOA_SHOTS}/fills-demo-390-ko.png` });
    assert.deepEqual(errors, []);
    await done();
  });

  test('Korean words on a real fill: "BTC … · $12 삼 · 11월 29일 14:05"', async () => {
    const { page, errors, done } = await open('desktop', '', { 'moa.lang': 'ko', ...seed(TWO) });
    await page.locator('.nav-item:visible').filter({ hasText: '내 에이전트' }).first().click();
    await page.locator('.slot.mine .to-chart').first().click();
    await page.waitForSelector('.chart-fills .cf-buy', { timeout: 90_000 });
    assert.match(await page.locator('.chart-fills .cf-buy').getAttribute('data-tip'), /^BTC .+ · \$12 삼 · \d{1,2}월 \d{1,2}일 \d{2}:\d{2}$/);
    assert.match(await page.locator('.chart-fills .cf-sell').getAttribute('data-tip'), /^BTC .+ · \$13 팖 · \d{1,2}월 \d{1,2}일 \d{2}:\d{2}$/);
    if (process.env.MOA_SHOTS) await page.screenshot({ path: `${process.env.MOA_SHOTS}/fills-1440-ko.png` });
    assert.deepEqual(errors, []);
    await done();
  });
});
