// "My agents" under the chart as a small portfolio: three zones (the ring and the money, the agents, what
// happened) at 2000 and 1440 and one column at 390 with no sideways scroll; its numbers equal to the My agents
// page's; the feed built from the agents' own records (a real fill with its link, nothing for an agent with no
// event); pause, change and delete from the tab; and each screen for "no agents" in both languages (a vault with
// none, demo, not logged in, loading, the vault not read). Mocked responses here are test data only.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, close, go, launch, noOverflow } from './helpers.mjs';

after(close);

const OWNER = '0x9e5fe1a82c358e0bcc71bcbec86084616891214c';
const NOW = Date.now(), MIN = 60_000, HOUR = 3_600_000;
const TX = `0x${'7c'.repeat(32)}`;
const LINK = `https://hsk.blockscout.com/tx/${TX}`;
const VIEW = { wide: { width: 2000, height: 1100 }, desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const mk = (id, rule, base, o = {}) => ({
  id, createdAt: NOW - (o.age ?? 26) * HOUR, source: { type: 'market', agentId: `${rule}-${base}USDT-PERPETUAL`, kind: 'position', rule, base }, asset: base,
  perBuyUsd: o.per ?? 1, budgetUsd: o.budget ?? 10, mode: o.mode ?? 'auto', paused: !!o.paused, fired: [], fills: o.fills ?? [],
  log: [{ at: NOW - (o.age ?? 26) * HOUR, k: 'hired', to: { perBuyUsd: o.per ?? 1, budgetUsd: o.budget ?? 10 } }, ...(o.log ?? [])],
});
const FILL = { at: NOW - 95 * MIN, side: 'buy', usd: 3.33, qty: 0.00005615, txHash: TX, explorerUrl: LINK };
/** Four agents, oldest first in colour: Moa AI (no trade), the basket (one real buy), an hourly agent (no trade), and one paused that never did anything. */
const FOUR = [
  mk('h-ai', 'aiPilot', 'BTC', { per: 1, budget: 1, age: 30 }),
  mk('h-basket', 'basket', 'BTC', { per: 5, budget: 5, age: 28, fills: [FILL], log: [{ at: FILL.at, k: 'filled', orderId: 'o1', fill: FILL }] }),
  mk('h-bounce', 'rsih', 'ETH', { per: 2, budget: 10, age: 20 }),
  mk('h-dual', 'dualMom', 'BTC', { per: 1, budget: 10, age: 12, mode: 'ask', paused: true }),
];
const EIGHT = [...FOUR, ...['h5', 'h6', 'h7', 'h8'].map((id, i) => mk(id, ['golden', 'trend', 'ema', 'tsmom'][i], i % 2 ? 'ETH' : 'BTC', { budget: 10, age: 10 - i }))];
const VAULT = { configured: true, service: true, signedIn: true, owner: OWNER, vault: '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', usdtBalance: '25.67', walletUsdt: '0', holdings: [], stopLossBps: 1500, maxTradeUsdt: '50', maxDailyUsdt: '100', remainingTodayUsdt: '100', maxSlippageBps: 150, version: 3 };
const AI_REASON = 'Price is under its 50-day average, so it stays out.';
const lookOf = (h) => (h.source.rule === 'aiPilot'
  ? { at: Date.now() - 2 * MIN, k: 'idle', signal: { kind: 'weight', target: 0, band: 0.1, price: 59_000, decision: { agentId: h.source.agentId, rule: 'aiPilot', market: 'BTCUSDT-PERPETUAL', interval: '4h', candle: 0, close: 59_000, values: {}, out: { target: 0, band: 0.1 }, ai: { model: 'test', reason: AI_REASON, reasonKo: '가격이 50일 평균 아래라서 쉬어요.', signals: [], hash: `0x${'0'.repeat(64)}`, at: NOW - 2 * HOUR } } } }
  : { at: Date.now() - 2 * MIN, k: 'idle', signal: { kind: 'position', live: h.fills.length > 0 } });
const status = (hired) => ({ now: Date.now(), runner: { on: true, every: 300_000, startedAt: NOW - 30 * HOUR, passes: 360, lastPassAt: Date.now() - 2 * MIN, lastPassMs: 4000, runningSince: null, nextAt: Date.now() + 3 * MIN + 20_000, error: null }, owner: { lastLookAt: Date.now() - 2 * MIN, error: null },
  agents: hired.filter((h) => h.mode === 'auto').map((h) => ({ id: h.id, paused: h.paused, check: lookOf(h) })) });

/**
 * The trade screen with the My agents tab open. `vault`: 'in' (logged in, a vault with 25.67 USDT), 'demo' (this test
 * server: no vault service), 'login' (a server that can trade, nobody logged in), 'loading' (the read never answers),
 * 'failed' (the read fails). Returns what the server was told, and a switch that lets a failed read succeed.
 */
async function openTab({ view = 'desktop', lang = 'en', hired = [], vault = 'in' } = {}) {
  const ctx = await (await launch()).newContext({ viewport: VIEW[view] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const told = [];
  const state = { vault };
  const signedIn = vault === 'in' || vault === 'loading' || vault === 'failed';
  let server = hired.filter((h) => h.mode === 'auto');
  if (vault !== 'demo') await page.route('**/api/vault', (route) => {
    if (state.vault === 'loading') return undefined;   // never answered
    if (state.vault === 'failed') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Server error.' }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(state.vault === 'login' ? { configured: false, service: true, signedIn: false } : VAULT) });
  });
  if (signedIn) {
    await page.route('**/api/auto/status*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(status(server)) }));
    await page.route('**/api/auto', (route) => {
      const req = route.request();
      if (req.method() === 'GET') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: server }) });
      const body = JSON.parse(req.postData() ?? '{}');
      told.push(body);
      if (body.op === 'remove') { const gone = server.find((h) => h.id === body.id) ?? null; server = server.filter((h) => h.id !== body.id); return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, agent: gone }) }); }
      server = server.map((h) => (h.id === body.agent?.id ? { ...h, ...body.agent, fills: h.fills, log: h.log } : h));
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, agent: body.agent }) });
    });
  }
  await page.goto(BASE + '/');
  await page.evaluate(({ OWNER, hired, lang, signedIn }) => {
    localStorage.clear(); localStorage.setItem('moa.lang', lang); localStorage.setItem('moa.level', 'some');
    if (signedIn) { localStorage.setItem('moa.session.v1', JSON.stringify({ address: OWNER, token: 'test', expiresAt: Date.now() + 86_400_000 })); localStorage.setItem(`moa.hired.v1.${OWNER}`, JSON.stringify(hired)); }
    else localStorage.setItem('moa.hired.v1', JSON.stringify(hired));
  }, { OWNER, hired, lang, signedIn });
  await page.goto(BASE + '/');
  await page.locator('.tdock-tabs [role=tab]').first().waitFor({ timeout: 60_000 });
  // With agents the tab is the one that opens; with none it is one press away.
  if (!hired.length) await page.locator('.tdock-tabs [role=tab]').first().click();
  await page.locator(hired.length ? '.tdock .md-row' : '.tdock .md-empty, .tdock .md-skel').first().waitFor({ timeout: 60_000 });
  await page.mouse.move(2, 2);
  return { page, errors, told, state, done: () => ctx.close() };
}

const box = (page, sel) => page.locator(sel).first().boundingBox();
/** The text a person reads: a rolling number keeps its value in its label. */
const read = (loc) => loc.evaluate((el) => {
  if (el.classList.contains('rn')) return el.getAttribute('aria-label') ?? '';
  const clone = el.cloneNode(true);
  for (const rn of clone.querySelectorAll('.rn')) rn.replaceWith(rn.getAttribute('aria-label') ?? '');
  return clone.textContent.replace(/\s+/g, ' ').trim();
});
const inside = (a, b, slack = 1) => a.x >= b.x - slack && a.y >= b.y - slack && a.x + a.width <= b.x + b.width + slack && a.y + a.height <= b.y + b.height + slack;

describe('My agents under the chart: a portfolio in three zones', () => {
  test('2000x1100: the portfolio, the agents and what happened side by side, each inside the panel, nothing stretched, and the panel itself does not scroll', async () => {
    const { page, errors, done } = await openTab({ view: 'wide', hired: FOUR });
    const [body, sum, agents, feed] = await Promise.all([box(page, '.tdock-body'), box(page, '.md-sum'), box(page, '.md-agents'), box(page, '.md-feed')]);
    for (const z of [sum, agents, feed]) assert.ok(inside(z, body), 'every zone is inside the panel');
    assert.ok(sum.x < agents.x && agents.x < feed.x, 'left to right: portfolio, agents, what happened');
    assert.ok(Math.abs(sum.y - agents.y) <= 1 && Math.abs(agents.y - feed.y) <= 1, 'the three start on one line');
    assert.ok(Math.abs(sum.width + agents.width + feed.width - body.width) <= 3, 'together they fill the panel');
    assert.ok(sum.width >= 320 && sum.width <= 440 && feed.width >= 320 && agents.width > feed.width, `the portfolio is a column, not a stripe (${Math.round(sum.width)} | ${Math.round(agents.width)} | ${Math.round(feed.width)})`);
    assert.equal(await page.locator('.tdock-body').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), true, 'the panel does not scroll: the zones do');
    // The ring is a ring (not stretched) with the total in its centre.
    const ring = await box(page, '.md-ring .pf-ring');
    assert.ok(Math.abs(ring.width - ring.height) <= 1 && ring.width >= 130 && ring.width <= 200);
    assert.ok(inside(await box(page, '.md-ring .pf-center > b'), ring));
    // A short list on a tall panel says what each agent does, and the ring has its key.
    assert.equal(await page.locator('.md-row .md-rule:visible').count(), 4);
    assert.equal(await page.locator('.md-legend li:visible').count(), 4);
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });

  test('2000x1100 with eight agents: the list scrolls inside its own zone and every agent keeps its controls', async () => {
    const { page, errors, done } = await openTab({ view: 'wide', hired: EIGHT });
    assert.equal(await page.locator('.md-row').count(), 8);
    assert.equal(await page.locator('.md-row .md-del').count(), 8);
    assert.equal(await page.locator('.tdock-body').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), true);
    assert.equal(await page.locator('.md-agents').evaluate((el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto'), true, 'the agents zone scrolls');
    assert.equal(await page.locator('.md-more:visible').count(), 0, 'eight fit the list: no "more" link here');
    // Rows are one consistent shape: the same left edge and width.
    const rows = await page.locator('.md-row').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }));
    assert.equal(new Set(rows.map(String)).size, 1, `rows share one shape: ${[...new Set(rows.map(String))].join(' | ')}`);
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });

  test('1440x900: all three zones, the portfolio beside the agents and the feed under them in the same column', async () => {
    const { page, errors, done } = await openTab({ view: 'desktop', hired: FOUR });
    const [body, sum, agents] = await Promise.all([box(page, '.tdock-body'), box(page, '.md-sum'), box(page, '.md-agents')]);
    assert.ok(inside(sum, body) && sum.x < agents.x && Math.abs(sum.y - agents.y) <= 1, 'the portfolio is the left column');
    assert.ok(sum.width >= 280 && sum.width <= 340, `the portfolio column is ${Math.round(sum.width)} wide`);
    assert.equal(await page.locator('.md-row').count(), 4);
    // The feed is in the agents' column, under them; that column scrolls, the panel does not.
    await page.locator('.md-feed').scrollIntoViewIfNeeded();
    const [agents2, feed] = await Promise.all([box(page, '.md-agents'), box(page, '.md-feed')]);
    assert.ok(Math.abs(feed.x - agents2.x) <= 1 && feed.y >= agents2.y + agents2.height - 1, 'the feed is under the agents');
    assert.ok(await page.locator('.md-feed .md-ev').count() >= 3);
    assert.equal(await page.locator('.tdock-body').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), true, 'the panel does not scroll');
    // A row keeps its parts on the screen: the name and the controls on one line.
    const first = page.locator('.md-row').first();
    const [name, ctl, row] = await Promise.all([first.locator('.md-name').boundingBox(), first.locator('.md-ctl').boundingBox(), first.boundingBox()]);
    assert.ok(ctl.x + ctl.width <= row.x + row.width + 1 && ctl.x >= name.x + name.width && Math.abs((name.y + name.height / 2) - (ctl.y + ctl.height / 2)) <= 14, 'the controls are at the end of the name’s line');
    assert.ok(await noOverflow(page));
    assert.deepEqual(errors, []);
    await done();
  });

  test('390: one column in order (portfolio, agents, what happened), no sideways scroll, and a long list ends with the way to the rest', async () => {
    const { page, errors, done } = await openTab({ view: 'phone', hired: EIGHT });
    const [sum, agents, feed] = await Promise.all([box(page, '.md-sum'), box(page, '.md-agents'), box(page, '.md-feed')]);
    assert.ok(sum.y < agents.y && agents.y < feed.y, 'top to bottom: portfolio, agents, what happened');
    for (const z of [sum, agents, feed]) assert.ok(z.x >= 0 && z.x + z.width <= 390 + 1 && Math.abs(z.x - sum.x) <= 1, 'one column, inside the screen');
    assert.ok(await noOverflow(page), 'no sideways scroll');
    const wide = await page.evaluate(() => [...document.querySelectorAll('.md-tab *')].filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > innerWidth + 1).length);
    assert.equal(wide, 0, 'nothing in the tab reaches past the screen');
    // Four agents are listed; the other four are one press away, on the My agents page.
    assert.equal(await page.locator('.md-row:visible').count(), 4);
    const more = page.locator('.md-more:visible');
    assert.match(await more.innerText(), /^4 more →$/);
    assert.ok(await page.locator('.md-ev:visible').count() <= 6, 'the feed is short on a phone');
    await more.click();
    await page.waitForSelector('.mine-page .slot.mine', { timeout: 30_000 });
    assert.equal(await page.locator('.mine-page .slot.mine').count(), 8);
    assert.deepEqual(errors, []);
    await done();
  });

  test('budgets beyond what the vault holds: the warning is the first thing in the portfolio, and it says what to do', async () => {
    const { page, errors, done } = await openTab({ view: 'desktop', hired: EIGHT });
    // Budgets left: 1 + 1.67 + 10 + 4×10 (the paused one asks for nothing) = 52.67 against 25.67 in the vault.
    const [warn, ring] = await Promise.all([box(page, '.md-sum .md-warn'), box(page, '.md-ring')]);
    assert.ok(warn.y < ring.y, 'the warning comes before the ring');
    const w = await page.locator('.md-warn').innerText();
    assert.match(w, /The vault is \$27 short\./); assert.match(w, /Deposit, or lower a budget\./); assert.match(w, /Budgets left \$52\.67 · vault holds \$25\.67 USDT/);
    assert.equal(await page.locator('.md-sum').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), true, 'the portfolio still fits its zone');
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('My agents under the chart: the numbers', () => {
  // Round 9 (team D2): the page lists each agent once, as a compact row (no portfolio list beside the cards any more),
  // so "each agent's value" is compared row against row, and the spent of all budgets beside the ring.
  test('the tab and the My agents page agree number for number: the total, the result, spent of budgets, each agent’s money, value and result', async () => {
    const { page, errors, done } = await openTab({ view: 'wide', hired: FOUR });
    const tab = async () => ({
      total: await read(page.locator('.md-ring .pf-center > b')),
      result: await read(page.locator('.md-ring .pf-c-sub')),
      spent: (await page.locator('.md-spent dd').first().textContent()).replace(/\s+/g, ' ').trim(),
      value: await page.locator('.md-row').evaluateAll((els) => els.map((el) => (el.querySelector('.md-val dd, .md-none dd')?.textContent ?? '').replace(/\s+/g, ''))),
      money: await page.locator('.md-row .md-budget dd').evaluateAll((els) => els.map((el) => el.textContent.replace(/\s+/g, ' ').trim())),
      pnl: await page.locator('.md-row').evaluateAll((els) => els.map((el) => (el.querySelector('.md-pnl dd, .md-none dd')?.textContent ?? '').replace(/\s+/g, ''))),
    });
    const onPage = async () => ({
      total: await read(page.locator('.pf .pf-center > b')),
      result: await read(page.locator('.pf .pf-c-sub')),
      spent: (await page.locator('.pf .pf-spent b').textContent()).replace(/\s+/g, ' ').trim(),
      value: await page.locator('.mine-page .slot.mine').evaluateAll((els) => els.map((el) => {
        const v = el.querySelector('.slot-holds');
        return (v ? [...v.children].filter((c) => !c.matches('small:first-child')).map((c) => c.textContent).join('') : el.querySelector('.slot-none b').textContent).replace(/\s+/g, '');
      })),
      money: await page.locator('.mine-page .slot.mine .slot-money b').evaluateAll((els) => els.map((el) => el.textContent.replace(/\s+/g, ' ').trim())),
      pnl: await page.locator('.mine-page .slot.mine').evaluateAll((els) => els.map((el) => {
        const p = el.querySelector('.slot-pnl');
        return (p ? [...p.children].filter((c) => c.tagName !== 'SMALL').map((c) => c.textContent).join('') : el.querySelector('.slot-none b').textContent).replace(/\s+/g, '');
      })),
    });
    // Prices are read again every 30 seconds: compare two readings of the tab with one of the page in between.
    let a, b, p;
    for (let i = 0; i < 4; i++) {
      await page.locator('.md-row').first().waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => /\d/.test(document.querySelector('.md-ring .pf-center > b')?.textContent ?? ''), null, { timeout: 30_000 });
      await page.waitForTimeout(1200);   // the digits roll to their value
      a = await tab();
      await go(page, 'mine');
      await page.waitForSelector('.mine-page .slot.mine', { timeout: 30_000 });
      await page.waitForTimeout(1200);
      p = await onPage();
      await go(page, 'trade');
      await page.locator('.md-row').first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1200);
      b = await tab();
      if (JSON.stringify(a) === JSON.stringify(b)) break;
    }
    assert.deepEqual(a, b, 'the price did not move between the two readings');
    assert.match(a.total, /^\$\d/);
    assert.equal(a.total, p.total, 'the total in the ring');
    assert.equal(a.result, p.result, 'the result under it');
    assert.equal(a.spent, p.spent, 'spent of all the budgets');
    assert.deepEqual(a.value, p.value, 'each agent’s value now');
    assert.deepEqual(a.money, p.money, 'each agent’s spent of budget');
    assert.deepEqual(a.pnl, p.pnl, 'each agent’s result');
    assert.deepEqual(a.money, ['$0 / $1', '$3.33 / $5', '$0 / $10', '$0 / $10']);
    assert.equal(a.pnl[0], 'Notradeyet');
    // What is spent of all the budgets, and the vault's USDT as the vault card prints it.
    const sum = await page.locator('.md-sum').innerText();
    assert.match(sum, /\$3\.33\s*\/ \$26/); assert.match(sum, /USDT in the vault\s*\$25\.67/);
    assert.match(sum, /3 running/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('green only for money above what was put in; an agent that has not traded is grey words, not a zero', async () => {
    const { page, errors, done } = await openTab({ view: 'wide', hired: FOUR });
    const untraded = page.locator('.md-row[data-hired="h-ai"]');
    assert.equal(await untraded.locator('.md-none dd').innerText(), 'No trade yet');
    assert.equal(await untraded.locator('.md-pnl').count(), 0);
    const pnl = page.locator('.md-row[data-hired="h-basket"] .md-pnl');
    if (await pnl.count()) {
      const text = await pnl.locator('dd').innerText(), cls = await pnl.getAttribute('class');
      assert.equal(cls.includes('pos'), /^\+/.test(text), `green exactly when it is a gain (${text})`);
    }
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('My agents under the chart: what happened', () => {
  for (const lang of ['en', 'ko']) {
    test(`${lang}: a real buy with its amount and its link, each look of the runner, nothing for an agent with no event, and when the runner looks next`, async () => {
      const { page, errors, done } = await openTab({ view: 'wide', lang, hired: FOUR });
      const W = lang === 'en'
        ? { bought: /Bought \$3\.33/, tx: 'See the trade ↗', keeps: /Keeps 0% in the coin/, reason: AI_REASON, on: /Signal on · nothing to do/, off: /Signal off · nothing to do/, quiet: /Nothing done yet/, run: /Auto runner\s*Running\s*next in 3 min/ }
        : { bought: /\$3\.33 삼/, tx: '거래 보기 ↗', keeps: /비중 0% 유지/, reason: '가격이 50일 평균 아래라서 쉬어요.', on: /신호 켜짐 · 할 일 없음/, off: /신호 꺼짐 · 할 일 없음/, quiet: /아직 한 일이 없어요/, run: /자동 실행\s*작동 중\s*다음 확인 3분 뒤/ };
      await page.locator('.md-ev[data-from="runner"]').first().waitFor({ timeout: 30_000 });
      // The fill from the agent's own record: the amount, the coins, when, and the transaction.
      const buy = page.locator('.md-ev[data-agent="h-basket"][data-from="log"]');
      assert.equal(await buy.count(), 1);
      assert.match(await buy.innerText(), W.bought);
      assert.match(await buy.innerText(), /0\.00005615 BTC/);
      assert.equal(await buy.locator('a').getAttribute('href'), LINK);
      assert.equal(await buy.locator('a').innerText(), W.tx);
      assert.ok(Math.abs(new Date(await buy.locator('time').getAttribute('datetime')).getTime() - FILL.at) < 1000, 'its time is the fill’s');
      // What the runner decided at its last look, per agent on auto; Moa AI's line carries the AI's own reason.
      const ai = await page.locator('.md-ev[data-agent="h-ai"]').innerText();
      assert.match(ai, W.keeps); assert.ok(ai.includes(W.reason));
      assert.match(await page.locator('.md-ev[data-agent="h-basket"][data-from="runner"]').innerText(), W.on);
      assert.match(await page.locator('.md-ev[data-agent="h-bounce"]').innerText(), W.off);
      // Newest first: the looks (two minutes ago) come before the buy (an hour and a half ago).
      const order = await page.locator('.md-ev').evaluateAll((els) => els.map((el) => new Date(el.querySelector('time').getAttribute('datetime')).getTime()));
      assert.deepEqual(order, [...order].sort((x, y) => y - x));
      assert.equal(order.length, 4, 'three looks and one buy: nothing else is told');
      // The agent with nothing on record has no line of its own; it is named as having done nothing yet.
      assert.equal(await page.locator('.md-ev[data-agent="h-dual"]').count(), 0);
      assert.equal(await page.locator('.md-quiet').getAttribute('data-quiet'), 'h-dual');
      assert.match(await page.locator('.md-quiet').innerText(), W.quiet);
      assert.match(await page.locator('.md-run').innerText(), W.run);
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('agents that did nothing at all: the feed says so and shows no line, no time and no number', async () => {
    const { page, errors, done } = await openTab({ view: 'desktop', hired: [FOUR[3]] });
    await page.locator('.md-feed').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.md-ev').count(), 0);
    const none = await page.locator('.md-evs-none').innerText();
    assert.match(none, /Nothing done yet/);
    assert.doesNotMatch(none, /\d/);
    // One agent leaves room: the invitation to add another opens the list beside this tab.
    await page.locator('.md-add button').click();
    await page.waitForSelector('.tdock-body .tk', { timeout: 15_000 });
    assert.match(await page.locator('.tdock-tabs [role=tab][aria-selected=true]').innerText(), /^Agents$/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('My agents under the chart: the controls', () => {
  test('pause and resume, change the amount, see the trade on the chart, and delete: all from the tab', async () => {
    const { page, errors, told, done } = await openTab({ view: 'wide', hired: FOUR });
    const row = (id) => page.locator(`.md-row[data-hired="${id}"]`);
    // Pause an agent on auto: the row says so and the server is told; resume brings it back.
    await row('h-bounce').locator('.md-pause').click();
    await page.waitForSelector('.md-row[data-hired="h-bounce"].st-paused', { timeout: 10_000 });
    assert.match(await row('h-bounce').locator('.st-pill').innerText(), /Paused/);
    assert.equal(await row('h-bounce').locator('.st-pill.off').count(), 1);
    await page.waitForFunction(() => true);
    assert.deepEqual(told.filter((b) => b.agent?.id === 'h-bounce').map((b) => b.agent.paused), [true]);
    assert.match(await page.locator('.md-sum .pf-live').innerText(), /2 running/);
    await row('h-bounce').locator('.md-resume').click();
    await page.waitForSelector('.md-row[data-hired="h-bounce"]:not(.st-paused)', { timeout: 10_000 });
    assert.deepEqual(told.filter((b) => b.agent?.id === 'h-bounce').map((b) => b.agent.paused), [true, false]);
    // Change the amount: the usual sheet opens on this agent, and saving it moves the row and the total.
    await row('h-bounce').locator('.md-edit').click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.equal(await page.inputValue('#hire-budget'), '10');
    await page.fill('#hire-budget', '20');
    await page.locator('.modal .btn-primary').click();
    await page.waitForSelector('.modal', { state: 'detached', timeout: 10_000 });
    assert.match(await row('h-bounce').locator('.md-budget dd').innerText(), /\$0\s*\/ \$20/);
    assert.match(await page.locator('.md-sum .md-spent').innerText(), /\$3\.33\s*\/ \$36/, 'the total follows');
    // The chart button is only on the agent whose record holds a trade.
    assert.equal(await page.locator('.md-row .md-chart').count(), 1);
    assert.equal(await row('h-basket').locator('.md-chart').count(), 1);
    // Delete: one confirmation, then the row, its slice and its feed lines are gone.
    await row('h-basket').locator('.md-del').click();
    await page.waitForSelector('.modal .rm-body', { timeout: 10_000 });
    assert.match(await page.locator('.modal').innerText(), /Deleting sells nothing\./);
    await page.locator('.modal .rm-yes').click();
    await row('h-basket').waitFor({ state: 'detached', timeout: 10_000 });
    assert.equal(await page.locator('.md-row').count(), 3);
    assert.equal(await page.locator('.md-agents .md-count').innerText(), '3');
    assert.equal(await page.locator('.md-ev[data-agent="h-basket"]').count(), 0);
    assert.equal(await page.locator('.md-ring .pf-seg').count(), 3);
    assert.deepEqual(told.filter((b) => b.op === 'remove'), [{ op: 'remove', id: 'h-basket' }]);
    assert.deepEqual(errors, []);
    await done();
  });

  test('the last agent deleted leaves the designed empty screen, not a blank one', async () => {
    const { page, errors, done } = await openTab({ view: 'desktop', hired: [FOUR[3]] });
    await page.locator('.md-row .md-del').click();
    await page.locator('.modal .rm-yes').click();
    await page.waitForSelector('.tdock .md-empty[data-state="none"]', { timeout: 10_000 });
    assert.match(await page.locator('.md-empty').innerText(), /Let an agent trade for you/);
    assert.deepEqual(errors, []);
    await done();
  });
});

const EMPTY = {
  en: {
    none: { title: 'Let an agent trade for you', line: 'It buys and sells by its rule, only with the money you give it.', start: /^Start BTC .+/, browse: 'See all agents', hint: 'Moa’s default for BTC', safe: ['Only you can withdraw', 'It never holds more than the budget', 'Pause or delete any time'] },
    demo: { tag: 'Demo', line: /This is a demo\. No order is sent anywhere\./, safe: ['Demo: no money moves', 'It never holds more than the budget', 'Pause or delete any time'] },
    login: { title: 'Log in to hire for real', line: 'The demo works without logging in. It sends nothing.', login: 'Log in', demo: 'Try the demo' },
    loading: 'Loading your agents',
    failed: { title: 'Could not read your vault', line: 'No number is shown until it is read.', retry: 'Try again' },
    agentsTab: /^Agents$/,
  },
  ko: {
    none: { title: '에이전트에게 맡겨 보세요', line: '내가 정한 돈 안에서, 규칙대로 대신 사고팔아요.', start: /^BTC .+ 시작하기$/, browse: '에이전트 둘러보기', hint: 'Moa가 고른 BTC 기본이에요', safe: ['출금은 나만 할 수 있어요', '예산보다 많이 들고 있지 않아요', '언제든 멈추거나 삭제할 수 있어요'] },
    demo: { tag: '데모', line: /지금은 데모예요\. 주문은 어디에도 보내지 않아요\./, safe: ['데모라 돈이 움직이지 않아요', '예산보다 많이 들고 있지 않아요', '언제든 멈추거나 삭제할 수 있어요'] },
    login: { title: '로그인하면 진짜로 맡길 수 있어요', line: '로그인 없이도 데모로 써 볼 수 있어요. 데모는 아무것도 보내지 않아요.', login: '로그인', demo: '데모로 써 보기' },
    loading: '내 에이전트를 불러오는 중',
    failed: { title: '금고를 읽지 못했어요', line: '읽기 전에는 숫자를 보여 드리지 않아요.', retry: '다시 시도' },
    agentsTab: /^에이전트$/,
  },
};

describe('My agents under the chart: with no agents', () => {
  for (const lang of ['en', 'ko']) {
    const W = EMPTY[lang];

    test(`${lang}: a vault and no agent: one calm block, Moa’s default ready to start, the way to the list, three true things`, async () => {
      const { page, errors, done } = await openTab({ view: 'desktop', lang, vault: 'in' });
      const e = page.locator('.tdock .md-empty[data-state="none"]');
      await e.waitFor({ timeout: 30_000 });
      assert.equal(await e.locator('h3').innerText(), W.none.title);
      assert.equal(await e.locator('.md-empty-say > p').first().innerText(), W.none.line);
      assert.deepEqual(await e.locator('.md-safe li').allInnerTexts(), W.none.safe);
      assert.equal(await e.locator('.md-art .face').count(), 3, 'the picture is made of the app’s own marks');
      // The block sits in the middle of the panel, whole, without a scroll.
      const [body, art, say, safe] = await Promise.all([box(page, '.tdock-body'), box(page, '.md-art'), box(page, '.md-empty-say'), box(page, '.md-safe')]);
      assert.ok(inside(art, body) && inside(say, body) && inside(safe, body), 'the whole block is on screen');
      const above = Math.min(art.y, say.y) - body.y, below = body.y + body.height - (safe.y + safe.height);
      assert.ok(Math.abs(above - below) <= 24, `centred top to bottom (${Math.round(above)} above, ${Math.round(below)} below)`);
      const main = await box(page, '.md-empty-main');
      assert.ok(Math.abs((main.x - body.x) - (body.x + body.width - main.x - main.width)) <= 2, 'and side to side');
      assert.ok(say.x - (art.x + art.width) <= 44, 'the picture and the words belong together');
      // At most two actions. The first starts Moa's default for the coin on screen, through the usual hire sheet.
      const start = e.locator('.md-start');
      await page.waitForFunction(() => { const b = document.querySelector('.md-empty .md-start'); return !!b && !b.disabled; }, null, { timeout: 120_000 });
      assert.equal(await e.locator('.md-empty-act button').count(), 2);
      assert.match((await start.innerText()).trim(), W.none.start);
      assert.equal(await e.locator('.md-empty-hint').innerText(), W.none.hint);
      assert.equal(await e.locator('.md-browse').innerText(), W.none.browse);
      await start.click();
      await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
      await page.keyboard.press('Escape');
      await page.waitForSelector('.modal', { state: 'detached', timeout: 10_000 });
      // The second goes to the list beside this tab.
      await e.locator('.md-browse').click();
      await page.waitForSelector('.tdock-body .tk', { timeout: 15_000 });
      assert.match(await page.locator('.tdock-tabs [role=tab][aria-selected=true]').innerText(), W.agentsTab);
      assert.ok(await noOverflow(page));
      assert.deepEqual(errors, []);
      await done();
    });

    test(`${lang}: demo mode says it is a demo and that nothing is sent`, async () => {
      const { page, errors, done } = await openTab({ view: 'desktop', lang, vault: 'demo' });
      const e = page.locator('.tdock .md-empty[data-state="demo"]');
      await e.waitFor({ timeout: 30_000 });
      assert.equal(await e.locator('h3 .fork-badge').innerText(), W.demo.tag);
      assert.match(await e.locator('.md-empty-say > p').first().innerText(), W.demo.line);
      assert.deepEqual(await e.locator('.md-safe li').allInnerTexts(), W.demo.safe, 'no promise about withdrawals where there is no vault');
      assert.ok(await e.locator('.md-empty-act button').count() <= 2);
      assert.deepEqual(errors, []);
      await done();
    });

    test(`${lang}: not logged in on a server that can trade: the invitation to log in, and the demo that works without it`, async () => {
      const { page, errors, done } = await openTab({ view: 'desktop', lang, vault: 'login' });
      const e = page.locator('.tdock .md-empty[data-state="login"]');
      await e.waitFor({ timeout: 30_000 });
      assert.equal(await e.locator('h3').innerText(), W.login.title);
      assert.equal(await e.locator('.md-empty-say > p').first().innerText(), W.login.line);
      await page.waitForFunction(() => { const b = document.querySelector('.md-empty .md-start'); return !!b && !b.disabled; }, null, { timeout: 120_000 });
      assert.deepEqual((await e.locator('.md-empty-act button').allInnerTexts()).map((x) => x.trim()), [W.login.login, W.login.demo]);
      // "Log in" is the account button's own log-in: with no wallet in this browser it says so, at the top.
      await e.locator('.md-login').click();
      await page.waitForSelector('.acct-pop', { timeout: 10_000 });
      await page.keyboard.press('Escape');
      // The demo starts the same default through the same sheet.
      await e.locator('.md-start').click();
      await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
      assert.deepEqual(errors, []);
      await done();
    });

    test(`${lang}: while the vault is read: the tab’s own shape, and not one number`, async () => {
      const { page, errors, done } = await openTab({ view: 'desktop', lang, vault: 'loading' });
      const s = page.locator('.tdock .md-skel[data-state="loading"]');
      await s.waitFor({ timeout: 30_000 });
      assert.equal(await s.getAttribute('aria-busy'), 'true');
      assert.equal(await s.getAttribute('aria-label'), W.loading);
      assert.equal((await s.innerText()).trim(), '', 'no words and no numbers while nothing is known');
      // The same three zones as the tab with agents, in the same places.
      const [sum, agents, feed] = await Promise.all([box(page, '.md-skel .md-sum'), box(page, '.md-skel .md-agents'), box(page, '.md-skel .md-feed')]);
      assert.ok(sum.x < agents.x && Math.abs(feed.x - agents.x) <= 1 && feed.y > agents.y);
      assert.equal(await page.locator('.tdock .md-empty').count(), 0);
      assert.deepEqual(errors, []);
      await done();
    });

    test(`${lang}: the vault could not be read: it says so, shows no number, and reads again on request`, async () => {
      const { page, errors, state, done } = await openTab({ view: 'desktop', lang, vault: 'failed' });
      const e = page.locator('.tdock .md-empty[data-state="failed"]');
      await e.waitFor({ timeout: 30_000 });
      assert.equal(await e.locator('h3').innerText(), W.failed.title);
      assert.equal(await e.locator('p').first().innerText(), W.failed.line);
      assert.doesNotMatch(await e.innerText(), /\d/, 'never a zero for what was not read');
      assert.equal(await page.locator('.tdock [data-state="demo"]').count(), 0, 'a failed read is not shown as a demo');
      // The read works again: one press and the tab is the real one.
      state.vault = 'in';
      await e.locator('button').filter({ hasText: W.failed.retry }).click();
      await page.waitForSelector('.tdock .md-empty[data-state="none"]', { timeout: 15_000 });
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('phone: the empty screen is one centred column with both buttons and the three points on screen width', async () => {
    const { page, errors, done } = await openTab({ view: 'phone', lang: 'ko', vault: 'in' });
    const e = page.locator('.tdock .md-empty[data-state="none"]');
    await e.waitFor({ timeout: 30_000 });
    const [art, say] = await Promise.all([box(page, '.md-art'), box(page, '.md-empty-say')]);
    assert.ok(art.y + art.height <= say.y + 1, 'the picture is over the words');
    assert.ok(Math.abs((art.x + art.width / 2) - 195) <= 12, 'centred');
    assert.ok(await noOverflow(page));
    const wide = await page.evaluate(() => [...document.querySelectorAll('.md-empty *')].filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > innerWidth + 1).length);
    assert.equal(wide, 0);
    assert.deepEqual(errors, []);
    await done();
  });

  test('with agents and a vault that could not be read: the agents’ own records stay, the vault’s amount is said to be unread (never $0)', async () => {
    const { page, errors, state, done } = await openTab({ view: 'desktop', hired: FOUR, vault: 'failed' });
    const cell = page.locator('.md-sum .md-vault');
    assert.match(await cell.innerText(), /USDT in the vault\s*Not read\.\s*Try again/);
    assert.doesNotMatch(await cell.innerText(), /\$/);
    assert.equal(await page.locator('.md-sum .md-warn, .md-sum .md-split').count(), 0, 'no warning and no bar from a balance that was not read');
    assert.match(await page.locator('.md-sum .md-spent').innerText(), /\$3\.33\s*\/ \$26/);
    state.vault = 'in';
    await cell.locator('button').click();
    await page.waitForFunction(() => /\$25\.67/.test(document.querySelector('.md-sum .md-vault')?.textContent ?? ''), null, { timeout: 15_000 });
    assert.deepEqual(errors, []);
    await done();
  });
});
