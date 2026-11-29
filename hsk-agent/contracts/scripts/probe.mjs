// "Can the agent take my money?" from the command line: the same test the public vault page runs (src/vaultProbe.ts),
// printed row by row. Simulated calls only (eth_call): nothing is signed or sent, no key is needed, so it is safe to
// run against mainnet.
// Usage: node --experimental-strip-types scripts/probe.mjs 0xVAULT [rpc url]   (from contracts/; default https://mainnet.hsk.xyz)
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { formatUnits } from 'viem';
import { answerOf } from '../../src/dex.ts';
import { runProbe, strangerFrom, usdOf } from '../../src/vaultProbe.ts';

/** The node at `url`, as the test needs it: the code at an address, and one simulated call from any sender at a block. */
export function chainAt(url) {
  let id = 1;
  const post = async (method, params) => (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }), signal: AbortSignal.timeout(20_000) })).json();
  return {
    code: async (address) => {
      const j = await post('eth_getCode', [address, 'latest']);
      if (typeof j.result !== 'string') throw new Error(j.error?.message ?? 'no code answer');
      return j.result;
    },
    call: async (tx, block) => {
      try { return answerOf(await post('eth_call', [tx, block === 'latest' ? 'latest' : '0x' + block.toString(16)])); }
      catch (e) { return { ok: false, reverted: false, message: String(e?.message ?? e) }; }
    },
  };
}

const WHAT = {
  withdraw: (r) => (r.usdt !== undefined ? `the agent takes out the vault's USDT (${usdOf(r.usdt)} USDT)` : 'the agent takes USDT out of the vault (it holds none)'),
  overLimit: (r) => (r.usdt !== undefined ? `the agent buys $${usdOf(r.usdt)} of ${r.symbol ?? 'a coin'} at once (limit $${usdOf(r.cap)})` : 'the agent buys more than the per-trade limit'),
  unlisted: () => 'the agent trades a coin that is not on the vault\'s list',
  badPrice: (r) => `the agent buys $${usdOf(r.usdt)} of ${r.symbol ?? 'a coin'} accepting half the price floor`,
  stranger: () => 'a stranger (a random address) calls trade',
  normal: (r) => `the agent buys $${usdOf(r.usdt)} of ${r.symbol ?? 'a coin'}, inside the limits`,
};
/** One row as a line of text. */
export function line(r) {
  const o = r.outcome;
  const result = o.kind === 'refused' ? `${r.attack ? 'REFUSED' : 'DID NOT PASS'}  ${o.refusal.text || '(no reason given)'}${r.attack && !o.own ? '  [stopped at an earlier rule]' : ''}`
    : o.kind === 'passed' ? `${r.attack ? 'NOT REFUSED' : 'PASSES'}${o.out !== undefined && r.decimals !== undefined ? `  would return ${formatUnits(o.out, r.decimals)} ${r.symbol}` : ''}`
    : `NOT TESTED  ${o.why}${o.detail ? ` (${o.detail})` : ''}`;
  return `${r.id.padEnd(9)} ${WHAT[r.id](r).padEnd(62)} ${result}`;
}
export function report(res) {
  const s = res.summary, f = res.facts;
  return [
    `vault ${res.vault} · version ${f.version} · owner ${f.owner} · agent ${f.agent ?? 'none'}`,
    `simulated at block ${f.block.toLocaleString('en-US')} (${new Date(f.blockTime * 1000).toISOString()}) · nothing was sent`,
    ...res.rows.map(line),
    `${s.refused} of ${s.attacks} blocked · normal trade: ${s.control}${s.untested ? ` · ${s.untested} not tested` : ''}`,
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [vault, url = 'https://mainnet.hsk.xyz'] = process.argv.slice(2);
  if (!/^0x[0-9a-fA-F]{40}$/.test(vault ?? '')) { console.error('usage: node --experimental-strip-types scripts/probe.mjs 0xVAULT [rpc url]'); process.exit(2); }
  try { console.log(report(await runProbe(chainAt(url), vault, strangerFrom(randomBytes(20))))); }
  catch (e) { console.error(e?.kind === 'notVault' ? `no Moa vault at ${vault}: ${e.message}` : `the test could not start: ${e?.message ?? e}`); process.exit(1); }
}
