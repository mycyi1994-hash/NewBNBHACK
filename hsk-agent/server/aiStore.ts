// Moa AI's decisions (src/aiPilot.ts), kept in one JSON file in MOA_DATA_DIR and written like the other stores
// (a temporary file, then renamed). Bounded: the last KEEP decisions per coin, about a year and a half at one every
// four hours. Nothing in it is secret; the API serves it read-only.
// The same file keeps, under `anchors`, each round's record on HSK Chain (server/aiAnchor.ts): one attempt per candle
// with its transaction and block. They sit beside the decisions, never inside one: a decision's hash covers every
// field it has, so nothing may be added to it afterwards.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Hex } from 'viem';
import type { Asset } from '../src/intent.ts';
import { AI_EVERY_MS, AI_MARKET, COINS, NEXT, gradeAll, paperTrack, type AiDecision, type AiFeed, type AiState } from '../src/aiPilot.ts';
import { fillModel } from '../src/agents.ts';
import * as cex from '../src/cex.ts';
import type { FillModel } from '../src/fills.ts';
import { anchorRefs, type AnchorAttempt } from './aiAnchor.ts';

export const KEEP = 3000;
/** Anchor attempts kept: one per candle, so the same year and a half. */
export const KEEP_ANCHORS = 3000;
export const aiFile = (env: Record<string, string | undefined>) => join(env.MOA_DATA_DIR || './data', 'ai-decisions.json');

export interface AiStore {
  list(asset: Asset): AiDecision[];
  add(d: AiDecision): void;
  /** One coin's feed for the API and the agent: the last `n` decisions, newest last, and the paper result over all. */
  feed(asset: Asset, state: AiState, model: string | null, n?: number): AiFeed;
  /** Set when the last call to the model for this coin failed (no answer, or a late one): what was held, the kind, when. */
  trouble(asset: Asset): AiFeed['trouble'];
  /** Every attempt to record a round on chain, oldest candle first (a copy). */
  anchors(): AnchorAttempt[];
  /** Adds an attempt, or replaces the one for the same candle; saved before it returns. */
  putAnchor(a: AnchorAttempt): void;
}

/**
 * The fill model Moa AI's paper result pays on each change of share (round 10, team S): the coin's own, the one its
 * rule agents are scored with (agents.ts `fillModel`: the pool fee, the pool's measured drift from the exchange or the
 * stated haircut, and price impact from the pool's depth, once the server has read the pool). Before the pool is read
 * it is the stated haircut, as for any agent.
 */
export const coinFill = (asset: Asset): FillModel | undefined => { const m = cex.MARKETS.find((x) => x.symbol === AI_MARKET[asset]); return m ? fillModel(m) : undefined; };

export function openAiStore(file?: string, fillOf: (asset: Asset) => FillModel | undefined = coinFill): AiStore {
  let data: Partial<Record<Asset, AiDecision[]>> & { anchors?: AnchorAttempt[] } = {};
  if (file && existsSync(file)) {
    try { const v = JSON.parse(readFileSync(file, 'utf8')) as typeof data; if (v && typeof v === 'object') data = v; } catch { console.error(`[moa] could not read ${file}; Moa AI starts a new record`); }
  }
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(data));
    renameSync(`${file}.tmp`, file);
  };
  const list = (asset: Asset) => (COINS.includes(asset) && Array.isArray(data[asset]) ? data[asset]! : []);
  // The last time the model was called for this coin (a hold for old or missing data makes no call and hides nothing).
  const trouble = (asset: Asset): AiFeed['trouble'] => {
    const called = [...list(asset)].reverse().find((d) => d.model !== null);
    return called && (called.held === 'callFailed' || called.held === 'timeout') ? { held: called.held, ...(called.fail ? { kind: called.fail } : {}), at: called.at } : undefined;
  };
  const anchors = () => (Array.isArray(data.anchors) ? data.anchors.filter((a) => a && typeof a.candle === 'number') : []);
  return {
    list,
    add: (d) => { data[d.asset] = [...list(d.asset), d].slice(-KEEP); save(); },
    trouble,
    anchors,
    putAnchor: (a) => { data.anchors = [...anchors().filter((x) => x.candle !== a.candle), a].sort((x, y) => x.candle - y.candle).slice(-KEEP_ANCHORS); save(); },
    feed: (asset, state, model, n = 30) => {
      const all = list(asset);
      // An AI that is off is off, not failing: the feed names trouble only while it is deciding.
      const t = state === 'on' ? trouble(asset) : undefined;
      const { grades, score } = gradeAll(all);
      const decisions = all.slice(-Math.max(1, Math.min(200, n)));
      const pick = <T>(m: Map<Hex, T>) => Object.fromEntries(decisions.filter((d) => m.has(d.hash)).map((d) => [d.hash, m.get(d.hash)!])) as Record<Hex, T>;
      const next = gradeAll(all, NEXT);
      // Where the decisions sent here are recorded on chain; left out when none of them is.
      const onChain = pick(anchorRefs(anchors()));
      return { asset, state, every: AI_EVERY_MS, model, ...(t ? { trouble: t } : {}), decisions, paper: paperTrack(all, fillOf(asset)), ...(score ? { score, grades: pick(grades) } : {}), ...(next.score ? { scoreNext: next.score, gradesNext: pick(next.grades) } : {}), count: all.length, ...(Object.keys(onChain).length ? { anchors: onChain } : {}) };
    },
  };
}
