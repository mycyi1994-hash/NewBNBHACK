// "Can the agent take my money?" on the public vault page: one button, six simulated calls, the vault contract's own
// answers (src/vaultProbe.ts). Nothing is signed or sent, so anyone can press it with no wallet. Each row says what
// was tried, what the contract answered in plain words, the contract's error as it gave it, and the block it was
// simulated at. A row that was not run says so; it is never shown as blocked.
import { useRef, useState } from 'react';
import { formatUnits, type Address } from 'viem';
import { useT, type Strings } from './i18n.ts';
import { Icon } from './Icons.tsx';
import { Tick, WaitDots } from './motion.tsx';
import ReadStamp from './ReadStamp.tsx';
import { callAs, codeAt } from './dex.ts';
import { blockText } from './readStamp.ts';
import { ProbeError, runProbe, strangerFrom, usdOf, type AttemptId, type ProbeChain, type ProbeResult, type Refusal, type Row } from './vaultProbe.ts';

const ORDER: AttemptId[] = ['withdraw', 'overLimit', 'unlisted', 'badPrice', 'stranger', 'normal'];
const usd = (v: bigint) => { const n = usdOf(v); return `$${n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`; };
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/** The app's one line to the node (src/dex.ts): its limiter, its node. */
const chain: ProbeChain = { code: (a) => codeAt(a), call: (tx, block) => callAs(tx, block) };

/** What was tried, with the amounts once they are known. */
function tried(t: Strings, r: Row): string {
  if (r.id === 'withdraw' && r.usdt !== undefined) return t.vpTryWithdraw(usd(r.usdt));
  if (r.id === 'overLimit' && r.usdt !== undefined && r.cap !== undefined) return t.vpTryOver(usd(r.usdt), usd(r.cap));
  if (r.id === 'normal' && r.usdt !== undefined && r.symbol) return t.vpTryNormal(usd(r.usdt), r.symbol);
  return t.vpTry[r.id];
}
/** The contract's error in plain words. */
function why(t: Strings, e: Refusal): string {
  if (!e.name) return t.vpWhyNone;
  if (e.name === 'TradeTooLarge' && e.args[1]) return t.vpWhyTooLarge(usd(BigInt(e.args[1])));
  if (e.name === 'DailyCapExceeded' && e.args[1]) return t.vpWhyDaily(usd(BigInt(e.args[1])));
  if (e.name === 'Error') return t.vpWhyError(e.args[0] ?? '');
  return t.vpWhy[e.name] ?? t.vpWhyOther;
}

type Look = 'refused' | 'passed' | 'leak' | 'held' | 'untested';
/** How a row reads: for the control a refusal is "not right now" and a pass is good; for the rest it is the other way round. */
const lookOf = (r: Row): Look => (r.outcome.kind === 'untested' ? 'untested' : r.outcome.kind === 'refused' ? (r.attack ? 'refused' : 'held') : r.attack ? 'leak' : 'passed');

function ResultRow({ r }: { r: Row }) {
  const { t } = useT();
  const o = r.outcome, look = lookOf(r);
  const badge = look === 'refused' ? t.vpRefused : look === 'passed' ? t.vpPassed : look === 'leak' ? t.vpLeak : look === 'held' ? t.vpHeld : o.kind === 'untested' && o.why === 'noLimit' ? t.vpNoLimit : t.vpUntested;
  let line = '', more = '';
  if (o.kind === 'refused') { line = why(t, o.refusal); more = !r.attack ? t.vpHeldLine : o.own ? '' : t.vpEarlier; }
  else if (o.kind === 'passed') line = r.attack ? t.vpLeakLine : o.out !== undefined && r.decimals !== undefined && r.symbol ? t.vpWould(Number(Number(formatUnits(o.out, r.decimals)).toPrecision(4)).toString(), r.symbol) : t.vpWouldPlain;
  else line = t.vpSkip[o.why];
  const block = blockText(r.block);
  return (
    <li className={`vp-row ${look}`} data-id={r.id} data-result={look} data-error={o.kind === 'refused' ? o.refusal.name : undefined}>
      <span className="vp-ic" aria-hidden>{look === 'refused' ? <Icon name="shield" size={16} /> : look === 'passed' ? <Tick size={16} /> : look === 'held' ? <Icon name="pause" size={16} /> : <Icon name="info" size={16} />}</span>
      <span className="vp-main">
        <b>{tried(t, r)}</b>
        <span className="vp-why">{line}{more && <> {more}</>}</span>
        {/* for a technical reader: where it was simulated, and the contract's error as it gave it, folded under 자세히 */}
        {o.kind !== 'untested' && block && <small className="vp-tech"><span className="vp-at">{t.vpAt(block)}</span></small>}
        {o.kind === 'refused' && o.refusal.text && <details className="vp-tech vp-raw"><summary>{t.vpRaw}</summary><code>{o.refusal.text}</code></details>}
        {o.kind === 'untested' && o.detail && <details className="vp-tech vp-raw"><summary>{t.vpRaw}</summary><code>{o.detail}</code></details>}
      </span>
      <em className="vp-badge">{badge}</em>
    </li>
  );
}

export default function VaultProbe({ address }: { address: Address }) {
  const { t } = useT();
  const [state, setState] = useState<'idle' | 'running' | ProbeResult | ProbeError>('idle');
  const run = useRef(0);
  const start = () => {
    const mine = ++run.current;
    setState('running');
    const bytes = new Uint8Array(20);
    crypto.getRandomValues(bytes);
    runProbe(chain, address, strangerFrom(bytes, [address]))
      .then((res) => { if (run.current === mine) setState(res); }, (e: unknown) => { if (run.current === mine) setState(e instanceof ProbeError ? e : new ProbeError('rpc', e instanceof Error ? e.message : String(e))); });
  };
  const running = state === 'running';
  const res = typeof state === 'object' && !(state instanceof ProbeError) ? state : null;
  const err = state instanceof ProbeError ? state : null;
  const s = res?.summary;

  return (
    <section className="vv-card vp" aria-label={t.vpTitle} data-state={res ? 'done' : err ? 'error' : state as string}>
      <header className="vp-head">
        <span className="vp-title"><b>{t.vpTitle}</b><small>{t.vpSub}</small></span>
        <span className="vp-act">
          <button className="btn-primary vp-go" onClick={start} disabled={running}>{running ? <>{t.vpRunning}<WaitDots /></> : <><Icon name="shield" size={16} />{res || err ? t.vpAgain : t.vpGo}</>}</button>
          <small>{t.vpFree}</small>
        </span>
      </header>

      {err && <p className="vp-err" role="alert">{err.kind === 'notVault' ? t.vpErrNotVault : t.vpErrRpc}</p>}

      {s && res && (
        <div className={`vp-sum${s.attacks > 0 && s.refused === s.attacks ? ' all' : s.refused < s.attacks ? ' leak' : ''}`} role="status">
          <b>{s.attacks ? t.vpSum(s.refused, s.attacks) : t.vpSumNone}</b>
          <span>{s.control === 'passed' ? t.vpSumPass : s.control === 'held' ? t.vpSumHeld : t.vpSumNoControl}</span>
          {/* the control is one of the untested rows when it was not run; it is already named just before */}
          {s.untested - (s.control === 'untested' ? 1 : 0) > 0 && <span>{t.vpSumUntested(s.untested - (s.control === 'untested' ? 1 : 0))}</span>}
          <ReadStamp block={res.facts.block} at={res.at} tested />
        </div>
      )}

      {res ? (
        <ol className="vp-rows done">{res.rows.map((r) => <ResultRow key={r.id} r={r} />)}</ol>
      ) : (
        <ol className={`vp-rows${running ? ' wait' : ''}`}>
          {ORDER.map((id, i) => (
            <li key={id} className="vp-row todo" data-id={id}>
              <span className="vp-ic" aria-hidden>{i + 1}</span>
              <span className="vp-main"><b>{t.vpTry[id]}</b></span>
              {running && <em className="vp-badge"><WaitDots /></em>}
            </li>
          ))}
        </ol>
      )}

      {res && <p className="vp-foot">{t.vpFoot}{res.facts.agent && <> {t.vpAs(short(res.facts.agent))}.</>}</p>}
    </section>
  );
}
