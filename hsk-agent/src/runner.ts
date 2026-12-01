// A hired agent's working rules, as pure functions: what it holds, what it wants to do next, and the
// one-word state the bar shows. Two ways of working, chosen in the hire sheet:
//  - "ask": the app calls decide() on a timer while it is open, and every order waits for the user's OK;
//  - "auto": the server calls the same decide() on its own timer and sends the order at once, app open or not.
// Either way the order goes to the owner's vault, which enforces the owner's limits again.
import type { Asset, Every, Plan } from './intent.ts';
import { ruleInterval, type Agent, type RuleId } from './agents.ts';
import { intervalOf, type MadeSpec } from './spec.ts';
import { makeJournal, noteWithHash, type Decision as RuleDecision, type Journal } from './journal.ts';
import type { SharedRef } from './share.ts';

export type Mode = 'ask' | 'auto';

export const DAY = 86_400_000;
const HOUR = 3_600_000;
const PERIOD = { hour: HOUR, day: DAY, week: 7 * DAY } as const;
const TINY = 1e-12;

export type Side = 'buy' | 'sell';
export type Why =
  /** `held`: what it already holds at cost when this buy tops it up toward its budget (absent on the first buy). */
  | { k: 'signalOn'; held?: number }
  | { k: 'signalOff' }
  | { k: 'weight'; pct: number }
  | { k: 'daily'; mult: number }
  | { k: 'plan' }
  | { k: 'stop'; pct: number; key: string }
  | { k: 'take'; pct: number; key: string };
/**
 * `dayLimit`: the vault's daily limit is used up for today. `afterStop`: the vault's stop-loss sold the coin, and the
 * agent decides again at its next scheduled check (`until`, ms).
 */
export type SkipWhy = { k: 'belowMa' } | { k: 'tooSmall' } | { k: 'overMax'; max: number } | { k: 'dayLimit' } | { k: 'afterStop'; until: number };
/** `journal`: the inputs the order was decided on and their keccak256 hash, which goes in the trade's on-chain note. */
export interface Order { id: string; at: number; side: Side; usd?: number; qty?: number; why: Why; journal?: Journal }
/**
 * `paper`: a demo fill (round 10, team S). No vault is connected, so nothing was sent: the order the user approved is
 * recorded at the pool price read then, less the pool fee (`paperFill`), so the row, the ring and Moa show a position
 * and its result, marked "모의" everywhere. It never has a transaction, the server never keeps one (server/api.ts
 * cleanAgent), and the app drops them once a real vault is connected (App.tsx).
 */
export interface Fill { at: number; side: Side; usd: number; qty: number; txHash?: string; explorerUrl?: string; paper?: true }
export interface Amounts { perBuyUsd: number; budgetUsd: number }
/** What the hire sheet hands back: the amounts and how the agent should work. */
/** `id`: the hired agent's id, chosen before hiring so the vault's per-agent settings (budget, creator) can name it. */
/** `venue`: 'cex' when the hire sheet was opened for the exchange (then the mode is always 'auto'). */
export interface HireChoice extends Amounts { mode: Mode; id?: string; venue?: 'cex' }
export type LogEvent =
  | { at: number; k: 'hired'; to: Amounts }
  | { at: number; k: 'asked'; order: Order }
  | { at: number; k: 'filled'; orderId: string; fill: Fill }
  | { at: number; k: 'declined'; orderId: string }
  | { at: number; k: 'failed'; orderId: string; reason: string; demo?: boolean }
  | { at: number; k: 'expired'; orderId: string }
  | { at: number; k: 'skipped'; why: SkipWhy }
  | { at: number; k: 'paused' }
  | { at: number; k: 'resumed' }
  | { at: number; k: 'changed'; from: Amounts; to: Amounts }
  /** A plan's buying pace was changed by its owner. */
  | { at: number; k: 'paced'; from: Every; to: Every };

export type Source =
  | { type: 'market'; agentId: string; kind: 'position' | 'collect'; rule: RuleId; base: string }
  | { type: 'custom'; goal: string; plan: Plan };

export interface HiredAgent extends Amounts {
  id: string;
  createdAt: number;
  source: Source;
  asset: Asset;
  mode: Mode;
  /**
   * Where it trades. Absent: on HSKSwap, from the owner's vault (every agent until now). 'cex': on HashKey Global,
   * with the owner's own exchange key, through the server's bounded orders (server/cexTrade.ts); only on auto.
   */
  venue?: 'cex';
  /** The rule of an agent the user made, carried along so the server can run it without the browser. */
  spec?: MadeSpec;
  /** Someone else made it and shared it: who, and the fee they ask (paid by the vault only if its owner approved it). */
  shared?: SharedRef;
  paused: boolean;
  /** Why the server paused it, when it was not the owner: 'moved' = the wallet moved to a new vault. Gone once resumed. */
  pausedWhy?: 'moved';
  pending?: Order;
  /** Last time a collect or plan buy was asked, filled, skipped or declined. */
  lastRunAt?: number;
  /** Position agents asking first: the side the user declined, so it does not ask again until the signal flips. */
  declined?: Side;
  /**
   * On auto, after the vault's stop-loss sold its coin ('stop') or after an order the vault or exchange refused
   * ('failed'): no order before `until`, the agent's next scheduled check (nextCheck), and then it decides afresh.
   */
  rest?: { until: number; why: 'stop' | 'failed' };
  /** Plan guards (stop-loss, take-profit) that already fired. */
  fired: string[];
  fills: Fill[];
  log: LogEvent[];
}

export type Signal = (
  | { kind: 'position'; live: boolean }
  /** A weight agent: the share of its budget it wants in the coin now, the band it rebalances on, and the coin's price. */
  | { kind: 'weight'; target: number; band: number; price: number }
  | { kind: 'collect'; mult: number }
  | { kind: 'custom'; price?: number }
) & { decision?: RuleDecision; price?: number };
export type Decision =
  | { type: 'order'; order: Omit<Order, 'id' | 'at'> }
  | { type: 'skip'; why: SkipWhy }
  | { type: 'cancel' }
  | { type: 'idle'; clearDeclined?: boolean };

const cents = (v: number) => Math.floor(v * 100 + 1e-9) / 100;

/** Coins held, money spent on buys, money back from sells, and the average cost of what is left. */
export function book(h: Pick<HiredAgent, 'fills'>) {
  let qty = 0, basis = 0, spent = 0, proceeds = 0;
  for (const f of h.fills) {
    if (f.side === 'buy') { qty += f.qty; basis += f.usd; spent += f.usd; continue; }
    const share = qty > TINY ? Math.min(1, f.qty / qty) : 1;
    basis -= basis * share;
    qty = Math.max(0, qty - f.qty);
    proceeds += f.usd;
  }
  return { qty: qty > TINY ? qty : 0, basis, spent, proceeds, avg: qty > TINY ? basis / qty : undefined };
}

/** Whether any of the agent's fills is a demo fill (`Fill.paper`): its position and result are "모의". */
export const hasPaper = (h: Pick<HiredAgent, 'fills'>) => h.fills.some((f) => f.paper);
/**
 * A demo fill for an approved order: at the pool price read now, paying the pool fee (price impact is left out and the
 * fill says "모의"). A buy spends the order's USDT; a sell sells the order's coins, never more than the agent holds.
 * Undefined without a price or an amount: then nothing is recorded as filled.
 */
export function paperFill(h: Pick<HiredAgent, 'fills'>, o: Pick<Order, 'side' | 'usd' | 'qty'>, price: number | undefined, at: number, fee: number): Fill | undefined {
  if (!(price !== undefined && price > 0)) return undefined;
  if (o.side === 'buy') {
    const usd = o.usd ?? 0;
    return usd > 0 ? { at, side: 'buy', usd, qty: (usd * (1 - fee)) / price, paper: true } : undefined;
  }
  const qty = Math.min(o.qty ?? 0, book(h).qty);
  return qty > 0 ? { at, side: 'sell', usd: qty * price * (1 - fee), qty, paper: true } : undefined;
}

/**
 * Two meanings of "budget", one per kind of agent:
 *  - an agent that spends its budget once (a collect agent, a plan from the chat): every buy counts, until it is used up;
 *  - an agent that goes in and out, or holds a share (in/out and weight agents, Moa AI): the budget is the most it may
 *    hold at cost. A sale frees what it cost, so it can buy again the next time its rule says so.
 */
export const spendsOnce = (h: Pick<HiredAgent, 'source'>) => h.source.type === 'custom' || h.source.kind === 'collect';
/** How much of the budget is in use now: everything bought (spends once), or what it holds at cost (the others). */
export const budgetUsed = (h: Pick<HiredAgent, 'source' | 'fills'>) => (spendsOnce(h) ? book(h).spent : book(h).basis);
export const leftToSpend = (h: HiredAgent) => Math.max(0, h.budgetUsd - budgetUsed(h));

/**
 * When the agent decides next after `at` (UTC): the close of its next candle (daily, 4-hour or hourly), the first day of
 * the next month for the basket (checked once a month), the next 4-hour candle for Moa AI, or a plan's next buying period.
 */
export function nextCheck(h: Pick<HiredAgent, 'source' | 'spec' | 'asset'>, at: number): number {
  if (h.source.type === 'custom') { const acc = accumulateStep(h); return at + PERIOD[acc?.kind === 'accumulate' ? acc.every ?? 'day' : 'day']; }
  const rule = h.source.rule;
  if (rule === 'basket') { const d = new Date(at); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); }
  const iv = h.spec ? intervalOf(h.spec) : rule === 'aiPilot' ? '4h' : ruleInterval(rule);
  const step = iv === '1h' ? HOUR : iv === '4h' ? 4 * HOUR : DAY;
  return Math.floor(at / step) * step + step;
}

/** Profit or loss since hiring, at the given price. Undefined before the first fill. */
export function pnl(h: HiredAgent, price?: number): number | undefined {
  if (!h.fills.length || price === undefined) return undefined;
  const b = book(h);
  return b.qty * price + b.proceeds - b.spent;
}

const accumulateStep = (h: Pick<HiredAgent, 'source' | 'asset'>) =>
  h.source.type === 'custom' ? h.source.plan.steps.find((s) => s.kind === 'accumulate' && s.asset === h.asset) : undefined;

/** The next thing the agent wants. Idempotent: calling it again on the updated agent returns idle. */
/**
 * `maxTradeUsd`: the most one order may be (the vault's per-trade limit and the agent session's, or the exchange's).
 * `dayLeftUsd`: what is left of the vault's daily limit today; a buy never asks for more, so it is never refused for it.
 */
export interface DecideOpts { maxTradeUsd?: number; dayLeftUsd?: number }
export function decide(h: HiredAgent, s: Signal, now: number, opts: DecideOpts = {}): Decision {
  const d = decideOnly(h, s, now, opts);
  // An order the rule's inputs are known for carries its journal: those inputs, the order and what the agent held.
  if (d.type !== 'order' || !s.decision) return d;
  const b = book(h);
  const journal = makeJournal({ v: 1, decision: s.decision, order: { side: d.order.side, usd: d.order.usd, qty: d.order.qty, why: chainWhy(d.order.why) }, held: { qty: b.qty, budgetUsd: h.budgetUsd, price: s.price }, at: now });
  return { type: 'order', order: { ...d.order, journal } };
}
function decideOnly(h: HiredAgent, s: Signal, now: number, opts: DecideOpts): Decision {
  if (h.paused) return { type: 'idle' };
  // After the vault's stop-loss or a refused order: nothing until the agent's next scheduled check.
  if (h.rest && now < h.rest.until) return h.pending ? { type: 'cancel' } : { type: 'idle' };
  const b = book(h);
  const left = Math.max(0, h.budgetUsd - b.spent);
  const perTrade = Math.min(opts.maxTradeUsd ?? Infinity, opts.dayLeftUsd ?? Infinity);
  const cap = (usd: number) => cents(Math.min(usd, left, perTrade));
  /** A buy the vault's daily limit alone made too small. */
  const dayShort = (usd: number) => opts.dayLeftUsd !== undefined && cents(Math.min(usd, left, opts.maxTradeUsd ?? Infinity)) >= 1;

  if (s.kind === 'weight') return decideWeight(h, s, b, perTrade);

  if (s.kind === 'position') {
    // In while the signal is on: it fills up to its budget at cost, one slice per run, each no larger than its
    // per-trade amount, the vault's per-trade limit or what is left of the vault's day. Out when it turns off: all of it.
    const room = Math.max(0, h.budgetUsd - b.basis);
    const want: Side | null = b.qty > 0 && !s.live ? 'sell' : s.live && room >= 1 ? 'buy' : null;
    if (h.pending) return h.pending.side !== want ? { type: 'cancel' } : { type: 'idle' };
    if (!want) return { type: 'idle', clearDeclined: !!h.declined };
    if (h.declined === want) return { type: 'idle' };
    if (want === 'sell') return { type: 'order', order: { side: 'sell', qty: b.qty, why: { k: 'signalOff' } } };
    const usd = cents(Math.min(h.perBuyUsd, room, perTrade));
    return usd >= 1 ? { type: 'order', order: { side: 'buy', usd, why: b.basis >= 0.01 ? { k: 'signalOn', held: cents(b.basis) } : { k: 'signalOn' } } } : { type: 'idle' };
  }

  if (h.pending) return { type: 'idle' };

  if (s.kind === 'collect') {
    if (h.lastRunAt !== undefined && now - h.lastRunAt < DAY) return { type: 'idle' };
    if (left < 1) return { type: 'idle' };
    if (s.mult <= 0) return { type: 'skip', why: { k: 'belowMa' } };
    const usd = cap(h.perBuyUsd * s.mult);
    return usd >= 1 ? { type: 'order', order: { side: 'buy', usd, why: { k: 'daily', mult: s.mult } } } : { type: 'skip', why: dayShort(h.perBuyUsd * s.mult) ? { k: 'dayLimit' } : { k: 'tooSmall' } };
  }

  // A custom plan from the conversation: guards first, then the next scheduled buy.
  if (h.source.type !== 'custom' || s.price === undefined) return { type: 'idle' };
  const price = s.price;
  const steps = h.source.plan.steps;
  if (b.qty > 0 && b.avg !== undefined) {
    for (let j = 0; j < steps.length; j++) {
      const st = steps[j];
      if (st.kind === 'stopLoss' && st.asset === h.asset && !h.fired.includes(`stop:${j}`) && price <= b.avg * (1 - st.dropPct / 100))
        return { type: 'order', order: { side: 'sell', qty: b.qty * st.sellFraction, why: { k: 'stop', pct: st.dropPct, key: `stop:${j}` } } };
      if (st.kind === 'takeProfit' && st.asset === h.asset && !h.fired.includes(`take:${j}`) && price >= b.avg * (1 + st.risePct / 100))
        return { type: 'order', order: { side: 'sell', qty: b.qty * st.sellFraction, why: { k: 'take', pct: st.risePct, key: `take:${j}` } } };
    }
  }
  const acc = accumulateStep(h);
  if (!acc || acc.kind !== 'accumulate') return { type: 'idle' };
  if (h.lastRunAt !== undefined && now - h.lastRunAt < PERIOD[acc.every ?? 'day']) return { type: 'idle' };
  if (acc.durationDays !== undefined && now > h.createdAt + acc.durationDays * DAY) return { type: 'idle' };
  if (acc.targetQty !== undefined && b.qty >= acc.targetQty) return { type: 'idle' };
  if (left < 1) return { type: 'idle' };
  if (acc.maxPrice !== undefined && price > acc.maxPrice) return { type: 'skip', why: { k: 'overMax', max: acc.maxPrice } };
  const usd = cap(h.perBuyUsd);
  return usd >= 1 ? { type: 'order', order: { side: 'buy', usd, why: { k: 'plan' } } } : { type: 'skip', why: dayShort(h.perBuyUsd) ? { k: 'dayLimit' } : { k: 'tooSmall' } };
}

/**
 * A weight agent's next order. Its position is its target share × its own budget: it buys or sells the difference,
 * at the coin's price, once the share it holds is `band` or more away from the target. A buy never takes the cost of
 * what it holds past the budget, and stays within the vault's per-trade limit; a sell never sells more than it holds.
 */
function decideWeight(h: HiredAgent, s: Extract<Signal, { kind: 'weight' }>, b: ReturnType<typeof book>, perTrade: number): Decision {
  if (!(s.price > 0) || !(h.budgetUsd > 0)) return { type: 'idle' };
  const goal = Math.min(1, Math.max(0, Number.isFinite(s.target) ? s.target : 0));
  const value = b.qty * s.price, held = value / h.budgetUsd;
  const want: Side | null = Math.abs(goal - held) >= s.band - 1e-9 ? (goal > held ? 'buy' : 'sell') : null;
  if (h.pending) return h.pending.side !== want ? { type: 'cancel' } : { type: 'idle' };
  if (!want) return { type: 'idle', clearDeclined: !!h.declined };
  if (h.declined === want) return { type: 'idle' };
  const why: Why = { k: 'weight', pct: Math.round(goal * 100) };
  if (want === 'sell') {
    const qty = goal === 0 ? b.qty : Math.min(b.qty, (value - goal * h.budgetUsd) / s.price);
    return qty > TINY ? { type: 'order', order: { side: 'sell', qty, why } } : { type: 'idle' };
  }
  const room = Math.max(0, h.budgetUsd - b.basis);
  const usd = cents(Math.min(goal * h.budgetUsd - value, room, perTrade));
  return usd >= 1 ? { type: 'order', order: { side: 'buy', usd, why } } : { type: 'idle' };
}

/** What an agent's backtest says to do now, as the runner reads it: a weight, in or out, or today's collect multiple. */
export function agentSignal(a: Pick<Agent, 'kind' | 'live' | 'mult' | 'target' | 'band' | 'price' | 'decision'> & Partial<Pick<Agent, 'rule' | 'marks'>>, h?: Pick<HiredAgent, 'createdAt' | 'fills'>): Signal {
  if (a.kind === 'collect') return { kind: 'collect', mult: a.mult };
  const journaled = a.decision ? { decision: a.decision, price: a.price } : {};
  if (a.target !== undefined) return { kind: 'weight', target: a.target, band: a.band ?? 0.1, price: a.price, ...journaled };
  return { kind: 'position', live: a.rule === 'spread' && h ? hunterIn(a, h) : a.live, ...journaled };
}

/**
 * The spread hunter for one hire: in the coin only on a buy its record made after it was hired. A rule that follows a
 * trend may join a trend that is already running; a discount that was bought an hour ago may be mostly gone, so the
 * hunter never joins a hold half-way: it waits for the record's next buy. Once it holds, it sells when the record sells.
 */
export function hunterIn(a: Pick<Agent, 'live'> & Partial<Pick<Agent, 'marks'>>, h: Pick<HiredAgent, 'createdAt' | 'fills'>): boolean {
  if (!a.live) return false;
  if (book(h).qty > 0) return true;
  const last = a.marks?.[a.marks.length - 1];
  return !!last && last.side === 'buy' && last.time >= Math.floor(h.createdAt / 1000);
}

export type Status = 'paused' | 'confirm' | 'done' | 'working' | 'waiting';

/**
 * One word for the bar. "working" means it holds coins or already acted in this period. An in/out or weight agent is
 * never "done": a sale frees its budget for the next time its rule says to buy.
 */
export function statusOf(h: HiredAgent, now: number): Status {
  if (h.paused) return 'paused';
  if (h.pending) return 'confirm';
  const b = book(h);
  const left = h.budgetUsd - b.spent;
  if (h.source.type === 'market' && h.source.kind === 'position') return b.qty > 0 ? 'working' : 'waiting';
  if (h.source.type === 'market') return left < 1 ? 'done' : h.lastRunAt !== undefined && now - h.lastRunAt < DAY ? 'working' : 'waiting';
  const acc = accumulateStep(h);
  const period = acc?.kind === 'accumulate' ? PERIOD[acc.every ?? 'day'] : DAY;
  const ended = acc?.kind === 'accumulate' && acc.durationDays !== undefined && now > h.createdAt + acc.durationDays * DAY;
  if (left < 1 || ended || !acc) {
    const guards = h.source.plan.steps.some((st, j) => (st.kind === 'stopLoss' || st.kind === 'takeProfit') && !h.fired.includes(`${st.kind === 'stopLoss' ? 'stop' : 'take'}:${j}`));
    return guards && b.qty > 0 ? 'working' : 'done';
  }
  return h.lastRunAt !== undefined && now - h.lastRunAt < period ? 'working' : 'waiting';
}

/** The last event of the given kinds, newest first. */
export function lastEvent<K extends LogEvent['k']>(h: HiredAgent, ...kinds: K[]): Extract<LogEvent, { k: K }> | undefined {
  for (let i = h.log.length - 1; i >= 0; i--) if ((kinds as string[]).includes(h.log[i].k)) return h.log[i] as Extract<LogEvent, { k: K }>;
  return undefined;
}

/**
 * A buy the vault could not pay in full, so it bought with what it held (server/executor.ts `partial`): the fill is a
 * cent or more under the order that asked for it. Only in the vault: an exchange fill can be a little under its order.
 */
export function shortBuy(h: Pick<HiredAgent, 'log' | 'venue'>, e: Extract<LogEvent, { k: 'filled' }>): boolean {
  if (e.fill.side !== 'buy' || h.venue === 'cex') return false;
  const asked = h.log.find((x): x is Extract<LogEvent, { k: 'asked' }> => x.k === 'asked' && x.order.id === e.orderId)?.order.usd;
  return asked !== undefined && asked - e.fill.usd >= 0.01;
}

/** The note stored on-chain with the trade (the vault keeps 120 characters). */
const chainWhy = (why: Why) => (why.k === 'signalOn' ? 'signal on' : why.k === 'signalOff' ? 'signal off' : why.k === 'weight' ? `rebalance to ${why.pct}%` : why.k === 'daily' ? `daily buy x${why.mult}`
  : why.k === 'plan' ? 'plan buy' : why.k === 'stop' ? `stop-loss -${why.pct}%` : `take-profit +${why.pct}%`);
/**
 * The note stored on chain with the trade (the executor keeps 120 characters). With a journal, its keccak256 hash
 * comes first, whole (66 characters), then as much of the reason as fits.
 */
export function chainNote(name: string, why: Why, mode: Mode = 'ask', journalHash?: string): string {
  const reason = `Moa agent ${name}: ${chainWhy(why)}, ${mode === 'auto' ? 'standing order from the owner' : 'approved by the owner'}`;
  return journalHash ? noteWithHash(journalHash, `${name}: ${chainWhy(why)}, ${mode === 'auto' ? 'auto' : 'approved'}`) : reason.slice(0, 120);
}

export const newId = () => Math.random().toString(36).slice(2, 10);

/** What came back from the vault for one order. */
export type Outcome =
  | { ok: true; amountIn: string; amountOut: string; txHash?: string; explorerUrl?: string }
  | { ok: false; reason: string; demo?: boolean };

/**
 * The agent on auto after one of its orders was sent (server/autoRunner.ts): the fill on its books, or the failure in
 * its log. A failed or refused order is not retried at once: an in/out or weight agent rests until its next scheduled
 * check (a refused sale at most an hour, since getting out matters more), a collect agent or a plan until its next period.
 * (The app's own approve and decline, for agents that ask first, are in src/App.tsx.)
 */
export function settle(h: HiredAgent, o: Order, r: Outcome, at: number): HiredAgent {
  const position = h.source.type === 'market' && h.source.kind === 'position';
  const key = 'key' in o.why ? o.why.key : undefined;
  const base = { ...h, pending: h.pending?.id === o.id ? undefined : h.pending, fired: key && !h.fired.includes(key) ? [...h.fired, key] : h.fired };
  if (r.ok) {
    const fill: Fill = { at, side: o.side, usd: Number(o.side === 'buy' ? r.amountIn : r.amountOut), qty: Number(o.side === 'buy' ? r.amountOut : r.amountIn), txHash: r.txHash, explorerUrl: r.explorerUrl };
    return { ...base, fills: [...h.fills, fill], lastRunAt: o.side === 'buy' ? at : h.lastRunAt, log: [...h.log, { at, k: 'filled', orderId: o.id, fill }] };
  }
  const failed = { ...base, log: [...h.log, { at, k: 'failed' as const, orderId: o.id, reason: r.reason, demo: r.demo }] };
  if (!position) return { ...failed, lastRunAt: o.side === 'sell' ? h.lastRunAt : at };
  const next = nextCheck(h, at);
  return { ...failed, rest: { until: o.side === 'buy' ? next : Math.min(next, at + HOUR), why: 'failed' } };
}

/**
 * The agent after the vault's stop-loss sold its coin (the sale is already on its books): it rests until its next
 * scheduled check and then decides afresh, as it would have anyway. It says so in its log, with the time.
 */
export function afterStop(h: HiredAgent, at: number): HiredAgent {
  const until = nextCheck(h, at);
  return { ...h, declined: undefined, rest: { until, why: 'stop' }, log: [...h.log, { at, k: 'skipped', why: { k: 'afterStop', until } }] };
}
