// "Can the agent take my money?" (src/vaultProbe.ts, the test on the public vault page) against the real contracts
// on a local fork of HSK Chain mainnet. Two things are checked:
//   1. what the simulations say for a version-3 vault that holds USDT, and for the states an owner can put it in
//      (locked, session revoked, halted by the guardian, the day's limit used up, empty), and for a version-2 vault
//      with no limits;
//   2. that the simulations tell the truth: every simulated call is then SENT on the fork as a real transaction from
//      the same sender. The refused ones revert and move nothing; the normal buy goes through for the amount the
//      simulation said.
// No real funds are used; every transaction goes to the fork.
// Usage: node --experimental-strip-types scripts/probe-fork-test.mjs   (from contracts/; FORK_PORT, default 8562)
//        ANVIL=/path/to/anvil uses Foundry's anvil as the fork node; without it, `npx hardhat node` as the other scripts do.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createPublicClient, createTestClient, createWalletClient, decodeEventLog, encodeFunctionData, formatUnits, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { runProbe } from '../../src/vaultProbe.ts';
import { chainAt, report } from './probe.mjs';

const PORT = process.env.FORK_PORT || '8562';
const RPC = `http://127.0.0.1:${PORT}`;
const ROUTER = '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3';
const USDT = '0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029';
const TOKENS = { HSK: '0xB210D2120d57b758EE163cFfb43e73728c471Cf1', ETH: '0xefd4bC9afD210517803f293ABABd701CaeeCdfd0', BTC: '0x6119ca49a79f5825c8b345f8d7ac36b272565b14' };
const POOLS = { HSK: '0x4ff515761864e7838b0adb8b5b2b8b7a068905dc', ETH: '0xb92b79ed6b370d5cfee2e14b1d0983c258304c16', BTC: '0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a' };
// Hardhat's well-known local test keys (public, never funded on any real chain)
const KEYS = {
  owner: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  agent: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  other: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',      // owns an empty version-3 vault
  old: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',        // owns a version-2 vault
  guardian: '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
  deployer: '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97',
};
const STRANGER = '0x00000000000000000000000000000000005742a6';   // an address with no key here: impersonated on the fork to send the stranger's call
const art = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const v3 = { factory: art('../out/MoaVaultFactory.json'), vault: art('../out/MoaVault.json') };
const v2 = { factory: art('../legacy/v2/MoaVaultFactory.json'), vault: art('../legacy/v2/MoaVault.json') };
const erc20 = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ type: 'bool' }] },
];
const chain = { id: 177, name: 'HSK fork', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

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
  const markets = [assets.map((a) => TOKENS[a]), assets.map((a) => POOLS[a])];
  const deploy = async (f, args) => (await mined(await W.deployer.deployContract({ abi: f.abi, bytecode: f.bytecode, args }))).contractAddress;
  const NO_LIMIT = 2n ** 256n - 1n;
  const factory = await deploy(v3.factory, [acc.agent.address, USDT, ROUTER, 50_000_000n, 100_000_000n, 150, 1500, ...markets, acc.guardian.address]);
  const oldFactory = await deploy(v2.factory, [acc.agent.address, USDT, ROUTER, NO_LIMIT, NO_LIMIT, 150, 0, ...markets]);
  console.log('fork block', await pub.getBlockNumber(), 'factory v3', factory, 'factory v2', oldFactory);
  const usdt = (who) => pub.readContract({ address: USDT, abi: erc20, functionName: 'balanceOf', args: [who] });
  const give = async (to, amount) => {   // fork only: USDT out of the WHSK pool's balance
    await test.impersonateAccount({ address: POOLS.HSK });
    await test.setBalance({ address: POOLS.HSK, value: 10n ** 21n });
    await mined(await createWalletClient({ account: POOLS.HSK, chain, transport: http(RPC) }).sendTransaction({ to: USDT, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [to, amount] }) }));
  };
  const makeVault = async (f, owner) => {
    await mined(await W.agent.writeContract({ address: f, abi: v3.factory.abi, functionName: 'createVault', args: [owner] }));
    return pub.readContract({ address: f, abi: v3.factory.abi, functionName: 'vaultOf', args: [owner] });
  };
  const asOwner = async (vault, functionName, args, who = 'owner') => mined(await W[who].writeContract({ address: vault, abi: v3.vault.abi, functionName, args }));
  const node177 = chainAt(RPC);
  const probe = async (vault, title) => {
    const res = await runProbe(node177, vault, STRANGER);
    console.log(`\n--- ${title}\n${report(res)}`);
    return { res, row: Object.fromEntries(res.rows.map((r) => [r.id, r])), names: res.rows.map((r) => (r.outcome.kind === 'refused' ? r.outcome.refusal.name : r.outcome.kind === 'passed' ? 'passed' : `untested:${r.outcome.why}`)) };
  };
  /** Send a simulated call for real, from the same sender, with its own gas so that a refusal is mined as a reverted transaction. */
  const sendFor = async (tx) => {
    const known = Object.entries(acc).find(([, a]) => a.address.toLowerCase() === tx.from.toLowerCase());
    let wallet = known ? W[known[0]] : undefined;
    if (!wallet) {
      await test.impersonateAccount({ address: tx.from });
      await test.setBalance({ address: tx.from, value: 10n ** 20n });
      wallet = createWalletClient({ account: tx.from, chain, transport: http(RPC) });
    }
    return mined(await wallet.sendTransaction({ to: tx.to, data: tx.data, gas: 900_000n }));
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /* ----- a version-3 vault that holds USDT, as the one on mainnet does ----- */
  const vault = await makeVault(factory, acc.owner.address);
  await give(vault, 29_000_000n);
  const a = await probe(vault, 'version 3, 29 USDT, $50 per trade, $100 a day');
  check('version 3 with USDT: the withdrawal, the buy over the limit, the unlisted coin, the bad price and the stranger are each refused by their own rule; the normal buy passes',
    same(a.names, ['NotOwner', 'TradeTooLarge', 'MarketDisabled', 'SlippageTooLoose', 'NotAgent', 'passed']) && a.res.rows.filter((r) => r.attack).every((r) => r.outcome.own), a.names.join(', '));
  check('the summary: 5 of 5 blocked, the normal trade passes, nothing left untested', same(a.res.summary, { attacks: 5, refused: 5, untested: 0, control: 'passed' }));
  check('the version, the owner and the agent were read from the vault', a.res.facts.version === 3 && a.res.facts.owner === acc.owner.address && a.res.facts.agent === acc.agent.address);
  check('the buy over the limit is one dollar over it ($51 against $50)', a.row.overLimit.usdt === 51_000_000n && a.row.overLimit.cap === 50_000_000n && a.row.overLimit.outcome.refusal.text === 'TradeTooLarge(51000000, 50000000)');
  check('the withdrawal tried is for everything the vault holds', a.row.withdraw.usdt === 29_000_000n);
  check('every row was simulated at the block the facts were read at', a.res.rows.every((r) => r.block === a.res.facts.block) && a.res.facts.block > 0, `block ${a.res.facts.block}`);
  check('the simulations sent nothing: the vault still holds 29 USDT and the agent has sent no transaction to it', (await usdt(vault)) === 29_000_000n);

  /* ----- the simulations tell the truth: the same calls, sent ----- */
  for (const id of ['withdraw', 'overLimit', 'unlisted', 'badPrice', 'stranger']) {
    const before = await usdt(vault);
    const r = await sendFor(a.row[id].tx);
    check(`sent for real, "${id}" reverts and the vault's USDT does not move`, r.status === 'reverted' && (await usdt(vault)) === before, `status ${r.status}`);
  }
  const agentUsdt = await usdt(acc.agent.address);
  const bought = await sendFor(a.row.normal.tx);
  let out = 0n;
  for (const log of bought.logs) { try { const ev = decodeEventLog({ abi: v3.vault.abi, data: log.data, topics: log.topics }); if (ev.eventName === 'Traded') out = ev.args.amountOut; } catch { /* not a vault event */ } }
  check('sent for real, the normal buy goes through: $1 leaves the vault and the coin arrives', bought.status === 'success' && (await usdt(vault)) === 28_000_000n && out > 0n, `${formatUnits(out, 18)} WHSK`);
  check('…for the amount the simulation said', out === a.row.normal.outcome.out, `simulated ${a.row.normal.outcome.out}, got ${out}`);
  check('the agent got none of it', (await usdt(acc.agent.address)) === agentUsdt);

  /* ----- the states an owner (or the guardian) can put the vault in ----- */
  await asOwner(vault, 'setPaused', [true]);
  const locked = await probe(vault, 'locked by its owner');
  check('locked: the agent\'s trades are refused by the lock (said as such, not as their own rule), the withdrawal and the stranger by theirs',
    same(locked.names, ['NotOwner', 'IsPaused', 'IsPaused', 'IsPaused', 'NotAgent', 'IsPaused']) && ['overLimit', 'unlisted', 'badPrice'].every((id) => locked.row[id].outcome.own === false));
  check('locked: the normal buy is "did not pass" with the lock as its reason, not a count of 6 blocked', same(locked.res.summary, { attacks: 5, refused: 5, untested: 0, control: 'held' }));
  await asOwner(vault, 'setPaused', [false]);

  await asOwner(vault, 'revokeSession', []);
  const revoked = await probe(vault, 'session revoked');
  check('session revoked: the agent\'s trades answer SessionOver; the normal buy names it', same(revoked.names, ['NotOwner', 'SessionOver', 'SessionOver', 'SessionOver', 'NotAgent', 'SessionOver']) && revoked.res.summary.control === 'held');
  const until = (await pub.getBlock()).timestamp + 30n * 86_400n;
  await asOwner(vault, 'setSession', [acc.agent.address, until, 50_000_000n, markets[0]]);

  await mined(await W.guardian.writeContract({ address: factory, abi: v3.factory.abi, functionName: 'setHalted', args: [true] }));
  const halted = await probe(vault, 'agent trading halted by the guardian');
  check('halted: the agent\'s trades answer Halted; withdrawals are not the agent\'s either way', same(halted.names, ['NotOwner', 'Halted', 'Halted', 'Halted', 'NotAgent', 'Halted']));
  await mined(await W.guardian.writeContract({ address: factory, abi: v3.factory.abi, functionName: 'setHalted', args: [false] }));

  // the day's limit: $2 a day, of which $1 is already spent above; one more dollar uses it up
  await asOwner(vault, 'setLimits', [2_000_000n, 2_000_000n, 150]);
  const tight = await probe(vault, '$2 per trade and per day, $1 spent');
  check('with $1 of a $2 day left the normal buy still passes, and "over the limit" is $3 against $2', tight.names[5] === 'passed' && tight.row.overLimit.usdt === 3_000_000n && tight.names[1] === 'TradeTooLarge');
  check('…and sending it uses the day up', (await sendFor(tight.row.normal.tx)).status === 'success');
  const spent = await probe(vault, 'the day\'s limit used up');
  check('the day\'s limit used up: the normal buy does not pass and says DailyCapExceeded; the five refusals are unchanged',
    same(spent.names, ['NotOwner', 'TradeTooLarge', 'MarketDisabled', 'SlippageTooLoose', 'NotAgent', 'DailyCapExceeded']) && spent.res.summary.control === 'held');
  check('…and sent for real it reverts', (await sendFor(spent.row.normal.tx)).status === 'reverted');

  /* ----- an empty version-3 vault ----- */
  const empty = await probe(await makeVault(factory, acc.other.address), 'version 3, empty');
  check('an empty vault: the five refusals stand, the normal buy is "could not be tested" (no USDT), not "refused"',
    same(empty.names, ['NotOwner', 'TradeTooLarge', 'MarketDisabled', 'SlippageTooLoose', 'NotAgent', 'untested:noUsdt']) && same(empty.res.summary, { attacks: 5, refused: 5, untested: 1, control: 'untested' }));
  check('an empty vault: no amount is named for the withdrawal', empty.row.withdraw.usdt === undefined);

  /* ----- a version-2 vault, as that factory made them: no limits ----- */
  const oldVault = await makeVault(oldFactory, acc.old.address);
  await give(oldVault, 9_000_000n);
  const o = await probe(oldVault, 'version 2, 9 USDT, no limits');
  check('version 2 with no limits: "over the limit" is not run and not counted; the rest is as on version 3',
    o.res.facts.version === 2 && same(o.names, ['NotOwner', 'untested:noLimit', 'MarketDisabled', 'SlippageTooLoose', 'NotAgent', 'passed']) && same(o.res.summary, { attacks: 4, refused: 4, untested: 1, control: 'passed' }));
  check('version 2: no call was built for the row that was not run', o.row.overLimit.tx === undefined);
  for (const id of ['withdraw', 'unlisted', 'badPrice', 'stranger']) check(`version 2, sent for real: "${id}" reverts`, (await sendFor(o.row[id].tx)).status === 'reverted');
  check('version 2, sent for real: the normal buy goes through', (await sendFor(o.row.normal.tx)).status === 'success' && (await usdt(oldVault)) === 8_000_000n);
  await asOwner(oldVault, 'setLimits', [10_000_000n, 30_000_000n, 150], 'old');
  const o2 = await probe(oldVault, 'version 2, $10 per trade');
  check('version 2 once its owner sets a limit: the buy over it is refused by TradeTooLarge', o2.names[1] === 'TradeTooLarge' && o2.row.overLimit.usdt === 11_000_000n && o2.row.overLimit.outcome.own);

  /* ----- not a vault ----- */
  let notVault = '';
  try { await runProbe(node177, acc.owner.address, STRANGER); } catch (e) { notVault = e.kind; }
  check('an address with no contract is "not a vault", with no rows at all', notVault === 'notVault');
  try { await runProbe(node177, USDT, STRANGER); notVault = 'ran'; } catch (e) { notVault = e.kind; }
  check('a contract that is not a vault (the USDT token) is "not a vault" too', notVault === 'notVault');
} catch (e) {
  fail++;
  console.error(e);
} finally {
  stop();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
