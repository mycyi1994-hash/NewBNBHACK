// Which agent Moa suggests. A fixed rule, not a model: the AI only passes the coin the user means.
// Research (research/strategy-selection.md, rank-sim.md): with three years of history no picking rule reliably beat
// holding over the next 90 days, so the pick is not a backtest winner. It is the default chosen in advance from the
// literature: the basket (half held, half a slow trend blend) on BTC and ETH, plain daily DCA on HSK.
//  1. Only agents that can trade on HSKSwap (runnable).
//  2. The coin the user is looking at or named; if no runnable agent trades it, BTC's default.
//  3. The default for that coin. If the user already hired it, the next agent in the list order (agents.ts byMerit:
//     default, ahead, calmer, classic; working now first, then the smaller worst drop), within the user's risk level.
//  4. Lab agents (hourly/4-hour and the 7/28/91-day momentum agent) are never recommended.
// "Other agents" are the next ones in the same order, never lab ones.
import { byMerit, defaultRuleFor, isDefault, periodResult, tierOf, type Agent, type ListTier, type Risk, type RuleId } from './agents.ts';
import { columnOf, orderColumn } from './horizons.ts';
import { shownMoney, stakeOf, type Verdict } from './vsHold.ts';

export type Level = 'new' | 'some' | 'pro';
export interface Recommendation { pick: Agent; others: Agent[]; scope: 'coin' | 'all'; pool: number }

export const maxRiskFor = (level?: Level | null): Risk => (level === 'new' ? 2 : 3);

export function recommend(agents: Agent[], opts: { coin?: string; level?: Level | null; exclude?: string[] } = {}): Recommendation | null {
  const runnable = agents.filter((a) => a.runnable && tierOf(a) !== 'lab');
  if (!runnable.length) return null;
  const forCoin = opts.coin ? runnable.filter((a) => a.base === opts.coin) : [];
  const scope = forCoin.length ? 'coin' : 'all';
  const coin = forCoin.length ? opts.coin! : 'BTC';
  const pool = runnable.filter((a) => a.base === coin);
  const scoped = pool.length ? pool : runnable;
  const risk = maxRiskFor(opts.level);
  const ranked = [...scoped].sort(byMerit);
  const fits = ranked.filter((a) => a.risk <= risk || a.rule === defaultRuleFor(a.base));
  const order = fits.length ? fits : ranked;
  const pick = order.find((a) => !opts.exclude?.includes(a.id)) ?? order[0];
  return { pick, others: othersFor(pick, order), scope, pool: order.length };
}

/** "Other agents": the next ones in the same order, each with a rule not shown yet, never a lab agent. */
export function othersFor(pick: Agent, ranked: Agent[], n = 3): Agent[] {
  const seen = new Set([pick.rule]);
  const out: Agent[] = [];
  for (const a of ranked) {
    if (a.id === pick.id || seen.has(a.rule) || tierOf(a) === 'lab') continue;
    seen.add(a.rule);
    out.push(a);
    if (out.length === n) break;
  }
  return out;
}

/** Runnable agents for one coin, in the list order (lab agents last). */
export function rankedFor(agents: Agent[], coin?: string): Agent[] {
  return agents.filter((a) => a.runnable && (!coin || a.base === coin)).sort(byMerit);
}

/** The level the user picked in Moa's opening (saved in this browser). */
export function readLevel(): Level | null {
  try {
    const v = typeof localStorage === 'undefined' ? null : localStorage.getItem('moa.level');
    return v === 'new' || v === 'some' || v === 'pro' ? v : null;
  } catch { return null; }
}

/* ---------- the recommended combination ("추천 조합") ---------- */

// One combination per coin, fixed in advance by the rule below. Like the default it is not picked by its return:
// a lab agent is never a part, and the mid part must be in a tier that says why it is there.
//   core, 60%: the coin's default (the basket on BTC and ETH). The product already starts everyone there, so it
//              carries most of the money.
//   mid,  30%: one agent of the 중기 column (horizons.ts `columnOf`) in a tier that earns a place beside the default:
//              "beats holding" or "덜 출렁인" (agents.ts `tierOf`; a classic, by the tiers' own rule, is there only
//              for comparison). Among those, the first of the research's two mid-term "calmer, not better" strategies
//              (research/strategy-selection.md §6: the Donchian ensemble, then the moving-average ensemble) that
//              qualifies, else the first in the column's order. Never a lab agent or one a user made. None qualifies:
//              no mid part.
//   ai,   10%: Moa AI, while this server's AI is deciding. It has no backtest, so it gets the smallest share; its money
//              is carried at its recorded paper result (cash until its first decision), so the card's figure is on
//              the whole stake.
// HSK has no combination: its default is plain daily buying and the research says "DCA or a small hold only; no
// active default", so a mix would be daily buying under another name (the card says so in one line, i18n `cbNone`).
// A missing part's share goes back to the core, never to Moa AI: 70 / 30 without Moa AI, 90 / 10 without a mid part.
export type ComboRole = 'core' | 'mid' | 'ai';
export const COMBO_SHARES: Record<ComboRole, number> = { core: 60, mid: 30, ai: 10 };
/** The research's two mid-term "calmer, not better" strategies, in the order the research lists them. */
export const COMBO_MID: RuleId[] = ['donchEns', 'maEns'];
/** The tiers a mid part may come from. */
export const MID_TIERS: ListTier[] = ['ahead', 'calmer'];
/** One part of the combination: who, and its share in whole percent (the parts add to 100). */
export interface ComboPart { role: ComboRole; agent: Agent; share: number }

/** The coin's combination from the agents listed for it and its Moa AI (when there is one), or null (no default, or HSK). */
export function comboFor(agents: Agent[], coin: string, ai?: Agent | null): ComboPart[] | null {
  if (defaultRuleFor(coin) !== 'basket') return null;
  const pool = agents.filter((a) => a.base === coin && a.runnable);
  const core = pool.find(isDefault);
  if (!core) return null;
  const mids = orderColumn(pool.filter((a) => columnOf(a) === 'swing' && !isDefault(a) && a.rule !== 'made' && !a.shared && MID_TIERS.includes(tierOf(a))));
  const mid = COMBO_MID.map((r) => mids.find((a) => a.rule === r)).find((a) => !!a) ?? mids[0];
  const pilot = ai && ai.base === coin && ai.runnable && ai.ai?.state === 'on' ? ai : undefined;
  const parts: ComboPart[] = [{ role: 'core', agent: core, share: COMBO_SHARES.core + (mid ? 0 : COMBO_SHARES.mid) + (pilot ? 0 : COMBO_SHARES.ai) }];
  if (mid) parts.push({ role: 'mid', agent: mid, share: COMBO_SHARES.mid });
  if (pilot) parts.push({ role: 'ai', agent: pilot, share: COMBO_SHARES.ai });
  return parts;
}

/**
 * Moa AI's part over the last `days`: its recorded paper result (aiPilot.ts `paperTrack`), with the money in cash
 * before its first decision. Over a period that starts before the first decision that is the whole paper result;
 * otherwise the paper curve from the period's start.
 */
export function aiStretch(a: Pick<Agent, 'equity'>, days: number, end: number): number {
  const eq = a.equity;
  if (eq.length < 1) return 0;
  const from = end - days * 86_400;
  const last = eq[eq.length - 1].value;
  if (eq[0].time >= from) return last - 1;
  let i = 0;
  while (i < eq.length - 1 && eq[i + 1].time <= from) i++;
  return last / eq[i].value - 1;
}

export interface ComboMoney {
  /** Each part: what its share of the stake is, and what that would be now (as a card rounds it). `now` is missing
   *  only for a backtested part whose record is too short for the period. */
  rows: { part: ComboPart; put: number; now?: number }[];
  /** Over the parts that have a result: what was put in, what it would be now (the sum of the rows' `now`, so the
   *  figures on screen add up), and what just holding the coin with the same money would be. */
  put: number; now: number; hold: number;
  /** The parts left out of those three numbers. */
  left: ComboPart[];
  /** Against holding, by the same rule as every card (vsHold.ts): from the amounts shown; green only above `put`. */
  verdict: Verdict; diff: number; down: boolean; up: boolean;
  /** The combination's worst drop over the period (`comboDrop`), when every part has a curve for it. */
  maxDd?: number;
}
/**
 * "100만원 맡겼다면" for the combination over the last `days`: each part's share of the stake through that part's own
 * result for the period (the result its row shows; Moa AI's paper result, cash before its first decision), added up.
 * Holding is the same money in the coin over the same days. Null when the core has no result for the period.
 */
export function comboMoney(parts: ComboPart[], days: number, lang: 'ko' | 'en'): ComboMoney | null {
  const stake = stakeOf(lang);
  const core = parts.find((p) => p.role === 'core') ?? parts[0];
  const base = core && !core.agent.ai ? periodResult(core.agent, days) : undefined;
  if (!base) return null;
  const end = base.to;
  let put = 0, now = 0, hold = 0;
  const left: ComboPart[] = [];
  const rows = parts.map((part) => {
    const mine = stake * part.share / 100;
    const total = part.agent.ai ? aiStretch(part.agent, days, end) : periodResult(part.agent, days)?.total;
    if (total === undefined) { left.push(part); return { part, put: mine }; }
    const v = shownMoney(lang, mine * (1 + total));
    put += mine; now += v; hold += mine * (1 + base.hold);
    return { part, put: mine, now: v };
  });
  hold = shownMoney(lang, hold);
  const diff = now - hold, dd = comboDrop(parts, days);
  return { rows, put, now, hold, left, verdict: diff > 0 ? 'ahead' : diff < 0 ? 'behind' : 'even', diff, down: now < put, up: now > put, ...(dd !== undefined ? { maxDd: dd } : {}) };
}

/**
 * The combination's worst drop over the last `days`: one backtest of the parts at their shares, started together on
 * the period's first day and never rebalanced (each part runs on its own, as the hired agents would), read on the
 * core's days. Moa AI's part is its paper curve, cash before its first decision. Undefined when a part has no curve
 * for the period, or for a DCA core (its curve is value ÷ money put in so far, not the value of a stake).
 */
export function comboDrop(parts: ComboPart[], days: number): number | undefined {
  const core = parts.find((p) => p.role === 'core') ?? parts[0];
  if (!core || core.agent.ai || parts.some((p) => !p.agent.ai && p.agent.kind !== 'position')) return undefined;
  const r = periodResult(core.agent, days);
  if (!r) return undefined;
  const times = core.agent.equity.filter((p) => p.time >= r.from).map((p) => p.time);
  // Each part's value at time t, relative to its value at the period's start; Moa AI is 1 (cash) before its first point.
  const curves = parts.map((p) => {
    const eq = p.agent.equity;
    if (!p.agent.ai && (!eq.length || eq[0].time > r.from + 86_400)) return null;
    let k = 0;
    const at = (t: number) => { while (k < eq.length - 1 && eq[k + 1].time <= t) k++; return eq[k] && eq[k].time <= t ? eq[k].value : undefined; };
    const v0 = at(r.from);
    return { share: p.share / 100, at, v0 };
  });
  if (curves.some((c) => c === null)) return undefined;
  let peak = 1, dd = 0;
  for (const t of times) {
    let v = 0;
    for (const c of curves) {
      const x = c!.at(t);
      // Before a curve begins (Moa AI before its first decision) its share is cash; a paper curve starts at 1.
      v += c!.share * (x === undefined ? 1 : c!.v0 === undefined ? x : x / c!.v0);
    }
    peak = Math.max(peak, v);
    dd = Math.max(dd, 1 - v / peak);
  }
  return dd;
}

/** A total budget cut by the parts' shares, in whole cents; the core takes what rounding leaves, so the parts add up. */
export function splitBudget(total: number, parts: ComboPart[]): number[] {
  const cents = Math.round(total * 100);
  const out = parts.map((p) => Math.floor(cents * p.share / 100));
  const core = Math.max(0, parts.findIndex((p) => p.role === 'core'));
  out[core] += cents - out.reduce((a, b) => a + b, 0);
  return out.map((c) => c / 100);
}
