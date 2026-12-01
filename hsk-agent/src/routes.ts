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
  const h = hash.replace(/^#/, '').split('?')[0];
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

/* ---------- one agent open on the trade screen: #trade?agent=<id> (&side=cex on the exchange side) ---------- */

export type Side = 'dex' | 'cex';
/** The agent the address opens on the trade screen, or null. The HSKSwap side unless it says `side=cex`. */
export function agentAt(hash: string): { id: string; side: Side } | null {
  const h = hash.replace(/^#/, '');
  const cut = h.indexOf('?');
  if (cut < 0 || h.slice(0, cut) !== HASH.trade) return null;
  const q = new URLSearchParams(h.slice(cut + 1));
  const id = q.get('agent');
  return id ? { id, side: q.get('side') === 'cex' ? 'cex' : 'dex' } : null;
}

/**
 * The trade screen's address with one agent open (or none: plain #trade), from the current address. The query before
 * the hash (a share link's ?agent=…) is left alone.
 */
export function tradeUrl(at: { pathname: string; search: string }, agent: { id: string; side: Side } | null): string {
  if (!agent) return `${at.pathname}${at.search}#${HASH.trade}`;
  const q = new URLSearchParams({ agent: agent.id });
  if (agent.side === 'cex') q.set('side', 'cex');
  return `${at.pathname}${at.search}#${HASH.trade}?${q.toString()}`;
}
