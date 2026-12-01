// The amount per buy, only for agents that have one. A weight agent (the basket, Moa AI, …) holds a share of its budget
// and rebalances: its record keeps the budget in `perBuyUsd`, which must not be shown as "한 번에 $100".
import { isWeightRule } from './agents.ts';
import type { HiredAgent } from './runner.ts';

/** The hired agent's amount per buy, or undefined when it buys by share of its budget. */
export const perBuyOf = (h: Pick<HiredAgent, 'source' | 'perBuyUsd'>): number | undefined =>
  (h.source.type === 'market' && (isWeightRule(h.source.rule) || h.source.rule === 'aiPilot') ? undefined : h.perBuyUsd);
