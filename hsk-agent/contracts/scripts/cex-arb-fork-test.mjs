// The two-legged actions of server/cexTrade.ts (arbOnce, carryOpen, carryClose) with the REAL vault path: a
// version-3 MoaVault on a local fork of HSK Chain mainnet, traded through server/executor.ts exactly as the runner
// trades it. The exchange is the stand-in (server/cexFake.ts): no request with a key goes to the real exchange, and
// nothing is sent to a real chain. What is read from outside: the fork's node reads mainnet state, and the pool's
// depth is read from mainnet by the spread engine (src/spread.ts), as the server does.
// What is checked:
//   1. an arbitrage whose gap is there: the exchange leg sells first, the vault then really buys the same amount on
//      the fork's HSKSwap pool, for less than the sale brought;
//   2. the vault's leg failing for real after the sale (the owner locks the vault in between): the sale stands, the
//      vault's own refusal is in the answer, nothing is bought or sold to undo it;
//   3. no gap, or the pool dearer: refused, and neither the exchange nor the vault is touched;
//   4. a carry: the vault really buys, the short opens for whole contracts of what it bought; then the reverse.
// Usage: node --experimental-strip-types scripts/cex-arb-fork-test.mjs   (from contracts/; FORK_PORT, default 8573)
//        ANVIL=/path/to/anvil uses Foundry's anvil as the fork node; without it, `npx hardhat node` as the other scripts do.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createTestClient, createWalletClient, encodeFunctionData, formatUnits, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createVault, executeTrade, forOwner, vaultStatus, TOKENS, USDT } from '../../server/executor.ts';
import { openCex } from '../../server/cexKeys.ts';
import { openCexTrade } from '../../server/cexTrade.ts';
import { fakeExchange, badRequest } from '../../server/cexFake.ts';
import { readNow, spreadOf } from '../../src/spread.ts';

const PORT = process.env.FORK_PORT || '8573';
const RPC = `http://127.0.0.1:${PORT}`;
const ROUTER = '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3';
const POOLS = { HSK: '0x4ff515761864e7838b0adb8b5b2b8b7a068905dc', ETH: '0xb92b79ed6b370d5cfee2e14b1d0983c258304c16', BTC: '0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a' };
// Hardhat's well-known local test keys (public, never funded on any real chain)
const KEYS = {
  owner: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  agent: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  guardian: '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
  deployer: '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97',
};
// Made up for this script: not keys of any exchange account.
const CEX_KEY = 'MoaForkKeyAAAA1111bbbb2222CCCC3333dddd4444EEEE5555ffff6666GGGG7777';
const CEX_SECRET = 'MoaForkSecretZZZZ9999yyyy8888XXXX7777wwww6666VVVV5555uuuu4444TTTT';
const art = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const v3 = { factory: art('../out/MoaVaultFactory.json'), vault: art('../out/MoaVault.json') };
const erc20 = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ type: 'bool' }] },
];
const chain = { id: 177, name: 'HSK fork', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };

// this script's own output (the server's log lines are silenced while it runs)
const say = console.log.bind(console);
let pass = 0, fail = 0;
const check = (name, cond, detail = '') => { if (cond) pass++; else fail++; say(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const ANVIL = process.env.ANVIL;
const node = ANVIL
  ? spawn(ANVIL, ['--fork-url', 'https://mainnet.hsk.xyz', '--port', PORT, '--chain-id', '177', '--silent'], { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
  : spawn('npx', ['hardhat', 'node', '--port', PORT], { cwd: new URL('..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
let nodeLog = '';
node.stdout.on('data', (d) => (nodeLog += d));
node.stderr.on('data', (d) => (nodeLog += d));
const stop = () => { try { if (process.platform === 'win32') node.kill('SIGTERM'); else process.kill(-node.pid, 'SIGTERM'); } catch { /* already gone */ } };
process.on('exit', stop);

try {
  const pub = createPublicClient({ chain, transport: http(RPC) });
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { try { await pub.getBlockNumber(); up = true; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  if (!up) throw new Error('fork node did not start:\n' + nodeLog.slice(-2000));
  const test = createTestClient({ chain, mode: 'hardhat', transport: http(RPC) });
  const acc = Object.fromEntries(Object.entries(KEYS).map(([k, v]) => [k, privateKeyToAccount(v)]));
  const W = Object.fromEntries(Object.entries(acc).map(([k, a]) => [k, createWalletClient({ account: a, chain, transport: http(RPC) })]));
  for (const a of Object.values(acc)) await test.setBalance({ address: a.address, value: 10n ** 21n });
  const mined = (hash) => pub.waitForTransactionReceipt({ hash });
  const assets = ['HSK', 'ETH', 'BTC'];
  const factory = (await mined(await W.deployer.deployContract({ abi: v3.factory.abi, bytecode: v3.factory.bytecode, args: [acc.agent.address, USDT, ROUTER, 50_000_000n, 100_000_000n, 150, 1500, assets.map((a) => TOKENS[a].address), assets.map((a) => POOLS[a]), acc.guardian.address] }))).contractAddress;
  const base = { rpcUrl: RPC, chainId: 177, factory, agentKey: KEYS.agent, explorer: 'https://hsk.blockscout.com', minOutBufferBps: 100, maxVaultsPerDay: 5 };
  const OWNER = acc.owner.address;
  const made = await createVault(base, OWNER);
  if (!made.ok) throw new Error(made.reason);
  const vault = made.vault;
  // 200 USDT into the vault, out of the WHSK pool's balance (fork only)
  await test.impersonateAccount({ address: POOLS.HSK });
  await test.setBalance({ address: POOLS.HSK, value: 10n ** 21n });
  await mined(await createWalletClient({ account: POOLS.HSK, chain, transport: http(RPC) }).sendTransaction({ to: USDT, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [vault, 200_000_000n] }) }));
  const bal = async (token, dec) => Number(formatUnits(await pub.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [vault] }), dec));
  const usdt = () => bal(USDT, 6), weth = () => bal(TOKENS.ETH.address, 18);
  say('fork block', await pub.getBlockNumber(), 'factory', factory, 'vault', vault, 'holding', await usdt(), 'USDT');

  // The pool's own price on the fork (USDT per ETH), from the vault's quote of 1 ETH at the pool price.
  const pool = Number(formatUnits(await pub.readContract({ address: vault, abi: v3.vault.abi, functionName: 'quote', args: [TOKENS.ETH.address, false, 10n ** 18n] }), 6));
  check('the pool price was read from the fork', pool > 100 && pool < 100_000, `1 ETH = ${pool} USDT on HSKSwap`);

  // The stand-in exchange, priced from the pool: the gap is ours to set.
  const x = fakeExchange({ key: CEX_KEY, secret: CEX_SECRET });
  const priceAt = (gap) => { const last = Math.round(pool * (1 + gap) * 100) / 100; x.books.ETHUSDT = { last: last.toFixed(2), bid: last - 0.5, bidQty: 50, ask: last + 0.5, askQty: 50 }; return last; };
  x.books['ETHUSDT-PERPETUAL'] = { last: pool.toFixed(2), bid: Math.round((pool - 0.2) * 100) / 100, bidQty: 50_000, ask: Math.round((pool + 0.2) * 100) / 100, askQty: 50_000 };
  x.spot.ETH = 1;

  const env = { MOA_SESSION_SECRET: 'fork-test-secret', MOA_DATA_DIR: mkdtempSync(join(tmpdir(), 'moa-cex-fork-')), MOA_CEX_TRADING: 'on', MOA_CEX_FUTURES: 'on' };
  console.log = () => undefined;   // the server's own log lines are not this script's output
  const keys = openCex(env, { fetch: x.fetch, retryAfterMs: 0 });
  const through = async (h, method, path, body = {}) => { let out; await h.handle({ url: path, method }, { who: OWNER, send: (status, json) => { out = { status, json }; }, posted: async () => body }); return out; };
  // The vault's side is the server's own: the executor, pointed at the fork. `beforeTrade` lets a check change the
  // vault between the two legs, as an owner could.
  let beforeTrade = async () => undefined;
  const vaultSide = {
    trade: async (o, r) => { await beforeTrade(); return executeTrade(await forOwner(base, o), r); },
    status: async (o) => vaultStatus(await forOwner(base, o)),
  };
  // The edge is read as the server reads it (the pool and its depth through src/spread.ts), against the stand-in's price.
  const edge = async (asset, usd) => {
    const r = await readNow(asset);
    if (!r) return null;
    const s = spreadOf({ asset, pool: r.point.pool, exchange: Number(x.books.ETHUSDT.last), venue: 'HashKey Global', state: r.state }, [usd]);
    return { pool: s.pool, exchange: s.exchange, side: s.side, slip: s.sizes[0].slip };
  };
  const trade = openCexTrade(env, { fetch: x.fetch, vault: vaultSide, edge, lookupGapMs: 50 });
  check('the stand-in key connects and trading is turned on for the wallet', (await through(keys, 'POST', '/api/cex/connect', { key: CEX_KEY, secret: CEX_SECRET })).status === 200 && (await through(trade, 'POST', '/api/cex/trading', { on: true })).json.mine?.on === true);

  /* ----- 3. no gap: refused, nothing touched ----- */
  priceAt(0.001);
  const u0 = await usdt(), w0 = await weth();
  const none = await trade.arbOnce(OWNER, { asset: 'ETH', usd: 30 });
  check('a gap of 0.1% does not pay after fees, impact and the bound: refused, with the numbers it was refused on', none.state === 'refused' && none.why === 'noEdge' && none.edge.net < none.edge.margin, none.edge ? `net ${(none.edge.net * 100).toFixed(3)}%, slip ${(none.edge.slip * 100).toFixed(3)}%` : none.why);
  priceAt(-0.02);
  const dear = await trade.arbOnce(OWNER, { asset: 'ETH', usd: 30 });
  check('the pool dearer than the exchange: refused (that direction is not done)', dear.state === 'refused' && dear.why === 'wrongSide');
  check('…and neither refusal sent an order or moved the vault', x.creates().length === 0 && (await usdt()) === u0 && (await weth()) === w0);

  /* ----- 1. the gap is there: sell on the exchange, then really buy in the vault ----- */
  const last = priceAt(0.03);
  const blockBefore = await pub.getBlockNumber();
  const r = await trade.arbOnce(OWNER, { asset: 'ETH', usd: 30 });
  check('with the exchange 3% over the pool the arbitrage goes through both legs', r.state === 'both', r.state === 'refused' ? `${r.why} ${JSON.stringify(r.edge ?? {})}` : r.state);
  if (r.state === 'both') {
    const sold = Number(r.sell.filledQty), got = (await weth()) - w0, spent = u0 - (await usdt());
    const c = Object.fromEntries(x.creates()[0].query.entries());
    check('the exchange leg was one priced IOC limit sale of ETH the account already held', x.creates().length === 1 && c.side === 'SELL' && c.type === 'LIMIT' && c.timeInForce === 'IOC' && Math.abs(x.spot.ETH - (1 - sold)) < 1e-9, `sold ${sold} ETH at ${r.sell.avgPrice} (limit ${c.price}, last ${last})`);
    const receipt = await pub.getTransactionReceipt({ hash: r.vault.txHash });
    check('the vault leg is a real transaction on the fork, mined after the sale', receipt.status === 'success' && receipt.blockNumber > blockBefore && receipt.to.toLowerCase() === vault.toLowerCase(), `tx ${r.vault.txHash} block ${receipt.blockNumber}`);
    check('the vault bought, within 1%, the amount the exchange sold', Math.abs(got / sold - 1) < 0.01, `bought ${got} ETH for ${spent} USDT`);
    check('the buy cost less than the sale brought, fees included: the gap was real money', spent < r.sell.filledUsd * (1 - 0.001), `sale ${r.sell.filledUsd} USDT less 0.1% fee vs ${spent} USDT spent`);
    check('the record of the sale carries the vault leg', trade.orders(OWNER)[0].vault?.ok === true && trade.orders(OWNER)[0].vault.txHash === r.vault.txHash);
  }

  /* ----- 2. the vault's leg fails for real after the sale ----- */
  const u1 = await usdt(), w1 = await weth(), e1 = x.spot.ETH, n1 = x.creates().length;
  beforeTrade = async () => { await mined(await W.owner.writeContract({ address: vault, abi: v3.vault.abi, functionName: 'setPaused', args: [true] })); };
  const half = await trade.arbOnce(OWNER, { asset: 'ETH', usd: 30 });
  beforeTrade = async () => undefined;
  check('the owner locks the vault between the legs: the answer is "exchangeOnly", with the vault’s own refusal', half.state === 'exchangeOnly' && half.ok === false && /IsPaused/.test(half.vault.reason), half.state === 'exchangeOnly' ? half.vault.reason : `${half.state} ${half.why ?? ''}`);
  check('the sale stands, the vault did not move, and no order was sent to undo anything', x.creates().length === n1 + 1 && x.spot.ETH < e1 && (await usdt()) === u1 && (await weth()) === w1);
  await mined(await W.owner.writeContract({ address: vault, abi: v3.vault.abi, functionName: 'setPaused', args: [false] }));

  /* ----- 4. a carry on the real vault ----- */
  await through(trade, 'POST', '/api/cex/trading', { on: true, maxOrderUsd: 100, maxDayUsd: 300 });
  const u2 = await usdt(), w2 = await weth(), n2 = x.creates().length;
  const open = await trade.carryOpen(OWNER, { asset: 'ETH', usd: 40 });
  check('carry open: the vault really buys $40 of ETH, then the short opens for whole contracts of it', open.state === 'both', open.state === 'refused' ? open.why : open.state);
  if (open.state === 'both') {
    const got = (await weth()) - w2, c = Object.fromEntries(x.creates()[n2].query.entries());
    check('the vault spent exactly $40 and holds the coin', Math.abs(u2 - (await usdt()) - 40) < 1e-6 && got > 0, `${got} ETH`);
    check('the short is SELL_OPEN at 1x isolated for floor(coin ÷ 0.001) contracts', c.side === 'SELL_OPEN' && c.timeInForce === 'IOC' && c.type === 'LIMIT' && open.contracts === Math.floor(got / 0.001 + 1e-9) && x.futures.short['ETHUSDT-PERPETUAL'] === open.contracts && x.futures.set['ETHUSDT-PERPETUAL'].leverage === 1 && x.futures.set['ETHUSDT-PERPETUAL'].marginType === 'ISOLATED', `${open.contracts} contracts, ${open.unhedgedQty.toFixed(6)} ETH left unhedged`);
    const w3 = await weth();
    const close = await trade.carryClose(OWNER, { asset: 'ETH' });
    check('carry close: the short is closed (BUY_CLOSE), then the vault really sells the same amount', close.state === 'both' && x.futures.short['ETHUSDT-PERPETUAL'] === 0 && Math.abs(w3 - (await weth()) - open.contracts * 0.001) < 1e-9, close.state === 'both' ? `sold ${open.contracts * 0.001} ETH, tx ${close.vault.txHash}` : `${close.state} ${close.why ?? ''}`);
    check('no long was ever opened', Object.keys(x.futures.long).length === 0);
  }

  check('every request to the stand-in was an allowed call; none went anywhere else', x.sent.every((s) => badRequest(s) === null) && x.strays.length === 0, `${x.sent.length} requests`);
} catch (e) {
  fail++;
  say('ERROR', e?.stack ?? e);
} finally {
  stop();
}
say(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
