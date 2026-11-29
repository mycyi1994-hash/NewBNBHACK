// The vault page's read (src/vaultRead.ts) and the reads it rides on in src/dex.ts: one Multicall3 request for the
// whole vault, with the block it ran at in the same request; a simulated call whose revert is an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, parseAbi, type Hex } from 'viem';
import { callAs, codeAt } from './dex.ts';
import { readVault, TOKENS, USDT } from './vaultRead.ts';

const VAULT = '0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6', OWNER = '0x9E5fE1A82C358e0BcC71bcbEC86084616891214c', AGENT = '0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE';
const abi = parseAbi([
  'function owner() view returns (address)', 'function agent() view returns (address)', 'function maxTradeUsdt() view returns (uint256)', 'function maxDailyUsdt() view returns (uint256)',
  'function maxSlippageBps() view returns (uint16)', 'function remainingToday() view returns (uint256)', 'function paused() view returns (bool)', 'function stopLossBps() view returns (uint16)',
  'function VERSION() view returns (uint16)', 'function position(address) view returns (uint256, uint256, uint256, uint256)', 'function balanceOf(address) view returns (uint256)',
]);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const word = (v: bigint | number) => BigInt(v).toString(16).padStart(64, '0');
const WBTC = TOKENS.find((t) => t.symbol === 'WBTC')!;

/** What the stand-in node holds: a vault of a version, or nothing at the address. */
let version: 1 | 2 | 3 | 0 = 3;
const asked: { method: string; params: unknown[] }[] = [];
function inner(to: string, data: Hex): Hex | undefined {
  if (data === '0x42cbb15c') return `0x${word(30_775_459)}`;   // Multicall3's own block number
  const d = decodeFunctionData({ abi, data });
  const out = (result: unknown) => encodeFunctionResult({ abi, functionName: d.functionName, result: result as never });
  if (same(to, USDT)) return out(29_000_000n);
  if (TOKENS.some((t) => same(t.address, to))) return out(same(to, WBTC.address) ? 5615n : 0n);
  if (version === 0) return '0x';                              // a call to an address with no code succeeds with nothing
  switch (d.functionName) {
    case 'owner': return out(OWNER);
    case 'agent': return out(AGENT);
    case 'maxTradeUsdt': return out(version === 2 ? 2n ** 256n - 1n : 50_000_000n);
    case 'maxDailyUsdt': return out(version === 2 ? 2n ** 256n - 1n : 100_000_000n);
    case 'maxSlippageBps': return out(150);
    case 'remainingToday': return out(96_670_000n);
    case 'paused': return out(false);
    case 'stopLossBps': return version >= 2 ? out(1500) : undefined;
    case 'VERSION': return version === 3 ? out(3) : undefined;
    case 'position': return version >= 2 ? out(same((d.args as [string])[0], WBTC.address) ? [5615n, 3_330_000n, 3_320_000n, 2_830_500n] : [0n, 0n, 0n, 0n]) : undefined;
    default: return undefined;
  }
}
globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
  const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: [{ from?: string; to: string; data: Hex }, string] };
  asked.push({ method, params });
  let body: object = { result: '0x' };
  if (method === 'eth_getCode') body = { result: '0x6080' };
  else if (method === 'eth_call' && same(params[0].to, VAULT)) body = { error: { code: 3, message: 'execution reverted', data: '0x30cd7471' } };
  else if (method === 'eth_call' && params[1] === '0x1d5ff70') body = { error: { code: -32001, message: 'block not found: 0x1d5ff70' } };
  else if (method === 'eth_call') {
    const calls = decodeFunctionData({ abi: multicall3Abi, data: params[0].data }).args![0] as readonly { target: string; allowFailure: boolean; callData: Hex }[];
    assert.ok(calls.every((c) => c.allowFailure), 'each read may fail alone');
    body = { result: encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: calls.map((c) => { const r = inner(c.target, c.callData); return { success: r !== undefined, returnData: r ?? '0x' }; }) }) };
  }
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...body }), { headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

test('a vault is read in one request, and the block it was read at comes back with it', async () => {
  version = 3; asked.length = 0;
  const s = await readVault(VAULT);
  assert.deepEqual(asked.map((a) => a.method), ['eth_call'], 'one request: no call per value, none for the block number');
  assert.equal(s.block, 30_775_459);
  assert.deepEqual([s.version, s.owner, s.agent, s.usdt, s.maxTradeUsdt, s.maxDailyUsdt, s.remainingToday, s.slippageBps, s.stopLossBps, s.paused], [3, OWNER, AGENT, 29, 50, 100, 96.67, 150, 1500, false]);
  assert.deepEqual(s.holdings, [{ asset: 'BTC', symbol: 'WBTC', qty: 0.00005615, costUsdt: 3.33, valueUsdt: 3.32, stopUsdt: 2.8305 }]);
  assert.ok(Math.abs(s.at - Date.now()) < 5_000);
});

test('older vaults: version 2 with no limits, and a first-version vault that only holds tokens', async () => {
  version = 2;
  const two = await readVault(VAULT);
  assert.deepEqual([two.version, two.maxTradeUsdt, two.maxDailyUsdt, two.remainingToday, two.stopLossBps, two.block], [2, undefined, undefined, undefined, 1500, 30_775_459]);
  assert.equal(two.holdings[0].costUsdt, 3.33);
  version = 1;
  const one = await readVault(VAULT);
  assert.deepEqual([one.version, one.stopLossBps, one.maxTradeUsdt], [1, undefined, 50]);
  assert.deepEqual(one.holdings, [{ asset: 'BTC', symbol: 'WBTC', qty: 0.00005615 }], 'a balance, with no cost or value made up for it');
});

test('an address with no vault is not read as one', async () => {
  version = 0;
  await assert.rejects(readVault(VAULT), /no Moa vault/);
});

test('a simulated call: the sender and the block go to the node as given, and a revert is an answer with the contract\'s data', async () => {
  asked.length = 0;
  const a = await callAs({ from: AGENT, to: VAULT, data: '0xf3fef3a3' }, 30_775_459);
  assert.deepEqual(a, { ok: false, reverted: true, data: '0x30cd7471' });
  assert.deepEqual(asked[0], { method: 'eth_call', params: [{ from: AGENT, to: VAULT, data: '0xf3fef3a3' }, '0x' + (30_775_459).toString(16)] });
  // a block the node does not have: no answer about the contract, and no throw
  assert.deepEqual(await callAs({ to: USDT, data: '0x' }, 0x1d5ff70), { ok: false, reverted: false, message: 'block not found: 0x1d5ff70' });
  assert.equal(await codeAt(VAULT), '0x6080');
  assert.ok(asked.every((x) => x.method === 'eth_call' || x.method === 'eth_getCode'), 'nothing is ever sent');
});
