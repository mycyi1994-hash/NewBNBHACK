// The three columns under the chart (장기 / 중기 / 단기) and the same filter on the agent market. Pure: no React.
// Which column an agent is in is how long it holds the coin once it buys: its measured median holding time in the
// backtest (agents.ts `horizonOf`: ≤ 10 days 단기 "며칠 안에", ≤ 60 days 중기 "몇 주", longer 장기 "몇 달씩"). That is
// behaviour, not a result: nothing here reads a return to place an agent. The order inside a column is a rule too:
//   1. Moa's default for the coin leads its column (the basket on BTC and ETH, daily buying on HSK: 장기);
//   2. then agents that earned the label "beats holding" (none today);
//   3. then variety, by a written rule (`orderColumn`): the first agent that always holds the coin (holds some of it on
//      at least ALWAYS_IN of the days), then every agent that goes in and out, then the other always-holding ones; each
//      group in the list order used everywhere (agents.ts `byMerit`: tiers, working now first, then the smaller worst
//      drop). Three ways of always holding the coin in a row are one idea three times;
//   4. lab agents last, always (in 단기 a lab agent never sits above a non-lab one).
// Moa AI is not in any column: it is one slot pinned above them (`columnOf` says null), placed by the board (`columns`
// leaves it out; `byHorizon` puts it in front of 단기 for the board as it is today).
// A column shows its first few rows; "더 보러가기" asks the app for the agent market at that horizon and coin.
import { byMerit, horizonOf, HORIZON, HORIZONS, isDefault, onCex, tierOf, tradesOn, type Agent, type Horizon, type RuleId, type Venue } from './agents.ts';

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

/** The column an agent belongs to, or null for Moa AI (pinned above the columns, never ranked inside one). */
export const columnOf = (a: Pick<Agent, 'rule' | 'made' | 'holdDays'>): Horizon | null => (a.rule === 'aiPilot' ? null : horizonOf(a));
/** Holding some of the coin on at least this share of the days: an agent that is always in (the basket, DCA, volatility targeting). */
export const ALWAYS_IN = 0.9;
export const alwaysIn = (a: Pick<Agent, 'inMarket'>) => a.inMarket >= ALWAYS_IN;
/** The pairwise part of the order: the default first, then the list order (tiers with the lab last, working now, worst drop). */
export const columnOrder = (a: Agent, b: Agent) => Number(!isDefault(a)) - Number(!isDefault(b)) || byMerit(a, b);
/**
 * One column's rows in order (see the top of this file): the default, the agents that beat holding, then one
 * always-holding agent, the in-and-out ones, the other always-holding ones, and the lab last. Each group keeps the
 * list order. A total order: the same agents give the same rows whatever order they come in.
 */
export function orderColumn(list: Agent[]): Agent[] {
  const xs = [...list].sort(columnOrder);
  const head = xs.filter((a) => isDefault(a) || tierOf(a) === 'ahead');
  const lab = xs.filter((a) => !head.includes(a) && tierOf(a) === 'lab');
  const rest = xs.filter((a) => !head.includes(a) && !lab.includes(a));
  const always = rest.filter(alwaysIn), moving = rest.filter((a) => !alwaysIn(a));
  const first = always.slice(0, 1);
  return [...head, ...first, ...moving, ...always.filter((a) => !first.includes(a)), ...lab];
}

/** A list cut into the three columns, each in column order (`orderColumn`). Every agent but Moa AI lands in exactly one. */
export function columns(list: Agent[]): Record<Horizon, Agent[]> {
  const out: Record<Horizon, Agent[]> = { long: [], swing: [], short: [] };
  for (const a of list) { const h = columnOf(a); if (h) out[h].push(a); }
  for (const h of HORIZONS) out[h] = orderColumn(out[h]);
  return out;
}
/**
 * The board's call until it pins Moa AI in its own slot (team D1): `columns`, with Moa AI, when it is in the list, put
 * in front of 단기 where the board shows it today. Not a ranking: it is placed, never ordered among the others. A board
 * that pins Moa AI itself calls `columns`.
 */
export function byHorizon(list: Agent[]): Record<Horizon, Agent[]> {
  const out = columns(list);
  return { ...out, short: [...list.filter((a) => columnOf(a) === null), ...out.short] };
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

/**
 * The agent at the top of each column for each coin, lab agents left out: what the board under the chart leads every
 * column with. The marketplace's main list always holds these (round 10: on ETH the main list was one card, the
 * default, while the board showed three columns of agents for the same coin).
 */
export function columnPicks(list: Agent[]): Agent[] {
  const coins = [...new Set(list.map((a) => a.base))];
  return coins.flatMap((c) => {
    const cols = columns(list.filter((a) => a.base === c));
    return HORIZONS.flatMap((h) => cols[h].filter((a) => tierOf(a) !== 'lab').slice(0, 1));
  });
}

/**
 * Rules grouped into the board's three columns, in the columns' order, for a screen that lists rules rather than scored
 * agents (the builder's starting strategies). `colOf` says where a rule sits on the coin in view, the way the board
 * places it (`columnOf` of that rule's agent); a rule it cannot place falls back to its table column (HORIZON).
 * Empty columns are left out.
 */
export function groupByColumn<R extends Exclude<RuleId, 'made'>>(ids: R[], colOf: (r: R) => Horizon | null | undefined): { key: Horizon; ids: R[] }[] {
  return HORIZONS.map((key) => ({ key, ids: ids.filter((r) => (colOf(r) ?? HORIZON[r]) === key) })).filter((g) => g.ids.length);
}
