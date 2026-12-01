// The agent lists the browser shows, from the server's cache (one request, scored every ~5 minutes, with the time it
// was scored). The user's own made agents are always scored here: they live in this browser. See server/agentCache.ts.
// Round 10 (team S): the browser no longer scores a market's list itself when the cache is slow. A freshly started
// server takes minutes to read the pools and score everything; the browser used to give up after 8 seconds and score
// locally without the pool's depth, so its numbers left out price impact and were better than a hire would get. Now it
// keeps asking, says "점수 계산 중" (useScoring) while it waits, and only after SCORING_MAX_MS says the list did not load.
import { useSyncExternalStore } from 'react';
import * as cex from './cex.ts';
import { madeAgents, seedFillModel, type Agent } from './agents.ts';
import type { Asset } from './intent.ts';
import { unpack, type AgentSet } from './agentWire.ts';

/** How long the first ask for the cache may take. */
export const CACHE_WAIT_MS = 8_000;
/** While the server is still scoring: how long each later ask may take, and the pause between two asks. */
export const SCORING_ASK_MS = 60_000, SCORING_PAUSE_MS = 5_000;
/** How long the browser keeps asking before it says the list did not load (the screens then offer a retry). */
export const SCORING_MAX_MS = 6 * 60_000;

/** A signal that ends after `ms`, or earlier when `outer` ends. */
const within = (ms: number, outer?: AbortSignal): AbortSignal => {
  const t = AbortSignal.timeout(ms);
  return outer && typeof AbortSignal.any === 'function' ? AbortSignal.any([t, outer]) : t;
};

/** The cached sets for a query, unpacked, or null when the server cannot give them in time. `at` is the oldest set's time. */
export async function fromCache(query: string, wait = CACHE_WAIT_MS, signal?: AbortSignal): Promise<{ agents: Agent[]; at: number } | null> {
  try {
    const r = await fetch(`/api/agents?${query}`, { signal: within(wait, signal) });
    if (!r.ok) return null;
    const { sets } = (await r.json()) as { sets: AgentSet[] };
    if (!Array.isArray(sets) || !sets.length) return null;
    for (const s of sets) for (const [symbol, model] of Object.entries(s.fills ?? {})) seedFillModel(symbol, model);
    return { agents: sets.flatMap((s) => s.agents.map(unpack)), at: Math.min(...sets.map((s) => s.at)) };
  } catch { return null; }
}

/* ---------- "점수 계산 중": lists waiting on the server's scoring ---------- */

let waiting = 0;
const subs = new Set<() => void>();
const bump = (d: number) => { waiting = Math.max(0, waiting + d); for (const f of subs) f(); };
/** Whether some list on screen is waiting for the server to finish scoring (after its first ask came back empty). */
export const scoringNow = () => waiting > 0;
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** For a screen: true while a list waits for the server's scoring, so it can say "점수 계산 중" instead of a bare skeleton. */
export const useScoring = (): boolean => useSyncExternalStore(subscribe, scoringNow, () => false);

export interface WaitOpts { signal?: AbortSignal; first?: number; ask?: number; pause?: number; max?: number }
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((ok) => {
  const id = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(id); ok(); }, { once: true });
});

/**
 * The cached sets for a query, waiting while the server is still scoring them (never scored here instead). Throws when
 * the server has not answered within `max`, or when `signal` ends (the screen moved on).
 */
export async function cacheOrWait(query: string, o: WaitOpts = {}): Promise<{ agents: Agent[]; at: number }> {
  const { signal, first = CACHE_WAIT_MS, ask = SCORING_ASK_MS, max = SCORING_MAX_MS } = o;
  const start = Date.now();
  let counted = false;
  try {
    for (let k = 0; ; k++) {
      if (signal?.aborted) throw new Error('The screen moved on.');
      const got = await fromCache(query, k === 0 ? first : Math.min(ask, Math.max(1, max - (Date.now() - start))), signal);
      if (got) return got;
      if (signal?.aborted) throw new Error('The screen moved on.');
      if (!counted) { counted = true; bump(1); }
      if (Date.now() - start >= max) throw new Error('The agents are still being scored on the server.');
      await pause(o.pause ?? SCORING_PAUSE_MS, signal);
    }
  } finally { if (counted) bump(-1); }
}

/** The agents under a chart: the market's own, the user's made ones and, on the HSKSwap tab, the coin's collect agents. */
export async function marketAgents(venue: 'cex' | 'dex', market: cex.Market, asset: Asset, signal?: AbortSignal): Promise<{ list: Agent[]; at: number }> {
  const keys = [`m:${market.symbol}`, ...(venue === 'dex' ? [`c:${asset}`] : [])].join(',');
  const [cached, made] = await Promise.all([cacheOrWait(`keys=${keys}`, { signal }), madeAgents(market).catch(() => [] as Agent[])]);
  return { list: [...cached.agents, ...made], at: cached.at };
}

/** Every agent in the market: the cache's default sets (waiting while the server scores them). */
export async function allAgents(signal?: AbortSignal): Promise<{ agents: Agent[]; at: number }> {
  return cacheOrWait('', { signal });
}
