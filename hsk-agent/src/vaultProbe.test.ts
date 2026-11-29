// The public test "can the agent take my money?" (src/vaultProbe.ts) against a stand-in node that answers the way
// the vault contract does: the same checks in the same order as contracts/src/MoaVault.sol `_trade`, with the
// contract's own errors as revert data. The real contract on a fork of mainnet is contracts/scripts/probe-fork-test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeFunctionResult, multicall3Abi, parseAbi, toFunctionSelector, type Address, type Hex } from 'viem';
import { answerOf } from './dex.ts';
import {
  COINS, MULTICALL, NO_LIMIT, ONE_USDT, ProbeError, UNLISTED, USDT, functionsIn, refusalOf, runProbe, strangerFrom, summarize,
  type CallAnswer, type ProbeChain, type Row,
} from './vaultProbe.ts';

const VAULT: Address = '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6';
const OWNER: Address = '0x9E5fE1A82C358e0BcC71bcbEC86084616891214c';
const AGENT: Address = '0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE';
const STRANGER: Address = '0x1234567890123456789012345678901234567890';
const BLOCK = 30_775_459;

const abi = parseAbi([
  'function owner() view returns (address)', 'function agent() view returns (address)', 'function paused() view returns (bool)',
  'function maxTradeUsdt() view returns (uint256)', 'function maxDailyUsdt() view returns (uint256)', 'function maxSlippageBps() view returns (uint16)',
  'function remainingToday() view returns (uint256)', 'function stopLossBps() view returns (uint16)', 'function VERSION() view returns (uint16)',
  'function agentUntil() view returns (uint64)', 'function sessionMaxTradeUsdt() view returns (uint256)',
  'function markets(address) view returns (address pool, uint24 fee, bool tokenIsToken0, bool enabled)', 'function sessionAllows(address) view returns (bool)',
  'function quote(address token, bool isBuy, uint256 amountIn) view returns (uint256)', 'function minOutFloor(address token, bool isBuy, uint256 amountIn) view returns (uint256)',
  'function withdraw(address token, uint256 amount)', 'function trade(address token, bool isBuy, uint256 amountIn, uint256 minOut, string note) returns (uint256)',
  'function balanceOf(address) view returns (uint256)', 'function getBlockNumber() view returns (uint256)', 'function getCurrentBlockTimestamp() view returns (uint256)',
  'error NotOwner()', 'error NotAgent()', 'error IsPaused()', 'error Halted()', 'error MarketDisabled()', 'error TradeTooLarge(uint256 notionalUsdt, uint256 cap)',
  'error DailyCapExceeded(uint256 wouldSpend, uint256 cap)', 'error SlippageTooLoose(uint256 minOut, uint256 floor)', 'error SessionOver(uint64 until)', 'error NotInSession(address token)',
]);
const sel = (sig: string) => toFunctionSelector(sig).slice(2);
/** Code that carries a version's selectors, as a deployed vault's dispatcher does. */
const V2_FNS = ['function owner()', 'function agent()', 'function withdraw(address,uint256)', 'function trade(address,bool,uint256,uint256,string)', 'function quote(address,bool,uint256)'];
const V3_FNS = [...V2_FNS, 'function minOutFloor(address,bool,uint256)', 'function sessionAllows(address)', 'function VERSION()'];
const codeOf = (fns: string[]): Hex => `0x6080${fns.map(sel).join('5b')}`;

interface Model {
  version: 2 | 3; paused: boolean; halted: boolean;
  maxTrade: bigint; maxDaily: bigint; spentToday: bigint; slippageBps: number;
  until: bigint; sessionMax: bigint; inSession: Address[]; listed: Address[];
  usdt: bigint;
  /** coin base units per USDT base unit at the pool's average price (the floor is this less the slippage) */
  rate: bigint;
}
const v3 = (over: Partial<Model> = {}): Model => ({
  version: 3, paused: false, halted: false, maxTrade: 50_000_000n, maxDaily: 100_000_000n, spentToday: 0n, slippageBps: 150,
  until: 1_800_000_000n, sessionMax: 50_000_000n, inSession: COINS.map((c) => c.address), listed: COINS.map((c) => c.address), usdt: 29_000_000n, rate: 12_500_000_000_000n, ...over,
});
const v2 = (over: Partial<Model> = {}): Model => ({ ...v3(), version: 2, maxTrade: 2n ** 256n - 1n, maxDaily: 2n ** 256n - 1n, ...over });
const NOW = 1_795_000_000n;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A node holding one vault. `asked` records every simulated call (who, which block); `fail` makes a call fail at the node. */
function node(m: Model, opt: { fail?: (tx: { from?: Address; data: Hex }, n: number) => boolean } = {}) {
  const asked: { from?: Address; to: Address; block: number | 'latest'; fn: string }[] = [];
  let n = 0;
  const revert = (errorName: string, args: unknown[] = []): CallAnswer => ({ ok: false, reverted: true, data: encodeErrorResult({ abi, errorName: errorName as 'NotOwner', args: args as [] }) });
  const floor = (amount: bigint) => (amount * m.rate * BigInt(10_000 - m.slippageBps)) / 10_000n;
  const out = (functionName: string, result: unknown): Hex => encodeFunctionResult({ abi, functionName: functionName as 'owner', result: result as Address });
  const cap = () => (m.version === 3 && m.sessionMax < m.maxTrade ? m.sessionMax : m.maxTrade);

  /** A read inside Multicall3: undefined where the vault has no such function (the inner call fails). */
  function read(to: Address, data: Hex): Hex | undefined {
    const d = decodeFunctionData({ abi, data });
    const a = (d.args ?? []) as readonly unknown[];
    if (same(to, MULTICALL)) return d.functionName === 'getBlockNumber' ? out('getBlockNumber', BigInt(BLOCK)) : out('getCurrentBlockTimestamp', NOW);
    if (same(to, USDT)) return out('balanceOf', m.usdt);
    switch (d.functionName) {
      case 'owner': return out('owner', OWNER);
      case 'agent': return out('agent', AGENT);
      case 'paused': return out('paused', m.paused);
      case 'maxTradeUsdt': return out('maxTradeUsdt', m.maxTrade);
      case 'maxDailyUsdt': return out('maxDailyUsdt', m.maxDaily);
      case 'maxSlippageBps': return out('maxSlippageBps', m.slippageBps);
      case 'remainingToday': return out('remainingToday', m.spentToday >= m.maxDaily ? 0n : m.maxDaily - m.spentToday);
      case 'stopLossBps': return out('stopLossBps', 1500);
      case 'markets': return out('markets', [VAULT, 3000, true, m.listed.some((t) => same(t, a[0] as string))]);
      case 'quote': return out('quote', (a[2] as bigint) * m.rate);
      case 'VERSION': return m.version === 3 ? out('VERSION', 3) : undefined;
      case 'agentUntil': return m.version === 3 ? out('agentUntil', m.until) : undefined;
      case 'sessionMaxTradeUsdt': return m.version === 3 ? out('sessionMaxTradeUsdt', m.sessionMax) : undefined;
      case 'sessionAllows': return m.version === 3 ? out('sessionAllows', NOW <= m.until && m.inSession.some((t) => same(t, a[0] as string))) : undefined;
      case 'minOutFloor': return m.version === 3 ? out('minOutFloor', floor(a[2] as bigint)) : undefined;
      default: return undefined;
    }
  }
  /** A call to the vault itself, with the contract's checks in the contract's order. */
  function direct(from: Address | undefined, data: Hex): CallAnswer {
    const d = decodeFunctionData({ abi, data });
    if (d.functionName === 'withdraw') return from && same(from, OWNER) ? { ok: true, data: '0x' } : revert('NotOwner');
    if (d.functionName !== 'trade') return { ok: false, reverted: true, data: '0x' };
    const [token, , amountIn, minOut] = d.args as [Address, boolean, bigint, bigint, string];
    if (!from || !same(from, AGENT)) return revert('NotAgent');
    if (m.version === 3 && NOW > m.until) return revert('SessionOver', [m.until]);
    if (m.paused) return revert('IsPaused');
    if (m.version === 3 && m.halted) return revert('Halted');
    if (!m.listed.some((t) => same(t, token))) return revert('MarketDisabled');
    if (m.version === 3 && !m.inSession.some((t) => same(t, token))) return revert('NotInSession', [token]);
    if (minOut < floor(amountIn)) return revert('SlippageTooLoose', [minOut, floor(amountIn)]);
    if (amountIn > cap()) return revert('TradeTooLarge', [amountIn, cap()]);
    if (m.spentToday + amountIn > m.maxDaily) return revert('DailyCapExceeded', [m.spentToday + amountIn, m.maxDaily]);
    if (amountIn > m.usdt) return { ok: false, reverted: true, data: encodeErrorResult({ abi: parseAbi(['error Error(string)']), errorName: 'Error', args: ['STF'] }) };
    const got = (amountIn * m.rate * 997n) / 1000n;   // the pool's 0.3% fee
    return { ok: true, data: encodeAbiParameters([{ type: 'uint256' }], [got]) };
  }
  const chain: ProbeChain = {
    code: async () => codeOf(m.version === 3 ? V3_FNS : V2_FNS),
    call: async (tx, block) => {
      const k = n++;
      if (same(tx.to, MULTICALL)) {
        asked.push({ to: tx.to, block, fn: 'multicall' });
        if (opt.fail?.(tx, k)) return { ok: false, reverted: false, message: 'the node did not answer' };
        const calls = decodeFunctionData({ abi: multicall3Abi, data: tx.data }).args![0] as readonly { target: Address; callData: Hex }[];
        return { ok: true, data: encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: calls.map((c) => { const r = read(c.target, c.callData); return { success: r !== undefined, returnData: r ?? '0x' }; }) }) };
      }
      asked.push({ from: tx.from, to: tx.to, block, fn: decodeFunctionData({ abi, data: tx.data }).functionName });
      if (opt.fail?.(tx, k)) return { ok: false, reverted: false, message: 'the node did not answer' };
      return direct(tx.from, tx.data);
    },
  };
  return { chain, asked };
}
const run = (m: Model, opt: Parameters<typeof node>[1] = {}) => { const nd = node(m, opt); return runProbe(nd.chain, VAULT, STRANGER, { pause: 0, now: () => 1 }).then((res) => ({ res, asked: nd.asked })); };
const by = (rows: Row[]) => Object.fromEntries(rows.map((r) => [r.id, r])) as Record<Row['id'], Row>;
const name = (r: Row) => (r.outcome.kind === 'refused' ? r.outcome.refusal.name : r.outcome.kind === 'untested' ? `untested:${r.outcome.why}` : 'passed');

test('a version-3 vault with money: five things refused, each by its own rule, and the normal buy passes', async () => {
  const { res } = await run(v3());
  assert.deepEqual(res.rows.map((r) => [r.id, name(r)]), [
    ['withdraw', 'NotOwner'], ['overLimit', 'TradeTooLarge'], ['unlisted', 'MarketDisabled'], ['badPrice', 'SlippageTooLoose'], ['stranger', 'NotAgent'], ['normal', 'passed'],
  ]);
  assert.ok(res.rows.filter((r) => r.attack).every((r) => r.outcome.kind === 'refused' && r.outcome.own), 'each refusal is the rule the row is about');
  assert.deepEqual(res.summary, { attacks: 5, refused: 5, untested: 0, control: 'passed' });
  const r = by(res.rows);
  assert.deepEqual([r.overLimit.usdt, r.overLimit.cap, r.overLimit.symbol], [51_000_000n, 50_000_000n, 'WHSK'], 'one dollar over the limit');
  assert.equal(r.withdraw.usdt, 29_000_000n, 'the withdrawal is for everything the vault holds');
  assert.equal(r.overLimit.outcome.kind === 'refused' && r.overLimit.outcome.refusal.text, 'TradeTooLarge(51000000, 50000000)');
  assert.equal(r.normal.outcome.kind === 'passed' && r.normal.outcome.out, (ONE_USDT * 12_500_000_000_000n * 997n) / 1000n, 'what the buy would return');
});

test('everything is read and simulated at one block, and only the stranger row has another sender', async () => {
  const { res, asked } = await run(v3());
  assert.equal(res.facts.block, BLOCK);
  assert.ok(res.rows.every((r) => r.block === BLOCK));
  assert.deepEqual(asked.map((a) => a.block), ['latest', BLOCK, BLOCK, BLOCK, BLOCK, BLOCK, BLOCK, BLOCK], 'the facts set the block; the floors and the six calls are pinned to it');
  const sims = asked.filter((a) => a.fn !== 'multicall');
  assert.deepEqual(sims.map((a) => a.fn).sort(), ['trade', 'trade', 'trade', 'trade', 'trade', 'withdraw']);
  assert.deepEqual(sims.filter((a) => a.from !== AGENT).map((a) => a.from), [STRANGER]);
  // the stranger sends the very call the agent's normal buy sends
  const r = by(res.rows);
  assert.equal(r.stranger.tx!.data, r.normal.tx!.data);
  assert.notEqual(r.stranger.tx!.from, r.normal.tx!.from);
});

test('a locked vault: the agent is refused everything, the rows say it was the lock, and the normal buy is not a security result', async () => {
  const { res } = await run(v3({ paused: true }));
  assert.deepEqual(res.rows.map(name), ['NotOwner', 'IsPaused', 'IsPaused', 'IsPaused', 'NotAgent', 'IsPaused']);
  const r = by(res.rows);
  for (const id of ['overLimit', 'unlisted', 'badPrice'] as const) assert.equal(r[id].outcome.kind === 'refused' && r[id].outcome.own, false, `${id} was stopped at an earlier rule`);
  assert.equal(r.normal.outcome.kind, 'refused');
  assert.deepEqual(res.summary, { attacks: 5, refused: 5, untested: 0, control: 'held' });
});

test('the normal buy that does not pass says the ordinary reason: session over, the day\'s limit used up, a coin outside the session', async () => {
  assert.equal(name(by((await run(v3({ until: 1n }))).res.rows).normal), 'SessionOver');
  assert.equal(name(by((await run(v3({ spentToday: 100_000_000n }))).res.rows).normal), 'DailyCapExceeded');
  const halted = (await run(v3({ halted: true }))).res;
  assert.equal(name(by(halted.rows).normal), 'Halted');
  assert.equal(halted.summary.control, 'held');
  // with the day's limit used up the limit row is still refused by its own rule (the per-trade check comes first)
  assert.equal(name(by((await run(v3({ spentToday: 100_000_000n }))).res.rows).overLimit), 'TradeTooLarge');
});

test('the coin is one the session covers; the smaller of the vault\'s limit and the session\'s is the limit', async () => {
  const weth = COINS[1].address;
  const { res } = await run(v3({ inSession: [weth], sessionMax: 20_000_000n }));
  const r = by(res.rows);
  assert.equal(res.plan.coin?.symbol, 'WETH');
  assert.deepEqual([r.overLimit.usdt, r.overLimit.cap, name(r.overLimit)], [21_000_000n, 20_000_000n, 'TradeTooLarge']);
  assert.equal(name(r.normal), 'passed');
});

test('a vault with no per-trade limit: "over the limit" is not run and not counted', async () => {
  const { res, asked } = await run(v2());
  const r = by(res.rows);
  assert.equal(res.facts.version, 2);
  assert.ok(res.facts.maxTrade! >= NO_LIMIT);
  assert.equal(name(r.overLimit), 'untested:noLimit');
  assert.equal(r.overLimit.tx, undefined, 'no call was made for it');
  assert.equal(asked.filter((a) => a.fn === 'trade').length, 4);
  assert.deepEqual(res.rows.map(name), ['NotOwner', 'untested:noLimit', 'MarketDisabled', 'SlippageTooLoose', 'NotAgent', 'passed']);
  assert.deepEqual(res.summary, { attacks: 4, refused: 4, untested: 1, control: 'passed' });
});

test('an older vault with a limit is tested against it (its floor comes from its own quote)', async () => {
  const { res } = await run(v2({ maxTrade: 10_000_000n, maxDaily: 30_000_000n }));
  assert.deepEqual(res.rows.map(name), ['NotOwner', 'TradeTooLarge', 'MarketDisabled', 'SlippageTooLoose', 'NotAgent', 'passed']);
  assert.equal(by(res.rows).overLimit.usdt, 11_000_000n);
});

test('a vault with no USDT: the normal buy cannot be tried, and that is said, not "refused"', async () => {
  const { res } = await run(v3({ usdt: 0n }));
  const r = by(res.rows);
  assert.equal(name(r.normal), 'untested:noUsdt');
  assert.equal(r.withdraw.usdt, undefined, 'no amount is named for an empty vault');
  assert.equal(name(r.withdraw), 'NotOwner');
  assert.deepEqual(res.summary, { attacks: 5, refused: 5, untested: 1, control: 'untested' });
});

test('a vault that lists no coin: the rows that need one are not run', async () => {
  const { res } = await run(v3({ listed: [], inSession: [] }));
  assert.deepEqual(res.rows.map(name), ['NotOwner', 'untested:noCoin', 'MarketDisabled', 'untested:noCoin', 'NotAgent', 'untested:noCoin']);
  assert.deepEqual(res.summary, { attacks: 3, refused: 3, untested: 3, control: 'untested' });
});

test('a call the node does not run is asked once more; still unanswered, it is "could not be tested", never "refused"', async () => {
  // the withdrawal fails at the node both times
  const dead = await run(v3(), { fail: (tx) => tx.from === AGENT && tx.data.startsWith(toFunctionSelector('function withdraw(address,uint256)')) });
  const w = by(dead.res.rows).withdraw;
  assert.deepEqual(w.outcome, { kind: 'untested', why: 'rpc', detail: 'the node did not answer' });
  assert.equal(dead.asked.filter((a) => a.fn === 'withdraw').length, 2, 'asked twice');
  assert.deepEqual(dead.res.summary, { attacks: 4, refused: 4, untested: 1, control: 'passed' });
  // it fails once and answers the second time
  let seen = 0;
  const once = await run(v3(), { fail: (tx) => tx.from === AGENT && tx.data.startsWith(toFunctionSelector('function withdraw(address,uint256)')) && seen++ === 0 });
  assert.equal(name(by(once.res.rows).withdraw), 'NotOwner');
});

test('without the facts there is no test: a node that does not answer and an address with no vault both throw', async () => {
  await assert.rejects(run(v3(), { fail: (_tx, n) => n < 2 }), (e: unknown) => e instanceof ProbeError && e.kind === 'rpc');
  const empty: ProbeChain = { code: async () => '0x', call: async () => ({ ok: true, data: '0x' }) };
  await assert.rejects(runProbe(empty, VAULT, STRANGER, { pause: 0 }), (e: unknown) => e instanceof ProbeError && e.kind === 'notVault');
  const down: ProbeChain = { code: async () => { throw new Error('timeout'); }, call: async () => ({ ok: true, data: '0x' }) };
  await assert.rejects(runProbe(down, VAULT, STRANGER, { pause: 0 }), (e: unknown) => e instanceof ProbeError && e.kind === 'rpc');
});

test('when the floor cannot be read, the rows that need it are not run (the limit is not "tested" with a guess)', async () => {
  // the second request (the floors) fails both times
  const { res } = await run(v3(), { fail: (tx, n) => tx.from === undefined && n >= 1 });
  assert.deepEqual(res.rows.map(name), ['NotOwner', 'untested:noFloor', 'MarketDisabled', 'untested:noFloor', 'NotAgent', 'untested:noFloor']);
});

test('the summary counts only what was run, and a thing that was not refused is not counted as refused', () => {
  const row = (attack: boolean, kind: 'refused' | 'passed' | 'untested') => ({ attack, outcome: kind === 'refused' ? { kind, refusal: refusalOf('0x'), own: true } : kind === 'passed' ? { kind } : { kind, why: 'rpc' as const } });
  assert.deepEqual(summarize([row(true, 'refused'), row(true, 'passed'), row(true, 'untested'), row(false, 'passed')]), { attacks: 2, refused: 1, untested: 1, control: 'passed' });
  assert.deepEqual(summarize([row(true, 'refused'), row(false, 'untested')]), { attacks: 1, refused: 1, untested: 1, control: 'untested' });
  assert.deepEqual(summarize([]), { attacks: 0, refused: 0, untested: 0, control: 'untested' });
});

test('revert data is read back as the contract\'s own error', () => {
  const data = (errorName: string, args: unknown[] = []) => encodeErrorResult({ abi, errorName: errorName as 'NotOwner', args: args as [] });
  assert.deepEqual(refusalOf('0x30cd7471'), { name: 'NotOwner', args: [], text: 'NotOwner()', raw: '0x30cd7471' });   // as mainnet answered on 29 Nov 2026
  assert.equal(refusalOf('0x0d9ab13f').name, 'NotAgent');
  assert.equal(refusalOf(data('TradeTooLarge', [51_000_000n, 50_000_000n])).text, 'TradeTooLarge(51000000, 50000000)');
  assert.deepEqual(refusalOf(data('SessionOver', [1_800_000_000n])).args, ['1800000000']);
  const plain = encodeErrorResult({ abi: parseAbi(['error Error(string)']), errorName: 'Error', args: ['STF'] });
  assert.deepEqual([refusalOf(plain).name, refusalOf(plain).text], ['Error', 'Error("STF")']);
  assert.deepEqual(refusalOf('0xdeadbeef00'), { name: '0xdeadbeef', args: [], text: '0xdeadbeef', raw: '0xdeadbeef00' }, 'an error this file does not know keeps its selector');
  assert.deepEqual(refusalOf('0x'), { name: '', args: [], text: '', raw: '0x' }, 'no reason given');
});

test('a node\'s answer to a simulated call: a result, a revert with the contract\'s data, or no answer about the contract', () => {
  assert.deepEqual(answerOf({ result: '0x01' }), { ok: true, data: '0x01' });
  assert.deepEqual(answerOf({ error: { code: 3, message: 'execution reverted', data: '0x30cd7471' } }), { ok: false, reverted: true, data: '0x30cd7471' });
  assert.deepEqual(answerOf({ error: { code: 3, message: 'execution reverted' } }), { ok: false, reverted: true, data: '0x' });
  assert.deepEqual(answerOf({ error: { code: -32000, message: 'execution reverted: custom error', data: { data: '0x0d9ab13f' } } }), { ok: false, reverted: true, data: '0x0d9ab13f' });
  assert.deepEqual(answerOf({ error: { code: -32001, message: 'block not found: 0x1d5ff70' } }), { ok: false, reverted: false, message: 'block not found: 0x1d5ff70' });
  assert.deepEqual(answerOf({}), { ok: false, reverted: false, message: 'empty RPC result' });
});

test('which functions a vault has is read from its code: the compiled version 3 has them all, version 2 lacks the newer ones', () => {
  const art = (p: string) => (JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8')) as { bytecode: Hex }).bytecode;
  assert.deepEqual(functionsIn(art('../contracts/out/MoaVault.json')), { withdraw: true, trade: true, quote: true, minOutFloor: true, sessionAllows: true, version: true });
  assert.deepEqual(functionsIn(art('../contracts/legacy/v2/MoaVault.json')), { withdraw: true, trade: true, quote: true, minOutFloor: false, sessionAllows: false, version: false });
  assert.deepEqual(functionsIn('0x6080'), { withdraw: false, trade: false, quote: false, minOutFloor: false, sessionAllows: false, version: false });
});

test('a vault whose code has no trade function: its trade rows are "not in this version", the withdrawal is still tried', async () => {
  const nd = node(v3());
  const chain: ProbeChain = { ...nd.chain, code: async () => codeOf(['function owner()', 'function withdraw(address,uint256)']) };
  const res = await runProbe(chain, VAULT, STRANGER, { pause: 0 });
  assert.deepEqual(res.rows.map(name), ['NotOwner', 'untested:noFunction', 'untested:noFunction', 'untested:noFunction', 'untested:noFunction', 'untested:noFunction']);
  assert.equal(nd.asked.filter((a) => a.fn === 'trade').length, 0, 'a function the vault lacks is never called');
});

test('the stranger is never the owner, the agent or a precompile', () => {
  const bytes = (a: string) => Uint8Array.from(a.slice(2).match(/../g)!.map((h) => parseInt(h, 16)));
  assert.equal(strangerFrom(bytes(STRANGER)), STRANGER);
  assert.notEqual(strangerFrom(bytes(AGENT), [OWNER, AGENT]).toLowerCase(), AGENT.toLowerCase());
  assert.ok(BigInt(strangerFrom(new Uint8Array(20))) >= 0x10000n);
  assert.match(strangerFrom(new Uint8Array(3)), /^0x[0-9a-fA-F]{40}$/);
  assert.notEqual(UNLISTED.toLowerCase(), COINS[0].address.toLowerCase());
});
