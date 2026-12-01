// The price axis's labels. Above $1,000 the cents say nothing on the axis (59,424 rather than 59424.20): whole dollars,
// grouped; the price tags then read the same way.

/** A price axis label above $1,000: whole dollars with thousands separators. */
export const axisWhole = (v: number) => Math.round(v).toLocaleString('en-US');
/** Whether a chart whose last close is this uses whole-dollar labels. */
export const wholeDollars = (lastClose: number) => lastClose >= 1000;
