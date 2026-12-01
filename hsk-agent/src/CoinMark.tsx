/**
 * Coin mark: the three HSK Chain coins each get the coin's colour with a simple glyph drawn for Moa (src/styles.css,
 * `.coin-btc` and friends: a B with two strokes, a three-bar E, an H; no copied logo); any other coin gets its first letter.
 * Decorative: the coin's name is always written beside it.
 */
export function CoinMark({ base, big }: { base: string; big?: boolean }) {
  const known = ['BTC', 'ETH', 'HSK'].includes(base);
  return known
    ? <span className={`coin coin-${base.toLowerCase()}${big ? ' big' : ''}`} aria-hidden />
    : <span className={`coin-letter coin-l-${(base.charCodeAt(0) + base.length) % 5}${big ? ' big' : ''}`} aria-hidden>{base.slice(0, 1)}</span>;
}
