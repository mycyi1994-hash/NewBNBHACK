// The "Recent swaps" tab in plain words (src/RecentSwaps.tsx). Pure: no React, so it is tested on its own.

/** How long ago, as one number and its unit: under a minute in seconds, then minutes, hours, days. */
export function agoOf(at: number, now: number): { n: number; u: 's' | 'm' | 'h' | 'd' } {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return { n: s, u: 's' };
  if (s < 3600) return { n: Math.round(s / 60), u: 'm' };
  if (s < 86_400) return { n: Math.round(s / 3600), u: 'h' };
  return { n: Math.round(s / 86_400), u: 'd' };
}

/** A price with its dollar sign: whole dollars from $1,000 ("$59,130"), cents from $1, four figures under that. */
export function usdPrice(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v >= 1000) return `$${Math.round(v).toLocaleString('en-US')}`;
  if (v >= 1) return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${v.toLocaleString('en-US', { maximumSignificantDigits: 4 })}`;
}

/** A dollar amount: cents under $1,000, whole dollars above. */
export const usdAmount = (v: number) => `$${v.toLocaleString('en-US', v >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A pool with fewer than this many swaps in its 24 hours is called quiet, said once under the rows. */
export const QUIET_SWAPS = 5;
