// What the hire sheet knows that others need too, as plain data and one pure function: the amounts its − and +
// buttons step through, and which changes on the vault (each one confirmation in the owner's wallet) an agent's
// amounts need. The sheet uses these itself; Moa's chat reads them to know whether a change of amounts can be saved
// at once or has to go through the sheet, where the wallet is asked.
import { isWeightRule, type RuleId } from './agents.ts';
import type { VaultInfo } from './parts.tsx';
import type { Amounts, HiredAgent, Mode } from './runner.ts';

/** Steps for the − and + buttons of "amount per buy" and "total budget". */
export const PER_STEPS = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 2000, 5000];
export const BUDGET_STEPS = [10, 20, 30, 50, 100, 150, 200, 300, 500, 1000, 2000, 5000, 10000, 50000];

export interface WalletSteps {
  /** Version 3: Moa's agent key trades only inside the owner's session; it is missing, ending within a week, on
   *  another key, without this coin or below this buy, so it is renewed. */
  session: boolean;
  /** Version 3 with per-agent budgets on: this agent's budget is kept on the vault too. */
  budget: boolean;
}

/**
 * The vault changes these amounts need. `per` is the most one buy may spend (twice the amount for the collect agents
 * that may double a day's buy); `budgetWas` is the budget before an edit, absent for a new hire.
 */
export function walletSteps(vault: VaultInfo | null, x: { coin: string; per: number; budgetUsd: number; budgetWas?: number }, now = Date.now()): WalletSteps {
  const v3 = !!vault?.configured && (vault.version ?? 0) >= 3;
  const ses = vault?.session;
  return {
    session: v3 && !!vault?.net?.agent && (!ses || !ses.ours || ses.until * 1000 < now + 7 * 86_400_000 || !ses.assets.includes(x.coin) || (ses.maxTradeUsdt !== undefined && Number(ses.maxTradeUsdt) < x.per)),
    budget: v3 && !!vault?.budgetsOn && (x.budgetWas === undefined || x.budgetUsd !== x.budgetWas),
  };
}

/** The collect agents that may double a day's buy: a session's per-buy cap has to leave room for twice the amount. */
export const mayDouble = (rule?: string) => rule === 'smart' || rule === 'rsiDca';

/** The vault changes a hired agent's new amounts need: the same question the sheet asks when it is opened on them. */
export function editSteps(vault: VaultInfo | null, h: Pick<HiredAgent, 'asset' | 'budgetUsd' | 'source'>, to: Amounts, now = Date.now()): WalletSteps {
  const twice = h.source.type === 'market' && mayDouble(h.source.rule);
  return walletSteps(vault, { coin: h.asset, per: twice ? to.perBuyUsd * 2 : to.perBuyUsd, budgetUsd: to.budgetUsd, budgetWas: h.budgetUsd }, now);
}

/**
 * The slice an in/out agent fills its budget with (round 10, team S). Asking first: the whole budget, or the vault's
 * per-trade limit when that is smaller, so one yes fills it (in $10 slices a $100 budget was ten approvals). On its own:
 * $10 at a time, one per run, as before.
 */
export const inOutPer = (mode: Mode, budgetUsd: number, maxTradeUsd = Infinity) => (mode === 'ask' ? Math.min(budgetUsd, maxTradeUsd) : Math.min(10, maxTradeUsd, budgetUsd));

/**
 * The amounts a new hire starts with for a budget, as the hire sheet saves them: an agent that holds a share of its
 * budget (a weight rule, Moa AI) has no per-buy amount, so it is saved as the budget; an in/out agent (`inOut`) fills
 * its budget in the slice `inOutPer` gives for its mode; the others buy $10 at a time, or less when the budget or the
 * vault's per-trade limit is smaller (for a collect agent that is each day's buy, until the budget is spent).
 */
export function startAmounts(rule: RuleId, budgetUsd: number, maxTradeUsd = Infinity, how: { mode?: Mode; inOut?: boolean } = {}): Amounts {
  const weighted = isWeightRule(rule) || rule === 'aiPilot';
  return { perBuyUsd: weighted ? budgetUsd : how.inOut ? inOutPer(how.mode ?? 'auto', budgetUsd, maxTradeUsd) : Math.min(10, maxTradeUsd, budgetUsd), budgetUsd };
}

/**
 * How an in/out agent fills its budget, as the runner does it (runner.ts decide): slices of its per-trade amount or
 * the vault's per-trade limit, whichever is smaller, and how many of them make the budget.
 */
export function fillPlan(perBuyUsd: number, budgetUsd: number, maxTradeUsd = Infinity): { slice: number; parts: number } {
  const slice = Math.min(perBuyUsd, maxTradeUsd, budgetUsd);
  return { slice, parts: slice > 0 ? Math.ceil(budgetUsd / slice - 1e-9) : 0 };
}

/**
 * The daily limit the hire sheet suggests for the vault: room for three buys, and for an agent that fills its budget
 * when its signal turns on (in/out, weight, Moa AI) room for the whole budget, so the fill is not held to a few slices a day.
 */
export const suggestedDay = (perBuyUsd: number, budgetUsd: number, fills: boolean) => Math.max(perBuyUsd * 3, fills ? budgetUsd : perBuyUsd);
