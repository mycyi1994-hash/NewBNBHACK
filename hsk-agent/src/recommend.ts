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
import { byMerit, defaultRuleFor, horizonOf, isDefault, periodResult, tierOf, type Agent, type Risk, type RuleId } from './agents.ts';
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

// One combination per coin, fixed in advance by the rule below. Like the default it is not picked from a backtest:
// nothing here reads a return, and a lab agent is never a part.
//   core, 60%: the coin's default (the basket on BTC and ETH, daily buying on HSK). The product already starts
//              everyone there, so it carries most of the money.
//   mid,  30%: one mid-term trend agent, where the research allows an active part at all: on the coins whose default
//              is the basket (BTC, ETH). research/strategy-selection.md §6 keeps two mid-term strategies as "calmer,
//              not better", the Donchian ensemble and the moving-average ensemble; the part is the first of those
//              two the coin has, else the first mid-term agent in the list order (never a lab agent, never one a
//              user made). On HSK the research says "DCA or a small hold only; no active default": no mid part.
//   ai,   10%: Moa AI, while this server's AI is deciding. It has no past results and is never the recommendation
//              (README), so it gets the smallest share: enough to watch it work, too small to carry the result.
// The shares are round on purpose (60 / 30 / 10): the default is itself "half held, half a slow trend", so the
// combination keeps more than half in it, gives the proven-calmer part half of that, and the unproven part a tenth.
// A missing part's share goes back to the core, never to Moa AI: 90 / 10 without a mid part, 70 / 30 without Moa AI,
// 100 with neither. A coin with no default has no combination.
export type ComboRole = 'core' | 'mid' | 'ai';
export const COMBO_SHARES: Record<ComboRole, number> = { core: 60, mid: 30, ai: 10 };
/** The research's two mid-term "calmer, not better" strategies, in the order the research lists them. */
export const COMBO_MID: RuleId[] = ['donchEns', 'maEns'];
/** One part of the combination: who, and its share in whole percent (the parts add to 100). */
export interface ComboPart { role: ComboRole; agent: Agent; share: number }

/** The coin's combination from the agents listed for it and its Moa AI (when there is one), or null without a default. */
export function comboFor(agents: Agent[], coin: string, ai?: Agent | null): ComboPart[] | null {
  const pool = agents.filter((a) => a.base === coin && a.runnable);
  const core = pool.find(isDefault);
  if (!core) return null;
  const mids = defaultRuleFor(coin) === 'basket' ? pool.filter((a) => horizonOf(a) === 'swing' && a.rule !== 'made' && !a.shared && tierOf(a) !== 'lab') : [];
  const mid = COMBO_MID.map((r) => mids.find((a) => a.rule === r)).find((a) => !!a) ?? [...mids].sort(byMerit)[0];
  const pilot = ai && ai.base === coin && ai.runnable && ai.ai?.state === 'on' ? ai : undefined;
  const parts: ComboPart[] = [{ role: 'core', agent: core, share: COMBO_SHARES.core + (mid ? 0 : COMBO_SHARES.mid) + (pilot ? 0 : COMBO_SHARES.ai) }];
  if (mid) parts.push({ role: 'mid', agent: mid, share: COMBO_SHARES.mid });
  if (pilot) parts.push({ role: 'ai', agent: pilot, share: COMBO_SHARES.ai });
  return parts;
}

export interface ComboMoney {
  /** Each part: what its share of the stake is, and what that would be now (as a card rounds it). `now` is missing
   *  for a part with no past result for the period: Moa AI always (it has no backtest), or a record that is too short. */
  rows: { part: ComboPart; put: number; now?: number }[];
  /** Over the parts that have a result: what was put in, what it would be now (the sum of the rows' `now`, so the
   *  figures on screen add up), and what just holding the coin with the same money would be. */
  put: number; now: number; hold: number;
  /** The parts left out of those three numbers. */
  left: ComboPart[];
  /** Against holding, by the same rule as every card (vsHold.ts): from the amounts shown; green only above `put`. */
  verdict: Verdict; diff: number; down: boolean; up: boolean;
}
/**
 * "100만원 맡겼다면" for the combination over the last `days`: each part's share of the stake through that part's own
 * result for the period (the result its row shows), added up. Null when no part has a result.
 */
export function comboMoney(parts: ComboPart[], days: number, lang: 'ko' | 'en'): ComboMoney | null {
  const stake = stakeOf(lang);
  let put = 0, now = 0, hold = 0;
  const left: ComboPart[] = [];
  const rows = parts.map((part) => {
    const mine = stake * part.share / 100;
    const r = part.agent.ai ? undefined : periodResult(part.agent, days);
    if (!r) { left.push(part); return { part, put: mine }; }
    const v = shownMoney(lang, mine * (1 + r.total));
    put += mine; now += v; hold += mine * (1 + r.hold);
    return { part, put: mine, now: v };
  });
  if (left.length === parts.length) return null;
  hold = shownMoney(lang, hold);
  const diff = now - hold;
  return { rows, put, now, hold, left, verdict: diff > 0 ? 'ahead' : diff < 0 ? 'behind' : 'even', diff, down: now < put, up: now > put };
}

/** A total budget cut by the parts' shares, in whole cents; the core takes what rounding leaves, so the parts add up. */
export function splitBudget(total: number, parts: ComboPart[]): number[] {
  const cents = Math.round(total * 100);
  const out = parts.map((p) => Math.floor(cents * p.share / 100));
  const core = Math.max(0, parts.findIndex((p) => p.role === 'core'));
  out[core] += cents - out.reduce((a, b) => a + b, 0);
  return out.map((c) => c / 100);
}
