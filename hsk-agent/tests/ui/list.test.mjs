// The rows under the chart (the three horizon columns, src/Horizons.tsx). One line and the badges under it agree,
// a badge is the difference of the two amounts on screen, names are whole on a desktop and a phone, and no agent is
// marked "recommended" (the only recommendation is the mix, in its own column).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { aiOn, close, firstRow, go, open, settled } from './helpers.mjs';

after(close);

const digits = (s) => Number(s.replace(/[^\d]/g, ''));
/** The rows under the chart (amount, badge text and classes) and what just holding would be, said once in the bar. */
const readLists = (page) => page.evaluate(() => [{
  hold: document.querySelector('.vn-hold b')?.textContent ?? '',
  rows: [...document.querySelectorAll('.hz-col .hz-row[data-agent]')].filter((li) => li.querySelector('.hz-money .ct') && !li.classList.contains('ai')).map((li) => ({
    name: li.querySelector('.hz-name')?.textContent ?? '',
    amount: li.querySelector('.hz-money .ct-v')?.textContent ?? '',
    // Round 10: a result on very few trades reads "거래 2번뿐" in grey; the comparison it stands for rides on the badge
    // (data-vs, data-cls) and is checked like any other.
    badge: li.querySelector('.pf-vs')?.dataset.vs ?? li.querySelector('.pf-vs')?.textContent ?? '',
    cls: li.querySelector('.pf-vs')?.dataset.cls ?? li.querySelector('.pf-vs')?.className ?? '',
  })),
}]);

describe('the list under the chart', () => {
  for (const [lang, stake] of [['en', 1000], ['ko', 100]]) {
    test(`${lang}: a badge is the difference of the two amounts on screen, and the line agrees with the badges, for every period`, async () => {
      const { page, errors, done } = await open('desktop', '', { 'moa.lang': lang });
      await firstRow(page);
      for (let p = 0; p < 3; p++) {
        await page.locator('.tdock .pf-switch button').nth(p).click();
        await page.waitForTimeout(300);
        await settled(page);   // the amounts have finished travelling to the new period
        const lists = await readLists(page);
        assert.ok(lists.length >= 1 && lists[0].rows.length >= 1, 'the list is there');
        let seen = 0, ahead = 0;
        for (const l of lists) {
          const hold = digits(l.hold);
          for (const r of l.rows) {
            if (!r.badge) continue;   // no result for this period
            seen++;
            const mine = digits(r.amount);
            if (/\bahead\b/.test(r.cls)) ahead++;
            if (/\beven\b/.test(r.cls)) continue;
            assert.equal(digits(r.badge), Math.abs(mine - hold), `${r.name}: ${r.amount} against ${l.hold} reads "${r.badge}"`);
            assert.equal(/\bahead\b/.test(r.cls), mine > hold, `${r.name}: ahead only when its amount is the larger`);
            // Green is for an agent whose amount on screen is above what was put in; ahead of holding at or under it is grey.
            assert.equal(/\bdown\b/.test(r.cls), mine > hold && mine <= stake, `${r.name}: grey when ahead but not above what was put in`);
          }
        }
        // The line over the list: present while no agent earned "ahead", and in step with the badges under it.
        const line = page.locator('.hz .hz-line[data-kind]');
        const kind = await line.count() ? await line.getAttribute('data-kind') : null;   // no line once an agent earns "ahead"
        if (kind === 'none') assert.equal(ahead, 0, 'the line says none did better: no ahead badge under it');
        if (kind === 'lost' || kind === 'won' || kind === 'better') assert.ok(ahead * 2 > seen, 'the line says most did better: most badges are ahead');
        // "Lost less" sits over grey badges, "made more" over green ones.
        const grey = lists.flatMap((l) => l.rows).filter((r) => /\bdown\b/.test(r.cls)).length;
        if (kind === 'lost') assert.ok(grey * 3 >= ahead * 2, 'the line says most lost less: most ahead badges are grey');
        if (kind === 'won') assert.ok(grey * 3 <= ahead, 'the line says most made more: most ahead badges are green');
        if (kind === 'some') assert.ok(ahead > 0 && ahead * 2 <= seen);
        if (kind === 'nodata') assert.equal(seen, 0);
      }
      assert.deepEqual(errors, []);
      await done();
    });
  }

  test('one tab: no "by horizon" tab, no agent marked "recommended" (only the mix is), and the detail view still opens from a row', async () => {
    const { page, errors, done } = await open('desktop');
    await firstRow(page);
    const tabs = await page.locator('.tdock-tabs [role=tab]').allInnerTexts();
    assert.ok(!tabs.some((x) => /horizon|기간별/i.test(x)), `tabs: ${tabs.join(' | ')}`);
    assert.equal(await page.locator('.hzb, .hzr, .badge.pick').count(), 0);
    // The horizons are columns of the one tab. No row in them is a pick; the recommendation is the mix, in its own column.
    assert.equal(await page.locator('.hz-col:not(.hz-combo)').count(), 3);
    for (const text of await page.locator('.hz-col:not(.hz-combo)').allInnerTexts()) assert.doesNotMatch(text, /\bPick\b|Recommended|추천/);
    assert.match(await page.locator('.hz-combo .hz-head').innerText(), /Recommended mix/);
    await page.locator('.hz-col[data-horizon="long"] .hz-open').first().click();
    await page.waitForSelector('.bt.v2', { timeout: 30_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  for (const size of ['desktop', 'phone']) {
    for (const lang of ['en', 'ko']) {
      test(`${size}, ${lang}: every agent name is whole and no line under it is cut`, async () => {
        const { page, errors, done } = await open(size, '', { 'moa.lang': lang });
        await aiOn(page);
        await page.reload();
        await firstRow(page);
        await page.locator('.hz-row.ai').waitFor({ timeout: 30_000 });
        // On a phone one list shows at a time: each is opened and read.
        const lists = size === 'phone' ? await page.locator('.hz-tabs button').count() - 1 : 1;
        for (let i = 0; i < lists; i++) {
          if (size === 'phone') await page.locator('.hz-tabs button').nth(i).click();
          const cut = await page.evaluate(() => [...document.querySelectorAll('.hz-row .hz-name, .hz-row .hz-money em, .hz-head b, .hz-head small')]
            .filter((el) => el.getClientRects().length && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)).map((el) => el.textContent));
          assert.deepEqual(cut, [], 'nothing is cut');
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll');
        assert.deepEqual(errors, []);
        await done();
      });
    }
  }

  test('Moa AI has its own row pinned over the columns: what it is, the share it holds, no past results, and Hire opens the sheet', async () => {
    const { page, errors, done } = await open('desktop');
    await aiOn(page);
    await page.reload();
    const ai = page.locator('.hz-row.ai');
    await ai.waitFor({ timeout: 60_000 });
    await firstRow(page);
    // Its own slot (round 9: one place at every size): pinned over the columns, in no column, in view without scrolling.
    assert.equal(await page.locator('.hz-pin .hz-row').first().getAttribute('data-agent'), 'aiPilot-BTC');
    assert.equal(await page.locator('.hz-col .hz-row[data-agent="aiPilot-BTC"]').count(), 0);
    const [aiY, firstY, body] = await Promise.all([ai.boundingBox(), page.locator('.hz-col[data-horizon="long"] .hz-row').first().boundingBox(), page.locator('.tdock-body').boundingBox()]);
    assert.ok(aiY.y + aiY.height <= firstY.y, 'above the first row of the columns');
    assert.ok(aiY.y + aiY.height <= body.y + body.height, 'in view');
    await settled(page);   // the share has finished counting up
    const text = await ai.innerText();
    assert.match(text, /Moa AI/);
    assert.match(await ai.locator('.hz-name').getAttribute('title'), /every 4 hours/);
    assert.match(text, /no past results/);
    assert.match(text, /25%/);
    assert.equal(await ai.locator('.pf-vs.ahead, .pf-vs.behind').count(), 0, 'no result against holding: it has none');
    await ai.locator('.hz-act').click();
    await page.waitForSelector('.modal #hire-budget', { timeout: 10_000 });
    assert.deepEqual(errors, []);
    await done();
  });

  test('without an AI key the row is one calm line with no hire button, and its last recorded decision when there is one', async () => {
    const { page, errors, done } = await open('desktop');
    const ai = page.locator('.hz-row.ai');
    await ai.waitFor({ timeout: 60_000 });   // the row is there once the feed has arrived
    assert.equal(await ai.locator('.hz-act, button[disabled]').count(), 0, 'no hire button, not even a disabled one');
    assert.doesNotMatch(await ai.locator('.hz-money').innerText(), /%/, 'no share: it is not deciding, and it has no record here');
    assert.match(await ai.locator('.hz-money').innerText(), /Resting on this server · no decision on record yet/);
    assert.equal(await ai.locator('.hz-name').getAttribute('title'), null, 'it does not claim to be deciding');
    assert.doesNotMatch(await ai.innerText(), /every 4 hours/);
    assert.deepEqual(errors, []);
    await done();
  });
});

describe('other screens', () => {
  test('My agents shows one invitation to add an agent, not two', async () => {
    const { page, errors, done } = await open('desktop');
    await go(page, 'mine');
    await page.waitForSelector('.mine-page .slot.add', { timeout: 30_000 });
    assert.equal(await page.locator('.slot.add').count(), 1);
    assert.deepEqual(errors, []);
    await done();
  });

  test('fees and risks names the risk of the AI agent and does not call the pick a backtest result', async () => {
    const { page, errors, done } = await open('desktop', '?trust');
    await page.waitForSelector('.trust-page .tr-card.risk', { timeout: 30_000 });
    // Copy sweep (changed on purpose): the budget-and-limits clause is the custody card's, not repeated under risks.
    assert.match(await page.locator('.tr-card.risk').innerText(), /Moa AI .*an AI can be wrong.*no past results/s);
    assert.doesNotMatch(await page.locator('.trust-page').innerText(), /applied to past data/);
    assert.deepEqual(errors, []);
    await done();
  });

  test('in Korean the vault is 금고 on the trust page and in the sidebar', async () => {
    const { page, errors, done } = await open('desktop', '?trust', { 'moa.lang': 'ko' });
    await page.waitForSelector('.trust-page .tr-card.risk', { timeout: 30_000 });
    const text = await page.locator('.app').innerText();
    assert.match(text, /금고/);
    assert.doesNotMatch(text, /볼트/);
    assert.deepEqual(errors, []);
    await done();
  });
});
