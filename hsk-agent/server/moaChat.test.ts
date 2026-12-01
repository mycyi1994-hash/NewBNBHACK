// Round 9 (team A): what the chat's model is told and what it reads back, tested as text (no model is called here).
//  - the product description people hear when they ask what Moa is (snapshot of its facts);
//  - no tool result the model sees has a field name in it a person could be shown (keys in plain words, the values
//    that were names put in words, and every tool result going through the one function that does it);
//  - the plan card the model is told about is the one the app shows;
//  - Moa's opening lines go in as Moa's own turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SYSTEM, aiForModel, planShown, showsWeather, systemPrompt } from './moaAgent.ts';
import { mineTool, plainKey, plainKeys, toolContent, vaultBrief } from './moaTools.ts';
import { AI_SYSTEM, followerCost } from './aiPilot.ts';
import { cleanMine, mineSummary } from '../src/chatAgents.ts';
import { DAY, type HiredAgent } from '../src/runner.ts';
import { AI_EVERY_MS, BAND, CUT, STEP, gradeAll, heldDecision, madeDecision, paperTrack, type AiDecision, type AiFeed } from '../src/aiPilot.ts';
import { OPENED, WEATHER_MARK, toApiHistory } from '../src/moaClient.ts';
import { haircutModel, exchangeModel, POOL_FEE, HAIRCUT } from '../src/fills.ts';

/** A field name a person could be shown: a lower-case word run into a capitalised one (valueNowUsd), or snake_case. */
const FIELD = /\b[a-z]+(?:[A-Z][a-z0-9]*)+\b|\b[a-z]+_[a-z_]+\b/;
function keysOf(x: unknown, out: string[] = []): string[] {
  if (Array.isArray(x)) x.forEach((v) => keysOf(v, out));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.push(k); keysOf(v, out); }
  return out;
}
function stringsOf(x: unknown, out: string[] = []): string[] {
  if (typeof x === 'string') out.push(x);
  else if (Array.isArray(x)) x.forEach((v) => stringsOf(v, out));
  else if (x && typeof x === 'object') Object.values(x).forEach((v) => stringsOf(v, out));
  return out;
}

test('the product description: agents first, the vault, the two ways an agent works, Moa AI, the Arbitrage tab, the exchange side, the demo', () => {
  const facts = [
    /hire a trading agent \(에이전트\)/, /trades on HSKSwap, a DEX on HSK Chain, from the user's own vault \(금고\)/, /only its owner can withdraw/,
    /asks before each trade \(매번 묻기/, /trades on its own inside its budget and the vault's limits \(알아서 하기\)/,
    /never say that nothing ever happens without the user pressing a button/,
    /Moa AI is one agent per coin: every 4 hours an AI model decides what share of its budget to hold, and code keeps the limits/,
    /아비트라지 \(Arbitrage\) tab/, /spread hunter/, /Exchange orders are off on this server: nothing is sent to the exchange/,
    /Without a login or a vault it is a demo: agents still decide and ask, but nothing is sent anywhere/,
    /In Korean the vault is always 금고, never 볼트/, /Never write a field name, key or code identifier/,
    /Handle every part, one tool call per part/,
  ];
  for (const f of facts) assert.match(SYSTEM, f);
  // "이게 뭐하는 사이트야?": two or three plain sentences, agents first.
  const ex = /answer in two or three plain sentences that start with the agents\. In Korean, for example: "([^"]+)"/.exec(SYSTEM);
  assert.ok(ex, 'the prompt carries the example answer');
  const sentences = ex![1].split(/(?<=요\.)\s+/);
  assert.ok(sentences.length >= 2 && sentences.length <= 3, `two or three sentences: ${sentences.length}`);
  assert.match(sentences[0], /에이전트/, 'the first sentence is about the agents');
  assert.match(ex![1], /금고/);
  assert.match(ex![1], /물어보게 할 수도, 알아서 하게 할 수도/);
  assert.doesNotMatch(ex![1], /볼트|vault/i);
  // The exchange line follows this server's switch.
  assert.match(systemPrompt({ cexOrders: true }), /Exchange orders are on on this server, in beta/);
  assert.doesNotMatch(systemPrompt({ cexOrders: true }), /Exchange orders are off/);
  // The weather card is spoken of only when the chat shows one (round 10: the live answer offered to explain a card
  // that was not on screen). Without it the prompt says there is none; with it, the card is Moa's own and never disowned.
  assert.doesNotMatch(SYSTEM, /weather card \(날씨\) under them are yours/);
  assert.match(SYSTEM, /No weather card \(날씨\) is in this chat: never mention one or offer to explain one/);
  assert.doesNotMatch(SYSTEM, /what the weather card means/);
  const withCard = systemPrompt({ cexOrders: false, weather: true });
  assert.match(withCard, /weather card \(날씨\) under them are yours/);
  assert.match(withCard, /Never disown them/);
  assert.match(withCard, /a recommended agent, or what the weather card means/);
  assert.equal(showsWeather(toApiHistory([{ role: 'moa', text: '오늘 코인 날씨예요.' }, { role: 'moa', text: `BTC 맑음 ${WEATHER_MARK}, computed by the app…]` }, { role: 'you', text: '이게 뭐하는 사이트야?' }])), true);
  assert.equal(showsWeather(toApiHistory([{ role: 'moa', text: '안녕하세요! Moa예요.' }, { role: 'you', text: '이게 뭐하는 사이트야?' }])), false);
  assert.equal(showsWeather([{ role: 'user', content: `${WEATHER_MARK}` }]), false, 'only Moa\'s own turn counts');
  // A tool's field is never quoted as a label (the live answer said 금고로 할 수 있는 건 "지금 할 만함"이에요).
  assert.match(SYSTEM, /Never quote a tool's field as if it were a label on the screen, in any language/);
  // The old description (a plan assistant that never mentioned agents) is gone.
  assert.doesNotMatch(SYSTEM, /You are Moa, an AI money assistant/);
  assert.doesNotMatch(SYSTEM, /Plan shown to the user in the plan panel/);
});

const NOW = 1_800_000_000_000;
const hired = (p: Partial<HiredAgent> = {}): HiredAgent => ({
  id: 'bas', createdAt: NOW - DAY, asset: 'BTC', perBuyUsd: 100, budgetUsd: 100, mode: 'ask', paused: false, fired: [], fills: [{ at: NOW - 1000, side: 'buy', usd: 40, qty: 0.001 }], log: [],
  source: { type: 'market', agentId: 'basket-BTCUSDT-PERPETUAL', kind: 'position', rule: 'basket', base: 'BTC' }, ...p,
});
const mine = cleanMine(JSON.parse(JSON.stringify(mineSummary([hired(), hired({ id: 'dual', asset: 'ETH', perBuyUsd: 10, budgetUsd: 60, fills: [], source: { type: 'market', agentId: 'dualMom-ETHUSDT-PERPETUAL', kind: 'position', rule: 'dualMom', base: 'ETH' } })], () => 50_000, NOW, (h) => ({ name: h.id }), false))))!;
const vaultRaw = { configured: true, usdtBalance: '29.5', holdings: [{ symbol: 'WBTC', amount: '0.001', costUsdt: '40', valueUsdt: '50' }], maxTradeUsdt: '20', maxDailyUsdt: '50', remainingTodayUsdt: '30', stopLossBps: 1500, paused: false };

const D = 6 * AI_EVERY_MS;
const snap = { asset: 'ETH' as const, candle: 0, price: 2000, vsMa20: -0.05, ret30d: -0.2 };
const made = (at: number, prev: number | null, want: number, price: number, reason = 'r') => madeDecision({ at, asset: 'ETH', prev, model: 'm', snapshot: { ...snap, candle: Math.floor(at / 1000), price } }, { target: want, reason, reasonKo: reason, signals: ['vsMa20', 'ret30d'] });
const decisions: AiDecision[] = [
  made(NOW, null, 0.25, 2000, 'ETH is 5% below its vsMa20 and ret30dPct is -20%.'),
  heldDecision({ at: NOW + AI_EVERY_MS, candle: 1, asset: 'ETH', prev: 0.25, model: 'm', snapshot: { ...snap, price: 2010 }, fail: '400 invalid_request_error' }, 'callFailed'),
  made(NOW + D, 0.25, 0.25, 1900),
];
const g = gradeAll(decisions);
const feed: AiFeed = { asset: 'ETH', state: 'on', every: AI_EVERY_MS, model: 'm', decisions, paper: paperTrack(decisions), count: decisions.length, trouble: { held: 'callFailed', kind: '400 invalid_request_error', at: NOW }, ...(g.score ? { score: g.score } : {}) };

test('no tool result the model reads has a field name in it: keys in plain words, names in values put in words', () => {
  assert.equal(plainKey('valueNowUsd'), 'value now USD');
  assert.equal(plainKey('worthDoingNow'), 'worth doing now');
  assert.equal(plainKey('recordShowsThisPoolClosingDiscounts'), 'record shows this pool closing discounts');
  assert.equal(plainKey('leftIfPoolRisesToExchangePct'), 'left if pool rises to exchange %');
  assert.equal(plainKey('stopLossBps'), 'stop loss bps');
  assert.equal(plainKey('change24hPct'), 'change24h %');
  assert.equal(plainKey('$100'), '$100');
  assert.equal(plainKey('coin'), 'coin');
  const samples = {
    get_my_agents: mineTool(mine, vaultBrief(vaultRaw)),
    get_ai_decision: aiForModel(feed),
    // The shapes get_market and get_spread return (their reads need the network; their keys are what is tested here).
    get_market: { hskswap: [{ asset: 'BTC', poolPriceUsd: 59_400, gateSpotUsd: 59_100, gapPct: 0.47 }], hashkeyGlobalBtcPerp: { last: 59_403, change24hPct: -1.02 }, vault: vaultRaw, poolDepth: [{ asset: 'BTC', usdtToMove: { '+1%': 420, '-1%': 380 }, buyMovesPricePct: { $10: 0.01 } }] },
    get_spread: { coins: [{ asset: 'BTC', venue: 'HashKey Global', poolPriceUsd: 1, exchangePriceUsd: 1, gapPct: -0.6, vault: { action: 'buy on HSKSwap, sell back on HSKSwap later', roundTripCostPct: 1.05, leftIfPoolRisesToExchangePct: -0.4, recordShowsThisPoolClosingDiscounts: true, worthDoingNow: false }, onlyWithAnExchangeAccount: { netPctBySize: { $100: -0.2 }, breakEvenUsd: null }, last24h: { records: 288, beatCrossVenueCosts: 207 } }] },
  };
  for (const [tool, out] of Object.entries(samples)) {
    const read = JSON.parse(toolContent(out));
    const bad = keysOf(read).filter((k) => FIELD.test(k));
    assert.deepEqual(bad, [], `${tool}: keys a person could be shown`);
  }
  // Values that were names: the AI's reason and the inputs it named, and the held reason.
  const ai = JSON.parse(toolContent(samples.get_ai_decision));
  const words = stringsOf(ai).filter((v) => FIELD.test(v) && !/^claude-|^0x/.test(v));
  assert.deepEqual(words, [], 'the AI feed has no key names in its words');
  assert.match(JSON.stringify(ai), /vs 20-day average/);
  assert.match(JSON.stringify(ai), /"decisions that changed the share":1/);
  assert.match(JSON.stringify(ai), /"calls that failed":1/);
  assert.match(JSON.stringify(ai), /call failed/);
  // plainKeys leaves values alone and walks arrays.
  assert.deepEqual(plainKeys([{ aB: { cD: 'eF' } }]), [{ 'a b': { 'c d': 'eF' } }]);
  // Every tool result the model reads goes through toolContent: no other JSON is handed to it.
  const src = readFileSync(new URL('./moaAgent.ts', import.meta.url), 'utf8');
  assert.equal((src.match(/JSON\.stringify\(/g) ?? []).length, 0, 'moaAgent.ts hands the model no JSON except through toolContent');
  // The rule the spread tool states names the plain key the model reads.
  assert.match(src, /whose vault part says "worth doing now": true/);
});

test('the plan card the model is told about is the one the app shows under its reply', () => {
  assert.match(planShown({ steps: [], missing: ['Which coin?'] }), /^Shown under your reply as a plan card with no steps yet, listing what is still needed \(Which coin\?\)/);
  assert.match(planShown({ steps: [{}], missing: [] }), /a button to hire it as an agent/);
  assert.match(planShown({ steps: [], missing: [] }), /^Nothing was shown/);
  for (const t of [planShown({ steps: [], missing: ['x'] }), planShown({ steps: [{}], missing: [] })]) assert.doesNotMatch(t, /plan panel|on the screen/);
});

test("Moa's opening lines go in as Moa's own turn, after a short opening turn; lines in a row become one turn", () => {
  const h = toApiHistory([
    { role: 'moa', text: '사용자가 보고 있는 화면: 트레이드' },
    { role: 'moa', text: '**비트코인은 오늘 비예요.** [the weather card shown under this line, computed by the app from live data: BTC rainy]' },
    { role: 'you', text: '이게 뭐하는 사이트야?' },
  ]);
  assert.deepEqual(h.map((x) => x.role), ['user', 'assistant', 'user']);
  assert.equal(h[0].content, OPENED);
  assert.match(h[1].content, /트레이드\n\n\*\*비트코인은 오늘 비예요\.\*\* \[the weather card/);
  assert.equal(h[2].content, '이게 뭐하는 사이트야?');
  // A conversation the user started: nothing is added.
  assert.deepEqual(toApiHistory([{ role: 'you', text: 'hi' }, { role: 'moa', text: 'a' }, { role: 'moa', text: 'b' }, { role: 'you', text: 'c' }]), [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'a\n\nb' }, { role: 'user', content: 'c' }]);
});

test("Moa AI's prompt: an objective against holding, cash as a position with a cost, no nudges toward cash, the limits as the code applies them", () => {
  assert.match(AI_SYSTEM, /do better than simply holding the coin, judged on risk-adjusted return after costs/);
  assert.match(AI_SYSTEM, /Cash is a position too: when the coin rises, every point of the budget not held is a gain missed/);
  assert.match(AI_SYSTEM, /tradeCostPct: what one side of a trade costs a follower .* for a trade of tradeCostAtUsd: a follower with the default \$100 budget moving the share by 25 points/);
  for (const nudge of [/hold less/, /change only for a reason/i, /risk comes off faster/, /unclear picture/]) assert.doesNotMatch(AI_SYSTEM, nudge);
  for (const constant of [/poolRoundTrip/, /poolDepth2pct/, /poolNet100/]) assert.doesNotMatch(AI_SYSTEM, constant, 'the fixed-size costs are not described: the model does not see them');
  assert.match(AI_SYSTEM, new RegExp(`raises the share at most ${STEP * 100} points per decision, lowers it at most ${CUT * 100} points per decision and ignores changes under ${BAND * 100} points`));
  assert.match(AI_SYSTEM, /never as a key \("vsMa20", "ret30dPct"\)/);
});

test("the follower's cost is the backtests' own side cost at the size one decision trades", () => {
  // No depth known: fee + the stated haircut, no impact.
  assert.deepEqual(followerCost(haircutModel()), { side: POOL_FEE + HAIRCUT, atUsd: 25 });
  assert.deepEqual(followerCost(exchangeModel()), { side: 0.001, atUsd: 25 });
  assert.equal(followerCost(null), null, 'no fill model: nothing is invented');
});

test('the browser reads the answer as it is written: text pieces by round, then the final result', async () => {
  const { askMoa } = await import('../src/moaClient.ts');
  const enc = new TextEncoder();
  const lines = [{ type: 'step', step: 'thinking' }, { type: 'text', round: 0, delta: 'Let me ' }, { type: 'text', round: 0, delta: 'check.' }, { type: 'step', step: 'market' }, { type: 'text', round: 1, delta: 'BTC is ' }, { type: 'ping' }, { type: 'text', round: 1, delta: '$59,400.' }, { type: 'done', result: { reply: 'BTC is $59,400.', executions: [] } }];
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(new ReadableStream({
    async start(c) { for (const l of lines) { c.enqueue(enc.encode(JSON.stringify(l) + '\n')); await new Promise((r) => setTimeout(r, 5)); } c.close(); },
  }), { status: 200 })) as typeof fetch;
  try {
    const steps: string[] = [];
    let shown: { round: number; text: string } | null = null;
    const seen: string[] = [];
    const res = await askMoa([{ role: 'you', text: 'btc?' }], (s) => steps.push(s), undefined, undefined, (round, delta) => {
      shown = !shown || shown.round !== round ? { round, text: delta } : { round, text: shown.text + delta };
      seen.push(shown.text);
    });
    assert.deepEqual(steps, ['thinking', 'market']);
    assert.deepEqual(seen, ['Let me ', 'Let me check.', 'BTC is ', 'BTC is $59,400.'], 'a new model call replaces the words before it');
    assert.equal(res.reply, 'BTC is $59,400.');
  } finally { globalThis.fetch = real; }
});
