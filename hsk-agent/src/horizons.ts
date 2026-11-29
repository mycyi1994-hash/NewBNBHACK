// The three columns under the chart (장기 / 중기 / 단기) and the same filter on the agent market. Pure: no React.
// Which column an agent is in comes from its rule (agents.ts `horizonOf`); nothing here looks at a result to place
// one. The order inside a column is a rule too, not a ranking by backtest:
//   1. Moa's default for the coin leads its column (the basket on BTC and ETH, daily buying on HSK: 장기);
//   2. Moa AI leads its column (단기: it decides every 4 hours and may move its share at each decision, so what it
//      holds turns over in hours and days, not weeks);
//   3. then the list order used everywhere (agents.ts `byMerit`: the tiers in order, lab last; inside a tier working
//      now first, then the smaller worst drop).
// A column shows its first few rows; "더 보러가기" asks the app for the agent market at that horizon and coin.
import { byMerit, horizonOf, HORIZONS, isDefault, onCex, tradesOn, type Agent, type Horizon, type Venue } from './agents.ts';

export { HORIZONS };
export type { Horizon };

/** How wide the panel is: four columns side by side, three with the combination under them, or one at a time. */
export type BoardLayout = 'wide' | 'mid' | 'phone';
/** The layout for a panel this many CSS pixels wide (the root font size scales with the window; so do these). */
export function layoutFor(width: number, rem = 14): BoardLayout {
  const w = width * (14 / rem);
  return w >= 1080 ? 'wide' : w >= 700 ? 'mid' : 'phone';
}
/** Rows a column shows before "더 보러가기": four where four columns stand side by side (the panel is tall there), else three. */
export const ROWS: Record<BoardLayout, number> = { wide: 4, mid: 3, phone: 3 };

const leads = (a: Pick<Agent, 'rule' | 'base'>) => isDefault(a) || a.rule === 'aiPilot';
/** The order inside a column (see the top of this file). */
export const columnOrder = (a: Agent, b: Agent) => Number(!leads(a)) - Number(!leads(b)) || byMerit(a, b);

/** A list cut into the three columns, each in column order. Every agent lands in exactly one. */
export function byHorizon(list: Agent[]): Record<Horizon, Agent[]> {
  const out: Record<Horizon, Agent[]> = { long: [], swing: [], short: [] };
  for (const a of list) out[horizonOf(a)].push(a);
  for (const h of HORIZONS) out[h].sort(columnOrder);
  return out;
}

/**
 * What one side of the switch lists, from the same catalog. DEX: every agent (all of them trade on HSKSwap). CEX: the
 * same agents minus what cannot exist on an exchange account (agents.ts `onCex`). This is what is shown, not
 * where anything trades: `tradesOn` is 'dex' for every agent on both sides.
 */
export const listedOn = (side: Venue, list: Agent[]): Agent[] => (side === 'dex' ? list.filter((a) => tradesOn(a) === 'dex') : list.filter(onCex));

/**
 * The agents of the catalog for a coin and a horizon ('all' for every horizon) on one side of the switch: the ones
 * that can be hired. The N of "더 보러가기 · N개" is the length of this. It equals what the market shows for that
 * horizon and coin as long as the market's filter is the same question (hireable, `horizonOf`, this coin).
 */
export function catalogFor(agents: Agent[], side: Venue, coin: string, horizon: Horizon | 'all'): Agent[] {
  return listedOn(side, agents).filter((a) => a.runnable && a.base === coin && (horizon === 'all' || horizonOf(a) === horizon));
}
