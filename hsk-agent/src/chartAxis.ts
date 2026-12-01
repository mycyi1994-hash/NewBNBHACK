// The price axis's labels. Above $1,000 the cents say nothing on the axis (59,424 rather than 59424.20): whole dollars,
// grouped; the price tags then read the same way.

/** A price axis label above $1,000: whole dollars with thousands separators. */
export const axisWhole = (v: number) => Math.round(v).toLocaleString('en-US');
/** Whether a chart whose last close is this uses whole-dollar labels. */
export const wholeDollars = (lastClose: number) => lastClose >= 1000;

/**
 * Decimals for a price axis below $1,000: about four significant digits (2.500 for HSK at $2.50, 0.08123 at 8 cents,
 * 150.00), never fewer than the two cents.
 */
export const axisDecimals = (lastClose: number) => Math.min(6, Math.max(2, 3 - Math.floor(Math.log10(Math.max(lastClose, 1e-9)))));
/** A price with exactly `d` decimals (and grouped, for the rare four-figure label on a small coin's axis). */
export const axisFixed = (d: number) => (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

/** Whether `v` is a value the axis's own grid puts a label on: it has no more decimals than the axis shows. The
 *  crosshair's price (any fraction) and the price tags are told apart from it this way and by their exact value. */
export const onGrid = (v: number, decimals: number) => { const k = v * 10 ** decimals; return Math.abs(k - Math.round(k)) < 1e-6 * Math.max(1, Math.abs(k)); };

/**
 * What the price axis writes for `v`. A price is never below zero, so nothing is written there (a replay's empty days
 * could stretch the axis under it). A grid label within `gap` pixels of a price tag (the last price, the HSKSwap
 * line) is left out, so the tag is read alone instead of on top of "60,500". `y` reads a price's height on the chart.
 */
export function axisText(v: number, text: (v: number) => string, decimals: number, tags: readonly number[], y: (p: number) => number | null, gap: number): string {
  if (!(v >= 0)) return '';
  if (tags.includes(v) || !onGrid(v, decimals)) return text(v);
  const at = y(v);
  if (at !== null && tags.some((p) => { const ty = y(p); return ty !== null && Math.abs(ty - at) < gap; })) return '';
  return text(v);
}
