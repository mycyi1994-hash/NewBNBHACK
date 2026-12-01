// The mouse wheel over a price chart. On this page the wheel scrolls the page, as it does everywhere else: a chart that
// took every wheel turn for itself trapped the pointer on a short window (the page scrolls there). The chart zooms only
// when asked: Ctrl/⌘ + wheel (a trackpad pinch arrives as Ctrl + wheel too), or the plain wheel after a click into the
// chart, until the pointer leaves it. The library's own wheel handling is off (Trade.tsx chartOptions); this file
// decides what one wheel event does, as a pure function the tests can call.

export interface Range { from: number; to: number }

/** Whether a wheel event over the chart is the chart's (zoom or pan it) or the page's (scroll it). */
export const wheelIsChart = (e: { ctrlKey: boolean; metaKey: boolean }, engaged: boolean): boolean => e.ctrlKey || e.metaKey || engaged;

/** A wheel delta in pixels, whatever unit the browser reported it in (lines and pages on some mice). */
export const wheelPixels = (delta: number, mode: number): number => (mode === 1 ? delta * 32 : mode === 2 ? delta * 120 : delta);

/** Fewest and most bars one view may hold. */
export const MIN_BARS = 12, MAX_BARS = 6000;

/**
 * The visible range after one wheel event: `dy` (pixels, down = positive) zooms around the bar under the pointer
 * (`anchor`, a logical index), down zooms out and up zooms in, about 16% per mouse notch (100px); `dx` (pixels,
 * sideways on a trackpad) pans, `width` being the plot's width in pixels.
 */
export function wheelRange(r: Range, anchor: number, dy: number, dx: number, width: number): Range {
  const span = r.to - r.from;
  if (!(span > 0)) return r;
  let from = r.from, to = r.to;
  if (dy !== 0) {
    const a = Math.min(Math.max(anchor, from), to);
    const want = Math.min(MAX_BARS, Math.max(MIN_BARS, span * Math.exp(dy * 0.0015)));
    const k = want / span;
    from = a - (a - from) * k;
    to = a + (to - a) * k;
  }
  if (dx !== 0 && width > 0) {
    const shift = (dx / width) * (to - from);
    from += shift; to += shift;
  }
  return { from, to };
}
