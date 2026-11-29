// Shared agents, kept on the server so anyone can find and hire them. One JSON file in MOA_DATA_DIR, written the
// same way as the auto agents (server/autoStore.ts): in memory, then to a temporary file renamed over the old one.
// The creator is always the wallet of the session that published, never something the request says.
// Hires and likes are counted here, one per wallet, the creator's own not included: each count is the length of a
// list of wallets, never a number kept or set by hand. The built-in examples (src/sharedSeeds.ts) are served beside
// what people shared; only who hired or liked them is stored.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MAX_EVER_PER_WALLET, MAX_LIVE_PER_WALLET, MAX_NICK, cleanSpec, plainText, validFee, type SharedAgent } from '../src/share.ts';

interface Row { id: string; sourceId: string; spec: SharedAgent['spec']; creator: string; nick?: string; feeBps: number; createdAt: number; removedAt?: number; hirers: string[]; likers?: string[] }
/** The wallets that hired or liked one of the built-in examples (the examples themselves are code, not data). */
interface SeedCount { hirers: string[]; likers: string[] }
interface Data { agents: Row[]; seeds?: Record<string, SeedCount> }

export type Publish =
  | { ok: true; agent: SharedAgent; again?: boolean }
  | { ok: false; why: 'invalid' | 'fee' | 'tooMany' | 'tooManyEver' };

export interface ShareStore {
  /** What is shared now, newest first: what people shared, then the built-in examples. With `viewer`, each says whether that wallet likes it. */
  list(viewer?: string): SharedAgent[];
  /** One shared agent, also after its creator stopped sharing it (then with removedAt). */
  get(id: string, viewer?: string): SharedAgent | undefined;
  /** Everything this wallet has shared, stopped ones too. */
  mine(creator: string): SharedAgent[];
  publish(creator: string, body: { spec?: unknown; feeBps?: unknown; nick?: unknown }, now?: number): Publish;
  unpublish(creator: string, id: string, now?: number): SharedAgent | undefined;
  /** Count a hire by this wallet. Returns the agent with its count, or undefined when there is no such agent. */
  hire(id: string, by: string): SharedAgent | undefined;
  /**
   * This wallet likes it, or takes its like back: `on` says which, and without it the like is toggled. One like per
   * wallet per agent, the creator's own not counted, none new once it is stopped. Returns the agent with its count
   * and this wallet's `liked`, or undefined when there is no such agent.
   */
  like(id: string, by: string, on?: boolean): SharedAgent | undefined;
}

const low = (a: string) => a.toLowerCase();
// The counts are the lengths of the lists of wallets, and nothing else: there is no other way to move them.
/** A list of wallets as it counts: each different wallet once, whatever else the file holds. */
const wallets = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter((w): w is string => typeof w === 'string').map(low))] : []);
const out = (r: Row, viewer?: string): SharedAgent => {
  const hirers = wallets(r.hirers), likers = wallets(r.likers);
  return {
    id: r.id, spec: r.spec, creator: r.creator, ...(r.nick ? { nick: r.nick } : {}), feeBps: r.feeBps, createdAt: r.createdAt, ...(r.removedAt ? { removedAt: r.removedAt } : {}),
    hires: hirers.length, likes: likers.length, ...(viewer ? { liked: likers.includes(low(viewer)) } : {}),
  };
};
const newId = () => randomBytes(6).toString('hex').replace(/[^a-z0-9]/g, '').slice(0, 10);

/**
 * @param markets the markets a shared agent may read (those the vaults can trade)
 * @param seeds built-in examples served beside what people shared (src/sharedSeeds.ts). They are code: they cannot be
 *   published over, stopped or changed; only the wallets that hired or liked them are kept in the file.
 */
export function openShares(file: string | undefined, markets: readonly string[], seeds: readonly SharedAgent[] = []): ShareStore {
  let data: Data = { agents: [] };
  if (file && existsSync(file)) {
    try { const v = JSON.parse(readFileSync(file, 'utf8')) as Data; if (v && Array.isArray(v.agents)) data = v; } catch { console.error(`[moa] could not read ${file}; starting with no shared agents`); }
  }
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file);
  };
  const find = (id: string) => data.agents.find((r) => r.id === id);
  const seedOf = (id: string) => seeds.find((s) => s.id === id);
  /** An example's counts, read from the file as lists of wallets (anything else in the file counts for nothing). */
  const countOf = (id: string): SeedCount => { const c = data.seeds?.[id]; return { hirers: wallets(c?.hirers), likers: wallets(c?.likers) }; };
  const seedOut = (s: SharedAgent, viewer?: string): SharedAgent => {
    const c = countOf(s.id);
    return { ...s, hires: c.hirers.length, likes: c.likers.length, ...(viewer ? { liked: c.likers.includes(low(viewer)) } : {}) };
  };
  /** Add or remove one wallet in a list; true when the list changed. */
  const put = (list: string[], who: string, on: boolean) => {
    const i = list.indexOf(who);
    if (on === i >= 0) return false;
    if (on) list.push(who); else list.splice(i, 1);
    return true;
  };
  return {
    list: (viewer) => [...data.agents.filter((r) => !r.removedAt).sort((a, b) => b.createdAt - a.createdAt).map((r) => out(r, viewer)), ...seeds.map((s) => seedOut(s, viewer))],
    get: (id, viewer) => { const s = seedOf(id); if (s) return seedOut(s, viewer); const r = find(id); return r && out(r, viewer); },
    mine: (creator) => data.agents.filter((r) => low(r.creator) === low(creator)).sort((a, b) => b.createdAt - a.createdAt).map((r) => ({ ...out(r), sourceId: r.sourceId })),
    publish(creator, body, now = Date.now()) {
      if (!validFee(body.feeBps)) return { ok: false, why: 'fee' };
      const sourceId = plainText((body.spec as { id?: unknown } | null)?.id, 40);
      const own = data.agents.filter((r) => low(r.creator) === low(creator));
      // Sharing the same agent twice gives the same link back.
      const again = sourceId ? own.find((r) => r.sourceId === sourceId && !r.removedAt) : undefined;
      if (again) return { ok: true, agent: out(again), again: true };
      if (own.filter((r) => !r.removedAt).length >= MAX_LIVE_PER_WALLET) return { ok: false, why: 'tooMany' };
      if (own.length >= MAX_EVER_PER_WALLET) return { ok: false, why: 'tooManyEver' };
      let id = newId();
      while (find(id) || seedOf(id)) id = newId();
      const spec = cleanSpec(body.spec, markets, id, now);
      if (!spec) return { ok: false, why: 'invalid' };
      const nick = plainText(body.nick, MAX_NICK);
      const row: Row = { id, sourceId, spec, creator, ...(nick ? { nick } : {}), feeBps: body.feeBps, createdAt: now, hirers: [], likers: [] };
      data.agents.push(row);
      save();
      return { ok: true, agent: out(row) };
    },
    unpublish(creator, id, now = Date.now()) {
      // An example has no creator's wallet, so nobody can stop sharing it.
      const r = find(id);
      if (!r || low(r.creator) !== low(creator)) return undefined;
      if (!r.removedAt) { r.removedAt = now; save(); }
      return out(r);
    },
    hire(id, by) {
      const s = seedOf(id);
      if (s) {
        const c = countOf(id);
        if (put(c.hirers, low(by), true)) { data.seeds = { ...data.seeds, [id]: c }; save(); }
        return seedOut(s, by);
      }
      const r = find(id);
      if (!r) return undefined;
      // A stopped agent takes no new hires; the creator hiring their own agent is not a hire by someone else.
      if (!r.removedAt && low(by) !== low(r.creator) && !r.hirers.includes(low(by))) { r.hirers.push(low(by)); save(); }
      return out(r, by);
    },
    like(id, by, on) {
      const who = low(by), s = seedOf(id);
      if (s) {
        const c = countOf(id);
        if (put(c.likers, who, on ?? !c.likers.includes(who))) { data.seeds = { ...data.seeds, [id]: c }; save(); }
        return seedOut(s, by);
      }
      const r = find(id);
      if (!r) return undefined;
      const likers = wallets(r.likers), want = on ?? !likers.includes(who);
      // A like can always be taken back; a new one needs the agent to be shared still, and to be someone else's.
      if ((!want || (!r.removedAt && who !== low(r.creator))) && put(likers, who, want)) { r.likers = likers; save(); }
      return out(r, by);
    },
  };
}

export const sharesFile = (env: Record<string, string | undefined>) => join(env.MOA_DATA_DIR || './data', 'shared.json');
