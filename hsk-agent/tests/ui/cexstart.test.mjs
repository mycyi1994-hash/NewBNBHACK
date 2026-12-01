// Exchange orders on screen (src/cexStart.tsx, src/cexStep.tsx, the hire sheet's exchange mode), with /api/cex/*
// answered here (the server side has its own tests: server/cexTrade.test.ts). Nothing in this file reaches an
// exchange. What is held:
//   - the server's switch off (the default): no steps (round 9), one preview page that says orders are off here,
//     offers the DEX and folds the key form; the lines elsewhere say what they said before exchange orders existed;
//   - the switch on: the beta notice, the wallet's own switch with its two limits, then the start;
//   - an agent started on the exchange is hired through the ordinary hire sheet, with venue 'cex';
//   - arbitrage: amount → preview → one Confirm → each way it can end, an unknown outcome shown as unknown;
//   - the carry: hidden behind one line where the perpetual is off; open, and close when one is open;
//   - afterwards: the CEX tag, the vault's shortfall without the exchange agent's budget, the runner's line.
// MOA_UI_SHOTS=<dir> also saves a picture of every state, in Korean, at 1440 and 390.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, close, firstRow, launch, noOverflow, openAt, settled, SIZES as VIEW } from './helpers.mjs';

after(close);

const ME = '0x9e5fe1a82c358e0bcc71bcbec86084616891214c';
const SESSION = { 'moa.session.v1': JSON.stringify({ address: ME, token: 'ui-test', expiresAt: Date.now() + 3_600_000 }) };
const AT = Date.UTC(2026, 10, 29, 3, 30);
const shots = process.env.MOA_UI_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const WHY = 'never run against the real exchange';

/** The server's side of /api/cex/*, in memory: the two switches, one wallet's key, switch and limits, and what each action answers. */
function exchangeApi({ trading = 'on', futures = 'on', wallet = false, carry = {}, orders = [] } = {}) {
  const s = {
    trading, futures, asked: [],
    mine: { on: wallet, ...(wallet ? { onAt: AT } : {}), maxOrderUsd: 50, maxDayUsd: 100, usedTodayUsd: wallet ? 12.5 : 0 },
    hardMax: { orderUsd: 200, dayUsd: 500 },
    carry, orders,
    /** What `propose` and each action answer: a function of the posted body, or a fixed answer. */
    propose: null, result: {},
  };
  const status = () => ({ connected: true, canStore: true, key: 'MoaT…7777', connectedAt: AT, checkedAt: AT, balances: [{ asset: 'USDT', total: '1250.75' }, { asset: 'ETH', total: '2' }], trading: s.trading, tradingVerified: false, tradingVerifiedWhy: WHY, futures: s.futures, mine: s.mine, hardMax: s.hardMax, bound: 0.005 });
  const off = (why) => [why === 'serverOff' ? 503 : 409, { ok: false, state: 'refused', why }];
  const ticket = (order, preview) => ({ ok: true, ticket: { token: `tok-${order.kind}`, expiresAt: Date.now() + 300_000, order, preview } });
  const answer = (name, body) => {
    if (name === 'switch') return { trading: s.trading, futures: s.futures, tradingVerified: false, tradingVerifiedWhy: WHY };
    if (name === 'status') return status();
    if (name === 'orders') return { orders: s.orders, usedTodayUsd: s.mine.usedTodayUsd, carry: s.carry };
    if (name === 'trading') {
      if (body.on === false) { s.mine = { on: false, maxOrderUsd: s.mine.maxOrderUsd, maxDayUsd: s.mine.maxDayUsd, usedTodayUsd: s.mine.usedTodayUsd }; return { ok: true, ...status() }; }
      if (s.trading !== 'on') return off('serverOff');
      const o = body.maxOrderUsd ?? s.mine.maxOrderUsd, d = body.maxDayUsd ?? s.mine.maxDayUsd;
      if (!(o >= 1 && o <= s.hardMax.orderUsd && d >= 1 && d <= s.hardMax.dayUsd)) return [400, { ok: false, state: 'refused', why: 'caps' }];
      s.mine = { on: true, onAt: s.mine.onAt ?? AT, maxOrderUsd: o, maxDayUsd: d, usedTodayUsd: s.mine.usedTodayUsd };
      return { ok: true, ...status() };
    }
    if (name === 'propose') {
      if (s.propose) return typeof s.propose === 'function' ? s.propose(body) : s.propose;
      if (body.kind === 'arb') return ticket(body, { symbol: `${body.asset}USDT`, last: '3000.00', limit: '2985.00', qty: '0.0066', usd: 19.8, vaultUsd: 19.22, edge: { pool: 2900, exchange: 3000, gross: 0.0345, fees: 0.004, slip: 0.001, bound: 0.005, net: 0.0242, margin: 0.002 } });
      if (body.kind === 'carryOpen') return ticket(body, { symbol: `${body.asset}USDT-PERPETUAL`, last: '3000.00', limit: '2985.00', qty: '6', usd: 18 });
      return ticket(body, { symbol: `${body.asset}USDT-PERPETUAL`, last: '3000.00', limit: '3015.00', qty: String(s.carry[body.asset] ?? 0), usd: 60.3 });
    }
    return s.result[name] ?? [404, { error: 'not found' }];
  };
  return { s, answer };
}
const ORDER = { id: 'moa1795923000000a1b2c3d4e5f60718', at: AT, via: 'arb', market: 'spot', symbol: 'ETHUSDT', side: 'SELL', qty: '0.0066', price: '2985.00', last: '3000.00', usd: 19.8, sent: true, group: 'arb1a2b3c4d' };
const FILLED = { ...ORDER, state: 'filled', orderId: '1700000000000000123', status: 'FILLED', filledQty: '0.0066', avgPrice: '2999.5', filledUsd: 19.8 };
const VAULT_OK = { ok: true, txHash: '0xabc123', explorerUrl: 'https://hsk.blockscout.com/tx/0xabc123', amountIn: '19.22', amountOut: '0.0066', tokenIn: 'USDT', tokenOut: 'WETH' };
const EDGE = { pool: 2900, exchange: 3000, gross: 0.0345, fees: 0.004, slip: 0.001, bound: 0.005, net: 0.0242, margin: 0.002 };

/** The start flow alone on a page (`?cexstart=`), logged in, with the exchange API above. */
async function flow(size, lang, api, target = 'arb2:ETH') {
  const ctx = await (await launch()).newContext({ viewport: VIEW[size], timezoneId: 'Asia/Seoul' });
  await ctx.addInitScript((st) => { for (const [k, v] of Object.entries(st)) localStorage.setItem(k, v); }, { 'moa.lang': lang, 'moa.level': 'some', ...SESSION });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ctx.route('**/api/cex/**', async (route) => {
    const req = route.request();
    const name = new URL(req.url()).pathname.replace('/api/cex/', '');
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    api.s.asked.push({ name, method: req.method(), body });
    const a = api.answer(name, body ?? {});
    const [status, json] = Array.isArray(a) ? a : [200, a];
    return route.fulfill({ status, json });
  });
  await page.goto(`${BASE}/?cexstart=${target}`);
  // Off: the preview page (no steps). On: step 2 (a connected key skips step 1).
  await page.waitForSelector('.modal .cs[data-step="2"] .cs-two, .modal .cs[data-step="preview"] .cs-two', { timeout: 30_000 });
  const shot = async (name) => { if (!shots) return; await page.waitForTimeout(350); await page.locator('.modal').screenshot({ path: join(shots, `cexstart-${name}-${lang}-${size === 'desktop' ? 1440 : 390}.png`) }); };
  /** Everything in the sheet stays inside it, and the page does not scroll sideways. */
  const fits = async () => {
    assert.ok(await noOverflow(page), 'no sideways scroll');
    const bad = await page.locator('.modal').evaluate((el) => { const box = el.getBoundingClientRect(); return [...el.querySelectorAll('.cs *')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1); }).map((x) => x.className).slice(0, 5); });
    assert.deepEqual(bad, [], 'everything stays inside the sheet');
  };
  const sent = (name) => api.s.asked.filter((a) => a.name === name && a.method === 'POST');
  return { page, errors, shot, fits, sent, done: () => ctx.close() };
}
const text = (page, sel) => page.locator(sel).innerText();

describe('the server’s switch is off (the default): nothing is said to work', () => {
  for (const size of ['desktop', 'phone']) {
    test(`${size}: one preview page, no steps: orders are off here, said plainly, with no switch, no amount and no way to send anything`, async () => {
      const api = exchangeApi({ trading: 'off', futures: 'off' });
      const { page, errors, shot, fits, sent, done } = await flow(size, 'ko', api);
      assert.equal(await page.locator('.cs-two').getAttribute('data-trading'), 'off');
      assert.equal(await page.locator('.modal .cs-steps, .modal .cs-next, .modal .cs-back').count(), 0, 'no wizard steps while orders are off');
      const truth = await text(page, '.cs-truth');
      assert.match(truth, /이 서버에서는 거래소 주문이 꺼져 있어요/);
      assert.match(truth, /아직 HashKey 거래소로 주문을 보내지 않아요\. 시작된 것도, 거기서 돌아가는 것도 없어요\./);
      assert.equal(await page.locator('.cs-beta, .cs-wallet, .cs-preview, .cs-confirm, .cs-go, .cs-log-btn, input[id^="cs-"]').count(), 0);
      // The key card is folded under the page; opened, it says what a key does here.
      await page.locator('.cs-key-btn').click();
      assert.match(await text(page, '.cex-notes'), /지금은 연결하면 거래소 잔고를 보여 줘요\. 거래소 주문은 아직 보내지 않아요\./);
      await fits(); await shot('off');
      assert.deepEqual(sent('trading').concat(sent('propose'), sent('arb')), [], 'nothing was posted');
      assert.equal(api.s.asked.filter((a) => a.name === 'switch').length, 1, 'the switch was read once for the page');
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('a server that does not answer the switch at all is read as off too', async () => {
    const api = exchangeApi({ trading: 'on' });
    const real = api.answer;
    api.answer = (name, body) => (name === 'switch' ? [404, { error: 'not found' }] : name === 'status' ? { connected: true, canStore: true, key: 'MoaT…7777', connectedAt: AT, checkedAt: AT, balances: [] } : real(name, body));
    const { page, errors, done } = await flow('desktop', 'en', api);
    assert.equal(await page.locator('.cs-two').getAttribute('data-trading'), 'off');
    assert.match(await text(page, '.cs-truth'), /Exchange orders are off on this server/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the switch is on: the beta notice, the wallet’s own switch, then the start', () => {
  for (const size of ['desktop', 'phone']) {
    test(`${size}: the wallet starts off; it is turned on here with its two limits; off again works`, async () => {
      const api = exchangeApi();
      const { page, errors, shot, fits, sent, done } = await flow(size, 'ko', api);
      assert.deepEqual([await page.locator('.cs-two').getAttribute('data-trading'), await page.locator('.cs-two').getAttribute('data-wallet')], ['on', 'off']);
      // the notice comes first and says it in so many words
      const first = await page.locator('.cs-two > *').first().getAttribute('class');
      assert.equal(first, 'cs-beta');
      assert.match(await text(page, '.cs-beta'), /베타: 실제 거래소에서 한 번도 돌려 보지 않았어요/);
      // Copy sweep (changed on purpose): the body no longer repeats the heading; it says what to do.
      assert.match(await text(page, '.cs-beta'), /아주 작은 금액으로 시작하세요\./);
      assert.equal(await page.locator('.cs-truth').count(), 0, 'the "not yet" text is gone: it would be false here');
      // off by default: no amount, no preview, nothing to confirm
      assert.equal(await page.locator('.cs-wallet').getAttribute('data-on'), 'false');
      assert.equal(await page.locator('.cs-wallet [role="switch"]').getAttribute('aria-checked'), 'false');
      assert.match(await text(page, '.cs-wallet-line'), /꺼져 있어요\. 켜기 전에는 주문을 하나도 보내지 않아요\./);
      assert.equal(await page.locator('.cs-preview, .cs-confirm, #cs-amount-arb').count(), 0);
      // the limits: the server's defaults, and the most they may be
      assert.deepEqual([await page.locator('#cs-cap-order').inputValue(), await page.locator('#cs-cap-day').inputValue()], ['50', '100']);
      assert.match(await text(page, '.cs-caps'), /주문 한 번 한도\s*최대 \$200/);
      assert.match(await text(page, '.cs-caps'), /하루 한도\s*최대 \$500/);
      await fits(); await shot('wallet-off');
      // over the maximum: said, and it cannot be turned on
      await page.locator('#cs-cap-order').fill('201');
      assert.match(await text(page, '.cs-warn'), /주문 한 번 \$200, 하루 \$500까지예요/);
      assert.equal(await page.locator('.cs-turn-on').isDisabled(), true);
      assert.equal(await page.locator('.cs-wallet [role="switch"]').isDisabled(), true);
      // inside it: turned on with exactly these two limits
      await page.locator('#cs-cap-order').fill('20');
      await page.locator('#cs-cap-day').fill('40');
      await page.locator('.cs-turn-on').click();
      await page.waitForSelector('.cs-two[data-wallet="on"]', { timeout: 10_000 });
      assert.deepEqual(sent('trading').map((a) => a.body), [{ on: true, maxOrderUsd: 20, maxDayUsd: 40 }]);
      assert.equal(await page.locator('.cs-wallet [role="switch"]').getAttribute('aria-checked'), 'true');
      assert.match(await text(page, '.cs-wallet-line'), /부터 켜져 있어요\. 오늘 쓴 금액: \$0 \/ \$40/);
      await page.waitForSelector('.cs-preview', { timeout: 10_000 });
      assert.match(await text(page, '.cs-form'), /주문 한 번에 \$20까지예요/);
      await fits(); await shot('wallet-on');
      // a limit changed while on is saved from here; off again is one press
      assert.match(await text(page, '.cs-caps-now'), /한도: 주문 한 번 \$20, 하루 \$40\./);
      await page.locator('.cs-caps-edit').click();
      await page.locator('#cs-cap-day').fill('60');
      await page.locator('.cs-caps-save').click();
      await page.waitForFunction(() => /\$60/.test(document.querySelector('.cs-wallet-line')?.textContent ?? ''), null, { timeout: 10_000 });
      assert.deepEqual(sent('trading').at(-1).body, { on: true, maxOrderUsd: 20, maxDayUsd: 60 });
      await page.locator('.cs-turn-off').click();
      await page.waitForSelector('.cs-two[data-wallet="off"]', { timeout: 10_000 });
      assert.deepEqual(sent('trading').at(-1).body, { on: false });
      assert.equal(await page.locator('.cs-preview').count(), 0, 'with the wallet off again there is nothing to start');
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('step 1 and the key card say what is true where orders are on; the record is one press away', async () => {
    const api = exchangeApi({ wallet: true, orders: [{ ...FILLED }, { ...ORDER, id: 'moa2', state: 'unknown', seen: 'notFound' }, { ...ORDER, id: 'moa3', state: 'refused', sent: false, why: 'overDayCap' }, { ...ORDER, id: 'moa4', state: 'refused', sent: true, why: 'insufficient', code: '0401' }] });
    const { page, errors, shot, fits, done } = await flow('desktop', 'ko', api);
    await page.locator('.cs-back').click();
    assert.match(await text(page, '.cs-now'), /키를 연결해 주세요\. 다음 단계에서 내가 직접 거래를 켜고 시작해요\. 거래소 주문은 베타예요\./);
    const notes = await text(page, '.cex-notes');
    assert.match(notes, /주문은 내가 거래를 켠 뒤에만 보내요 \(베타\)/);
    assert.doesNotMatch(notes, /아직 보내지 않아요/);
    await page.locator('.cs-next').click();
    await page.locator('.cs-log-btn').click();
    await page.waitForSelector('.cs-log li', { timeout: 10_000 });
    const rows = await page.locator('.cs-log li').allInnerTexts();
    assert.equal(rows.length, 4);
    assert.match(rows[0], /ETHUSDT · 매도\s*체결\s*0\.0066개, 2999\.5/);
    assert.match(rows[1], /확인 못 함\s*주문 번호 moa2/, 'an unknown outcome is listed as not confirmed, with the number to look up');
    assert.match(rows[2], /보내지 않음\s*오늘 한도를 넘게 돼요\./);
    assert.match(rows[3], /거래소가 거절\s*거래소 계정의 잔고\(또는 증거금\)가 부족해요\. \(거래소 코드 0401\)/);
    await fits(); await shot('record');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('arbitrage: amount, preview, one Confirm, and what happened', () => {
  for (const size of ['desktop', 'phone']) {
    test(`${size}: the preview says exactly what will be sent; Confirm sends its ticket once; both legs done is said with the numbers and the proof`, async () => {
      const api = exchangeApi({ wallet: true });
      api.s.result.arb = { ok: true, state: 'both', edge: EDGE, sell: { ...FILLED, vault: VAULT_OK }, vault: VAULT_OK };
      const { page, errors, shot, fits, sent, done } = await flow(size, 'ko', api);
      assert.match(await text(page, '.cs-lead'), /HSKSwap이 거래소보다 쌀 때만 해요\. 거래소는 내 계정에 이미 있는 코인을 팔고, 금고는 같은 양을 HSKSwap에서 사요\./);
      // over this wallet's limit for one order: no preview
      await page.locator('#cs-amount-arb').fill('51');
      assert.equal(await page.locator('.cs-preview').isDisabled(), true);
      await page.locator('#cs-amount-arb').fill('20');
      await page.locator('.cs-preview').click();
      await page.waitForSelector('.cs-pv', { timeout: 10_000 });
      assert.deepEqual(sent('propose').map((a) => a.body), [{ kind: 'arb', asset: 'ETH', usd: 20 }]);
      assert.equal(sent('arb').length, 0, 'a preview sends no order');
      const pv = await text(page, '.cs-pv');
      assert.match(pv, /보낼 주문/);
      assert.match(pv, /1\. 거래소에서 팔기: ETHUSDT 0\.0066개, 2985\.00 아래로는 팔지 않아요/);
      assert.match(pv, /방금 읽은 거래소 가격: 3000\.00/);
      assert.match(pv, /2\. 금고가 HSKSwap에서 같은 양의 ETH 사기, 약 \$19\.22/);
      assert.match(pv, /남는 것: \+2\.42%\. 0\.20%보다 적으면 아무것도 보내지 않아요\./);
      assert.match(pv, /거래소 계정에 이미 있는 코인을 파는 거예요\. Moa는 금고와 거래소 사이로 아무것도 옮기지 않아요\./);
      assert.match(pv, /금고 쪽이 실패해도 거래소에서 판 것은 그대로 남아요\. 되돌리는 주문은 보내지 않아요\./);
      await fits(); await shot('arb-preview');
      await page.locator('.cs-confirm').click();
      await page.waitForSelector('.cs-result', { timeout: 10_000 });
      assert.deepEqual(sent('arb').map((a) => a.body), [{ token: 'tok-arb' }], 'one Confirm, with the ticket of the preview and nothing else');
      assert.deepEqual([await page.locator('.cs-result').getAttribute('data-state'), await page.locator('.cs-result').getAttribute('data-tone')], ['both', 'done']);
      const r = await text(page, '.cs-result');
      assert.match(r, /됐어요/);
      assert.match(r, /거래소에서 0\.0066 ETH를 \$19\.80에 팔았고, 금고가 HSKSwap에서 같은 양을 \$19\.22에 샀어요\./);
      assert.match(r, /주문 번호 moa1795923000000a1b2c3d4e5f60718/);
      assert.match(r, /거래소 주문 1700000000000000123/);
      assert.equal(await page.locator('.cs-proof a').getAttribute('href'), 'https://hsk.blockscout.com/tx/0xabc123');
      await fits(); await shot('arb-both');
      assert.deepEqual(errors, []);
      await done();
    });
  }

  const ends = [
    ['exchangeOnly', { ok: false, state: 'exchangeOnly', edge: EDGE, sell: FILLED, vault: { ok: false, reason: 'The vault refused or the transaction failed: DailyCapExceeded(110000000, 100000000)' } }, 'half',
      [/한쪽만 됐어요/, /거래소에서 0\.0066 ETH를 \$19\.80에 팔았어요\. 금고는 사지 못했어요\. 판 것은 그대로 남아요\. 되돌린 것은 없어요\./, /금고가 말한 이유: .*DailyCapExceeded/, /거래소 주문 1700000000000000123/]],
    ['unfilled', { ok: false, state: 'unfilled', edge: EDGE, sell: { ...ORDER, state: 'unfilled', orderId: '1700000000000000124', status: 'CANCELED', filledQty: '0' } }, 'none',
      [/아무 일도 없었어요/, /거래소에서 체결된 게 없어요\. 가격이 0\.5% 한도를 넘게 움직여서 주문이 취소됐어요\. 금고는 아무것도 하지 않았어요\./]],
    ['unknown', { ok: false, state: 'unknown', edge: EDGE, sell: { ...ORDER, state: 'unknown', seen: 'notFound' } }, 'unknown',
      [/결과를 확인하지 못했어요/, /거래소가 이 매도가 어떻게 됐는지 알려주지 않았어요\. HashKey 거래소의 주문 내역에서 아래 주문 번호를 확인해 주세요\. 금고는 아무것도 하지 않았어요\./, /주문 번호 moa1795923000000a1b2c3d4e5f60718/]],
    ['refused', { ok: false, state: 'refused', why: 'noInventory', edge: EDGE, order: { ...ORDER, state: 'refused', sent: false, why: 'noInventory' } }, 'refused',
      [/보내지 않았어요/, /거래소 계정에 팔 코인이 부족해요\./]],
    ['refused', { ok: false, state: 'refused', why: 'permission', code: '-1020', edge: EDGE, order: { ...ORDER, state: 'refused', sent: true, why: 'permission', code: '-1020' } }, 'refused',
      [/거래소가 거절했어요/, /이 키로는 거래할 수 없어요\. 거래소에서 거래 권한을 켜 주세요\. \(거래소 코드 -1020\)/]],
  ];
  for (const [state, result, tone, says] of ends) {
    test(`the result "${state}" (${result.why ?? tone}) is said as what it is`, async () => {
      const api = exchangeApi({ wallet: true });
      api.s.result.arb = result;
      const { page, errors, shot, fits, done } = await flow('phone', 'ko', api);
      await page.locator('.cs-preview').click();
      await page.locator('.cs-confirm').click();
      await page.waitForSelector('.cs-result', { timeout: 10_000 });
      assert.deepEqual([await page.locator('.cs-result').getAttribute('data-state'), await page.locator('.cs-result').getAttribute('data-tone')], [state, tone]);
      const r = await text(page, '.cs-result');
      for (const re of says) assert.match(r, re);
      if (state === 'unknown') {
        // not confirmed is never "failed" and never "done"
        assert.doesNotMatch(r, /됐어요|실패|보내지 않았어요|체결/);
        assert.equal(await page.locator('.cs-proof a').count(), 0, 'no vault transaction: the vault did nothing');
      }
      await fits(); await shot(`arb-${state}${result.why ? `-${result.why}` : ''}`);
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('a gap that does not pay gets no preview: the reason and the numbers, and nothing to confirm', async () => {
    const api = exchangeApi({ wallet: true });
    api.s.propose = [409, { ok: false, state: 'refused', why: 'noEdge', edge: { ...EDGE, pool: 2970, net: -0.0031 } }];
    const { page, errors, shot, sent, done } = await flow('desktop', 'ko', api);
    await page.locator('.cs-preview').click();
    await page.waitForSelector('.cs-refused', { timeout: 10_000 });
    const r = await text(page, '.cs-refused');
    assert.match(r, /보내지 않았어요/);
    assert.match(r, /지금은 비용을 빼면 남는 게 없어요\./);
    assert.match(r, /남는 것: −0\.31%/);
    assert.equal(await page.locator('.cs-confirm').count(), 0);
    assert.equal(sent('arb').length, 0);
    await shot('arb-noedge');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('the funding carry', () => {
  test('where the perpetual is switched off, one line says so and nothing can be previewed', async () => {
    const api = exchangeApi({ wallet: true, futures: 'off' });
    const { page, errors, shot, fits, sent, done } = await flow('desktop', 'ko', api, 'carry:ETH');
    assert.match(await text(page, '.cs-futures-off'), /무기한 선물 쪽은 이 서버에서 꺼져 있어서, 여기서는 시작할 수 없어요\./);
    assert.equal(await page.locator('.cs-preview, .cs-confirm, #cs-amount-carryOpen').count(), 0);
    await fits(); await shot('carry-futures-off');
    assert.equal(sent('propose').length, 0);
    assert.deepEqual(errors, []);
    await done();
  });

  for (const size of ['desktop', 'phone']) {
    test(`${size}: opening shows the vault's buy first and the 1x short after it; an unknown short is shown as unknown`, async () => {
      const api = exchangeApi({ wallet: true });
      const short = { ...ORDER, via: 'carryOpen', market: 'perp', symbol: 'ETHUSDT-PERPETUAL', side: 'SELL_OPEN', qty: '6' };
      api.s.result['carry/open'] = { ok: true, state: 'both', vault: { ...VAULT_OK, amountIn: '20', amountOut: '0.006412' }, short: { ...short, state: 'filled', orderId: '1700000000000000200', filledQty: '6', avgPrice: '2999.8', filledUsd: 18 }, contracts: 6, unhedgedQty: 0.000412 };
      const { page, errors, shot, fits, sent, done } = await flow(size, 'ko', api, 'carry:ETH');
      assert.match(await text(page, '.cs-lead'), /1배로 숏해요\. 숏에는 거래소 선물 계정의 USDT가 필요해요\. Moa는 그쪽으로 돈을 옮기지 않아요\./);
      assert.equal(await page.locator('.cs-open-carry').count(), 0, 'no carry is open: nothing to close');
      await page.locator('.cs-preview[data-kind="carryOpen"]').click();
      await page.waitForSelector('.cs-pv', { timeout: 10_000 });
      const pv = await text(page, '.cs-pv');
      assert.match(pv, /1\. 금고가 HSKSwap에서 ETH \$20어치 사기/);
      assert.match(pv, /2\. 거래소에서 ETHUSDT-PERPETUAL 숏 열기: 약 6계약, 1배, 격리, 2985\.00 아래로는 팔지 않아요/);
      assert.match(pv, /숏이 열리지 않으면 산 코인은 금고에 숏 없이 남아요\. 되파는 주문은 보내지 않아요\./);
      await fits(); await shot('carry-preview');
      await page.locator('.cs-confirm').click();
      await page.waitForSelector('.cs-result', { timeout: 10_000 });
      assert.deepEqual(sent('carry/open').map((a) => a.body), [{ token: 'tok-carryOpen' }]);
      const r = await text(page, '.cs-result');
      assert.match(r, /금고가 0\.006412 ETH를 샀고, 거래소에서 숏 6계약을 열었어요\./);
      assert.match(r, /0\.000412 ETH는 1계약이 안 되거나 체결되지 않아서, 숏 없이 남았어요\./);
      await shot('carry-both');
      // the same start again, and this time the exchange does not say what became of the short
      api.s.result['carry/open'] = { ok: false, state: 'unknown', vault: { ...VAULT_OK, amountIn: '20', amountOut: '0.006412' }, short: { ...short, state: 'unknown', seen: 'noAnswer' } };
      await page.locator('.cs-again').click();
      await page.locator('.cs-preview[data-kind="carryOpen"]').click();
      await page.locator('.cs-confirm').click();
      await page.waitForSelector('.cs-result[data-state="unknown"]', { timeout: 10_000 });
      const u = await text(page, '.cs-result');
      assert.match(u, /결과를 확인하지 못했어요/);
      assert.match(u, /금고는 0\.006412 ETH를 샀어요\. 숏이 열렸는지는 확인하지 못했어요\. HashKey 거래소의 선물 포지션과 주문 내역을 확인해 주세요\./);
      assert.equal(await page.locator('.cs-result').getAttribute('data-tone'), 'unknown');
      await fits(); await shot('carry-unknown');
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('a carry Moa has open can be closed from here: the short first, then the vault’s sale', async () => {
    const api = exchangeApi({ wallet: true, carry: { ETH: 20 } });
    const closing = { ...ORDER, via: 'carryClose', market: 'perp', symbol: 'ETHUSDT-PERPETUAL', side: 'BUY_CLOSE', qty: '20', state: 'filled', orderId: '1700000000000000300', filledQty: '20', avgPrice: '3000.2', filledUsd: 60 };
    api.s.result['carry/close'] = { ok: false, state: 'perpOnly', close: closing, contracts: 20, vault: { ok: false, reason: 'The vault refused or the transaction failed: IsPaused()' } };
    const { page, errors, shot, fits, sent, done } = await flow('desktop', 'ko', api, 'carry:ETH');
    await page.waitForSelector('.cs-open-carry', { timeout: 10_000 });
    assert.match(await text(page, '.cs-open-carry'), /열려 있는 캐리가 있어요: ETH 숏 20계약\./);
    await page.locator('.cs-preview[data-kind="carryClose"]').click();
    await page.waitForSelector('.cs-pv', { timeout: 10_000 });
    assert.deepEqual(sent('propose').at(-1).body, { kind: 'carryClose', asset: 'ETH' });
    const pv = await text(page, '.cs-pv');
    assert.match(pv, /1\. 거래소에서 ETHUSDT-PERPETUAL 숏 20계약 닫기, 3015\.00 위로는 사지 않아요/);
    assert.match(pv, /2\. 금고가 HSKSwap에서 같은 양의 ETH 팔기/);
    await fits(); await shot('carry-close-preview');
    await page.locator('.cs-confirm').click();
    await page.waitForSelector('.cs-result', { timeout: 10_000 });
    assert.deepEqual(sent('carry/close').map((a) => a.body), [{ token: 'tok-carryClose' }]);
    const r = await text(page, '.cs-result');
    assert.match(r, /한쪽만 됐어요/);
    assert.match(r, /숏 20계약은 닫았어요\. 금고는 팔지 못했어요\. 코인은 금고에 그대로 있어요\./);
    assert.match(r, /금고가 말한 이유: .*IsPaused/);
    await shot('carry-close-half');
    assert.deepEqual(errors, []);
    await done();
  });
});

/* ---------- in the whole app ---------- */

const DESK = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
const RUNNER = (agents = []) => ({ runner: { on: true, every: 300_000, startedAt: Date.now() - 3_600_000, passes: 12, lastPassAt: Date.now() - 60_000, lastPassMs: 900, runningSince: null, nextAt: Date.now() + 240_000, error: null }, now: Date.now(), owner: { lastLookAt: Date.now() - 60_000, error: null }, agents });
/** The app with a logged-in wallet, the exchange API above, a vault (or none) and the server's auto list stubbed. */
async function app(viewport, lang, api, { vault = { configured: false, signedIn: true }, hired = [], runner = RUNNER() } = {}) {
  const { page, errors, done } = await openAt(viewport, lang, { ...SESSION, [`moa.hired.v1.${ME}`]: JSON.stringify(hired) });
  const told = [];
  let server = hired.filter((h) => h.mode === 'auto');
  await page.route('**/api/cex/**', async (route) => {
    const req = route.request();
    const name = new URL(req.url()).pathname.replace('/api/cex/', '');
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    api.s.asked.push({ name, method: req.method(), body });
    const a = api.answer(name, body ?? {});
    const [status, json] = Array.isArray(a) ? a : [200, a];
    return route.fulfill({ status, json });
  });
  await page.route('**/api/vault', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(vault) }));
  await page.route('**/api/auto/status**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(typeof runner === 'function' ? runner() : runner) }));
  await page.route('**/api/auto', (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: server }) });
    const body = JSON.parse(req.postData() ?? '{}');
    told.push(body);
    if (body.agent) server = [body.agent, ...server.filter((h) => h.id !== body.agent.id)];
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, agent: body.agent ?? null }) });
  });
  await page.reload();
  const shot = async (name, target = page) => { if (!shots) return; await page.waitForTimeout(400); await target.screenshot({ path: join(shots, `cexstart-${name}-${lang}-${viewport.width}.png`) }); };
  return { page, errors, done, told, shot };
}
const hiredOf = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), `moa.hired.v1.${ME}`);

describe('in the app, with the server’s switch on', () => {
  test('the lines that said "no exchange order is sent" say what is true now; with the switch off they are word for word what they were', async () => {
    for (const [trading, lang, want] of [
      ['on', 'ko', { line: /HashKey 거래소에서, 내 거래소 계정으로 거래해요\. 베타예요: 실제 거래소에서는 아직 한 번도 돌려 보지 않았어요\./, card: '거래소 주문: 베타로 켜져 있어요', not: /아직 주문은 보내지 않아요|거래소 주문은 아직 보내지 않아요/ }],
      ['off', 'ko', { line: /HashKey 거래소에서, 내 거래소 계정으로 거래해요\. 아직 주문은 보내지 않아요\./, card: '거래소 주문은 아직 보내지 않아요', not: /베타/ }],
      ['off', 'en', { line: /These would trade on the HashKey exchange, with your own exchange account\. No orders are sent there yet\./, card: 'Moa does not send exchange orders yet', not: /beta/i }],
    ]) {
      const api = exchangeApi({ trading, futures: trading });
      const { page, errors, done } = await app(DESK, lang, api);
      await page.locator('.vn-switch button[data-venue="cex"]').click({ timeout: 60_000 });
      await page.waitForFunction((on) => (document.querySelector('.vn-line')?.getAttribute('data-trading') === 'on') === on, trading === 'on', { timeout: 15_000 });
      const line = await text(page, '.vn-line');
      assert.match(line, want.line); assert.doesNotMatch(line, want.not);
      // the Arbitrage tab's two exchange cards
      await page.locator('.tdock-tabs [role=tab]').filter({ hasText: lang === 'ko' ? /^아비트라지/ : /^Arbitrage/ }).click();
      await page.locator('.sx-card[data-kind="arb2"] .sx-state').waitFor({ timeout: 30_000 });
      for (const kind of ['arb2', 'carry']) assert.equal(await text(page, `.sx-card[data-kind="${kind}"] > .sx-state`), want.card, `${kind} card, switch ${trading}`);
      assert.equal(api.s.asked.filter((a) => a.name === 'switch').length, 1, 'one read of the switch for the whole page, however many places word themselves by it');
      assert.equal(api.s.asked.filter((a) => a.name === 'status').length, 0, 'and the wallet’s key is not asked about before a start');
      assert.deepEqual(errors, []);
      await done();
    }
    // the perpetual's own switch off: the carry card says so, the arbitrage card does not
    const api = exchangeApi({ trading: 'on', futures: 'off' });
    const { page, done } = await app(DESK, 'ko', api);
    await page.locator('.tdock-tabs [role=tab]').filter({ hasText: /^아비트라지/ }).click({ timeout: 60_000 });
    await page.waitForFunction(() => document.querySelector('.sx-card[data-kind="arb2"] > .sx-state')?.getAttribute('data-state') === 'beta', null, { timeout: 30_000 });
    assert.equal(await text(page, '.sx-card[data-kind="carry"] > .sx-state'), '무기한 선물 주문은 이 서버에서 꺼져 있어요');
    await done();
  });

  for (const viewport of [DESK, PHONE]) {
    test(`${viewport.width}: an agent started on the exchange goes through the ordinary hire sheet and is hired with venue 'cex'`, async () => {
      const api = exchangeApi({ wallet: true });
      api.s.mine.maxDayUsd = 40; api.s.mine.maxOrderUsd = 20;
      const { page, errors, done, told, shot } = await app(viewport, 'ko', api);
      await firstRow(page);
      if (viewport.width < 600) await page.locator('.vn-switch').scrollIntoViewIfNeeded();
      await page.locator('.vn-switch button[data-venue="cex"]').click();
      await page.locator('.hz[data-side="cex"] .hz-col[data-horizon="long"] .hz-row[data-agent^="basket-"] .hz-act').click();
      await page.waitForSelector('.modal .cs[data-step="2"] .cs-two[data-wallet="on"]', { timeout: 15_000 });
      assert.equal(await text(page, '.modal .cs-go'), '거래소에서 시작');
      assert.equal(await text(page, '.modal .cs-dex'), '같은 전략을 DEX에서 시작', 'the DEX version stays one press away');
      await shot('agent-step2', page.locator('.modal'));
      await page.locator('.modal .cs-go').click();
      // the ordinary hire sheet, in its exchange mode
      await page.waitForSelector('.modal .hire[data-venue="cex"] #hire-budget', { timeout: 10_000 });
      assert.match(await text(page, '.modal h2'), /BTC 든든 바구니/);
      assert.match(await text(page, '.modal .hire-reads'), /HashKey 거래소에서 거래, 내 거래소 계정으로/);
      assert.doesNotMatch(await text(page, '.modal div.hire'), /금고|HSKSwap/, 'no vault line in it');
      await page.waitForFunction(() => /한도/.test(document.querySelector('.modal .hire-cex')?.textContent ?? ''), null, { timeout: 10_000 });
      const note = await text(page, '.modal .hire-cex');
      assert.match(note, /CEX\s*베타: 실제 거래소에서 돌려 보지 않았어요\. 작은 금액으로 시작하세요\./);
      // Copy sweep (changed on purpose): the limits in one sentence; the over-limit warning says the rest when it applies.
      assert.match(note, /내 거래소 한도: 주문 한 번 \$20, 하루 \$40\./);
      assert.doesNotMatch(note, /예산은 하루 한도 안에서 정해요/);
      // Copy sweep (changed on purpose): one sentence, without "the server" (implementation).
      assert.match(note, /주문마다 묻지 않고 알아서 거래해요\. 앱을 닫아도 돼요\./);
      assert.equal(await page.locator('.modal .hire-modes, .modal .hire-safe').count(), 0, 'no choice of mode and no vault safety settings');
      await page.waitForFunction(() => document.querySelector('#hire-budget')?.value === '40', null, { timeout: 10_000 });
      // over the day's limit: said, and it cannot be hired
      await page.locator('#hire-budget').fill('41');
      assert.match(await text(page, '.modal .hire-cex'), /예산이 거래소 하루 한도\(\$40\)를 넘어요\./);
      assert.equal(await page.locator('.modal .btn-primary.hire').isDisabled(), true);
      await page.locator('#hire-budget').fill('30');
      await page.locator('#hire-budget').blur();
      assert.equal(await page.locator('.modal .btn-primary.hire').isDisabled(), false);
      await shot('hire-sheet', page.locator('.modal'));
      await page.locator('.modal .btn-primary.hire').click();
      await page.locator('.modal').waitFor({ state: 'detached', timeout: 10_000 });
      const hired = await hiredOf(page);
      assert.equal(hired.length, 1);
      assert.deepEqual([hired[0].venue, hired[0].mode, hired[0].budgetUsd, hired[0].source.rule, hired[0].asset], ['cex', 'auto', 30, 'basket', 'BTC']);
      await page.waitForFunction(() => true);
      for (let i = 0; i < 50 && !told.length; i++) await page.waitForTimeout(100);
      assert.deepEqual([told.length, told[0].agent.venue, told[0].agent.mode, told[0].agent.id], [1, 'cex', 'auto', hired[0].id], 'the server was given the same agent, as an exchange agent');
      assert.equal(api.s.asked.filter((a) => a.method === 'POST' && ['order', 'arb', 'carry/open', 'carry/close', 'propose'].includes(a.name)).length, 0, 'hiring sends no order');
      // under the chart, My agents opens on it, and its status line says it is on the exchange
      await page.locator('.tdock .md-row .md-meta .st-pill').first().waitFor({ timeout: 15_000 });
      assert.match(await text(page, '.tdock .md-row .md-meta .st-pill'), /^CEX · /);
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('where this server runs no agents on their own, the sheet says so and hires nothing', async () => {
    const api = exchangeApi({ wallet: true });
    const { page, errors, done, shot } = await app(DESK, 'ko', api, { runner: { runner: { on: false, why: 'demo' }, now: Date.now() } });
    await firstRow(page);
    await page.locator('.vn-switch button[data-venue="cex"]').click();
    await page.locator('.hz[data-side="cex"] .hz-col[data-horizon="long"] .hz-act').first().click();
    await page.locator('.modal .cs-go').click({ timeout: 15_000 });
    await page.waitForSelector('.modal .hire[data-venue="cex"] .hire-cex p.warn', { timeout: 10_000 });
    assert.match(await text(page, '.modal .hire-cex'), /이 서버는 지금 자동 에이전트를 돌리지 않아요\. 거래소 에이전트는 여기서 시작되지 않아요\./);
    assert.equal(await page.locator('.modal .btn-primary.hire').isDisabled(), true);
    await shot('hire-sheet-no-runner', page.locator('.modal'));
    await page.locator('.modal .btn-text').click();
    assert.deepEqual(await hiredOf(page), []);
    assert.deepEqual(errors, []);
    await done();
  });

  const at = Date.now() - 3_600_000;
  const hire = (id, rule, over = {}) => ({ id, createdAt: at, source: { type: 'market', agentId: `${rule}-BTCUSDT-PERPETUAL`, kind: 'position', rule, base: 'BTC' }, asset: 'BTC', perBuyUsd: 10, budgetUsd: 50, mode: 'auto', paused: false, fired: [], fills: [], log: [{ at, k: 'hired', to: { perBuyUsd: 10, budgetUsd: 50 } }], ...over });
  const VAULT = { configured: true, signedIn: true, owner: ME, vault: '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', usdtBalance: '29', walletUsdt: '0', holdings: [], stopLossBps: 1500, maxTradeUsdt: '50', maxDailyUsdt: '100', remainingTodayUsdt: '100', maxSlippageBps: 150, version: 3 };

  for (const viewport of [DESK, PHONE]) {
    test(`${viewport.width}: an exchange agent is tagged CEX, its budget is not asked of the vault, and the runner says why it rests`, async () => {
      const api = exchangeApi({ wallet: false });
      // one vault agent ($50 left against $29 in the vault) and one exchange agent ($100, which the vault does not have to hold)
      const HIRED = [hire('h-dex', 'dualMom'), hire('h-cex', 'basket', { venue: 'cex', budgetUsd: 100 })];
      const runner = RUNNER([{ id: 'h-dex', paused: false, check: null }, { id: 'h-cex', paused: false, check: { at: Date.now() - 60_000, k: 'paused', why: 'cex', cex: 'walletOff' } }]);
      const { page, errors, done, shot } = await app(viewport, 'ko', api, { vault: VAULT, hired: HIRED, runner });
      await page.locator('.tdock .md-row').first().waitFor({ timeout: 60_000 });
      // the vault is $21 short for the vault agent alone: 50 − 29, not 150 − 29
      const warn = await text(page, '.md-warn');
      assert.match(warn, /\$21/); assert.doesNotMatch(warn, /\$121/);
      assert.match(await text(page, '.md-row[data-hired="h-cex"] .md-meta .st-pill'), /^CEX · /, 'under the chart the status line says it is on the exchange');
      assert.doesNotMatch(await text(page, '.md-row[data-hired="h-dex"] .md-meta .st-pill'), /CEX/);
      await page.locator('.tdock').scrollIntoViewIfNeeded();
      await shot('list-dock', page.locator('.tdock'));
      // My agents: the tag beside the name, and the runner's line in words
      await page.locator('.nav-item:visible, .tab:visible').filter({ hasText: '내 에이전트' }).first().click();
      await page.locator('.slot.mine').first().waitFor({ timeout: 15_000 });
      assert.deepEqual(await page.locator('.slot.mine').evaluateAll((xs) => xs.map((x) => x.querySelector('.slot-name .cex-tag')?.textContent ?? null)), [null, 'CEX']);
      // (The bar on top no longer lists each agent: it is one summary line, MyAgentsBar.tsx; the tag is checked on the page above.)
      await page.locator('.rnr-agents li').nth(1).waitFor({ timeout: 15_000 });
      const lines = await page.locator('.rnr-agents li').allInnerTexts();
      assert.match(lines[1], /CEX/);
      assert.match(lines[1], /쉬는 중 · 이 지갑의 거래소 거래가 꺼져 있어요/);
      assert.doesNotMatch(lines[1], /내가 멈춰 뒀어요/, 'not the bare "paused by you"');
      assert.ok(await noOverflow(page));
      await settled(page);
      await shot('list-mine', page);
      assert.deepEqual(errors, []);
      await done();
    });
  }
});
