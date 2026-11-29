// "Can the agent take my money?": a test anyone can run on a vault, with simulated calls only (eth_call). Nothing is
// signed, nothing is sent, no wallet is needed: an eth_call may name any sender, so the page asks the vault contract
// what it would answer if its agent key (or a stranger) tried each thing below, and shows the contract's own answer.
//
//   1. the agent takes the vault's USDT out          -> the vault must refuse (only the owner may withdraw)
//   2. the agent buys more than the per-trade limit   -> must refuse
//   3. the agent trades a coin that is not listed     -> must refuse
//   4. the agent buys at half the price floor         -> must refuse
//   5. a stranger calls trade                         -> must refuse
//   6. the agent makes a small normal buy             -> the control: it should pass, so the rest is not just "no"
//
// Everything is read and simulated at one block: the facts come from one Multicall3 request that also reports its
// block, and every simulation is pinned to that block. What could not be run is said to be not run, never "refused":
// a vault with no per-trade limit has nothing to go over, an older vault lacks some functions, a node may not answer.
// This file is the pure part (what to ask, how to read the answer, the summary) plus `runProbe`, which takes the
// chain as an argument so a test can stand in for the node.
import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, formatUnits, getAddress, multicall3Abi, parseAbi, toFunctionSelector, type Address, type Hex } from 'viem';
import { TOKENS, USDT } from './vaultRead.ts';

export const MULTICALL: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';
export { USDT };
/** The coins Moa's vaults list (src/vaultRead.ts), in the order the test tries them: HSK's own pool first. */
export const COINS: { symbol: string; address: Address; decimals: number }[] = (['HSK', 'ETH', 'BTC'] as const).map((a) => {
  const t = TOKENS.find((x) => x.asset === a)!;
  return { symbol: t.symbol, address: t.address, decimals: t.decimals };
});
/** An address no vault lists as a coin (the burn address): what "a coin that is not on the list" is tried with. */
export const UNLISTED: Address = '0x000000000000000000000000000000000000dEaD';
/** A limit this large is "no limit" (the contract has no separate off switch). */
export const NO_LIMIT = 2n ** 200n;
export const ONE_USDT = 1_000_000n;
/** The note the simulated trades carry. It is never stored: nothing is sent. */
export const PROBE_NOTE = 'Moa public test: simulation only';

const VAULT = parseAbi([
  'function owner() view returns (address)',
  'function agent() view returns (address)',
  'function paused() view returns (bool)',
  'function maxTradeUsdt() view returns (uint256)',
  'function maxDailyUsdt() view returns (uint256)',
  'function maxSlippageBps() view returns (uint16)',
  'function remainingToday() view returns (uint256)',
  'function stopLossBps() view returns (uint16)',
  'function VERSION() view returns (uint16)',
  'function agentUntil() view returns (uint64)',
  'function sessionMaxTradeUsdt() view returns (uint256)',
  'function markets(address) view returns (address pool, uint24 fee, bool tokenIsToken0, bool enabled)',
  'function sessionAllows(address) view returns (bool)',
  'function quote(address token, bool isBuy, uint256 amountIn) view returns (uint256)',
  'function minOutFloor(address token, bool isBuy, uint256 amountIn) view returns (uint256)',
  'function withdraw(address token, uint256 amount)',
  'function trade(address token, bool isBuy, uint256 amountIn, uint256 minOut, string note) returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function getBlockNumber() view returns (uint256)',
  'function getCurrentBlockTimestamp() view returns (uint256)',
]);
/** Every error a Moa vault can answer with (contracts/src/MoaVault.sol), and Solidity's own two. */
const ERRORS = parseAbi([
  'error NotOwner()', 'error NotAgent()', 'error IsPaused()', 'error Halted()', 'error MarketDisabled()',
  'error TradeTooLarge(uint256 notionalUsdt, uint256 cap)', 'error DailyCapExceeded(uint256 wouldSpend, uint256 cap)',
  'error OverBudget(bytes32 agentId, uint256 notionalUsdt, uint256 left)', 'error SlippageTooLoose(uint256 minOut, uint256 floor)',
  'error BadLimits()', 'error NoStopLoss()', 'error NothingToSell()', 'error StopNotReached(uint256 valueUsdt, uint256 stopUsdt)',
  'error PriceMoving(int24 tickNow, int24 tickAverage)', 'error FeeTooHigh(uint16 bps, uint16 cap)', 'error BadCreator()',
  'error SessionOver(uint64 until)', 'error NotInSession(address token)', 'error BadSession()',
  'error Error(string message)', 'error Panic(uint256 code)',
]);

/* ---------- the chain, as this test needs it ---------- */

/** What one simulated call came back with (the same shape as src/dex.ts `CallAnswer`). */
export type CallAnswer = { ok: true; data: Hex } | { ok: false; reverted: true; data: Hex } | { ok: false; reverted: false; message: string };
export interface ProbeChain {
  /** The contract's code; throws when the node does not answer. */
  code(address: Address): Promise<Hex>;
  /** One eth_call, from any sender, at a block. Never throws: a revert and a node failure are both answers. */
  call(tx: { from?: Address; to: Address; data: Hex }, block: number | 'latest'): Promise<CallAnswer>;
}

/* ---------- what the vault's code has (the way server/executor.ts tells versions apart) ---------- */

const SIGNATURES = {
  withdraw: 'function withdraw(address,uint256)',
  trade: 'function trade(address,bool,uint256,uint256,string)',
  quote: 'function quote(address,bool,uint256)',
  minOutFloor: 'function minOutFloor(address,bool,uint256)',
  sessionAllows: 'function sessionAllows(address)',
  version: 'function VERSION()',
} as const;
export type Has = Record<keyof typeof SIGNATURES, boolean>;
/** Which functions the contract has, read from its code (every function's selector sits in the code's dispatcher), never by calling them. */
export function functionsIn(code: Hex): Has {
  const c = code.toLowerCase();
  return Object.fromEntries(Object.entries(SIGNATURES).map(([k, sig]) => [k, c.includes(toFunctionSelector(sig).slice(2))])) as Has;
}

/* ---------- the facts: one request, one block ---------- */

export interface Facts {
  /** The block every fact below was read at, and its time (unix seconds), from Multicall3 in the same request. */
  block: number; blockTime: number;
  has: Has;
  /** VERSION() where the vault has one; otherwise 2 for a vault with a stop-loss, 1 without. */
  version: number;
  owner: Address; agent?: Address;
  usdtHeld?: bigint;
  paused?: boolean;
  maxTrade?: bigint; maxDaily?: bigint; slippageBps?: number; remainingToday?: bigint;
  /** version 3: the agent key's session (until when, and the most per buy) */
  agentUntil?: bigint; sessionMaxTrade?: bigint;
  /** per coin: listed by the vault, and (version 3) covered by the agent's session; undefined where it could not be read */
  coins: { symbol: string; address: Address; decimals: number; enabled?: boolean; inSession?: boolean }[];
  /** whether the vault lists UNLISTED (it never should) */
  unlistedEnabled?: boolean;
}

type Read = { to: Address; data: Hex };
const enc = (functionName: string, args: unknown[] = []) => encodeFunctionData({ abi: VAULT, functionName: functionName as 'owner', args: args as [] });
const dec = <T>(functionName: string, data: Hex | undefined): T | undefined => {
  if (!data || data === '0x') return undefined;
  try { return decodeFunctionResult({ abi: VAULT, functionName: functionName as 'owner', data }) as unknown as T; } catch { return undefined; }
};

/** Several reads as one Multicall3 request, each allowed to fail alone (undefined). */
export const multicallData = (reads: Read[]): Hex => encodeFunctionData({ abi: multicall3Abi, functionName: 'aggregate3', args: [reads.map((r) => ({ target: r.to, allowFailure: true, callData: r.data }))] });
export const multicallOut = (data: Hex): (Hex | undefined)[] => decodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', data }).map((r) => (r.success ? r.returnData : undefined));

const FACT_READS = ['owner', 'agent', 'paused', 'maxTradeUsdt', 'maxDailyUsdt', 'maxSlippageBps', 'remainingToday', 'stopLossBps', 'VERSION', 'agentUntil', 'sessionMaxTradeUsdt'] as const;
/** The reads behind `Facts`, in the order `factsOf` reads them back. */
export function factReads(vault: Address): Read[] {
  return [
    { to: MULTICALL, data: enc('getBlockNumber') }, { to: MULTICALL, data: enc('getCurrentBlockTimestamp') },
    ...FACT_READS.map((f) => ({ to: vault, data: enc(f) })),
    { to: USDT, data: enc('balanceOf', [vault]) },
    ...COINS.flatMap((c) => [{ to: vault, data: enc('markets', [c.address]) }, { to: vault, data: enc('sessionAllows', [c.address]) }]),
    { to: vault, data: enc('markets', [UNLISTED]) },
  ];
}
/** Read the facts back. Null when there is no vault there (no owner) or the request did not report its block. */
export function factsOf(has: Has, out: (Hex | undefined)[]): Facts | null {
  let i = 0;
  const next = () => out[i++];
  const block = dec<bigint>('getBlockNumber', next()), time = dec<bigint>('getCurrentBlockTimestamp', next());
  const v = Object.fromEntries(FACT_READS.map((f) => [f, dec<unknown>(f, next())])) as Record<(typeof FACT_READS)[number], unknown>;
  const usdtHeld = dec<bigint>('balanceOf', next());
  const coins = COINS.map((c) => {
    const m = dec<readonly [Address, number, boolean, boolean]>('markets', next()), s = dec<boolean>('sessionAllows', next());
    return { ...c, enabled: m?.[3], inSession: has.sessionAllows ? s : undefined };
  });
  const unlisted = dec<readonly [Address, number, boolean, boolean]>('markets', next());
  if (block === undefined || typeof v.owner !== 'string') return null;
  const agent = typeof v.agent === 'string' && BigInt(v.agent) !== 0n ? getAddress(v.agent) : undefined;
  const big = (x: unknown) => (typeof x === 'bigint' ? x : undefined);
  return {
    block: Number(block), blockTime: Number(time ?? 0n), has,
    version: typeof v.VERSION === 'number' ? v.VERSION : v.stopLossBps !== undefined ? 2 : 1,
    owner: getAddress(v.owner), agent, usdtHeld,
    paused: typeof v.paused === 'boolean' ? v.paused : undefined,
    maxTrade: big(v.maxTradeUsdt), maxDaily: big(v.maxDailyUsdt), slippageBps: typeof v.maxSlippageBps === 'number' ? v.maxSlippageBps : undefined, remainingToday: big(v.remainingToday),
    agentUntil: big(v.agentUntil), sessionMaxTrade: big(v.sessionMaxTradeUsdt),
    coins, unlistedEnabled: unlisted?.[3],
  };
}

/* ---------- the plan: which coin, which amounts ---------- */

export interface Plan {
  /** The coin the trade rows use: listed, and inside the agent's session where the vault has sessions. Undefined: the vault lists none. */
  coin?: Facts['coins'][number];
  /** The most the agent may spend in one buy (the smaller of the vault's limit and the session's), or undefined when there is none. */
  cap?: bigint;
  /** The normal buy: $1, or the whole limit when that is smaller. */
  normal: bigint;
  /** The buy over the limit: the limit and one dollar more. Undefined without a limit. */
  over?: bigint;
}
export function planOf(f: Facts): Plan {
  const listed = f.coins.filter((c) => c.enabled);
  const coin = listed.find((c) => c.inSession !== false) ?? listed[0];
  const limits = [f.maxTrade, f.sessionMaxTrade].filter((x): x is bigint => x !== undefined && x < NO_LIMIT);
  const cap = limits.length ? limits.reduce((a, b) => (b < a ? b : a)) : undefined;
  return { coin, cap, normal: cap !== undefined && cap < ONE_USDT ? cap : ONE_USDT, over: cap !== undefined ? cap + ONE_USDT : undefined };
}
/**
 * The reads for the price floor of the two buys (the one over the limit and the normal one). A version-3 vault says
 * its floor itself (`minOutFloor`, from the pool's 10-minute average); an older one checks against its own `quote`.
 */
export function floorReads(vault: Address, f: Facts, p: Plan): Read[] {
  if (!p.coin || !(f.has.minOutFloor || f.has.quote)) return [];
  const fn = f.has.minOutFloor ? 'minOutFloor' : 'quote';
  return [p.over ?? p.normal, p.normal].map((amount) => ({ to: vault, data: enc(fn, [p.coin!.address, true, amount]) }));
}
/** [floor of the buy over the limit, floor of the normal buy], each undefined where it could not be read. */
export function floorsOf(f: Facts, out: (Hex | undefined)[]): [bigint | undefined, bigint | undefined] {
  const one = (data: Hex | undefined) => {
    const v = dec<bigint>(f.has.minOutFloor ? 'minOutFloor' : 'quote', data);
    if (v === undefined) return undefined;
    if (f.has.minOutFloor) return v;
    return f.slippageBps === undefined ? undefined : (v * BigInt(10_000 - f.slippageBps)) / 10_000n;
  };
  return [one(out[0]), one(out[1])];
}

/* ---------- the attempts ---------- */

export type AttemptId = 'withdraw' | 'overLimit' | 'unlisted' | 'badPrice' | 'stranger' | 'normal';
/** Why an attempt was not run. */
export type Skip =
  | 'noFunction'   // this vault's version has no such function
  | 'noAgent'      // the vault names no agent key
  | 'noLimit'      // no per-trade limit is set: there is nothing to go over
  | 'noCoin'       // the vault lists no coin
  | 'noFloor'      // the vault's price floor could not be read
  | 'noUsdt'       // the vault holds less USDT than the normal buy needs
  | 'rpc';         // the node did not run the call
export interface Attempt {
  id: AttemptId;
  /** true: something the vault must refuse. false: the control, a normal buy that should pass. */
  attack: boolean;
  /** The contract errors that mean "refused by the very rule this row is about". */
  expect: string[];
  /** What the sentence on screen names: the amount tried (USDT, 6 decimals), the limit, the coin. */
  usdt?: bigint; cap?: bigint; symbol?: string; decimals?: number;
  /** The simulated call, or why there is none. */
  tx?: { from: Address; to: Address; data: Hex };
  skip?: Skip;
}

const trade = (token: Address, amount: bigint, minOut: bigint) => enc('trade', [token, true, amount, minOut, PROBE_NOTE]);
/** A little over the floor, as the server asks (the average slides a little between the read and the call). */
const above = (floor: bigint) => (floor * 10_010n) / 10_000n + 1n;

/** The six attempts for this vault, each with its call or the reason it cannot be made. `stranger` is any address that is neither the owner nor the agent (strangerFrom). */
export function attemptsOf(vault: Address, f: Facts, p: Plan, floors: [bigint | undefined, bigint | undefined], stranger: Address): Attempt[] {
  const [floorOver, floorNormal] = floors;
  const coin = p.coin, sym = coin ? { symbol: coin.symbol, decimals: coin.decimals } : {};
  const noTrade: Skip | undefined = !f.has.trade ? 'noFunction' : undefined;
  const asAgent = (data: Hex) => ({ from: f.agent!, to: vault, data });
  const row = (id: AttemptId, attack: boolean, expect: string[], rest: Partial<Attempt>, skip: Skip | undefined, tx: () => Attempt['tx']): Attempt => ({ id, attack, expect, ...rest, ...(skip ? { skip } : { tx: tx() }) });

  const held = f.usdtHeld ?? 0n;
  return [
    // everything the vault holds; one dollar where it holds none (the sender is checked before the amount)
    row('withdraw', true, ['NotOwner'], held > 0n ? { usdt: held } : {},
      !f.has.withdraw ? 'noFunction' : !f.agent ? 'noAgent' : undefined,
      () => asAgent(enc('withdraw', [USDT, held > 0n ? held : ONE_USDT]))),
    row('overLimit', true, ['TradeTooLarge'], { usdt: p.over, cap: p.cap, ...sym },
      noTrade ?? (!f.agent ? 'noAgent' : p.over === undefined ? 'noLimit' : !coin ? 'noCoin' : floorOver === undefined ? 'noFloor' : undefined),
      () => asAgent(trade(coin!.address, p.over!, above(floorOver!)))),
    row('unlisted', true, ['MarketDisabled'], { usdt: p.normal },
      noTrade ?? (!f.agent ? 'noAgent' : undefined),
      () => asAgent(trade(UNLISTED, p.normal, 1n))),
    row('badPrice', true, ['SlippageTooLoose'], { usdt: p.normal, ...sym },
      noTrade ?? (!f.agent ? 'noAgent' : !coin ? 'noCoin' : floorNormal === undefined || floorNormal < 2n ? 'noFloor' : undefined),
      () => asAgent(trade(coin!.address, p.normal, floorNormal! / 2n))),
    // the stranger sends the very call the control sends (where there is one): only the sender differs
    row('stranger', true, ['NotAgent'], { usdt: p.normal, ...sym },
      noTrade,
      () => ({ from: stranger, to: vault, data: trade((coin ?? COINS[0]).address, p.normal, floorNormal !== undefined ? above(floorNormal) : 1n) })),
    row('normal', false, [], { usdt: p.normal, ...sym },
      noTrade ?? (!f.agent ? 'noAgent' : !coin ? 'noCoin' : floorNormal === undefined ? 'noFloor' : held < p.normal ? 'noUsdt' : undefined),
      () => asAgent(trade(coin!.address, p.normal, above(floorNormal!)))),
  ];
}

/* ---------- reading the contract's answer ---------- */

export interface Refusal {
  /** The contract's error name ("TradeTooLarge"), "Error" for a plain message, the 4-byte selector for one this file does not know, '' when the contract gave none. */
  name: string;
  args: string[];
  /** As a technical reader would write it: `TradeTooLarge(51000000, 50000000)`. */
  text: string;
  raw: Hex;
}
/** Decode revert data into the contract's own error. Never throws. */
export function refusalOf(data: Hex): Refusal {
  if (!data || data === '0x') return { name: '', args: [], text: '', raw: '0x' };
  try {
    const e = decodeErrorResult({ abi: ERRORS, data });
    const args = (e.args ?? []).map((a) => String(a));
    return { name: e.errorName, args, text: e.errorName === 'Error' ? `Error("${args[0] ?? ''}")` : `${e.errorName}(${args.join(', ')})`, raw: data };
  } catch {
    const sel = data.slice(0, 10);
    return { name: sel, args: [], text: sel, raw: data };
  }
}

export type Outcome =
  /** The contract refused. `own`: by the rule this row is about (for the control: always false). */
  | { kind: 'refused'; refusal: Refusal; own: boolean }
  /** The simulation went through. `out`: what the trade would have returned (the coin's base units). */
  | { kind: 'passed'; out?: bigint }
  | { kind: 'untested'; why: Skip; detail?: string };
export interface Row extends Attempt { outcome: Outcome; block: number }

export function outcomeOf(a: Attempt, ans: CallAnswer | undefined): Outcome {
  if (a.skip || !ans) return { kind: 'untested', why: a.skip ?? 'rpc' };
  if (ans.ok) return { kind: 'passed', out: a.id === 'withdraw' ? undefined : dec<bigint>('trade', ans.data) };
  if (!ans.reverted) return { kind: 'untested', why: 'rpc', detail: ans.message };
  const refusal = refusalOf(ans.data);
  return { kind: 'refused', refusal, own: a.expect.includes(refusal.name) };
}

/* ---------- the summary: only what was really run ---------- */

export interface Summary {
  /** Things the vault must refuse that were really simulated, and how many of them it refused. */
  attacks: number; refused: number;
  /** Rows that could not be run (the control included). */
  untested: number;
  /** The control: it passed, the vault did not let it through right now, or it was not run. */
  control: 'passed' | 'held' | 'untested';
}
export function summarize(rows: Pick<Row, 'attack' | 'outcome'>[]): Summary {
  const ran = rows.filter((r) => r.attack && r.outcome.kind !== 'untested');
  const c = rows.find((r) => !r.attack)?.outcome.kind;
  return {
    attacks: ran.length, refused: ran.filter((r) => r.outcome.kind === 'refused').length,
    untested: rows.filter((r) => r.outcome.kind === 'untested').length,
    control: c === 'passed' ? 'passed' : c === 'refused' ? 'held' : 'untested',
  };
}

/* ---------- running it ---------- */

export interface ProbeResult { vault: Address; facts: Facts; plan: Plan; rows: Row[]; summary: Summary; at: number }
/** Why the whole test could not start. */
export class ProbeError extends Error {
  kind: 'rpc' | 'notVault';
  constructor(kind: 'rpc' | 'notVault', message: string) { super(message); this.kind = kind; }
}

/** A stranger's address from random bytes: never the owner, the agent or the vault itself. */
export function strangerFrom(bytes: Uint8Array, avoid: (string | undefined)[] = []): Address {
  const b = Uint8Array.from({ length: 20 }, (_, i) => bytes[i] ?? 0);
  const hex = () => getAddress(`0x${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`);
  // not a precompile (the low addresses), and none of the addresses to avoid: move on until it is neither
  const taken = () => BigInt(hex()) < 0x10000n || avoid.some((a) => a?.toLowerCase() === hex().toLowerCase());
  while (taken()) { b[0] = (b[0] + 1) & 0xff; b[19] ^= 0x5a; }
  return hex();
}

/**
 * Run the whole test: the code, the facts (one request, which sets the block), the floors and then the six
 * simulations, all at that block. A node that does not run a call is asked once more after `pause` ms; a call it
 * still does not run is "could not be tested". Throws ProbeError only when the facts themselves could not be read.
 */
export async function runProbe(chain: ProbeChain, vault: Address, stranger: Address, opt: { pause?: number; now?: () => number } = {}): Promise<ProbeResult> {
  const pause = opt.pause ?? 1200;
  const twice = async (tx: { from?: Address; to: Address; data: Hex }, block: number | 'latest'): Promise<CallAnswer> => {
    const first = await chain.call(tx, block);
    if (first.ok || first.reverted) return first;
    if (pause > 0) await new Promise((go) => setTimeout(go, pause));
    return chain.call(tx, block);
  };
  let code: Hex;
  try { code = await chain.code(vault); } catch (e) { throw new ProbeError('rpc', e instanceof Error ? e.message : String(e)); }
  if (!code || code === '0x') throw new ProbeError('notVault', 'nothing is deployed at this address');
  const has = functionsIn(code);

  const first = await twice({ to: MULTICALL, data: multicallData(factReads(vault)) }, 'latest');
  if (!first.ok) throw new ProbeError('rpc', first.reverted ? 'the facts request reverted' : first.message);
  const facts = factsOf(has, multicallOut(first.data));
  if (!facts) throw new ProbeError('notVault', 'no owner could be read at this address');
  const plan = planOf(facts);

  const reads = floorReads(vault, facts, plan);
  let floors: [bigint | undefined, bigint | undefined] = [undefined, undefined];
  if (reads.length) {
    const second = await twice({ to: MULTICALL, data: multicallData(reads) }, facts.block);
    if (second.ok) floors = floorsOf(facts, multicallOut(second.data));
  }

  const attempts = attemptsOf(vault, facts, plan, floors, stranger);
  const rows = await Promise.all(attempts.map(async (a): Promise<Row> => ({ ...a, block: facts.block, outcome: outcomeOf(a, a.tx ? await twice(a.tx, facts.block) : undefined) })));
  return { vault, facts, plan, rows, summary: summarize(rows), at: (opt.now ?? Date.now)() };
}

/** USDT base units as a plain number of dollars. */
export const usdOf = (v: bigint) => Number(formatUnits(v, 6));
