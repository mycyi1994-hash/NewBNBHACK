// The arithmetic under the motion kit (src/motion.tsx). Pure: no DOM, no clock, so it is tested on its own.

export const clamp01 = (p: number) => (p < 0 ? 0 : p > 1 ? 1 : p);
/** Ease-out (cubic): a quick start and a soft landing. Entrances, count-ups and curves use this one. */
export const easeOut = (p: number) => 1 - (1 - clamp01(p)) ** 3;
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;

/**
 * The text of an amount on its way from `from` to `to`, at progress `p` (0..1), in the caller's own format
 * ("100만원" → "159만원", "$1,000" → "$1,590"). At the end it is exactly `format(to)`: the count never lands on
 * a figure the static screen would not show.
 */
export function countAt(from: number, to: number, p: number, format: (v: number) => string): string {
  if (p >= 1 || from === to) return format(to);
  return format(lerp(from, to, easeOut(p)));
}

/** When the i-th of several things that start together begins (ms): a step apart, capped so the last never waits long. */
export const staggerDelay = (i: number, step = 45, cap = 315) => Math.min(Math.max(0, i) * step, cap);

/**
 * The gap between words of a text that appears word by word (ms), so that the whole text is out within `total`
 * however long it is: `each` is how long one word takes to appear.
 */
export const wordStep = (words: number, total = 1200, each = 300, most = 40) => (words <= 1 ? 0 : Math.max(0, Math.min(most, (total - each) / (words - 1))));

export type Pt = readonly [number, number];
/** A polyline through the points, as an SVG path. */
export const linePath = (pts: readonly Pt[]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');

/**
 * The height of a polyline (points in x order) at `n` even steps of x from 0 to `w`. Two curves with different
 * numbers of points can then be blended step by step. Outside the points' own range the nearest end is used.
 */
export function sampleAt(pts: readonly Pt[], n: number, w: number): number[] {
  const out: number[] = [];
  if (!pts.length || n < 2) return out;
  let k = 0;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * w;
    while (k < pts.length - 2 && pts[k + 1][0] < x) k++;
    const [x0, y0] = pts[k], [x1, y1] = pts[Math.min(k + 1, pts.length - 1)];
    out.push(x <= x0 || x1 === x0 ? y0 : x >= x1 ? y1 : lerp(y0, y1, (x - x0) / (x1 - x0)));
  }
  return out;
}
/** Two equal-length lists of heights blended at `p`, as points over the width `w`. */
export function mixAt(a: readonly number[], b: readonly number[], p: number, w: number): Pt[] {
  const n = Math.min(a.length, b.length);
  return Array.from({ length: n }, (_, i) => [(i / Math.max(1, n - 1)) * w, lerp(a[i], b[i], p)] as const);
}
