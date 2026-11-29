// Marks on the price chart that would sit on top of each other are shown as one. Used by the backtest's buys and
// sells and by a hired agent's real trades (Trade.tsx), so both crowd and split the same way when the chart zooms.

/**
 * Marks sorted left to right, joined into groups: a mark closer than `px` to the first mark of the group before it
 * joins that group. A `solo` mark (a note) never joins and nothing joins it.
 */
export function groupNear<T extends { x: number }>(seen: T[], px: number, solo: (m: T) => boolean = () => false): T[][] {
  const groups: T[][] = [];
  for (const s of [...seen].sort((p, q) => p.x - q.x)) {
    const g = groups[groups.length - 1];
    if (g && !solo(s) && !solo(g[0]) && s.x - g[0].x < px) g.push(s); else groups.push([s]);
  }
  return groups;
}
/** Where a group is drawn: the middle of its marks. */
export const centreOf = (g: { x: number; y: number }[]) => ({ x: g.reduce((a, m) => a + m.x, 0) / g.length, y: g.reduce((a, m) => a + m.y, 0) / g.length });
