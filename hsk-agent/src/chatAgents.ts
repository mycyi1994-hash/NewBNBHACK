// What Moa's chat may show and propose about the user's own hired agents, as pure functions (no screen, no network).
//  - mineSummary: the hired agents as the chat sees them. The money comes from portfolio.ts (agentRows, totalPnl),
//    the same numbers "My agents" shows; nothing is computed a second time here.
//  - checkChange: is a proposed change (amounts, pause, resume, pace) one the product really has, on an agent that
//    exists, inside what the hire sheet accepts? Code decides, never the model. The server runs it on what the
//    model asked for, and the browser runs it again on the card and again on Confirm, against the live agents.
//  - readAgentAsk: a fixed reader for the plain sentences ("듀얼 멈춰", "lower the basket's budget to $50"), so
//    these work with the AI off. It only reads; a change becomes a card the user confirms.
// The track's four words, as the product has them: position size = the agent's budget and amount per buy;
// trade frequency = the pace of a plan made in the chat (market agents decide on their own candles, which cannot be
// changed); risk appetite = pausing, a smaller budget, a calmer agent, or the vault's own stop-loss and limits (the
// owner's wallet); target assets = hiring the same agent on another coin (a new hire, through the hire sheet).
import { ASSETS, type Asset, type Every } from './intent.ts';
import { isWeightRule, ruleInterval, type RuleId } from './agents.ts';
import { intervalOf } from './spec.ts';
import { agentRows, totalPnl, type PriceOf } from './portfolio.ts';
import { budgetUsed, type HiredAgent, type Mode, type Status } from './runner.ts';
import { BUDGET_STEPS, PER_STEPS } from './hireSteps.ts';
import { parseVaultChange } from './chatOrders.ts';

/** The most the chat proposes: the top step of the hire sheet's own buttons. A larger amount is typed in the sheet. */
export const MAX_BUDGET = BUDGET_STEPS[BUDGET_STEPS.length - 1];
export const MAX_PER_BUY = PER_STEPS[PER_STEPS.length - 1];
/** An order under $1 is never sent (runner.ts), so an amount under it would stop the agent for good. */
export const MIN_USD = 1;
/** How many agents travel with one chat request. */
export const MINE_MAX = 12;

export type Checks = 'hour' | '4h' | 'day' | 'week';
export type MineKind = 'collect' | 'position' | 'weight' | 'plan';

export interface MineAgent {
  id: string;
  name: string;
  /** Other things the user may call it: its name in the other language, and its name without the coin. */
  aka?: string[];
  coin: Asset;
  /** The rule's id in the agent market; 'plan' for a plan made in the chat. */
  rule: string;
  kind: MineKind;
  mode: Mode;
  state: Status;
  budgetUsd: number;
  /** Null for an agent that holds a share of its budget: it has no amount per buy. */
  perBuyUsd: number | null;
  spentUsd: number;
  /** Coins held and what they are worth now. `atCost`: no price was read, so they are counted at what they cost. */
  holds: number;
  valueUsd: number;
  atCost: boolean;
  /** Null before the first fill, or while no price is read. Never zero in place of "not known". */
  pnlUsd: number | null;
  pnlPct: number | null;
  /** How often it looks: a market agent on its candles, a collect agent once a day, a plan at its own pace. */
  checks: Checks;
  /** Only a plan with a buying step can be told another pace. */
  paceEditable: boolean;
}
export interface MineSummary {
  /** No vault is connected: the agents only ask, nothing is sent. */
  demo: boolean;
  agents: MineAgent[];
  /** Over every hired agent, not only the ones listed. */
  total: { count: number; budgetUsd: number; spentUsd: number; valueUsd: number; pnlUsd: number | null; pnlPct: number | null };
}

const CHECKS: Record<'1d' | '4h' | '1h', Checks> = { '1d': 'day', '4h': '4h', '1h': 'hour' };
const cents = (v: number) => Math.round(v * 100) / 100;
/** One agent's facts apart from its money: kind, pace. */
function shapeOf(h: HiredAgent): Pick<MineAgent, 'rule' | 'kind' | 'checks' | 'paceEditable'> {
  if (h.source.type === 'custom') {
    const acc = h.source.plan.steps.find((s) => s.kind === 'accumulate' && s.asset === h.asset);
    return { rule: 'plan', kind: 'plan', checks: acc?.kind === 'accumulate' ? acc.every ?? 'day' : 'day', paceEditable: !!acc };
  }
  const rule = h.source.rule;
  if (h.source.kind === 'collect') return { rule, kind: 'collect', checks: 'day', paceEditable: false };
  // Moa AI sets a share every 4 hours; the other agents decide when a candle of their own interval closes.
  if (rule === 'aiPilot') return { rule, kind: 'weight', checks: '4h', paceEditable: false };
  return { rule, kind: isWeightRule(rule as RuleId) ? 'weight' : 'position', checks: CHECKS[h.spec ? intervalOf(h.spec) : ruleInterval(rule as RuleId)], paceEditable: false };
}

/**
 * The hired agents for the chat: each one's state and money, and the total. `names` gives an agent's name on screen
 * and what else the user may call it; `demo` says no vault is connected.
 */
export function mineSummary(hired: HiredAgent[], priceOf: PriceOf, now: number, names: (h: HiredAgent) => { name: string; aka?: string[] }, demo: boolean): MineSummary {
  const rows = agentRows(hired, priceOf, now);
  const tp = totalPnl(rows);
  const agents = rows.map((r): MineAgent => {
    const shape = shapeOf(r.h);
    return {
      id: r.h.id, ...names(r.h), coin: r.h.asset, ...shape, mode: r.h.mode, state: r.status,
      budgetUsd: r.h.budgetUsd, perBuyUsd: shape.kind === 'weight' ? null : r.h.perBuyUsd, spentUsd: cents(budgetUsed(r.h)),
      holds: r.qty, valueUsd: cents(r.coins), atCost: r.atCost, pnlUsd: r.pnl === undefined ? null : cents(r.pnl), pnlPct: r.pnlPct ?? null,
    };
  });
  const sum = (f: (a: MineAgent) => number) => cents(agents.reduce((s, a) => s + f(a), 0));
  return {
    demo, agents: agents.slice(0, MINE_MAX),
    total: { count: agents.length, budgetUsd: sum((a) => a.budgetUsd), spentUsd: sum((a) => a.spentUsd), valueUsd: sum((a) => a.valueUsd), pnlUsd: tp ? cents(tp.usd) : null, pnlPct: tp?.pct ?? null },
  };
}

/* ---------- the summary as it arrives at the server: only known fields, sane values ---------- */

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pick = <T extends string>(v: unknown, of: readonly T[]): T | undefined => of.find((x) => x === v);

/** What the browser sent about the user's agents, cleaned. Null when it is not a summary. An agent with a field missing is dropped. */
export function cleanMine(x: unknown): MineSummary | null {
  const m = x as Partial<MineSummary> | null;
  if (!m || typeof m !== 'object' || !Array.isArray(m.agents)) return null;
  const agents: MineAgent[] = [];
  for (const raw of m.agents.slice(0, MINE_MAX)) {
    const a = (raw ?? {}) as Partial<MineAgent>;
    const id = text(a.id, 40), name = text(a.name, 60);
    const coin = pick(a.coin, ASSETS), kind = pick(a.kind, ['collect', 'position', 'weight', 'plan'] as const), mode = pick(a.mode, ['ask', 'auto'] as const);
    const state = pick(a.state, ['paused', 'confirm', 'done', 'working', 'waiting'] as const), checks = pick(a.checks, ['hour', '4h', 'day', 'week'] as const);
    const budgetUsd = num(a.budgetUsd), spentUsd = num(a.spentUsd), holds = num(a.holds), valueUsd = num(a.valueUsd);
    if (!id || !name || !coin || !kind || !mode || !state || !checks || budgetUsd === null || spentUsd === null || holds === null || valueUsd === null) continue;
    if (agents.some((b) => b.id === id)) continue;
    agents.push({
      id, name, coin, rule: text(a.rule, 24) || 'plan', kind, mode, state, budgetUsd, perBuyUsd: kind === 'weight' ? null : num(a.perBuyUsd), spentUsd, holds, valueUsd, atCost: a.atCost === true,
      pnlUsd: num(a.pnlUsd), pnlPct: num(a.pnlPct), checks, paceEditable: kind === 'plan' && a.paceEditable === true,
    });
  }
  const t = (m.total ?? {}) as Partial<MineSummary['total']>;
  const sum = (f: (a: MineAgent) => number) => cents(agents.reduce((s, a) => s + f(a), 0));
  return {
    demo: m.demo !== false, agents,
    total: { count: Math.max(agents.length, Math.min(100, Math.floor(num(t.count) ?? 0))), budgetUsd: num(t.budgetUsd) ?? sum((a) => a.budgetUsd), spentUsd: num(t.spentUsd) ?? sum((a) => a.spentUsd), valueUsd: num(t.valueUsd) ?? sum((a) => a.valueUsd), pnlUsd: num(t.pnlUsd), pnlPct: num(t.pnlPct) },
  };
}

/* ---------- a proposed change, checked by code ---------- */

/** What can be asked for. `agent` is a hired agent's id; 'all' only for pause and resume. */
export type AgentChange =
  | { action: 'amounts'; agent: string; budgetUsd?: number; perBuyUsd?: number }
  | { action: 'pause' | 'resume'; agent: string }
  /** Delete one hired agent. It sells nothing: coins it bought stay in the vault. One agent at a time, never 'all'. */
  | { action: 'remove'; agent: string }
  | { action: 'pace'; agent: string; every: Every };
/** One line of "before → after". Money in USD; a state is 'running' or 'paused'; a pace is hour, day or week. */
export type Diff =
  | { id: string; name: string; what: 'budget' | 'perBuy'; from: number; to: number }
  | { id: string; name: string; what: 'state'; from: 'running' | 'paused'; to: 'running' | 'paused' | 'removed' }
  | { id: string; name: string; what: 'pace'; from: Checks; to: Every };
/** True things the card says under the difference. */
export type ChangeNote = 'asks' | 'auto' | 'spentOver' | 'mayRebalance' | 'dropsAsk' | 'keepsCoins' | 'autoStops';
export type Refusal =
  | 'none' | 'unknown' | 'badAction' | 'noAmount' | 'badAmount' | 'tooSmall' | 'tooBig' | 'budgetUnderBuy' | 'buyOverBudget' | 'noPerBuy'
  | 'same' | 'paused' | 'notPaused' | 'done' | 'noneRunning' | 'nonePaused' | 'fixedPace' | 'badPace';
export type Checked =
  | { ok: true; change: AgentChange; diffs: Diff[]; notes: ChangeNote[]; /** The amounts after an 'amounts' change. */ to?: { perBuyUsd: number; budgetUsd: number } }
  | { ok: false; why: Refusal; agent?: MineAgent; /** The limit a refused amount ran into. */ limit?: number };

const usd = (v: unknown): number | undefined | null => (v === undefined || v === null ? undefined : typeof v === 'number' && Number.isFinite(v) && v > 0 ? cents(v) : null);
const EVERY: readonly Every[] = ['hour', 'day', 'week'];

/** Checks one proposed change against the agents as they are now. Nothing is changed here. */
export function checkChange(raw: unknown, mine: MineAgent[]): Checked {
  const x = (raw ?? {}) as { action?: unknown; agent?: unknown; budgetUsd?: unknown; perBuyUsd?: unknown; every?: unknown };
  if (!mine.length) return { ok: false, why: 'none' };
  const id = typeof x.agent === 'string' ? x.agent : '';

  if (x.action === 'pause' || x.action === 'resume') {
    const pause = x.action === 'pause';
    const asked = id === 'all' ? mine : mine.filter((a) => a.id === id);
    if (!asked.length) return { ok: false, why: 'unknown' };
    const fit = asked.filter((a) => (pause ? a.state !== 'paused' && a.state !== 'done' : a.state === 'paused'));
    if (!fit.length) return id === 'all' ? { ok: false, why: pause ? 'noneRunning' : 'nonePaused' } : { ok: false, why: !pause ? 'notPaused' : asked[0].state === 'done' ? 'done' : 'paused', agent: asked[0] };
    const notes: ChangeNote[] = pause ? (fit.some((a) => a.state === 'confirm') ? ['dropsAsk'] : []) : [fit.some((a) => a.mode === 'auto') ? 'auto' : 'asks'];
    return { ok: true, change: { action: x.action, agent: id }, diffs: fit.map((a) => ({ id: a.id, name: a.name, what: 'state', from: pause ? 'running' : 'paused', to: pause ? 'paused' : 'running' })), notes };
  }

  const a = mine.find((m) => m.id === id);
  if (!a) return { ok: false, why: 'unknown' };

  // Deleting takes the agent off the list (and off the server when it is on auto). Nothing is sold.
  if (x.action === 'remove') {
    return { ok: true, change: { action: 'remove', agent: a.id }, diffs: [{ id: a.id, name: a.name, what: 'state', from: a.state === 'paused' || a.state === 'done' ? 'paused' : 'running', to: 'removed' }], notes: a.mode === 'auto' ? ['keepsCoins', 'autoStops'] : ['keepsCoins'] };
  }

  if (x.action === 'amounts') {
    const b = usd(x.budgetUsd), p = usd(x.perBuyUsd);
    if (b === null || p === null) return { ok: false, why: 'badAmount', agent: a };
    if (b === undefined && p === undefined) return { ok: false, why: 'noAmount', agent: a };
    // An agent that holds a share of its budget has no amount per buy: the budget is the only amount.
    if (a.perBuyUsd === null && p !== undefined && b === undefined) return { ok: false, why: 'noPerBuy', agent: a };
    const budget = b ?? a.budgetUsd, per = a.perBuyUsd === null ? budget : p ?? a.perBuyUsd;
    if (budget < MIN_USD || per < MIN_USD) return { ok: false, why: 'tooSmall', agent: a, limit: MIN_USD };
    if (budget > MAX_BUDGET) return { ok: false, why: 'tooBig', agent: a, limit: MAX_BUDGET };
    if (a.perBuyUsd !== null && per > MAX_PER_BUY) return { ok: false, why: 'tooBig', agent: a, limit: MAX_PER_BUY };
    if (budget < per) return p !== undefined && b === undefined ? { ok: false, why: 'buyOverBudget', agent: a, limit: budget } : { ok: false, why: 'budgetUnderBuy', agent: a, limit: per };
    const diffs: Diff[] = [];
    if (budget !== a.budgetUsd) diffs.push({ id: a.id, name: a.name, what: 'budget', from: a.budgetUsd, to: budget });
    if (a.perBuyUsd !== null && per !== a.perBuyUsd) diffs.push({ id: a.id, name: a.name, what: 'perBuy', from: a.perBuyUsd, to: per });
    if (!diffs.length) return { ok: false, why: 'same', agent: a };
    const notes: ChangeNote[] = [a.mode === 'auto' ? 'auto' : 'asks'];
    if (budget < a.spentUsd) notes.push('spentOver');
    if (a.kind === 'weight' && budget !== a.budgetUsd && a.holds > 0) notes.push('mayRebalance');
    return { ok: true, change: { action: 'amounts', agent: a.id, ...(b !== undefined ? { budgetUsd: b } : {}), ...(p !== undefined && a.perBuyUsd !== null ? { perBuyUsd: p } : {}) }, diffs, notes, to: { perBuyUsd: per, budgetUsd: budget } };
  }

  if (x.action === 'pace') {
    const every = pick(x.every, EVERY);
    if (!every) return { ok: false, why: 'badPace', agent: a };
    // A market agent decides on its own candles and a collect agent buys once a day: there is no pace to set.
    if (!a.paceEditable) return { ok: false, why: 'fixedPace', agent: a };
    if (a.checks === every) return { ok: false, why: 'same', agent: a };
    return { ok: true, change: { action: 'pace', agent: a.id, every }, diffs: [{ id: a.id, name: a.name, what: 'pace', from: a.checks, to: every }], notes: [a.mode === 'auto' ? 'auto' : 'asks'] };
  }
  return { ok: false, why: 'badAction', agent: a };
}

/** "Hire the same agent on another coin": which rule on which coin, or why not. The market list decides whether it exists. */
export type CoinAsk = { ok: true; rule: string; coin: Asset; from: MineAgent } | { ok: false; why: 'unknown' | 'plan' | 'made' | 'notTradable' | 'sameCoin'; agent?: MineAgent };
export function checkCoin(agentId: unknown, coin: unknown, mine: MineAgent[]): CoinAsk {
  const a = mine.find((m) => m.id === agentId);
  if (!a) return { ok: false, why: 'unknown' };
  const c = pick(typeof coin === 'string' ? coin.toUpperCase() : coin, ASSETS);
  // The vault trades only the coins that have an HSKSwap pool.
  if (!c) return { ok: false, why: 'notTradable', agent: a };
  if (a.kind === 'plan') return { ok: false, why: 'plan', agent: a };
  if (a.rule === 'made') return { ok: false, why: 'made', agent: a };
  if (c === a.coin) return { ok: false, why: 'sameCoin', agent: a };
  return { ok: true, rule: a.rule, coin: c, from: a };
}

/* ---------- the fixed reader: plain sentences about my agents, no AI ---------- */

export type AgentAsk =
  | { k: 'show' }
  | { k: 'change'; change: AgentChange }
  /** Several agents fit and the words name none: ask which. */
  | { k: 'which'; change: AgentChange; among: MineAgent[] }
  | { k: 'coin'; agent: string; coin: string }
  /** "Do ETH too" with several agents and none named: ask which one to hire on that coin as well. */
  | { k: 'coinWhich'; coin: string; among: MineAgent[] }
  | { k: 'careful'; agent?: string };

const flat = (s: string) => s.toLowerCase().replace(/[\s·\-_.'’]/g, '');
const COIN_WORDS: [RegExp, string][] = [[/(btc|bitcoin|비트코인|비트)/i, 'BTC'], [/(eth|ether(?:eum)?|이더리움|이더)/i, 'ETH'], [/hsk/i, 'HSK'], [/(\bsol\b|solana|솔라나)/i, 'SOL'], [/(xrp|리플)/i, 'XRP'], [/\bbnb\b/i, 'BNB'], [/(doge|도지)/i, 'DOGE']];
/** Every way an agent may be named in a sentence, longest first: its names, and its name without the coin. */
function namesOf(a: MineAgent): string[] {
  const out = new Set<string>();
  for (const n of [a.name, ...(a.aka ?? [])]) {
    out.add(flat(n));
    const nick = n.replace(new RegExp(`^\\s*${a.coin}\\s+`, 'i'), '');
    if (nick !== n) out.add(flat(nick));
    // The last word of a Korean name stands for it too ("바구니" for "든든 바구니").
    const last = nick.trim().split(/\s+/).pop() ?? '';
    if (last !== nick.trim() && /^[가-힣]{3,}$/.test(last)) out.add(last);
  }
  return [...out].filter((n) => n.length >= 2).sort((x, y) => y.length - x.length);
}
/** The hired agents a sentence names. A coin in the sentence narrows several agents of the same name. */
export function agentsNamed(q: string, mine: MineAgent[]): MineAgent[] {
  const f = flat(q);
  const full = mine.filter((a) => f.includes(flat(a.name)) || (a.aka ?? []).some((n) => f.includes(flat(n))));
  if (full.length) return full;
  const some = mine.filter((a) => namesOf(a).some((n) => f.includes(n)));
  if (some.length < 2) return some;
  const coins = COIN_WORDS.filter(([re]) => re.test(q)).map(([, c]) => c);
  const narrowed = some.filter((a) => coins.includes(a.coin));
  return narrowed.length ? narrowed : some;
}

const NUM = '(\\d[\\d,]*(?:\\.\\d+)?)';
const MONEY = new RegExp(`(?:\\$\\s?${NUM})|(?:${NUM}\\s?(?:달러|불|usdt|usd|dollars?|\\$))`, 'i');
const amountIn = (q: string) => { const m = MONEY.exec(q); const v = m ? Number((m[1] ?? m[2]).replace(/,/g, '')) : NaN; return v > 0 ? v : undefined; };
/** The vault's own settings (limits, stop-loss, lock) are read elsewhere (chatOrders.ts) and signed by the owner's wallet. */
const VAULT_SETTING = /(한도|limit|손절|stop.?loss|잠가|잠궈|잠금|\block\b|unlock)/i;
const BUDGET_WORDS = /(예산|budget|맡긴\s?돈)/i;
const PER_WORDS = /(한\s?번에|1회|회당|매번|per buy|each buy|a buy|each time|per trade)/i;
const SIZE_VERBS = /(줄여|늘려|낮춰|낮추|올려|바꿔|맞춰|lower|raise|reduce|increase|cut|trim|set|change)/i;
const DELETE_WORDS = /(삭제|지워|지우|없애|해고|\bdelete\b|\bremove\b|\bfire\b|get rid of)/i;
/** "Delete the chat" is about the conversation, not about an agent. */
const TALK_WORDS = /(대화|채팅|기록|메시지|chat|history|conversation|messages?)/i;
const AGENT_WORDS = /(에이전트|봇|agents?|bots?)/i;
const RESUME_WORDS = /(다시\s?켜|다시\s?시작|다시\s?일|재개|다시\s?돌려|resume|restart|unpause|(?:start|run|turn)\b.{0,24}\b(?:again|back on))/i;
const PAUSE_WORDS = /(멈춰|멈추|중지|정지|그만해|그만\s?둬|그만하|\bpause\b|stop (?:the |my |all )?(?:agents?|bots?))/i;
const PACE: [RegExp, Every][] = [
  [/(한\s?시간(?:에 한\s?번|마다)|매\s?시간|시간마다|hourly|every hour|once an hour)/i, 'hour'],
  [/(일주일(?:에 한\s?번|마다)|매주|주\s?1회|주에 한\s?번|weekly|every week|once a week)/i, 'week'],
  [/(하루(?:에 한\s?번|마다)|매일|하루 한\s?번|daily|every day|once a day)/i, 'day'],
];
/** "Trade less often" without an exact pace: one step slower (or faster) than the agent's own, where it has one. */
const LESS_OFTEN = /(덜\s?자주|자주\s?(?:말고|하지\s?말)|천천히\s?(?:거래|사)|less (?:often|frequently)|trade less|fewer trades|not so often)/i;
const MORE_OFTEN = /(더\s?자주|좀\s?자주|more (?:often|frequently)|trade more)/i;
const PACES: Every[] = ['hour', 'day', 'week'];
/** The next pace in the asked direction; a pace that is not one of the three (a 4-hour candle) has no step, and stays. */
export function paceStep(from: Checks, dir: 'less' | 'more'): Every {
  const i = PACES.indexOf(from as Every);
  if (i < 0) return dir === 'less' ? 'week' : 'hour';
  return PACES[Math.max(0, Math.min(PACES.length - 1, i + (dir === 'less' ? 1 : -1)))];
}
const COIN_TO = /((?:으로|로)\s*(?:바꿔|바꾸|옮겨|갈아|해\s?줘)|\b(?:switch|move|change)\b.{0,30}\bto\b|\binstead\b|대신)/i;
/** A wish to take less risk ("더 조심스럽게"), not a question about what to watch out for ("조심할 점이 뭐야?"). */
const CAREFUL_WORDS = /(조심스럽게|조심스레|조심해서|조심하게|더 조심|안전하게|더 안전|덜 위험|위험.{0,6}(?:줄여|낮춰|낮게)|보수적으로|(?:more|be) careful|safer|less risk|lower (?:the )?risk|more conservative|more cautious)/i;

const SHOW_WORDS = /(내\s?에이전트|에이전트.{0,8}(?:어때|어떄|현황|상태|보여|뭐 해)|my agents?|how (?:are|is) (?:my|the) (?:agents?|bots?)|show .{0,12}agents?|what do i (?:hold|have|own)|my positions?|내\s?포지션|뭐\s?들고|얼마\s?벌)/i;

/** "Switch the chart to ETH" is about the screen, not about an agent. */
const SCREEN_WORDS = /(차트|chart|화면|screen|시장|market|언어|language)/i;
const LOOK_WORDS = /(봐|보게|보면|확인|체크|한\s?번만|check|look|only once|just once)/i;

/** The coin a change points to: the one before "로 바꿔" or after "to", not one that is part of an agent's name. */
function coinTo(q: string): string | undefined {
  const all = '(btc|bitcoin|비트코인|비트|eth|ethereum|ether|이더리움|이더|hsk|sol|solana|솔라나|xrp|리플|bnb|doge|도지)';
  const m = new RegExp(`${all}\\s*(?:으로|로)`, 'i').exec(q) ?? new RegExp(`\\b(?:to|on|into)\\s+${all}\\b`, 'i').exec(q);
  return m ? COIN_WORDS.find(([re]) => re.test(m[1]))?.[1] : undefined;
}

/** The coin a sentence adds ("ETH도 같이 봐줘", "do it on ETH too"): the one right before "도", or after "also on". */
function coinAlso(q: string): string | undefined {
  const all = '(btc|bitcoin|비트코인|비트|eth|ethereum|ether|이더리움|이더|hsk|sol|solana|솔라나|xrp|리플|bnb|doge|도지)';
  const m = new RegExp(`${all}\\s*도\\s*(?:같이|함께)?\\s*(?:봐|보|해|사|거래|맡|돌려|굴려)`, 'i').exec(q)
    ?? new RegExp(`\\b(?:also|too)\\b.{0,24}\\b(?:on|for|with|into)\\s+${all}\\b`, 'i').exec(q)
    ?? new RegExp(`\\b(?:on|for|with)\\s+${all}\\s+(?:too|as well)\\b`, 'i').exec(q);
  return m ? COIN_WORDS.find(([re]) => re.test(m[1]))?.[1] : undefined;
}

/**
 * Reads a sentence about the user's hired agents. `last` is the agent the conversation was last about, used when the
 * sentence names none. Undefined when the sentence is not one of these (it then goes to the AI, or to other readers).
 */
export function readAgentAsk(q: string, mine: MineAgent[], last?: string): AgentAsk | undefined {
  if (!mine.length || VAULT_SETTING.test(q)) return undefined;
  const named = agentsNamed(q, mine);
  const about = last ? mine.find((a) => a.id === last) : undefined;
  /** The one agent a change is for: the one named, the one talked about last, or the only one there is. */
  const one = (change: (id: string) => AgentChange, fits: (a: MineAgent) => boolean = () => true): AgentAsk => {
    if (named.length === 1) return { k: 'change', change: change(named[0].id) };
    // The agent the talk was about is the one meant, even when the change does not fit it: the check then says why.
    if (!named.length && about) return { k: 'change', change: change(about.id) };
    const pool = (named.length ? named : mine).filter(fits);
    if (pool.length === 1) return { k: 'change', change: change(pool[0].id) };
    // None fits: the check itself says why, for the first one asked about.
    if (!pool.length) return { k: 'change', change: change((named[0] ?? mine[0]).id) };

    return { k: 'which', change: change(pool[0].id), among: pool };
  };

  const amount = amountIn(q);
  if (amount !== undefined && (BUDGET_WORDS.test(q) || PER_WORDS.test(q) || (SIZE_VERBS.test(q) && named.length > 0))) {
    const per = PER_WORDS.test(q) && !BUDGET_WORDS.test(q);
    return one((id) => ({ action: 'amounts', agent: id, ...(per ? { perBuyUsd: amount } : { budgetUsd: amount }) }));
  }
  // Deleting is for one agent that the words point to: named, the one talked about, or the only one. Never all.
  if (DELETE_WORDS.test(q) && !TALK_WORDS.test(q) && (named.length > 0 || AGENT_WORDS.test(q) || !!about)) {
    return one((id) => ({ action: 'remove', agent: id }));
  }
  if (RESUME_WORDS.test(q)) {

    if (named.length === 1) return { k: 'change', change: { action: 'resume', agent: named[0].id } };
    if (!named.length && about?.state === 'paused') return { k: 'change', change: { action: 'resume', agent: about.id } };
    const paused = (named.length ? named : mine).filter((a) => a.state === 'paused');
    return { k: 'change', change: { action: 'resume', agent: paused.length === 1 ? paused[0].id : named.length ? named[0].id : 'all' } };
  }
  if (PAUSE_WORDS.test(q) || (named.length > 0 && /(\bstop\b|\bhalt\b|꺼)/i.test(q))) {
    return { k: 'change', change: { action: 'pause', agent: named.length === 1 ? named[0].id : 'all' } };
  }
  const pace = PACE.find(([re]) => re.test(q))?.[1];
  // "매일 10달러씩 사줘" is a new plan, not a pace: a pace has no amount, and names an agent or says "look".
  if (pace && amount === undefined && (named.length > 0 || LOOK_WORDS.test(q))) {
    return one((id) => ({ action: 'pace', agent: id, every: pace }), (a) => a.paceEditable);
  }
  // "Less often" / "more often": a step from the agent's own pace. Only a plan has one; for the others the check says
  // so, with the nearest real things.
  const freq = amount === undefined && !pace ? (LESS_OFTEN.test(q) ? 'less' : MORE_OFTEN.test(q) ? 'more' : undefined) : undefined;
  if (freq) return one((id) => ({ action: 'pace', agent: id, every: paceStep(mine.find((a) => a.id === id)?.checks ?? 'day', freq) }), (a) => a.paceEditable);
  const coin = COIN_TO.test(q) && !SCREEN_WORDS.test(q) ? coinTo(q) : undefined;
  if (coin) {
    const from = named.length === 1 ? named[0] : !named.length && about ? about : (named.length ? named : mine).length === 1 ? (named[0] ?? mine[0]) : undefined;
    // With several agents and none named, the coin alone does not say which one: left to the AI or to a question.
    if (from) return { k: 'coin', agent: from.id, coin };
  }
  // "ETH too": the same agent on another coin as well (a new hire; the old one keeps running). Several agents and
  // none named or talked about: ask which.
  const also = !SCREEN_WORDS.test(q) ? coinAlso(q) : undefined;
  if (also) {
    const from = named.length === 1 ? named[0] : !named.length && about ? about : (named.length ? named : mine).length === 1 ? (named[0] ?? mine[0]) : undefined;
    return from ? { k: 'coin', agent: from.id, coin: also } : { k: 'coinWhich', coin: also, among: named.length ? named : mine };
  }
  if (CAREFUL_WORDS.test(q)) return { k: 'careful', agent: named.length === 1 ? named[0].id : !named.length && about ? about.id : mine.length === 1 ? mine[0].id : undefined };
  if (SHOW_WORDS.test(q)) return { k: 'show' };
  return undefined;
}

/* ---------- a request with several parts: each part read, none dropped ---------- */

/** One part of a request: about an agent (read above), about the vault's own settings (chatOrders.ts), or neither. */
export type AskPart = { k: 'agent'; ask: AgentAsk; text: string } | { k: 'vault'; text: string } | { k: 'other'; text: string };
/**
 * Where a request splits into parts: commas, "and", "그리고", and a Korean verb joined by -고 or -면서 ("5달러만 쓰고,
 * 덜 자주…", "손절 걸고 ETH도…"). A word that merely ends in 고 (최고) can split too; a part that is read as nothing is
 * said back as "not done", never acted on.
 */
const SPLIT = /\s*(?:[,，;]|\s(?:and then|and also|and|also|then)\s|그리고(?:\s?나서)?|(?<=[가-힣])(?:고|면서)(?=[\s,]))\s*/i;
export const clausesOf = (q: string): string[] => q.split(SPLIT).map((x) => x.trim()).filter((x) => x.length >= 2);

/**
 * The parts of a request that has more than one, in order. Empty when it has one (then the sentence is read whole).
 * A part that only names an agent belongs to the next one ("듀얼, 멈춰"), and an agent named in one part is the one
 * meant by the next parts that name none.
 */
export function readParts(q: string, mine: MineAgent[], last?: string): AskPart[] {
  const raw = clausesOf(q);
  if (raw.length < 2) return [];
  const cs: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (i < raw.length - 1 && agentsNamed(c, mine).length > 0 && !parseVaultChange(c) && !readAgentAsk(c, mine)) { raw[i + 1] = `${c} ${raw[i + 1]}`; continue; }
    cs.push(c);
  }
  if (cs.length < 2) return [];
  let about = last;
  return cs.map((c): AskPart => {
    if (parseVaultChange(c)) return { k: 'vault', text: c };
    const named = agentsNamed(c, mine);
    if (named.length === 1) about = named[0].id;
    const ask = readAgentAsk(c, mine, about);
    if (!ask) return { k: 'other', text: c };
    if (ask.k === 'change' && ask.change.agent !== 'all') about = ask.change.agent;
    else if (ask.k === 'coin') about = ask.agent;
    return { k: 'agent', ask, text: c };
  });
}
