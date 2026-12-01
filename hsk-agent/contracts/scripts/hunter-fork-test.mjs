// The spread hunter on auto, end to end on a local fork of HSK Chain mainnet: a wallet's vault of version 3 with the
// owner's own tight limits ($5 per trade, $5 a day, a 10% stop-loss), a hunter hired through the server's API while its
// record holds no buy, and the server's own runner (server/autoRunner.ts with its real signal path) fed gap records
// through the server's own store (server/spreadStore.ts, wired by createApi as in production). It must do nothing until
// its rule is met, buy through the vault when the record shows a discount past a round trip from the pool's usual gap
// on a pool that trades and has closed one before (and not on a pool nobody has traded for a day), never join a hold
// half-way, and sell through the vault when the pool comes back.
// No real funds are used and nothing is sent to mainnet. The gap records are made up for the test; the trades are real
// swaps on the fork's HSKSwap pool, at the fork's own price.
// Usage, from hsk-agent/contracts (anvil from Foundry on PATH, or ANVIL=/path/to/anvil):
//   FORK_PORT=8571 node --experimental-strip-types scripts/hunter-fork-test.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createTestClient, createWalletClient, encodeFunctionData, formatUnits, http, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createVault, execConfigFromEnv, vaultStatus, forOwner, TOKENS, USDT } from '../../server/executor.ts';
import { createApi } from '../../server/api.ts';
import { openStore } from '../../server/autoStore.ts';
import { openSpreads, spreadsFile } from '../../server/spreadStore.ts';
import { liveDeps, newRunnerState, tick } from '../../server/autoRunner.ts';
import { issue } from '../../server/session.ts';
import { agentById, needsLabConfirm } from '../../src/agents.ts';
import { hunterRun, roundTrip, MIN_MOVES } from '../../src/spread.ts';
import { book } from '../../src/runner.ts';

const PORT = process.env.FORK_PORT || '8571';
const RPC = `http://127.0.0.1:${PORT}`;
const MAINNET = process.env.MOA_RPC_URL || 'https://mainnet.hsk.xyz';
const ROUTER = '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3';
const POOLS = { HSK: '0x4ff515761864e7838b0adb8b5b2b8b7a068905dc', ETH: '0xb92b79ed6b370d5cfee2e14b1d0983c258304c16', BTC: '0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a' };
// The well-known local test key of Hardhat and anvil (public, never funded on any real chain) is the vault's owner and
// the fork's deployer. The agent key is made new on every run and exists only in this process.
const OWNER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const AGENT_KEY = generatePrivateKey();
const SECRET = 'hunter-fork-test';
const chain = { id: 177, name: 'HSK fork', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const art = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const factoryArt = art('../out/MoaVaultFactory.json'), vaultAbi = art('../out/MoaVault.json').abi;
const erc20 = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ type: 'bool' }] },
];

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const node = spawn(process.env.ANVIL || 'anvil', ['--fork-url', MAINNET, '--port', PORT, '--chain-id', '177', '--silent'], { stdio: ['ignore', 'pipe', 'pipe'] });
let nodeLog = '';
node.stdout.on('data', (d) => (nodeLog += d));
node.stderr.on('data', (d) => (nodeLog += d));
node.on('error', (e) => { nodeLog += `\n${e.message} (is anvil installed? set ANVIL=/path/to/anvil)`; });
const stop = () => { try { node.kill('SIGTERM'); } catch { /* already gone */ } };
process.on('exit', stop);
let server;

try {
  const pub = createPublicClient({ chain, transport: http(RPC) });
  for (let i = 0; i < 120; i++) { try { await pub.getBlockNumber(); break; } catch { if (node.exitCode !== null || i === 119) throw new Error('the fork did not start:\n' + nodeLog.slice(-2000)); await new Promise((r) => setTimeout(r, 500)); } }
  const test = createTestClient({ chain, mode: 'anvil', transport: http(RPC) });
  const owner = privateKeyToAccount(OWNER_KEY), agent = privateKeyToAccount(AGENT_KEY);
  const ownerW = createWalletClient({ account: owner, chain, transport: http(RPC) });
  const mined = (hash) => pub.waitForTransactionReceipt({ hash });
  await test.setBalance({ address: owner.address, value: parseEther('100') });
  await test.setBalance({ address: agent.address, value: parseEther('5') });
  const assets = ['HSK', 'ETH', 'BTC'];
  const factory = (await mined(await ownerW.deployContract({ abi: factoryArt.abi, bytecode: factoryArt.bytecode, args: [agent.address, USDT, ROUTER, 50_000_000n, 100_000_000n, 150, 1500, assets.map((a) => TOKENS[a].address), assets.map((a) => POOLS[a]), owner.address] }))).contractAddress;
  console.log('fork block', await pub.getBlockNumber(), '· factory', factory, '· agent (made for this run)', agent.address);

  /* ----- the server, as it runs: its own gap store, its own auto store, its API ----- */
  const dataDir = mkdtempSync(join(tmpdir(), 'moa-hunter-fork-'));
  const env = { MOA_RPC_URL: RPC, MOA_CHAIN_ID: '177', MOA_FACTORY_ADDRESS: factory, MOA_AGENT_PRIVATE_KEY: AGENT_KEY, MOA_SESSION_SECRET: SECRET, MOA_DATA_DIR: dataDir };
  const cfg = execConfigFromEnv(env);
  const spreads = openSpreads(spreadsFile(env));
  const store = openStore();
  const api = createApi(env, { store, spreads });   // this is what points the hunter at the server's own records
  server = createServer((req, res) => void api.handler(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const API = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${issue(SECRET, owner.address, Date.now() + 3_600_000)}` };
  const post = (path, body) => fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body) });

  /* ----- the vault: made by the server, funded, with the owner's limits and the agent's session ----- */
  const made = await createVault(cfg, owner.address);
  if (!made.ok) throw new Error(made.reason);
  const vault = made.vault;
  await test.impersonateAccount({ address: POOLS.HSK });
  await test.setBalance({ address: POOLS.HSK, value: parseEther('10') });
  await mined(await createWalletClient({ account: POOLS.HSK, chain, transport: http(RPC) }).sendTransaction({ to: USDT, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [vault, 29_000_000n] }) }));
  await test.stopImpersonatingAccount({ address: POOLS.HSK });
  const asOwner = async (functionName, args) => mined(await ownerW.writeContract({ address: vault, abi: vaultAbi, functionName, args }));
  await asOwner('setLimits', [5_000_000n, 5_000_000n, 150]);
  await asOwner('setStopLoss', [1000]);
  await asOwner('setSession', [agent.address, BigInt(Number((await pub.getBlock()).timestamp) + 90 * 86_400), 5_000_000n, assets.map((a) => TOKENS[a].address)]);
  const bal = (token) => pub.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [vault] });
  const usdt = () => bal(USDT), wbtc = () => bal(TOKENS.BTC.address), weth = () => bal(TOKENS.ETH.address), whsk = () => bal(TOKENS.HSK.address);
  const st0 = await vaultStatus(await forOwner(cfg, owner.address));
  check('the vault is like the owner’s: version 3, 29 USDT, $5 per trade, $5 a day, a 10% stop-loss', st0.version === 3 && st0.usdtBalance === '29' && st0.maxTradeUsdt === '5' && st0.maxDailyUsdt === '5' && st0.stopLossBps === 1000, JSON.stringify({ v: st0.version, usdt: st0.usdtBalance, trade: st0.maxTradeUsdt, day: st0.maxDailyUsdt, stop: st0.stopLossBps }));

  /* ----- the records so far: 30 hours every 5 minutes, one discount that the pool closed, nothing bought ----- */
  const E = 60_000, H = 3_600_000, t0 = Date.now() - 30 * H;
  const point = (t, pool, ex = E) => ({ t, pool, hk: ex, buy: 0.0022, sell: 0.0022 });
  for (let k = 0; k < 30 * 12; k++) {
    const h = k / 12;
    spreads.add('BTC', point(t0 + h * H, E * (h >= 10 && h < 11 ? 0.985 : 1)));   // 1.5%: more than a round trip (1.04%), but nothing had closed one yet
    spreads.add('ETH', point(t0 + h * H, 1640, 1660 + (k % 2)));                    // a pool that never moves, 1.2% under the exchange
    spreads.add('HSK', point(t0 + h * H, 0.5 * (h >= 2 && h < 3 ? 0.985 : 1), 0.5)); // closed a discount at hour 2, then nobody traded it
  }
  const rt = roundTrip(point(0, 0));
  const hunter = await agentById('spread-BTC');
  check('the server’s own hunter reads those records: long enough, no buy, out of the coin, hireable', !!hunter && hunter.runnable === true && hunter.trades === 0 && hunter.live === false, hunter ? `runnable ${hunter.runnable}, ${hunter.trades} buys, ${hunter.days} d` : 'no agent');
  check('with no buy to show, hiring it asks for the explicit tick (the lab confirmation)', !!hunter && needsLabConfirm(hunter));
  check('the record shows this pool closing a discount once', hunterRun(spreads.read('BTC', 14)).reverted === true && hunterRun(spreads.read('ETH', 14)).reverted === false);
  check('the usual gap of the BTC pool is zero in these records; the HSK pool closed one too but has not traded for a day', hunterRun(spreads.read('BTC', 14)).usual === 0 && hunterRun(spreads.read('HSK', 14)).reverted === true && hunterRun(spreads.read('HSK', 14)).moves === 0);

  /* ----- hire it on auto through the API, as the hire sheet does ----- */
  const hire = (id, asset, over = {}) => ({ id, createdAt: Date.now(), asset, perBuyUsd: 10, budgetUsd: 30, mode: 'auto', paused: false, fired: [], fills: [], log: [], source: { type: 'market', agentId: `spread-${asset}`, kind: 'position', rule: 'spread', base: asset }, ...over });
  const r1 = await post('/api/auto', { agent: hire('h-btc', 'BTC') });
  const r2 = await post('/api/auto', { agent: hire('h-eth', 'ETH') });
  const r2h = await post('/api/auto', { agent: hire('h-hsk', 'HSK') });
  check('POST /api/auto takes a hunter with no buy in its record', r1.status === 200 && r2.status === 200 && r2h.status === 200 && store.list(owner.address).length === 3, `${r1.status} ${r2.status} ${r2h.status}`);

  const runner = newRunnerState();
  const deps = liveDeps(cfg);
  const nonce = () => pub.getTransactionCount({ address: agent.address });
  const mine = (id) => store.list(owner.address).find((a) => a.id === id);
  const n0 = await nonce(), u0 = await usdt();

  /* ----- 1) its rule is not met: the runner sends nothing ----- */
  await tick(store, deps, Date.now(), runner);
  check('a pass with no discount in the record sends nothing', (await nonce()) === n0 && (await usdt()) === u0 && runner.agents.get('h-btc')?.k === 'idle', JSON.stringify(runner.agents.get('h-btc')));
  check('a wide gap on a pool that never closed one is not bought either (the rule was not loosened)', runner.agents.get('h-eth')?.k === 'idle' && (await weth()) === 0n, JSON.stringify(runner.agents.get('h-eth')));

  /* ----- 2) a new record: the pool 1.5% under the exchange, past a round trip, on a pool that closed one before ----- */
  await new Promise((r) => setTimeout(r, 20));
  spreads.add('BTC', point(Date.now(), E * 0.985));
  // the HSK exchange price jumps 1.5% over a pool nobody has traded for a day: past a round trip, on a pool that closed one
  spreads.add('HSK', point(Date.now(), 0.5, 0.5 / 0.985));
  check('the record now holds a buy', hunterRun(spreads.read('BTC', 14)).holding === true && 0.015 > rt);
  const hskRun = hunterRun(spreads.read('HSK', 14));
  check('the quiet HSK pool’s record does not buy the same discount (no trade in the last day)', hskRun.holding === false && hskRun.trades === 0 && hskRun.moves < MIN_MOVES, `${hskRun.moves} moves`);
  await tick(store, deps, Date.now(), runner);
  const c2 = runner.agents.get('h-btc');
  check('…and the runner sends nothing for it', runner.agents.get('h-hsk')?.k === 'idle' && (await whsk()) === 0n, JSON.stringify(runner.agents.get('h-hsk')));
  const btc1 = await wbtc(), u1 = await usdt();
  check('the next pass buys through the vault: $5 (the vault’s per-trade limit caps the $10 asked)', c2?.k === 'order' && c2.side === 'buy' && c2.ok === true && c2.amount === 5 && u0 - u1 === 5_000_000n && btc1 > 0n, `${JSON.stringify(c2)} · vault now holds ${formatUnits(btc1, 8)} WBTC`);
  const tx1 = c2?.tx ? await pub.getTransaction({ hash: c2.tx }) : null, rc1 = c2?.tx ? await pub.getTransactionReceipt({ hash: c2.tx }) : null;
  check('the buy is one transaction from the agent wallet to the vault, mined', !!tx1 && tx1.from.toLowerCase() === agent.address.toLowerCase() && tx1.to?.toLowerCase() === vault.toLowerCase() && rc1?.status === 'success', c2?.tx ?? 'no transaction');
  const f1 = mine('h-btc').fills;
  check('the hired agent’s own books hold that fill, with its transaction', f1.length === 1 && f1[0].side === 'buy' && f1[0].usd === 5 && f1[0].txHash === c2?.tx && book(mine('h-btc')).qty > 0, JSON.stringify(f1));

  /* ----- 3) held: another pass does not buy again; someone who hires now does not join the hold ----- */
  const r3 = await post('/api/auto', { agent: hire('h-late', 'BTC') });
  const n1 = await nonce();
  await tick(store, deps, Date.now(), runner);
  check('while it holds, a pass sends nothing more', (await nonce()) === n1 && (await wbtc()) === btc1 && runner.agents.get('h-btc')?.k === 'idle');
  check('a hunter hired after the record’s buy waits for the next one (it never joins a hold half-way)', r3.status === 200 && runner.agents.get('h-late')?.k === 'idle' && mine('h-late').fills.length === 0, JSON.stringify(runner.agents.get('h-late')));

  /* ----- 4) the pool comes back to the exchange price: the record sells, and so does the vault ----- */
  await new Promise((r) => setTimeout(r, 20));
  spreads.add('BTC', point(Date.now(), E));
  const after = hunterRun(spreads.read('BTC', 14));
  check('the record sold at its target (the pool rose a round trip over the buy)', after.holding === false && after.exits.at(-1) === 'target', after.exits.join(','));
  await tick(store, deps, Date.now(), runner);
  const c4 = runner.agents.get('h-btc');
  const u2 = await usdt();
  check('the next pass sells the whole holding through the vault', c4?.k === 'order' && c4.side === 'sell' && c4.ok === true && (await wbtc()) === 0n && u2 > u1, `${JSON.stringify(c4)} · USDT ${formatUnits(u1, 6)} → ${formatUnits(u2, 6)}`);
  const rc4 = c4?.tx ? await pub.getTransactionReceipt({ hash: c4.tx }) : null;
  check('the sell is mined, and the books are flat again with both fills', rc4?.status === 'success' && book(mine('h-btc')).qty === 0 && mine('h-btc').fills.length === 2 && mine('h-btc').fills[1].side === 'sell');
  // The fork's pool did not move between the two swaps, so the round trip on chain is the two fees and the impact: a small loss.
  console.log(`round trip on the fork (the pool itself did not move): ${formatUnits(u0, 6)} → ${formatUnits(u2, 6)} USDT (${((Number(u2 - u0) / 5e6) * 100).toFixed(2)}% of the $5)`);
  check('the round trip cost what a round trip costs (two 0.3% fees and a little impact), no more', Number(u0 - u2) / 5e6 > 0.005 && Number(u0 - u2) / 5e6 < 0.02);

  /* ----- 5) flat again: it waits for the next discount ----- */
  const n2 = await nonce();
  await tick(store, deps, Date.now(), runner);
  check('after the sale it is idle and waits for the next discount', (await nonce()) === n2 && runner.agents.get('h-btc')?.k === 'idle');
  const status = await (await fetch(`${API}/api/auto`, { headers: auth })).json();
  check('GET /api/auto gives the owner the hunter with its two fills', status.agents.find((a) => a.id === 'h-btc')?.fills.length === 2);
} catch (e) {
  fail++;
  console.error('ERROR', e);
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  server?.close();
  stop();
  process.exit(fail ? 1 : 0);
}
