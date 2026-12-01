// Which agent the trade screen shows, when what is around it changes.
import type { Agent } from './agents.ts';
import type { Side } from './routes.ts';

/**
 * The same agent on another coin's list: the same published rule (a short-term one on the same candles), or none.
 * An agent someone built reads one market only, so it has no twin on another coin.
 */
export function sameRuleIn(prev: Pick<Agent, 'id' | 'rule' | 'kind' | 'interval'>, list: readonly Agent[]): Agent | null {
  if (prev.rule === 'made') return null;
  return list.find((a) => a.id !== prev.id && a.rule === prev.rule && a.kind === prev.kind && (a.interval ?? '1d') === (prev.interval ?? '1d')) ?? null;
}

/**
 * The side of the trade screen an agent opens on. Asked from one side (the market's DEX or CEX strategies, an
 * address), that side, except that an agent that buys on a schedule exists only on HSKSwap. Without one, the agent's
 * own: HSKSwap for a schedule, the exchange chart for a rule that reads an exchange market, else no change (null).
 */
export function sideOf(a: Pick<Agent, 'kind' | 'market'>, asked?: Side): Side | null {
  if (a.kind === 'collect') return 'dex';
  if (asked === 'dex') return 'dex';
  if (asked === 'cex') return a.market ? 'cex' : 'dex';
  return a.market ? 'cex' : null;
}
