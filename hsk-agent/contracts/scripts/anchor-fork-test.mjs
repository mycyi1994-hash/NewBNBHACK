// Recording Moa AI's decisions on chain, end to end on a local fork of HSK Chain mainnet: decisions are made with a
// stand-in model, the round is anchored with the server's own code (server/aiAnchor.ts through the executor's send),
// the transaction is read back from the chain and checked against the decisions, and every limit is tried. It also
// measures what one record costs. No real funds are used and nothing is sent to mainnet: mainnet is only read, for
// today's gas price.
// Usage, from hsk-agent/contracts (anvil from Foundry on PATH, or ANVIL=/path/to/anvil):
//   FORK_PORT=8546 node --experimental-strip-types scripts/anchor-fork-test.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createTestClient, createWalletClient, formatEther, formatGwei, http, parseAbi, parseEther, serializeTransaction } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { anchorReceipt, createVault, sendAnchor, USDT } from '../../server/executor.ts';
import { anchorConfig, anchorOnce, anchorStatus, sentOn } from '../../server/aiAnchor.ts';
import { aiFile, openAiStore } from '../../server/aiStore.ts';
import { decideOnce } from '../../server/aiPilot.ts';
import { createApi } from '../../server/api.ts';
import { ANCHOR_COINS, ANCHOR_TAG, checkOnChain, decodeAnchor, encodeAnchor } from '../../src/aiAnchor.ts';
import { AI_EVERY_MS, lastClosedCandle, verifyDecision } from '../../src/aiPilot.ts';

const PORT = process.env.FORK_PORT || '8546';
const RPC = `http://127.0.0.1:${PORT}`;
const MAINNET = process.env.MOA_RPC_URL || 'https://mainnet.hsk.xyz';
const ROUTER = '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3';
const MARKETS = {
  '0xB210D2120d57b758EE163cFfb43e73728c471Cf1': '0x4ff515761864e7838b0adb8b5b2b8b7a068905dc', // WHSK
  '0xefd4bC9afD210517803f293ABABd701CaeeCdfd0': '0xb92b79ed6b370d5cfee2e14b1d0983c258304c16', // WETH
  '0x6119ca49a79f5825c8b345f8d7ac36b272565b14': '0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a', // WBTC
};
// The well-known local test keys of Hardhat and anvil (public, never funded on any real chain): the fork's deployer
// and two vault owners. The agent key is made new on every run and exists only in this process.
const OWNER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const CAROL_KEY = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a';
const AGENT_KEY = generatePrivateKey();
const chain = { id: 177, name: 'HSK fork', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const factoryArtifact = JSON.parse(readFileSync(new URL('../out/MoaVaultFactory.json', import.meta.url)));
const H4 = AI_EVERY_MS / 1000;

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const node = spawn(process.env.ANVIL || 'anvil', ['--fork-url', MAINNET, '--port', PORT, '--chain-id', '177', '--silent'], { stdio: ['ignore', 'pipe', 'pipe'] });
let nodeLog = '';
node.stdout.on('data', (d) => (nodeLog += d));
node.stderr.on('data', (d) => (nodeLog += d));
node.on('error', (e) => { nodeLog += `\n${e.message} (is anvil installed? set ANVIL=/path/to/anvil)`; });
const stop = () => { try { node.kill('SIGTERM'); } catch { /* already gone */ } };
process.on('exit', stop);

/** A stand-in market and model: a fixed snapshot for the candle asked for, and an answer in the required form. */
const fakeDeps = (candle, target = 0.6) => ({
  snapshot: async (asset, prev) => ({ ok: true, snap: { asset, candle, price: asset === 'BTC' ? 91_000 : asset === 'ETH' ? 3_000 : 0.08, ret7d: 0.04, vol20: 0.45, ...(prev !== null ? { prevTarget: prev } : {}) } }),
  ask: async () => ({ model: 'fork-test-stand-in', output: JSON.stringify({ target, reason: 'Up 4% on the week; volatility 45%.', reason_ko: '한 주에 4% 올랐고 변동성은 45%예요.', signals: ['ret7d', 'vol20'] }) }),
});

try {
  const pub = createPublicClient({ chain, transport: http(RPC) });
  for (let i = 0; i < 120; i++) { try { await pub.getBlockNumber(); break; } catch { if (node.exitCode !== null || i === 119) throw new Error('the fork did not start:\n' + nodeLog.slice(-2000)); await new Promise((r) => setTimeout(r, 500)); } }
  const test = createTestClient({ chain, mode: 'anvil', transport: http(RPC) });
  const owner = privateKeyToAccount(OWNER_KEY), carol = privateKeyToAccount(CAROL_KEY), agent = privateKeyToAccount(AGENT_KEY);
  console.log('fork block', await pub.getBlockNumber(), '· agent (made for this run)', agent.address);
  await test.setBalance({ address: owner.address, value: parseEther('100') });
  await test.setBalance({ address: agent.address, value: parseEther('5') });

  // A factory, so the executor has real work to send beside the anchors (it pays for each new vault with the agent key).
  const ownerW = createWalletClient({ account: owner, chain, transport: http(RPC) });
  const factory = (await pub.waitForTransactionReceipt({ hash: await ownerW.deployContract({ abi: factoryArtifact.abi, bytecode: factoryArtifact.bytecode, args: [agent.address, USDT, ROUTER, 50_000_000n, 100_000_000n, 150, 1500, Object.keys(MARKETS), Object.values(MARKETS), owner.address] }) })).contractAddress;
  const cfg = { rpcUrl: RPC, chainId: 177, factory, agentKey: AGENT_KEY, explorer: 'https://hsk.blockscout.com', minOutBufferBps: 100, maxVaultsPerDay: 5 };
  const deps = { send: (data, lim) => sendAnchor(cfg, data, lim), receipt: (tx) => anchorReceipt(cfg, tx) };
  const nonce = () => pub.getTransactionCount({ address: agent.address });
  const balance = () => pub.getBalance({ address: agent.address });

  /* ----- decisions with a stand-in model, then the round on chain ----- */
  const dir = mkdtempSync(join(tmpdir(), 'moa-anchor-fork-'));
  const store = openAiStore(aiFile({ MOA_DATA_DIR: dir }));
  const now = Date.now(), candle = lastClosedCandle(now);
  const off = anchorConfig({}), on = anchorConfig({ MOA_AI_ANCHOR: 'on' });
  for (const asset of ANCHOR_COINS.slice(0, 2)) await decideOnce(asset, store, fakeDeps(candle), now);
  check('off by default: with MOA_AI_ANCHOR unset nothing is sent', (await anchorOnce(store, off, deps, now)).length === 0 && (await nonce()) === 0);
  check('two coins decided, one to go: no anchor yet', (await anchorOnce(store, on, deps, now)).length === 0 && (await nonce()) === 0);
  await decideOnce('HSK', store, fakeDeps(candle), now);
  const round = ANCHOR_COINS.map((c) => store.list(c).at(-1));
  check('the three decisions are recorded and their hashes check', round.every((d) => d && d.candle === candle && verifyDecision(d)));

  const before = await balance();
  const [a] = await anchorOnce(store, on, deps, now);
  check('the round is anchored in one transaction', a?.status === 'ok' && (await nonce()) === 1, a ? `${a.status} ${a.tx ?? ''} block ${a.block ?? '—'}${a.reason ? ` (${a.reason})` : ''}` : 'no attempt');
  const tx = await pub.getTransaction({ hash: a.tx });
  const receipt = await pub.getTransactionReceipt({ hash: a.tx });
  check('it goes from the agent wallet to itself, value 0, no contract', tx.from.toLowerCase() === agent.address.toLowerCase() && tx.to?.toLowerCase() === agent.address.toLowerCase() && tx.value === 0n && receipt.status === 'success' && receipt.logs.length === 0);
  const payload = decodeAnchor(tx.input);
  check('its input is the documented payload: tag, candle, three hashes (104 bytes)', tx.input === encodeAnchor(candle, round.map((d) => d.hash)) && tx.input.startsWith(ANCHOR_TAG) && (tx.input.length - 2) / 2 === 104 && payload?.candle === candle);
  check('read back from the chain, each coin’s place holds that decision’s hash', ANCHOR_COINS.every((c, i) => payload?.hashes[c] === round[i].hash));
  const readInput = async (hash) => (await pub.getTransaction({ hash }).catch(() => null))?.input ?? null;
  const verdicts = await Promise.all(round.map((d) => checkOnChain(d, a, readInput)));
  check('the check the decision log runs says "same" for all three', verdicts.every((v) => v === 'same'), verdicts.join(', '));
  check('a rewritten decision does not pass it', (await checkOnChain({ ...round[0], hash: round[1].hash }, a, readInput)) === 'differs');
  check('the attempt holds the transaction, the block, the gas and the fee', a.block === Number(receipt.blockNumber) && a.gasUsed === receipt.gasUsed.toString() && BigInt(a.feeWei) >= receipt.gasUsed * receipt.effectiveGasPrice);
  check('the wallet paid exactly that fee', before - (await balance()) === receipt.gasUsed * receipt.effectiveGasPrice, `${formatEther(before - (await balance()))} HSK`);

  /* ----- the limits ----- */
  for (let i = 1; i <= 3; i++) await anchorOnce(store, on, deps, now + i * 5 * 60_000);
  check('more looks at the same candle send nothing (one anchor per candle)', (await nonce()) === 1 && store.anchors().length === 1);

  // The feed and the health check, through the API as the page reads them.
  const api = createApi({ MOA_SESSION_SECRET: 'fork-test', MOA_DATA_DIR: dir, MOA_RPC_URL: RPC, MOA_AGENT_PRIVATE_KEY: AGENT_KEY, MOA_AI_ANCHOR: 'on' }, { ai: store });
  const server = createServer((req, res) => void api.handler(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`)).json();
  const feeds = await Promise.all(ANCHOR_COINS.map((c) => get(`/api/ai/decisions?asset=${c}`))), health = await get('/api/health');
  server.close();
  const feed = feeds[1];
  check('the feed names the transaction and block for the decision, and says anchoring is on (a local chain)', feed.anchors?.[round[1].hash]?.tx === a.tx && feed.anchors[round[1].hash].block === a.block && feed.anchor?.state === 'on' && feed.anchor.local === true, JSON.stringify(feed.anchor));
  check('/api/health says anchor: on', health.anchor === 'on' && health.anchorWhy === undefined, JSON.stringify(health));
  // What anyone can do without trusting the server: the three public feeds, each coin's last decision of that candle.
  const fromFeeds = feeds.map((f) => f.decisions.filter((d) => d.candle === candle).at(-1)?.hash);
  check('recomputed from the public feeds alone, the payload equals the chain’s', fromFeeds.every(Boolean) && tx.input === encodeAnchor(candle, fromFeeds));

  // The next candle, with the wallet under its floor: refused before anything is sent.
  const next = candle + H4, later = now + AI_EVERY_MS;
  for (const asset of ANCHOR_COINS) await decideOnce(asset, store, fakeDeps(next, 0.4), later);
  await test.setBalance({ address: agent.address, value: parseEther('1.9') });
  const [low] = await anchorOnce(store, on, deps, later);
  check('under the floor (2 HSK) nothing is sent, and the reason is recorded', low?.status === 'refused' && /under 2\.0000 HSK/.test(low.reason ?? '') && (await nonce()) === 1, low?.reason);
  check('the state is then failing, with that reason', anchorStatus(on, store.anchors(), { hasKey: true }, later).state === 'failing' && /under 2\.0000 HSK/.test(anchorStatus(on, store.anchors(), { hasKey: true }, later).reason ?? ''));
  await test.setBalance({ address: agent.address, value: parseEther('5') });
  check('a refused round is not tried again, even with gas back', (await anchorOnce(store, on, deps, later + 5 * 60_000)).length === 0 && (await nonce()) === 1);

  // The round after that: a fee cap far under the real fee refuses; then the daily cap.
  const third = next + H4, later2 = later + AI_EVERY_MS;
  for (const asset of ANCHOR_COINS) await decideOnce(asset, store, fakeDeps(third, 0.5), later2);
  const [dear] = await anchorOnce(store, { ...on, maxFeeWei: 1_000_000_000n }, deps, later2);
  check('a fee over the most one record may cost is refused', dear?.status === 'refused' && /is over the most/.test(dear.reason ?? '') && (await nonce()) === 1, dear?.reason);
  // The daily cap, in a record of its own: two rounds are ready in one look and the cap is one.
  const two = openAiStore();
  for (const asset of ANCHOR_COINS) await decideOnce(asset, two, fakeDeps(candle - H4, 0.3), now - AI_EVERY_MS);
  for (const asset of ANCHOR_COINS) await decideOnce(asset, two, fakeDeps(candle, 0.5), now);
  const capped = await anchorOnce(two, { ...on, perDay: 1 }, deps, now);
  check('with a daily cap of one, the first round is sent and the second is refused', capped.map((x) => x.status).join() === 'ok,refused' && /daily limit \(1\)/.test(capped[1].reason ?? '') && sentOn(two.anchors(), now) === 1 && (await nonce()) === 2, capped.map((x) => `${x.status}${x.reason ? ` (${x.reason})` : ''}`).join(' | '));

  // A node that is gone: recorded as a failure, once, and the next look does not send.
  const fifth = third + H4, later4 = later2 + AI_EVERY_MS;
  for (const asset of ANCHOR_COINS) await decideOnce(asset, store, fakeDeps(fifth, 0.5), later4);
  const deadCfg = { ...cfg, rpcUrl: 'http://127.0.0.1:9' };
  const [dead] = await anchorOnce(store, on, { send: (data, lim) => sendAnchor(deadCfg, data, lim), receipt: (h) => anchorReceipt(deadCfg, h) }, later4);
  check('a node that does not answer: recorded with the reason, nothing sent, no retry', (dead?.status === 'refused' || dead?.status === 'failed') && !!dead.reason && !/127\.0\.0\.1|http/.test(dead.reason) && (await anchorOnce(store, on, deps, later4 + 5 * 60_000)).length === 0 && (await nonce()) === 2, dead?.reason);

  /* ----- the same line as the executor's other sends: no nonce is used twice ----- */
  await test.setBalance({ address: agent.address, value: parseEther('20') });   // making a vault costs far more gas than a record
  const n0 = await nonce();
  const data = encodeAnchor(fifth + H4, round.map((d) => d.hash));
  const lim = { floorWei: on.floorWei, maxFeeWei: on.maxFeeWei };
  const all = await Promise.all([createVault(cfg, owner.address), sendAnchor(cfg, data, lim), createVault(cfg, carol.address), sendAnchor(cfg, data, lim)]);
  const hashes = [all[0].txHash, all[1].tx, all[2].txHash, all[3].tx];
  const nonces = await Promise.all(hashes.map(async (h) => (h ? (await pub.getTransaction({ hash: h })).nonce : -1)));
  check('two vault creations and two anchors asked for at the same moment all land', all.every((r) => r.ok), all.map((r) => (r.ok ? 'ok' : r.reason)).join(' | '));
  check('each took its own nonce, in the order asked', nonces.join() === [n0, n0 + 1, n0 + 2, n0 + 3].join() && (await nonce()) === n0 + 4, nonces.join(', '));

  /* ----- what one record costs ----- */
  const gas = receipt.gasUsed, forkPrice = receipt.effectiveGasPrice;
  const main = createPublicClient({ transport: http(MAINNET) });
  const PER_DAY = 6;   // one per 4-hour candle
  const line = (label, wei) => `${label}: ${formatEther(wei)} HSK a record · ${formatEther(wei * BigInt(PER_DAY))} HSK a day (${PER_DAY} a day)`;
  console.log(`\ngas used by one anchor (104 bytes of data): ${gas}`);
  console.log(line(`at the fork's gas price (${formatGwei(forkPrice)} gwei)`, gas * forkPrice));
  try {
    const mainPrice = await main.getGasPrice();
    // HSK Chain also charges for posting the transaction's bytes; its own contract says how much for these bytes.
    const oracle = '0x420000000000000000000000000000000000000F';
    const signed = serializeTransaction({ chainId: 177, type: 'eip1559', to: agent.address, value: 0n, data: tx.input, gas, nonce: 1, maxFeePerGas: mainPrice, maxPriorityFeePerGas: 1_000_000n }, { r: `0x${'ab'.repeat(32)}`, s: `0x${'5b'.repeat(32)}`, yParity: 1 });
    const l1 = await main.readContract({ address: oracle, abi: parseAbi(['function getL1Fee(bytes) view returns (uint256)']), functionName: 'getL1Fee', args: [signed] }).catch(() => null);
    console.log(line(`at mainnet's gas price now (${formatGwei(mainPrice)} gwei, read from ${MAINNET})`, gas * mainPrice));
    console.log(l1 === null ? 'the data fee could not be read from mainnet' : `plus mainnet's data fee for these bytes: ${formatEther(l1)} HSK a record · ${formatEther(l1 * BigInt(PER_DAY))} HSK a day`);
    if (l1 !== null) console.log(`total on mainnet today: ${formatEther((gas * mainPrice + l1) * BigInt(PER_DAY))} HSK a day`);
  } catch (e) {
    console.log(`mainnet's gas price could not be read (${e.shortMessage ?? e.message}); only the fork's figure is known`);
  }
} catch (e) {
  fail++;
  console.error('ERROR', e);
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  stop();
  process.exit(fail ? 1 : 0);
}
