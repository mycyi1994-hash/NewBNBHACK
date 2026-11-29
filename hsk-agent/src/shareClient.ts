// The browser's side of sharing: the server's list of shared agents, publishing and stopping, counting a hire,
// each shared agent's backtest (run here, on the same candles and code as every other agent), and the two vault
// calls a creator fee needs: reading what the owner approved, and approving it from the owner's own wallet.
import { useCallback, useEffect, useState } from 'react';
import { decodeFunctionResult, encodeFunctionData, keccak256, parseUnits, stringToHex } from 'viem';
import * as cex from './cex.ts';
import { scoreMadeLive, type Agent } from './agents.ts';
import { authHeaders, chainCall, sendTx, useSession, type Net } from './account.ts';
import { SHARED_PREFIX, type SharedAgent, type SharedTag } from './share.ts';
import type { MadeSpec } from './spec.ts';

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders() }, body: JSON.stringify(body) });

/** What is shared now: people's agents and the built-in examples, each with the server's hire and like counts. Logged in, each also says whether this wallet likes it. */
export async function listShared(): Promise<SharedAgent[]> {
  const r = await fetch('/api/shared', { headers: authHeaders() });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return ((await r.json()) as { agents: SharedAgent[] }).agents;
}
/** One shared agent (also one its creator stopped sharing), or null when there is none with this id. */
export async function getShared(id: string): Promise<SharedAgent | null> {
  const r = await fetch(`/api/shared/${encodeURIComponent(id)}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return ((await r.json()) as { agent: SharedAgent }).agent;
}

export type Fees = { state: 'ok'; totalUsdt: string; payments: number; vaults: number; fromBlock: string } | { state: 'unavailable'; reason: 'demo' | 'chain'; detail?: string };
export async function mineShared(): Promise<{ agents: SharedAgent[] } | null> {
  const r = await fetch('/api/shared/mine', { headers: authHeaders() });
  return r.ok ? ((await r.json()) as { agents: SharedAgent[] }) : null;
}
/** What the vaults have paid this wallet, read from the chain by the server. */
export async function feesShared(): Promise<Fees> {
  try {
    const r = await fetch('/api/shared/fees', { headers: authHeaders() });
    return r.ok ? ((await r.json()) as { fees: Fees }).fees : { state: 'unavailable', reason: 'chain', detail: `HTTP ${r.status}` };
  } catch (e) { return { state: 'unavailable', reason: 'chain', detail: e instanceof Error ? e.message : String(e) }; }
}

export type PublishWhy = 'invalid' | 'fee' | 'tooMany' | 'tooManyEver' | 'login' | 'failed';
export async function publishShared(spec: MadeSpec, feeBps: number, nick: string): Promise<{ ok: true; agent: SharedAgent } | { ok: false; why: PublishWhy }> {
  try {
    const r = await fetch('/api/shared', json({ spec, feeBps, nick }));
    const j = (await r.json().catch(() => null)) as { ok?: boolean; agent?: SharedAgent; why?: PublishWhy } | null;
    if (r.ok && j?.agent) return { ok: true, agent: j.agent };
    return { ok: false, why: r.status === 401 ? 'login' : j?.why ?? 'failed' };
  } catch { return { ok: false, why: 'failed' }; }
}
export async function unpublishShared(id: string): Promise<boolean> {
  try { return (await fetch('/api/shared/unpublish', json({ id }))).ok; } catch { return false; }
}
/** Tell the server this wallet hired it. Only a logged-in wallet counts; the server counts each wallet once. */
export async function countHire(id: string): Promise<void> {
  try { await fetch('/api/shared/hire', json({ id })); } catch { /* the count is the server's; nothing to do here */ }
}

/**
 * Like it, or take the like back. The answer is the server's record after the change (its count and this wallet's
 * `liked`): the page shows that, never a number of its own. Null when the server did not take it (not logged in, or
 * it did not answer).
 */
export async function likeShared(id: string, on: boolean): Promise<SharedAgent | null> {
  try {
    const r = await fetch('/api/shared/like', json({ id, on }));
    const j = r.ok ? ((await r.json().catch(() => null)) as { agent?: SharedAgent } | null) : null;
    return j?.agent ?? null;
  } catch { return null; }
}

let feesAnswer: Promise<boolean> | null = null;
/** Does this server let a new share ask a creator fee? Asked once per visit; false when it does not answer. */
export const feesLive = (): Promise<boolean> =>
  (feesAnswer ??= fetch('/api/terms').then((r) => (r.ok ? r.json() : null)).then((j: { creatorFees?: unknown } | null) => j?.creatorFees === true, () => { feesAnswer = null; return false; }));
/** The same as a hook: false until the server says yes, so no fee picker shows while it is unknown. */
export function useFeesLive(): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => { let alive = true; void feesLive().then((v) => { if (alive) setLive(v); }); return () => { alive = false; }; }, []);
  return live;
}

export const tagOf = (s: SharedAgent): SharedTag => ({ id: s.id, creator: s.creator, ...(s.nick ? { nick: s.nick } : {}), feeBps: s.feeBps, hires: s.hires, ...(s.removedAt ? { removedAt: s.removedAt } : {}) });
/** A shared agent with its backtest, run in this browser exactly as for any made agent. Null when its candles do not load. */
export async function scoreShared(s: SharedAgent): Promise<Agent | null> {
  const m = cex.MARKETS.find((x) => x.symbol === s.spec.market);
  if (!m) return null;
  const a = await scoreMadeLive(s.spec, m);
  return a && { ...a, id: SHARED_PREFIX + s.id, shared: tagOf(s) };
}

export type Scored = { s: SharedAgent; a: Agent | null | 'fail' | undefined };
// A shared rule never changes under its id, so its backtest is run once per visit; one that failed is run again when asked.
const scores = new Map<string, Promise<Agent | null>>();
const scoreOnce = (s: SharedAgent): Promise<Agent | null> => {
  let p = scores.get(s.id);
  if (!p) { p = scoreShared(s); scores.set(s.id, p); p.then((a) => { if (!a) scores.delete(s.id); }, () => scores.delete(s.id)); }
  return p;
};
/**
 * The shared agents and their backtests as they come in. `list` is null while loading and 'fail' when the server did
 * not answer. The list is read again when a wallet logs in or out (for its own likes), keeping the backtests it has.
 * `like` sends one like and puts the server's answer in the list.
 */
export function useShared() {
  const session = useSession();
  const [list, setList] = useState<Scored[] | null | 'fail'>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    listShared().then((xs) => {
      if (!alive) return;
      setList((cur) => xs.map((s) => ({ s, a: Array.isArray(cur) ? cur.find((x) => x.s.id === s.id)?.a ?? undefined : undefined })));
      const put = (id: string, a: Scored['a']) => alive && setList((cur) => (Array.isArray(cur) ? cur.map((x) => (x.s.id === id ? { ...x, a } : x)) : cur));
      for (const s of xs) scoreOnce(s).then((a) => put(s.id, a && { ...a, shared: tagOf(s) }), () => put(s.id, 'fail'));
    }, () => alive && setList((cur) => (Array.isArray(cur) ? cur : 'fail')));
    return () => { alive = false; };
  }, [n, session?.token]);
  const like = useCallback(async (id: string, on: boolean): Promise<boolean> => {
    const s = await likeShared(id, on);
    if (!s) return false;
    // Only the counts and this wallet's like come from the answer; the rule on screen stays the one that was scored.
    setList((cur) => (Array.isArray(cur) ? cur.map((x) => (x.s.id === id ? { ...x, s: { ...x.s, likes: s.likes, hires: s.hires, liked: s.liked } } : x)) : cur));
    return true;
  }, []);
  return { list, reload: useCallback(() => { setList(null); setN((x) => x + 1); }, []), like };
}

/** The wallet's own shared agents. Null while loading or logged out. */
export function useMineShared() {
  const s = useSession();
  const [v, setV] = useState<{ agents: SharedAgent[] } | null | 'fail'>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    if (!s) { setV(null); return; }
    mineShared().then((x) => alive && setV(x ?? 'fail'), () => alive && setV('fail'));
    return () => { alive = false; };
  }, [s?.token, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { mine: v, reload: useCallback(() => setN((x) => x + 1), []) };
}
/** The fees this wallet received as a creator. Null while the server reads the chain. */
export function useFeesShared() {
  const s = useSession();
  const [v, setV] = useState<Fees | null>(null);
  useEffect(() => {
    let alive = true;
    setV(null);
    if (s) void feesShared().then((x) => alive && setV(x));
    return () => { alive = false; };
  }, [s?.token]); // eslint-disable-line react-hooks/exhaustive-deps
  return v;
}

/* ---------- the owner's approval on their own vault ---------- */

const FEE_ABI = [
  { type: 'function', name: 'creatorOf', stateMutability: 'view', inputs: [{ name: 'agentId', type: 'bytes32' }], outputs: [{ name: 'creator', type: 'address' }, { name: 'bps', type: 'uint16' }] },
  { type: 'function', name: 'setCreatorFee', stateMutability: 'nonpayable', inputs: [{ name: 'agentId', type: 'bytes32' }, { name: 'creator', type: 'address' }, { name: 'bps', type: 'uint16' }], outputs: [] },
  { type: 'function', name: 'setBudget', stateMutability: 'nonpayable', inputs: [{ name: 'agentId', type: 'bytes32' }, { name: 'usdt', type: 'uint256' }], outputs: [] },
] as const;
type Hex = `0x${string}`;
/** A hired agent's id on the vault (version 3): keccak256 of its id in the app, the same as the server's agentIdOf. */
export const chainAgentId = (hiredId: string): Hex => keccak256(stringToHex(hiredId));

/**
 * What this vault's owner approved for this creator on this hired agent, in basis points (0 when the agent's approved
 * creator is someone else, or none). Throws when the chain cannot be read.
 */
export async function approvedFee(vault: string, hiredId: string, creator: string): Promise<number> {
  const data = encodeFunctionData({ abi: FEE_ABI, functionName: 'creatorOf', args: [chainAgentId(hiredId)] });
  const [who, bps] = decodeFunctionResult({ abi: FEE_ABI, functionName: 'creatorOf', data: await chainCall(vault, data) }) as readonly [string, number];
  return who.toLowerCase() === creator.toLowerCase() ? Number(bps) : 0;
}
/** Approve the creator of one hired agent on my own vault (one transaction from my wallet). The vault refuses more than 1%. */
export const setCreatorFee = (net: Net, vault: string, hiredId: string, creator: string, bps: number) =>
  sendTx(net, vault, encodeFunctionData({ abi: FEE_ABI, functionName: 'setCreatorFee', args: [chainAgentId(hiredId), creator as Hex, bps] }));
/** Give one hired agent its budget on my own vault (counts while budgets are on). */
export const setChainBudget = (net: Net, vault: string, hiredId: string, usd: number) =>
  sendTx(net, vault, encodeFunctionData({ abi: FEE_ABI, functionName: 'setBudget', args: [chainAgentId(hiredId), parseUnits(Math.max(0, usd).toFixed(6), 6)] }));

/** A hired shared agent, scored again from the rule it carries (it is in nobody's local store). */
export async function scoreHired(h: { source: { type: string; agentId?: string }; spec?: MadeSpec; shared?: { id: string; creator: string; nick?: string; feeBps: number } } | undefined): Promise<Agent | null> {
  if (!h?.spec || !h.shared || !h.source.agentId?.startsWith(SHARED_PREFIX)) return null;
  const m = cex.MARKETS.find((x) => x.symbol === h.spec!.market);
  const a = m ? await scoreMadeLive(h.spec, m) : null;
  return a && { ...a, id: h.source.agentId, shared: { ...h.shared } };
}
