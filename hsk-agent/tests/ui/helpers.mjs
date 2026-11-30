// Shared pieces for the UI smoke tests: one browser, a fresh page per check that records page errors, and the
// navigation the app offers at each width (sidebar on a desktop, tab bar on a phone).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

export const BASE = process.env.MOA_UI_BASE ?? 'http://127.0.0.1:4202';
export const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
/** A vault on HSK Chain mainnet made by Moa's factory (see contracts/MAINNET.md). */
export const MAINNET_VAULT = '0x6A355aE335f06971C337c900783C2e016410b33C';

let browser;
export async function launch() { browser ??= await chromium.launch(); return browser; }
export async function close() { await browser?.close(); browser = undefined; }

/**
 * A page in English with a known Moa level, opened at `query`. `errors` collects uncaught page errors.
 * `context` adds browser settings, e.g. { reducedMotion: 'reduce' }.
 */
export async function open(size, query = '', storage = {}, context = {}) {
  const ctx = await (await launch()).newContext({ viewport: SIZES[size], ...context });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '/');
  await page.evaluate((s) => { localStorage.clear(); localStorage.setItem('moa.lang', 'en'); localStorage.setItem('moa.level', 'some'); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  await page.goto(BASE + '/' + query);
  return { page, errors, done: () => ctx.close() };
}

const NAV = { trade: 'Trade', agents: 'Agent market', build: 'Make an agent', mine: 'My agents' };
/** Go to a screen the way a person would: the sidebar on a desktop, the tab bar on a phone (no build tab there). */
export async function go(page, screen) {
  const label = NAV[screen];
  const link = page.locator('.nav-item:visible, .tab:visible').filter({ hasText: label }).first();
  if (await link.count()) {
    await link.click();
    // The screen changes a frame after the press (it fades through): wait until it is the one asked for.
    await page.waitForFunction((name) => [...document.querySelectorAll('.nav-item, .tab')].some((el) => el.getAttribute('aria-current') === 'page' && el.textContent.includes(name)), label, { timeout: 10_000 });
    return;
  }
  if (screen === 'build') {
    await go(page, 'mine');
    await page.locator('.slot.add .btn-text').first().click();
    return;
  }
  throw new Error(`no way to ${screen} at this width`);
}

/** The page is no wider than the window. */
export const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

/**
 * The screen has stopped moving: no amount is still counting and no card or row is in the middle of its entrance or
 * of carrying to new values (src/motion.tsx: data-counting, data-m). Read numbers after this, as a person would.
 */
export const settled = (page, timeout = 15_000) => page.waitForFunction(() => !document.querySelector('.ct[data-counting], [data-m="run"], [data-m="carry"]'), null, { timeout });

/** A Moa AI feed that is deciding and holds a quarter, for the coin asked about. */
export async function aiOn(page) {
  await page.route('**/api/ai/decisions**', (route) => {
    const asset = new URL(route.request().url()).searchParams.get('asset');
    const d = { at: Date.now() - 3_600_000, candle: Math.floor(Date.now() / 1000) - 18_000, asset, model: 'test', target: 0.25, proposed: 0.25, prev: null, reason: 'Test reason.', reasonKo: '테스트 이유.', signals: [], price: 100, hash: `0x${'0'.repeat(64)}` };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ asset, state: 'on', every: 14_400_000, model: 'test', decisions: [d], paper: null, count: 1 }) });
  });
}
/** No gap records: the spread hunter is still recording. */
export const noGaps = (page) => page.route('**/api/spread**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ points: [] }) }));
/** The columns under the chart have their rows: the list is scored. */
/**
 * On a short window the panel under the chart is down the page (the page scrolls; the panel is not a box): bring it
 * to the top of the window, and give what plays "once in view" a moment to start.
 */
export async function showDock(page) {
  await page.evaluate(() => document.querySelector('.tdock')?.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(300);
}
export const firstRow = (page) => page.locator('.hz-col[data-horizon="long"] .hz-row[data-agent]').first().waitFor({ timeout: 120_000 });
/** A page at any window size, in a language, with Moa AI deciding and no gap records. */
export async function openAt(viewport, lang = 'en', storage = {}) {
  const ctx = await (await launch()).newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await aiOn(page); await noGaps(page);
  await page.goto(BASE + '/');
  await page.evaluate((s) => { localStorage.clear(); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, { 'moa.lang': lang, 'moa.level': 'some', ...storage });
  await page.goto(BASE + '/');
  return { page, errors, done: () => ctx.close() };
}
