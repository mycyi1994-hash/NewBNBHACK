// Where each screen lives in the address bar, so the browser's Back and Forward move between screens and a reload
// lands on the screen that was open. The four main screens are hashes (#trade, #market, #mine, #build); the pages
// opened by address keep their query (?vault=0x…, ?vault alone for the list, ?trust; #trust works too). Anything
// else in the query (a share link's ?agent=…) is left for its own code.

export type View = 'trade' | 'agents' | 'build' | 'mine' | 'vault' | 'trust';

/** The real vault Moa's own agent has traded from on mainnet: what a logged-out visitor can look inside and test. */
export const SHOWCASE_VAULT = '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6';

const HASH: Record<Exclude<View, 'vault'>, string> = { trade: 'trade', agents: 'market', build: 'build', mine: 'mine', trust: 'trust' };

/** The screen an address opens, or null when it names none (the first screen then). */
export function viewAt(search: string, hash: string): View | null {
  const q = new URLSearchParams(search);
  if (q.has('vault')) return 'vault';
  if (q.has('trust')) return 'trust';
  const h = hash.replace(/^#/, '');
  const v = (Object.keys(HASH) as (keyof typeof HASH)[]).find((k) => HASH[k] === h);
  return v ?? null;
}

/**
 * The address for a screen, from the current one: `?vault=<address>` for a vault (no address: the list), a hash for
 * the others. Leaving a page opened by address drops its query, so a reload lands where the user is.
 */
export function urlFor(v: View, at: { pathname: string; search: string }, vault?: string): string {
  const q = new URLSearchParams(at.search);
  q.delete('vault'); q.delete('trust');
  if (v === 'vault') {
    const rest = q.toString();
    return `${at.pathname}?vault${vault ? `=${vault}` : ''}${rest ? `&${rest}` : ''}`;
  }
  const rest = q.toString();
  return `${at.pathname}${rest ? `?${rest}` : ''}#${HASH[v]}`;
}
