// A stand-in for HSK Chain's node in the browser, holding one vault at a made-up address. It answers what the vault
// page reads (one Multicall3 request) and what the public test simulates (eth_getCode, the facts, the floors, and the
// six calls from a named sender), with the checks of contracts/src/MoaVault.sol `_trade` in the contract's order and
// the contract's own errors as revert data. Every other request to the node goes on to the real one.
import { decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeFunctionResult, multicall3Abi, parseAbi, toFunctionSelector } from 'viem';

export const FAKE_VAULT = '0x1111111111111111111111111111111111111111';
export const OWNER = '0x9E5fE1A82C358e0BcC71bcbEC86084616891214c';
export const AGENT = '0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE';
export const BLOCK = 30_775_459;
const MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11';
const USDT = '0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029';
const COINS = ['0xb210d2120d57b758ee163cffb43e73728c471cf1', '0xefd4bc9afd210517803f293ababd701caeecdfd0', '0x6119ca49a79f5825c8b345f8d7ac36b272565b14'];
const NO_LIMIT = 2n ** 256n - 1n;

const abi = parseAbi([
  'function owner() view returns (address)', 'function agent() view returns (address)', 'function paused() view returns (bool)',
  'function maxTradeUsdt() view returns (uint256)', 'function maxDailyUsdt() view returns (uint256)', 'function maxSlippageBps() view returns (uint16)',
  'function remainingToday() view returns (uint256)', 'function stopLossBps() view returns (uint16)', 'function VERSION() view returns (uint16)',
  'function agentUntil() view returns (uint64)', 'function sessionMaxTradeUsdt() view returns (uint256)',
  'function markets(address) view returns (address pool, uint24 fee, bool tokenIsToken0, bool enabled)', 'function sessionAllows(address) view returns (bool)',
  'function position(address) view returns (uint256, uint256, uint256, uint256)',
  'function quote(address token, bool isBuy, uint256 amountIn) view returns (uint256)', 'function minOutFloor(address token, bool isBuy, uint256 amountIn) view returns (uint256)',
  'function withdraw(address token, uint256 amount)', 'function trade(address token, bool isBuy, uint256 amountIn, uint256 minOut, string note) returns (uint256)',
  'function balanceOf(address) view returns (uint256)', 'function getBlockNumber() view returns (uint256)', 'function getCurrentBlockTimestamp() view returns (uint256)',
  'error NotOwner()', 'error NotAgent()', 'error IsPaused()', 'error MarketDisabled()', 'error TradeTooLarge(uint256 notionalUsdt, uint256 cap)',
  'error DailyCapExceeded(uint256 wouldSpend, uint256 cap)', 'error SlippageTooLoose(uint256 minOut, uint256 floor)', 'error SessionOver(uint64 until)',
]);
const V2 = ['function owner()', 'function agent()', 'function withdraw(address,uint256)', 'function trade(address,bool,uint256,uint256,string)', 'function quote(address,bool,uint256)'];
const V3 = [...V2, 'function minOutFloor(address,bool,uint256)', 'function sessionAllows(address)', 'function VERSION()'];
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * A version-3 vault as the one on mainnet: 29 USDT, $50 per trade, $100 a day. `over` changes what a test needs.
 * `noFloor: true` is a contract that does not check the price floor (no Moa vault is like that): it lets the bad
 * price through, to show what the page says about something that was not refused.
 */
export const vault = (over = {}) => ({ version: 3, paused: false, maxTrade: 50_000_000n, maxDaily: 100_000_000n, spentToday: 0n, slippageBps: 150, usdt: 29_000_000n, rate: 12_500_000_000_000n, ...over });
/** A version-2 vault as that factory made them: no limits. */
export const oldVault = (over = {}) => vault({ version: 2, maxTrade: NO_LIMIT, maxDaily: NO_LIMIT, ...over });

/**
 * Put the stand-in node in front of `page`. Returns what was asked of it: `sims` are the simulated calls that named a
 * sender, `methods` every JSON-RPC method the page sent to the node (to show that nothing was ever sent as a
 * transaction). `down()` makes the node stop running simulated calls (it answers with an error, as a node in trouble does).
 */
export async function fakeNode(page, m) {
  const seen = { sims: [], methods: new Set(), isDown: false, down() { seen.isDown = true; } };
  const now = BigInt(Math.floor(Date.now() / 1000));
  const out = (functionName, result) => encodeFunctionResult({ abi, functionName, result });
  const revert = (errorName, args = []) => ({ error: { code: 3, message: 'execution reverted', data: encodeErrorResult({ abi, errorName, args }) } });
  const floor = (amount) => (amount * m.rate * BigInt(10_000 - m.slippageBps)) / 10_000n;
  const v3 = m.version === 3;

  function read(to, data) {
    let d;
    try { d = decodeFunctionData({ abi, data }); } catch { return undefined; }
    const a = d.args ?? [];
    if (same(to, MULTICALL)) return d.functionName === 'getBlockNumber' ? out('getBlockNumber', BigInt(BLOCK)) : d.functionName === 'getCurrentBlockTimestamp' ? out('getCurrentBlockTimestamp', now) : undefined;
    if (same(to, USDT)) return out('balanceOf', m.usdt);
    if (COINS.some((c) => same(c, to))) return out('balanceOf', 0n);
    if (!same(to, FAKE_VAULT)) return undefined;
    switch (d.functionName) {
      case 'owner': return out('owner', OWNER);
      case 'agent': return out('agent', AGENT);
      case 'paused': return out('paused', m.paused);
      case 'maxTradeUsdt': return out('maxTradeUsdt', m.maxTrade);
      case 'maxDailyUsdt': return out('maxDailyUsdt', m.maxDaily);
      case 'maxSlippageBps': return out('maxSlippageBps', m.slippageBps);
      case 'remainingToday': return out('remainingToday', m.spentToday >= m.maxDaily ? 0n : m.maxDaily - m.spentToday);
      case 'stopLossBps': return out('stopLossBps', v3 ? 1500 : 0);
      case 'position': return out('position', [0n, 0n, 0n, 0n]);
      case 'markets': return out('markets', [FAKE_VAULT, 3000, true, COINS.some((c) => same(c, a[0]))]);
      case 'quote': return out('quote', a[2] * m.rate);
      case 'VERSION': return v3 ? out('VERSION', 3) : undefined;
      case 'agentUntil': return v3 ? out('agentUntil', now + 30n * 86_400n) : undefined;
      case 'sessionMaxTradeUsdt': return v3 ? out('sessionMaxTradeUsdt', m.maxTrade) : undefined;
      case 'sessionAllows': return v3 ? out('sessionAllows', COINS.some((c) => same(c, a[0]))) : undefined;
      case 'minOutFloor': return v3 ? out('minOutFloor', floor(a[2])) : undefined;
      default: return undefined;
    }
  }
  function direct(from, data) {
    const d = decodeFunctionData({ abi, data });
    if (d.functionName === 'withdraw') return same(from, OWNER) ? { result: '0x' } : revert('NotOwner');
    const [token, , amountIn, minOut] = d.args;
    if (!same(from, AGENT)) return revert('NotAgent');
    if (m.paused) return revert('IsPaused');
    if (!COINS.some((c) => same(c, token))) return revert('MarketDisabled');
    if (!m.noFloor && minOut < floor(amountIn)) return revert('SlippageTooLoose', [minOut, floor(amountIn)]);
    if (amountIn > m.maxTrade) return revert('TradeTooLarge', [amountIn, m.maxTrade]);
    if (m.spentToday + amountIn > m.maxDaily) return revert('DailyCapExceeded', [m.spentToday + amountIn, m.maxDaily]);
    return { result: encodeAbiParameters([{ type: 'uint256' }], [(amountIn * m.rate * 997n) / 1000n]) };
  }

  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
  await page.route('https://mainnet.hsk.xyz/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    let body;
    try { body = JSON.parse(req.postData() ?? ''); } catch { return route.continue(); }
    if (Array.isArray(body)) return route.continue();
    seen.methods.add(body.method);
    const answer = (x) => route.fulfill({ headers: cors, json: { jsonrpc: '2.0', id: body.id, ...x } });
    const [tx, block] = body.params ?? [];
    if (body.method === 'eth_getCode' && same(tx, FAKE_VAULT)) return answer({ result: `0x6080${(v3 ? V3 : V2).map((s) => toFunctionSelector(s).slice(2)).join('5b')}` });
    if (body.method !== 'eth_call') return route.continue();
    if (same(tx.to, FAKE_VAULT)) {
      seen.sims.push({ from: tx.from, block, fn: decodeFunctionData({ abi, data: tx.data }).functionName });
      return answer(seen.isDown ? { error: { code: -32000, message: 'the node is busy' } } : direct(tx.from, tx.data));
    }
    if (same(tx.to, MULTICALL)) {
      const calls = decodeFunctionData({ abi: multicall3Abi, data: tx.data }).args[0];
      // only the requests about this vault are answered here; the pools and everything else are the real chain's
      if (!calls.some((c) => same(c.target, FAKE_VAULT))) return route.continue();
      return answer({ result: encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: calls.map((c) => { const r = read(c.target, c.callData); return { success: r !== undefined, returnData: r ?? '0x' }; }) }) });
    }
    return route.continue();
  });
  // the explorer has no history for a vault that does not exist
  await page.route('https://hsk.blockscout.com/api/v2/addresses/**', (route) => (route.request().url().toLowerCase().includes(FAKE_VAULT) ? route.fulfill({ headers: cors, json: { items: [], next_page_params: null } }) : route.continue()));
  return seen;
}
