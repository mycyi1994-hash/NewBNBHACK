// What a hired in/out agent really does on auto (round 9, R1–R3), end to end on a local fork of HSK Chain mainnet:
// a version-3 vault made by the server, an in/out agent hired through the server's API with the hire sheet's default
// amounts ($100 budget, $10 a slice), and the server's own runner (server/autoRunner.ts, liveDeps: the real vault reads,
// the real executor, the real stop-loss) with a stand-in signal the test turns on and off. It must:
//  1) fill its budget at cost over successive passes, one slice a pass, each no larger than the agent session's
//     per-buy cap ($8 here, under the $10 asked), and then stop;
//  2) sell all of it when the signal turns off, and buy again when it turns on (the budget is what it holds at cost);
//  3) ask for no more than is left of the vault's day, so the vault refuses nothing;
//  4) after the vault's stop-loss, rest (no buy on the next pass although the signal is on) and buy again at its next
//     scheduled check (the next UTC midnight for a daily rule);
//  5) when the vault holds less USDT than a slice, buy what it holds and say so; with nothing left, rest until its next check.
// No real funds are used and nothing is sent to mainnet. Usage, from hsk-agent/contracts (anvil on PATH, or ANVIL=...):
//   FORK_PORT=8620 node --experimental-strip-types scripts/fill-fork-test.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createTestClient, createWalletClient, encodeFunctionData, formatUnits, http, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createVault, execConfigFromEnv, TOKENS, USDT } from '../../server/executor.ts';
import { createApi } from '../../server/api.ts';
import { openStore } from '../../server/autoStore.ts';
import { liveDeps, newRunnerState, tick } from '../../server/autoRunner.ts';
import { issue } from '../../server/session.ts';
import { book, shortBuy } from '../../src/runner.ts';
import { startAmounts } from '../../src/hireSteps.ts';

const PORT = process.env.FORK_PORT || '8620';
const RPC = `http://127.0.0.1:${PORT}`;
const MAINNET = process.env.MOA_RPC_URL || 'https://mainnet.hsk.xyz';
const ROUTER = '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3';
const POOLS = { HSK: '0x4ff515761864e7838b0adb8b5b2b8b7a068905dc', ETH: '0xb92b79ed6b370d5cfee2e14b1d0983c258304c16', BTC: '0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a' };
// The well-known local test key of Hardhat and anvil (public, never funded on any real chain) is the vault's owner and
// the fork's deployer; the dumper is another of those keys. The agent key is made new on every run.
const OWNER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const DUMPER_KEY = '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a';
const AGENT_KEY = generatePrivateKey();
const SECRET = 'fill-fork-test';
const DAY = 86_400_000;
const chain = { id: 177, name: 'HSK fork', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const art = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const factoryArt = art('../out/MoaVaultFactory.json'), vaultAbi = art('../out/MoaVault.json').abi;
const erc20 = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 's', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] },
];
const routerAbi = [{ type: 'function', name: 'exactInputSingle', stateMutability: 'payable', inputs: [{ name: 'p', type: 'tuple', components: [{ name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'fee', type: 'uint24' }, { name: 'recipient', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'amountOutMinimum', type: 'uint256' }, { name: 'sqrtPriceLimitX96', type: 'uint160' }] }], outputs: [{ type: 'uint256' }] }];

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
  const owner = privateKeyToAccount(OWNER_KEY), agent = privateKeyToAccount(AGENT_KEY), dumper = privateKeyToAccount(DUMPER_KEY);
  const ownerW = createWalletClient({ account: owner, chain, transport: http(RPC) });
  const mined = (hash) => pub.waitForTransactionReceipt({ hash });
  await test.setBalance({ address: owner.address, value: parseEther('100') });
  await test.setBalance({ address: agent.address, value: parseEther('5') });
  const assets = ['HSK', 'ETH', 'BTC'];
  const factory = (await mined(await ownerW.deployContract({ abi: factoryArt.abi, bytecode: factoryArt.bytecode, args: [agent.address, USDT, ROUTER, 50_000_000n, 120_000_000n, 150, 1500, assets.map((a) => TOKENS[a].address), assets.map((a) => POOLS[a]), owner.address] }))).contractAddress;
  console.log('fork block', await pub.getBlockNumber(), '· factory', factory, '· agent (made for this run)', agent.address);

  /* ----- the server as it runs: its auto store and its API ----- */
  const dataDir = mkdtempSync(join(tmpdir(), 'moa-fill-fork-'));
  const env = { MOA_RPC_URL: RPC, MOA_CHAIN_ID: '177', MOA_FACTORY_ADDRESS: factory, MOA_AGENT_PRIVATE_KEY: AGENT_KEY, MOA_SESSION_SECRET: SECRET, MOA_DATA_DIR: dataDir };
  const cfg = execConfigFromEnv(env);
  const store = openStore();
  const api = createApi(env, { store });
  server = createServer((req, res) => void api.handler(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const API = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${issue(SECRET, owner.address, Date.now() + 30 * DAY)}` };
  const post = (path, body) => fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body) });

  /* ----- the vault: made by the server, 150 USDT in, the agent's session capped at $8 a buy ----- */
  const made = await createVault(cfg, owner.address);
  if (!made.ok) throw new Error(made.reason);
  const vault = made.vault;
  const fund = async (usdt) => {
    await test.impersonateAccount({ address: POOLS.HSK });
    await test.setBalance({ address: POOLS.HSK, value: parseEther('10') });
    await mined(await createWalletClient({ account: POOLS.HSK, chain, transport: http(RPC) }).sendTransaction({ to: USDT, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [vault, usdt] }) }));
    await test.stopImpersonatingAccount({ address: POOLS.HSK });
  };
  await fund(150_000_000n);
  const asOwner = async (functionName, args) => mined(await ownerW.writeContract({ address: vault, abi: vaultAbi, functionName, args }));
  const read = (functionName, args = []) => pub.readContract({ address: vault, abi: vaultAbi, functionName, args });
  const chainMs = async () => Number((await pub.getBlock()).timestamp) * 1000;
  const later = async (seconds) => { await test.increaseTime({ seconds }); await test.mine({ blocks: 1 }); };
  await asOwner('setLimits', [50_000_000n, 1_000_000_000n, 300]);
  await asOwner('setStopLoss', [1000]);
  await asOwner('setSession', [agent.address, BigInt(Math.floor((await chainMs()) / 1000) + 90 * 86_400), 8_000_000n, assets.map((a) => TOKENS[a].address)]);
  const bal = (token) => pub.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [vault] });
  const usdt = () => bal(USDT), whsk = () => bal(TOKENS.HSK.address);
  const nonce = () => pub.getTransactionCount({ address: agent.address });

  /* ----- hire an in/out agent on auto through the API, with the hire sheet's default amounts for $100 ----- */
  const amounts = startAmounts('trend', 100);
  check('the hire sheet’s default amounts for an in/out agent with $100: $10 a slice, $100 budget', amounts.perBuyUsd === 10 && amounts.budgetUsd === 100, JSON.stringify(amounts));
  const hire = { id: 'io-hsk', createdAt: Date.now(), asset: 'HSK', ...amounts, mode: 'auto', paused: false, fired: [], fills: [], log: [], source: { type: 'market', agentId: 'trend-HSKUSDT', kind: 'position', rule: 'trend', base: 'HSK' } };
  const r0 = await post('/api/auto', { agent: hire });
  check('POST /api/auto takes it', r0.status === 200, String(r0.status));
  const mine = () => store.list(owner.address).find((a) => a.id === 'io-hsk');
  const sig = { live: true };
  const deps = { ...liveDeps(cfg), signal: async () => ({ kind: 'position', live: sig.live }) };
  const runner = newRunnerState();
  const once = async () => { await later(300); await tick(store, deps, await chainMs(), runner); return runner.agents.get('io-hsk'); };

  /* ----- 1) the signal is on: it fills its budget over successive passes, one slice a pass ----- */
  const slices = [];
  for (let k = 0; k < 16; k++) {
    const u0 = await usdt();
    const c = await once();
    if (c?.k !== 'order') break;
    slices.push({ amount: c.amount, ok: c.ok, paid: Number(formatUnits(u0 - (await usdt()), 6)), err: c.error });
  }
  const b1 = book(mine());
  check('each pass sends one slice of $8 (the session’s per-buy cap under the $10 asked), the last one what is left', slices.length === 13 && slices.slice(0, 12).every((x) => x.amount === 8 && x.ok && Math.abs(x.paid - 8) < 1e-6) && slices[12].amount === 4 && slices[12].ok, JSON.stringify(slices));
  check('it now holds its $100 budget at cost', Math.abs(b1.basis - 100) < 0.01 && b1.qty > 0 && (await whsk()) > 0n, `cost ${b1.basis.toFixed(2)} · ${b1.qty.toFixed(4)} HSK`);
  const nFull = await nonce();
  const cFull = await once();
  check('full: the next pass sends nothing although the signal is still on', cFull?.k === 'idle' && (await nonce()) === nFull, JSON.stringify(cFull));

  /* ----- 2) the signal turns off: it sells all of it; on again: it buys again ----- */
  sig.live = false;
  const uOff = await usdt();
  const cOff = await once();
  // (What is left in the vault is at most rounding dust: the books keep amounts as JavaScript numbers.)
  const dust = await whsk();
  check('the signal off: one pass sells all it holds through the vault', cOff?.k === 'order' && cOff.side === 'sell' && cOff.ok && book(mine()).qty === 0 && dust < 10n ** 6n && (await usdt()) > uOff, `${JSON.stringify(cOff)} · got ${formatUnits((await usdt()) - uOff, 6)} USDT · left ${formatUnits(dust, 18)} HSK · books ${book(mine()).qty}`);
  sig.live = true;
  const cOn = await once();
  check('the signal on again: it buys again (its budget is what it holds at cost, freed by the sale)', cOn?.k === 'order' && cOn.side === 'buy' && cOn.amount === 8 && cOn.ok && book(mine()).spent > 100, `${JSON.stringify(cOn)} · lifetime buys $${book(mine()).spent.toFixed(2)}`);

  /* ----- 3) the vault's day: it never asks for more than is left of it ----- */
  const left0 = Number(formatUnits(await read('remainingToday'), 6)), daily0 = Number(formatUnits(await read('maxDailyUsdt'), 6));
  const spentToday = daily0 - left0;
  await asOwner('setLimits', [50_000_000n, BigInt(Math.round((spentToday + 12) * 1e6)), 300]);
  const day = [];
  for (let k = 0; k < 3; k++) { const n0 = await nonce(); const c = await once(); day.push({ k: c?.k, amount: c?.amount, ok: c?.ok, sent: (await nonce()) - n0 }); }
  check('with $12 left of the vault’s day: $8, then $4, then nothing is sent (no order the vault would refuse)', day[0].amount === 8 && day[0].ok && day[1].amount === 4 && day[1].ok && day[2].k === 'idle' && day[2].sent === 0 && mine().log.at(-1)?.k === 'filled', JSON.stringify(day));
  await asOwner('setLimits', [50_000_000n, 1_000_000_000n, 300]);

  /* ----- 4) the vault's stop-loss: the runner carries it out, the agent rests, and buys again at its next check ----- */
  const dumperW = createWalletClient({ account: dumper, chain, transport: http(RPC) });
  await test.setBalance({ address: dumper.address, value: 10n ** 25n });
  await mined(await dumperW.writeContract({ address: TOKENS.HSK.address, abi: erc20, functionName: 'deposit', value: 5n * 10n ** 24n }));
  await mined(await dumperW.writeContract({ address: TOKENS.HSK.address, abi: erc20, functionName: 'approve', args: [ROUTER, 5n * 10n ** 24n] }));
  let pos = await read('position', [TOKENS.HSK.address]);
  for (let i = 0; i < 40 && pos[2] * 100n >= pos[1] * 86n; i++) {
    await mined(await dumperW.writeContract({ address: ROUTER, abi: routerAbi, functionName: 'exactInputSingle', args: [{ tokenIn: TOKENS.HSK.address, tokenOut: USDT, fee: 3000, recipient: dumper.address, amountIn: 10n ** 23n, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }] }));
    pos = await read('position', [TOKENS.HSK.address]);
  }
  check('someone dumps HSK: the vault’s holding is now under its 10% stop', pos[2] < pos[3], `worth ${formatUnits(pos[2], 6)} against a stop under ${formatUnits(pos[3], 6)}`);
  await later(660);   // the vault carries out a stop only once the price has held away from its average for 10 minutes
  const stopAt = await chainMs();
  await tick(store, deps, stopAt, runner);
  const after = mine();
  const midnight = Math.floor(stopAt / DAY) * DAY + DAY;
  check('the runner carries out the stop: the vault holds no HSK, and the agent’s books are flat', (await whsk()) === 0n && book(after).qty === 0 && after.fills.at(-1)?.side === 'sell', `${after.fills.length} fills`);
  check('the agent rests until its next check (the next UTC midnight) and its log says so, with the time', after.rest?.why === 'stop' && after.rest.until === midnight && after.log.at(-1)?.k === 'skipped' && after.log.at(-1).why.k === 'afterStop' && after.paused === false, JSON.stringify({ rest: after.rest, last: after.log.at(-1) }));
  const nStop = await nonce();
  const cRest = await once();
  check('the next pass, signal still on: no buy straight back in', cRest?.k === 'idle' && (await nonce()) === nStop, JSON.stringify(cRest));
  await later(Math.max(60, Math.ceil((midnight - (await chainMs())) / 1000) + 60));
  const cArm = await once();
  check('at its next check it is re-armed: it buys a slice again', cArm?.k === 'order' && cArm.side === 'buy' && cArm.amount === 8 && cArm.ok && book(mine()).qty > 0, JSON.stringify(cArm));

  /* ----- 5) a vault short of USDT: it buys what the vault holds and says so; with none, it rests ----- */
  const have = await usdt();
  await asOwner('withdraw', [USDT, have - 3_000_000n]);
  const cShort = await once();
  const shortFill = mine().log.findLast((e) => e.k === 'filled');
  check('the vault holds $3 and the slice is $8: it buys $3 instead of failing', cShort?.k === 'order' && cShort.ok && shortFill?.fill.usd === 3 && (await usdt()) === 0n, JSON.stringify({ check: cShort, fill: shortFill?.fill }));
  check('its log tells that buy apart (“the vault held only $3, so it bought $3”)', !!shortFill && shortBuy(mine(), shortFill));
  const cNone = await once();
  const failed = mine();
  check('with nothing left the order is not sent, and it rests until its next check instead of trying every pass', cNone?.k === 'order' && !cNone.ok && /holds 0 USDT/.test(cNone.error ?? '') && failed.rest?.why === 'failed' && failed.rest.until > (await chainMs()), JSON.stringify({ check: cNone, rest: failed.rest }));
  const nNone = await nonce();
  const cWait = await once();
  check('…and the next pass sends nothing', cWait?.k === 'idle' && (await nonce()) === nNone, JSON.stringify(cWait));
} catch (e) {
  fail++;
  console.error('ERROR', e);
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  server?.close();
  stop();
  process.exit(fail ? 1 : 0);
}
