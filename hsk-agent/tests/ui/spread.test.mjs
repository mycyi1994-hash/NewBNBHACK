// The Arbitrage tab under the chart: three strategy cards (the spread hunter from the vault, both venues at once,
// funding carry) in Korean and English at 1440 and 390 (round 10: on a narrow tab, 1210 and 390, each card is a compact
// row that opens to its details, and the hunter shows when it opens in place of a button that cannot be pressed), the amount picker's arithmetic against the app's own
// spread engine, the vault's per-trade limit capping the amounts, the hunter's hire path with the explicit tick, and
// the funding card against a stubbed funding answer (earning, paying, not read, no perpetual).
// The gap record and the funding numbers are stubbed; the pool is read from the real chain, and the exchange price is
// pinned 2% above it so the cheaper side is known.
// The file is named after src/spread.ts, and so runs last: placed first, its minute pushed the scroll test in
// motion.test.mjs onto the server's five-minute agent scoring, where that test's 1.5-second hold is too short.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { BASE, close, noOverflow, open } from './helpers.mjs';

after(close);

const ROOT = new URL('../..', import.meta.url).pathname;
const H = 3_600_000, H8 = 8 * H;
const WORDS = {
  en: {
    tab: 'Arbitrage', names: ['Buy low, sell back', 'Both sides at once', 'Collect funding'], vault: 'Works from your vault', cex: 'Needs the exchange',
    off: 'Moa does not send exchange orders yet', start: 'Preview', hire: 'Give it to the hunter', noBuys: /It has not bought yet\. It buys when a chance comes\./,
    earn: '$1,000 earns about $0.30 a day', pay: '$1,000 would pay about $0.60 a day', range: 'Average of 100 settlements, Oct 27 – Nov 29',
    leftOut: /Not counted: exchange fees, the pool’s gap when buying, margin and liquidation risk on the short\./, records: /\d+ of \d+ records were cheaper than usual by more than the vault’s round trip/,
    be: /^About [\d,]+ days of funding to pay back \$[\d.]+: buying and selling back on HSKSwap$|^The pool’s depth was not read/, never: 'Funding is below zero now: waiting never pays back the costs.',
  },
  ko: {
    tab: '아비트라지', names: ['싸게 사서 되팔기', '양쪽에서 동시에', '펀비 받기'], vault: '금고로 가능', cex: '거래소 필요',
    off: '거래소 주문은 아직 보내지 않아요', start: '미리보기', hire: '헌터에게 맡기기', noBuys: /아직 산 적이 없어요\. 기회가 오면 사요\./,
    earn: '$1,000이면 하루 약 $0.30', pay: '$1,000이면 하루 약 $0.60를 내요', range: '10월 27일~11월 29일 정산 100번 평균',
    leftOut: /빠진 것: 거래소 수수료, 살 때 풀 가격 차이, 선물 증거금과 청산 위험\./, records: /기록 \d+번 중 \d+번은 평소보다 금고 왕복 비용 이상 쌌어요/,
    be: /^본전까지 약 [\d,]+일 · HSKSwap에서 사고 되파는 비용 \$[\d.]+$|^풀 깊이를 읽지 못해/, never: '지금은 펀딩이 0보다 낮아요. 기다려도 비용을 되찾지 못해요.',
  },
};

/** 5-minute gap records ending now, against an exchange at 100. `pool(h)` is the pool price at hour h. */
function record(hours, pool) {
  const t0 = Date.now() - hours * H;
  return Array.from({ length: hours * 12 + 1 }, (_, k) => ({ t: t0 + (k / 12) * H, pool: pool(k / 12), hk: 100, buy: 0.001, sell: 0.001 }));
}
/** A day and more of records with a discount too small to act on: the hunter is hireable and has never bought. */
const QUIET = () => record(30, () => 99.7);
/** Two 2% discounts that the pool closed: the first is the proof, the second was bought and sold. */
const BOUGHT = () => record(36, (h) => ((h >= 10 && h < 11) || (h >= 20 && h < 21) ? 98 : 100));
/** Two hours of records: still collecting. */
const SHORT = () => record(2, () => 100);

const T0 = Date.UTC(2026, 9, 27, 8);
const settlements = (symbol, rate) => Array.from({ length: 100 }, (_, i) => ({ id: String(i), symbol, settleTime: String(T0 + (99 - i) * H8), settleRate: String(rate) }));
/** HashKey Global's funding answers: +0.01% every 8 hours on BTC for 100 settlements, −0.02% on ETH. */
const FUNDING = { BTC: 0.0001, ETH: -0.0002 };

/**
 * The pool as the app's own engine reads it right now, with the numbers for an exchange price 2% above it. Round 10:
 * the vault's numbers are measured from the pool's usual gap, which in the QUIET record is the pool 0.3% under the
 * exchange (99.7 against 100).
 */
const QUIET_USUAL = 99.7 / 100 - 1;
function poolNow() {
  const code = `import { readNow, spreadOf, usualTrip } from './src/spread.ts';
    const r = await readNow('BTC');
    if (!r) { console.log('null'); process.exit(0); }
    const s = spreadOf({ asset: 'BTC', pool: r.point.pool, exchange: r.point.pool * 1.02, venue: 'HashKey Global', state: r.state, base: ${QUIET_USUAL} });
    const trips = Object.fromEntries([5, 10, 50, 100].map((u) => [u, usualTrip(s.gap, ${QUIET_USUAL}, r.state, u)]));
    console.log(JSON.stringify({ pool: r.point.pool, gross: s.gross, usualGross: trips[100]?.gross, roundTrip: s.roundTrip, vaultNet: s.vaultNet, net100: s.sizes.find((z) => z.usd === 100).net, trips }));`;
  const out = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
  try { return JSON.parse(out.stdout.trim().split('\n').pop()); } catch { return null; }
}
let POOL = null;
before(() => { POOL = poolNow(); });

/**
 * The trade screen on `market` with the Arbitrage tab open. The gap record, the funding answers and (when the pool
 * was read) the exchange price are stand-ins; `funding: 'down'` makes the exchange refuse the funding reads.
 */
async function arb(size, lang, { market = 'BTCUSDT-PERPETUAL', points = QUIET(), funding = FUNDING, storage = {}, vault, viewport } = {}) {
  const o = await open(size, '', { 'moa.lang': lang, 'moa.market': market, ...storage }, { timezoneId: 'UTC', ...(viewport ? { viewport } : {}) });
  const { page } = o;
  await page.route('**/api/spread**', (r) => r.fulfill({ json: { points } }));
  await page.route('**/api/v1/futures/historyFundingRate**', (r) => {
    const symbol = new URL(r.request().url()).searchParams.get('symbol'), coin = symbol.slice(0, 3);
    return funding === 'down' ? r.fulfill({ status: 500, json: { code: '0001', msg: 'down' } }) : r.fulfill({ json: settlements(symbol, funding[coin]) });
  });
  await page.route('**/api/v1/futures/fundingRate**', (r) => {
    const symbol = new URL(r.request().url()).searchParams.get('symbol');
    return funding === 'down' ? r.fulfill({ status: 500, json: { code: '0001', msg: 'down' } }) : r.fulfill({ json: [{ symbol, rate: '0.0001', nextSettleTime: String(T0 + 100 * H8) }] });
  });
  if (POOL) {
    // the exchange 2% above the pool, on HashKey Global and on Gate: the pool is the cheaper side, by a known amount
    const price = String(POOL.pool * 1.02);
    await page.route((u) => u.pathname.endsWith('/quote/v1/ticker/24hr') && u.searchParams.get('symbol') === 'BTCUSDT', (r) => r.fulfill({ json: [{ t: Date.now(), s: 'BTCUSDT', c: price, o: price, h: price, l: price, v: '1', qv: '1', b: price, a: price }] }));
    await page.route((u) => u.hostname === 'api.gateio.ws' && u.searchParams.get('currency_pair') === 'BTC_USDT', (r) => r.fulfill({ json: [{ last: price }] }));
  }
  if (vault) {
    await page.route('**/api/vault', (r) => r.fulfill({ json: vault }));
    await page.route('**/api/auto/status**', (r) => r.fulfill({ json: { alive: true, agents: [] } }));
    await page.route('**/api/auto', (r) => r.fulfill({ json: { agents: [] } }));
  }
  // The first load (before the stand-ins above) asked the real server about the session, and its answer logs a test
  // session out whenever it lands. Leave that page first, then give the session back under the stand-ins.
  if (Object.keys(storage).length) {
    await page.goto('about:blank');
    await page.goto(BASE + '/');
    await page.evaluate((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  }
  await page.reload();
  await page.locator('.tdock-tabs [role=tab]', { hasText: WORDS[lang].tab }).click({ timeout: 60_000 });
  await page.waitForSelector('.sx .sx-card', { timeout: 30_000 });
  // every card has what it reads: the hunter's line, the live gap (or that it was not read), the funding (or its absence)
  await page.locator('.sx-card[data-kind="hunt"] .sx-state .skel').waitFor({ state: 'detached', timeout: 30_000 });
  await page.waitForSelector('.sx-now > b, .sx-now .sx-none', { timeout: 60_000 });
  await page.locator('.sx-card[data-kind="carry"] .sx-num .skel').waitFor({ state: 'detached', timeout: 30_000 });
  return o;
}
const card = (page, kind) => page.locator(`.sx-card[data-kind="${kind}"]`);
/** On a narrow tab a card is a compact row: open it to its details (a wide tab shows every card whole, with no toggle). */
async function openCard(page, kind) {
  const tog = card(page, kind).locator('.sx-tog');
  if (await tog.isVisible() && await tog.getAttribute('aria-expanded') !== 'true') await tog.click();
}
/** Money as the card writes it. */
const money = (v) => { const a = Math.abs(v); return `${v > 0 ? '+' : v < 0 ? '−' : ''}$${a > 0 && a < 0.095 ? a.toFixed(3) : a.toFixed(2)}`; };
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} against ${b}`);

describe('the Arbitrage tab: three strategies, one card each', () => {
  for (const size of ['desktop', 'phone']) {
    for (const lang of ['ko', 'en']) {
      test(`${size}, ${lang}: the three cards in the same shape, the honest state of each, the records under them, no sideways scroll`, async () => {
        const w = WORDS[lang];
        const { page, errors, done } = await arb(size, lang);
        assert.deepEqual(await page.locator('.sx-card').evaluateAll((xs) => xs.map((x) => x.dataset.kind)), ['hunt', 'arb2', 'carry']);
        assert.deepEqual(await page.locator('.sx-card h3').allInnerTexts(), w.names);
        // each card: a tag, a name, one plain line, a number block, one action, a state line
        for (const kind of ['hunt', 'arb2', 'carry']) {
          const c = card(page, kind);
          assert.equal(await c.locator('header .sx-tag').count(), 1, `${kind}: a tag`);
          assert.ok((await c.locator('header p').innerText()).length > 10, `${kind}: one plain line`);
          assert.equal(await c.locator('.sx-num').count(), 1, `${kind}: the number`);
          assert.equal(await c.locator('button.sx-go').count(), 1, `${kind}: one action`);
          assert.equal(await c.locator('.sx-state').count(), 1, `${kind}: its state`);
        }
        // 1: from the vault, hireable now although it has never bought, and it says so
        const hunt = card(page, 'hunt');
        assert.equal((await hunt.locator('.sx-tag').innerText()).trim(), w.vault);
        assert.equal((await hunt.locator('button.sx-go').innerText()).trim(), w.hire);
        assert.equal(await hunt.locator('button.sx-go').isEnabled(), true);
        await openCard(page, 'hunt');
        assert.match(await hunt.locator('.sx-rec').innerText(), w.noBuys);
        assert.ok((await hunt.locator('.sx-state').innerText()).trim().length > 5, 'why it waits');
        // 2 and 3: need the exchange, and do not look as if Moa trades there (round 9: with exchange orders off on this
        // server their action is a grey "Preview", not a start)
        for (const kind of ['arb2', 'carry']) {
          const c = card(page, kind);
          assert.equal((await c.locator('.sx-tag').innerText()).trim(), w.cex);
          assert.equal((await c.locator('.sx-state').innerText()).trim(), w.off);
          assert.equal((await c.locator('button.sx-go').innerText()).trim(), w.start);
          assert.equal(await c.locator('button.sx-go').getAttribute('data-cex'), kind);
          assert.equal(await c.locator('button.sx-go.b-secondary[data-preview]').count(), 1, `${kind}: a secondary preview, not a primary start`);
        }
        // 3: the stubbed funding, +0.01% every 8 hours for 100 settlements
        const carry = card(page, 'carry');
        await openCard(page, 'carry');
        assert.equal((await carry.locator('.sx-big').innerText()).trim(), w.earn);
        assert.equal(await carry.locator('.sx-big').getAttribute('data-side'), 'earn');
        assert.equal(await carry.locator('.sx-big').evaluate((el) => el.classList.contains('pos')), false, 'funding to be earned is not money above the stake: neutral ink');
        await carry.locator('.sx-be').filter({ hasText: /\S/ }).waitFor({ timeout: 30_000 });
        assert.match((await carry.locator('.sx-be').innerText()).trim(), w.be, 'how many days of funding pay back the pool round trip');
        assert.equal((await carry.locator('.sx-rates [data-k="now"] dd').innerText()).trim(), '+0.010%');
        assert.equal((await carry.locator('.sx-rates [data-k="day"] dd').innerText()).trim(), '+0.030%');
        assert.equal((await carry.locator('.sx-rates [data-k="year"] dd').innerText()).trim(), '+10.9%');
        assert.equal((await carry.locator('.sx-range').innerText()).trim(), w.range);
        assert.match(await carry.locator('.sx-left-out').innerText(), w.leftOut);
        // under the cards: the gap history with its count, and one funding strip per perpetual
        await page.locator('.sx-hist .sx-chart svg').waitFor({ timeout: 10_000 });
        assert.match(await page.locator('.sx-hist-foot').innerText(), w.records);
        assert.deepEqual(await page.locator('.sx-fund').evaluateAll((xs) => xs.map((x) => x.dataset.coin)), ['BTC', 'ETH']);
        assert.equal(await page.locator('.sx-fund svg').count(), 2);
        // the layout: one row of three on a desktop, one column on a phone, nothing wider than the window
        const boxes = await page.locator('.sx-card').evaluateAll((xs) => xs.map((x) => { const b = x.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), right: b.right }; }));
        if (size === 'desktop') {
          assert.ok(boxes[0].y === boxes[1].y && boxes[1].y === boxes[2].y && boxes[0].x < boxes[1].x && boxes[1].x < boxes[2].x, 'one row');
          const tops = await page.locator('.sx-card button.sx-go').evaluateAll((xs) => xs.map((x) => Math.round(x.getBoundingClientRect().y)));
          assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `the three actions sit on one line (${tops.join(', ')})`);
        } else {
          assert.ok(boxes[0].x === boxes[1].x && boxes[1].x === boxes[2].x && boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y, 'one column');
        }
        assert.ok(boxes.every((b) => b.right <= SIZE[size] + 1), 'no card is wider than the window');
        assert.ok(await noOverflow(page), 'no sideways scroll');
        assert.deepEqual(errors, []);
        await done();
      });
    }
  }
});
const SIZE = { desktop: 1440, phone: 390 };

describe('a narrow tab (the owner’s 1210 window, a phone): three compact rows that open', () => {
  for (const [name, viewport] of [['1210', { width: 1210, height: 935 }], ['390', { width: 390, height: 844 }]]) {
    test(`${name}, ko: each card is its name, one line, the number now, its state and its action; 더 보기 opens one at a time`, async () => {
      const { page, errors, done } = await arb('desktop', 'ko', { viewport, points: SHORT() });
      const kinds = ['hunt', 'arb2', 'carry'];
      const heights = async () => page.locator('.sx-card').evaluateAll((xs) => xs.map((x) => Math.round(x.getBoundingClientRect().height)));
      const closed = await heights();
      const cap = name === '1210' ? 170 : 240;
      assert.ok(closed.every((h) => h <= cap), `three compact rows (${closed.join(', ')}px; each was 300–450px)`);
      for (const kind of kinds) {
        const c = card(page, kind);
        assert.ok(await c.locator('h3').isVisible() && await c.locator('header p').isVisible(), `${kind}: its name and line`);
        assert.ok(await c.locator('.sx-state').isVisible(), `${kind}: its state`);
        assert.equal(await c.locator('.sx-tog').getAttribute('aria-expanded'), 'false');
        assert.equal(await c.locator('.sx-more, .sx-rates, .sx-trip, .sx-pick').evaluateAll((xs) => xs.filter((x) => x.getClientRects().length).length), 0, `${kind}: its details wait behind 더 보기`);
      }
      assert.ok(await card(page, 'carry').locator('.sx-big').isVisible(), 'the funding card still shows its number closed');
      // the hunter with less than a day of records: no grey button, it says when it opens
      const hunt = card(page, 'hunt');
      assert.equal(await page.locator('.sx-card button:disabled').count(), 0, 'no button that cannot be pressed');
      assert.equal((await hunt.locator('.sx-opens').innerText()).trim(), '하루치 기록이 쌓이면 열려요');
      assert.equal((await hunt.locator('.sx-state').innerText()).trim(), '기록을 모으는 중 · 지금까지 2시간');
      // 더 보기 opens a card to its details; opening another closes the first; 접기 closes it
      await hunt.locator('.sx-tog').click();
      assert.equal(await hunt.locator('.sx-tog').getAttribute('aria-expanded'), 'true');
      assert.equal((await hunt.locator('.sx-tog').innerText()).trim(), '접기');
      assert.ok(await hunt.locator('.sx-more').isVisible(), 'the rules');
      await card(page, 'carry').locator('.sx-tog').click();
      assert.equal(await hunt.locator('.sx-tog').getAttribute('aria-expanded'), 'false');
      assert.ok(await card(page, 'carry').locator('.sx-rates').isVisible(), 'the funding rates');
      await card(page, 'carry').locator('.sx-tog').click();
      assert.deepEqual(await heights(), closed, 'closed again, the same rows');
      // the three cards stay in one column inside the window
      const boxes = await page.locator('.sx-card').evaluateAll((xs) => xs.map((x) => { const b = x.getBoundingClientRect(); return { x: Math.round(b.x), y: b.y, right: b.right }; }));
      assert.ok(boxes[0].x === boxes[2].x && boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y, 'one column');
      assert.ok(boxes.every((b) => b.right <= viewport.width + 1));
      assert.ok(await noOverflow(page), 'no sideways scroll');
      assert.deepEqual(errors, []);
      await done();
    });
  }
});

describe('the first card: a round trip from the vault, in money', () => {
  test('the amounts and what each leaves are the spread engine’s own numbers; green only above zero', async (t) => {
    if (!POOL) return t.skip('the pool could not be read from HSK Chain');
    const { page, errors, done } = await arb('desktop', 'en');
    const hunt = card(page, 'hunt');
    await hunt.locator('.sx-trip').waitFor({ timeout: 30_000 });
    assert.match(await hunt.locator('.sx-now > b').innerText(), /^−1\.9\d%$/, 'the pool 2% under the exchange is a gap of −1.96%');
    assert.match(await hunt.locator('.sx-side').innerText(), /HSKSwap is cheaper/);
    assert.deepEqual(await hunt.locator('.sx-pick button').allInnerTexts(), ['$10', '$50', '$100']);
    assert.equal(await hunt.locator('.sx-pick button[aria-pressed=true]').innerText(), '$100');
    // the card carries the spread it was drawn from (what spreadRead returns): at $100 the picker repeats it exactly
    const rt = Number(await hunt.getAttribute('data-rt')), net = Number(await hunt.getAttribute('data-net')), gross = Number(await hunt.getAttribute('data-gross'));
    const costs = [];
    for (const usd of [100, 50, 10]) {
      await hunt.locator(`.sx-pick button[data-amount="${usd}"]`).click();
      assert.equal(await hunt.locator('.sx-trip').getAttribute('data-amount'), String(usd));
      const left = Number(await hunt.locator('.sx-left').getAttribute('data-v')), cost = Number(await hunt.locator('.sx-cost').getAttribute('data-v'));
      near(left, gross - cost, 1e-12, `$${usd}: what is left is how much cheaper than usual, less the round trip`);
      assert.equal((await hunt.locator('.sx-left').innerText()).trim(), money(left * usd), `$${usd}: the money shown is the share times the amount`);
      // round 10 (changed on purpose): measured from the pool's usual gap, not from zero
      assert.match(await hunt.locator('.sx-cost').innerText(), new RegExp(`cheaper than usual by \\${money(gross * usd).slice(1)} − round trip costs \\${money(cost * usd).slice(1)}$`));
      assert.equal(await hunt.locator('.sx-left').evaluate((el) => el.classList.contains('pos')), false, 'a figure that needs the gap to close is never green');
      // the same engine, run outside the browser on the pool as it is now (a swap in between may move it a hair)
      near(cost, POOL.trips[usd].cost, 2e-4, `$${usd}: the round trip cost`);
      near(left, POOL.trips[usd].left, 2e-4, `$${usd}: what is left`);
      if (usd === 100) { assert.equal(cost, rt, 'at $100 the cost is the spread’s roundTrip'); assert.equal(left, net, 'and what is left is its vaultNet'); }
      costs.push(cost);
    }
    assert.ok(costs[0] > costs[1] && costs[1] > costs[2] && costs[2] > 0.006, 'a smaller amount moves the pool less, and never costs under the two fees');
    near(rt, POOL.roundTrip, 2e-4, 'roundTrip, as spreadRead gives it');
    near(net, POOL.vaultNet, 2e-4, 'vaultNet, as spreadRead gives it');
    near(gross, POOL.usualGross, 2e-4, 'how much cheaper than its usual gap the pool is');
    assert.ok(gross < POOL.gross, 'less than the whole gap to the exchange: the pool usually sits 0.3% under it');
    assert.match(await hunt.locator('.sx-usual').innerText(), /^Usual gap −0\.30% · The pool moved 0 times in 24 h$/);
    // the second card: per $100 if the other side were sold on the exchange now, from the same spread
    const big = card(page, 'arb2').locator('.sx-big');
    const n100 = Number(await big.getAttribute('data-v'));
    near(n100, POOL.net100, 2e-4, 'the cross-venue net at $100');
    assert.equal((await big.innerText()).trim(), money(n100 * 100));
    assert.equal(await big.evaluate((el) => el.classList.contains('pos')), false, 'needs an exchange sale the vault cannot make: never green');
    // the block and the age of the pool read stay on the card
    assert.match(await hunt.locator('.sx-now .rs').innerText(), /^Block \d{2},\d{3},\d{3}\s*·\s*read /);
    assert.deepEqual(errors, []);
    await done();
  });

  test('a vault that allows $5 a trade is offered $5, with the limit named', async (t) => {
    if (!POOL) return t.skip('the pool could not be read from HSK Chain');
    const OWNER = '0x9e5fe1a82c358e0bcc71bcbec86084616891214c';
    const vault = { configured: true, signedIn: true, service: true, owner: OWNER, vault: '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', usdtBalance: '29', walletUsdt: '0', holdings: [], stopLossBps: 1000, maxTradeUsdt: '5', maxDailyUsdt: '5', remainingTodayUsdt: '5', maxSlippageBps: 150, version: 3 };
    const session = { 'moa.session.v1': JSON.stringify({ address: OWNER, token: 'ui-test', expiresAt: Date.now() + 3_600_000 }) };
    const { page, errors, done } = await arb('phone', 'ko', { storage: session, vault });
    const hunt = card(page, 'hunt');
    await openCard(page, 'hunt');
    await hunt.locator('.sx-cap').waitFor({ timeout: 30_000 });
    assert.equal((await hunt.locator('.sx-cap').innerText()).trim(), '금고 한 번 한도 $5');
    assert.deepEqual(await hunt.locator('.sx-pick button').allInnerTexts(), ['$5']);
    const left = Number(await hunt.locator('.sx-left').getAttribute('data-v'));
    near(left, POOL.trips[5].left, 2e-4, 'what $5 leaves');
    assert.equal((await hunt.locator('.sx-left').innerText()).trim(), money(left * 5));
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('hiring the hunter from its card', () => {
  test('no buy in its record yet: the hire sheet asks for the explicit tick, and the card then says it is hired', async () => {
    const { page, errors, done } = await arb('desktop', 'ko');
    const hunt = card(page, 'hunt');
    await hunt.locator('button.sx-go').click();
    const lab = page.locator('.modal .hire-lab');
    await lab.waitFor({ timeout: 10_000 });
    assert.match(await page.locator('.modal').innerText(), /BTC 스프레드 헌터/);
    assert.match(await lab.locator('.hire-lab-warn').innerText(), /아직 한 번도 산 적이 없어서, 지난 결과가 없어요/);
    assert.match(await lab.locator('.hire-lab-ok').innerText(), /실험용이에요, 그래도 맡길게요/);
    const tick = lab.locator('input[type=checkbox]'), ok = page.locator('.modal .modal-actions .btn-primary');
    assert.equal(await tick.isChecked(), false, 'the confirmation is not given for you');
    assert.equal(await ok.isDisabled(), true, 'no hire without the tick');
    await tick.check();
    assert.equal(await ok.isEnabled(), true);
    await ok.click();
    await page.locator('.modal').waitFor({ state: 'detached', timeout: 10_000 });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('moa.hired.v1') ?? '[]'));
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0].source, { type: 'market', agentId: 'spread-BTC', kind: 'position', rule: 'spread', base: 'BTC' });
    assert.equal(saved[0].fills.length, 0, 'hiring buys nothing by itself');
    // back on the tab, the card names the hire (it reads what the app saved) and it has asked for no order
    await page.locator('.tdock-tabs [role=tab]', { hasText: '아비트라지' }).click();
    await page.waitForFunction(() => document.querySelector('.sx-card[data-kind="hunt"] .sx-state')?.getAttribute('data-state') === 'hired', null, { timeout: 15_000 });
    assert.match(await card(page, 'hunt').locator('.sx-state').innerText(), /^맡겼어요 · 기다리는 중/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('a record with a buy shows that result and asks for no tick; a short record cannot be hired yet', async () => {
    const a = await arb('desktop', 'en', { points: BOUGHT() });
    const hunt = card(a.page, 'hunt');
    assert.match(await hunt.locator('.sx-rec').innerText(), /^1 buy in 2 d of records · [+−][\d.]+% vs holding$/);
    await hunt.locator('button.sx-go').click();
    await a.page.locator('.modal div.hire').waitFor({ timeout: 10_000 });
    assert.equal(await a.page.locator('.modal .hire-lab').count(), 0, 'a past result to judge it by: no tick');
    assert.equal(await a.page.locator('.modal .modal-actions .btn-primary').isEnabled(), true);
    assert.deepEqual(a.errors, []);
    await a.done();

    const b = await arb('desktop', 'en', { points: SHORT() });
    const young = card(b.page, 'hunt');
    // round 10: no button that cannot be pressed; in its place, when the hunter opens (the state line no longer repeats it)
    assert.equal(await young.locator('button.sx-go').count(), 0, 'no dead button');
    assert.equal((await young.locator('.sx-opens').innerText()).trim(), 'Opens once a day of records is in');
    assert.match(await young.locator('.sx-state').innerText(), /^Collecting records · 2 h so far$/);
    assert.equal(await young.locator('.sx-state').getAttribute('data-state'), 'building');
    assert.equal(await young.locator('.sx-rec').count(), 0, 'no result line before there is a record to speak of');
    assert.deepEqual(b.errors, []);
    await b.done();
  });
});

describe('the funding card', () => {
  test('a rate below zero is a cost: no green, and the words say pay', async () => {
    const { page, errors, done } = await arb('desktop', 'en', { market: 'ETHUSDT-PERPETUAL' });
    const big = card(page, 'carry').locator('.sx-big');
    assert.equal((await big.innerText()).trim(), WORDS.en.pay);
    assert.equal(await big.getAttribute('data-side'), 'pay');
    assert.equal(await big.evaluate((el) => el.classList.contains('pos')), false, 'a cost is never green');
    assert.equal((await card(page, 'carry').locator('.sx-be').innerText()).trim(), WORDS.en.never, 'a negative average never pays back the round trip');
    assert.equal((await card(page, 'carry').locator('.sx-rates [data-k="day"] dd').innerText()).trim(), '−0.060%');
    assert.equal((await card(page, 'carry').locator('.sx-rates [data-k="year"] dd').innerText()).trim(), '−21.9%');
    assert.deepEqual(await page.locator('.sx-fund-head span').allInnerTexts(), ['avg +0.010%', 'avg −0.020%']);
    assert.deepEqual(errors, []);
    await done();
  });

  test('funding that was not read says so, with no number in its place', async () => {
    const { page, errors, done } = await arb('phone', 'ko', { funding: 'down' });
    const carry = card(page, 'carry');
    await openCard(page, 'carry');
    assert.equal((await carry.locator('.sx-big').innerText()).trim(), '펀딩비를 읽지 못했어요.');
    assert.deepEqual((await carry.locator('.sx-rates dd').allInnerTexts()).map((x) => x.trim()), ['읽지 못했어요', '읽지 못했어요', '읽지 못했어요']);
    assert.equal(await carry.locator('.sx-range').count(), 0);
    assert.doesNotMatch(await carry.innerText(), /\$\d|\d%/, 'not one figure on the card');
    assert.deepEqual((await page.locator('.sx-fund .sx-none').allInnerTexts()).map((x) => x.trim()), ['펀딩비를 읽지 못했어요.', '펀딩비를 읽지 못했어요.']);
    assert.equal((await carry.locator('.sx-state').innerText()).trim(), WORDS.ko.off);
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });

  test('HSK has no perpetual: the card says so and offers nothing to start', async () => {
    const { page, errors, done } = await arb('desktop', 'en', { market: 'HSKUSDT' });
    const carry = card(page, 'carry');
    assert.match(await carry.locator('.sx-num').innerText(), /HSK has no perpetual on HashKey Global/);
    assert.equal(await carry.locator('button.sx-go').count(), 0);
    assert.equal(await carry.locator('.sx-big').count(), 0);
    assert.equal(await card(page, 'arb2').locator('button.sx-go').count(), 1, 'the two-sided card still leads to the exchange flow');
    assert.deepEqual(errors, []);
    await done();
  });

  // This checks only that the two cards hand over to the exchange flow (src/cexStart.tsx), with what was asked for.
  // With exchange orders off on this server (round 9) it opens straight on its one preview page: no steps.
  test('Preview on the exchange cards opens the exchange preview for that strategy: no steps, orders off said plainly', async () => {
    const { page, errors, done } = await arb('desktop', 'en');
    for (const kind of ['arb2', 'carry']) {
      await card(page, kind).locator('button.sx-go').click();
      const flow = page.locator(`.cs[data-kind="${kind}"]`);
      await flow.waitFor({ timeout: 5_000 });
      assert.equal(await flow.getAttribute('data-step'), 'preview', 'it opens on the preview page');
      assert.equal(await page.locator('.cs-steps, .cs-next').count(), 0);
      assert.match(await page.locator('.cs-truth').innerText(), /Exchange orders are off on this server/);
      await page.locator('.cs-close').click();
      await flow.waitFor({ state: 'detached', timeout: 5_000 });
    }
    assert.deepEqual(errors, []);
    await done();
  });
});
