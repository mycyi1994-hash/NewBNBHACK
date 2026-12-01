// Moa AI on screen: its card in the market (one coin at a time), and its decision log (the live track record).
// It shows only what the server recorded: each decision's time, the share it set, what the model asked for and which
// limit changed it, its reason, the inputs it named and its hash. The paper result is labelled as paper; there is no
// backtest, so it never appears in a "beats holding" list or a ranking.
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useT, type Strings } from './i18n.ts';
import { aiAgent, aiFeed, deKey, guardPoints, inputsMissing, signalName, verifyDecision, COINS, type AiDecision, type AiFeed, type Score } from './aiPilot.ts';
import type { Agent } from './agents.ts';
import type { Asset } from './intent.ts';
import { markColor } from './Mark.tsx';
import { Face, pct } from './AgentCard.tsx';
import { CountTo, Gauge, Reveal, Tick, Words } from './motion.tsx';
import { checkOnChain, type AnchorRef, type ChainCheck } from './aiAnchor.ts';
import { EXPLORER, txInput } from './dex.ts';
import { CardSkel } from './MarketCard.tsx';

const P = (x: number) => `${Math.round(x * 100)}%`;
const sign = (x: number) => (x > 0 ? 'pos' : x < 0 ? 'neg' : '');

/** The three coins' feeds, read now and every five minutes. A coin that cannot be read is left out. */
export function useAiFeeds(): Partial<Record<Asset, AiFeed>> | null {
  const [feeds, setFeeds] = useState<Partial<Record<Asset, AiFeed>> | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => Promise.all(COINS.map((c) => aiFeed(c).then((f) => [c, f] as const, () => null))).then((xs) => {
      if (alive) setFeeds(Object.fromEntries(xs.filter((x): x is readonly [Asset, AiFeed] => !!x)));
    });
    void load();
    const id = setInterval(load, 5 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return feeds;
}

/** The one badge only Moa AI wears. */
export function AiBadge({ sm }: { sm?: boolean }) {
  const { t } = useT();
  return <span className={`aip-badge${sm ? ' sm' : ''}`}>{t.aiTag}</span>;
}

const when = (ms: number, lang: string) => new Date(ms).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
/** The reason in the reader's language, with any snapshot key name in it put into plain words (older records have some). */
const reasonOf = (d: AiDecision, lang: string) => (lang === 'ko' ? deKey(d.reasonKo, 'ko') : deKey(d.reason, 'en'));
/** An input's name in plain words. */
export const sigName = (s: string, lang: string) => signalName(s, lang === 'ko' ? 'ko' : 'en');

/**
 * The scorecard's first line, said plainly: how many decisions changed the share and how many calls failed. Both
 * gradings count the same decisions, so either score gives these. Null before any call was made.
 */
export function scoreHead(t: Strings, f: Pick<AiFeed, 'score' | 'scoreNext'>): string | null {
  const s: Score | undefined = f.score ?? f.scoreNext;
  return s ? t.r9aScoreHead(s.changes, s.failed) : null;
}
const stateLine = (t: Strings, f: AiFeed) => (f.state === 'noKey' ? t.aiNoKeySub : f.state === 'off' ? t.aiOffSub : '');
/** "inputs missing: pool price, pool flow", or nothing when the decision had them all. */
const missingLine = (t: Strings, d: AiDecision | undefined) => { const m = d ? inputsMissing(d) : []; return m.length ? t.aiMissing(m.map((k) => t.aiInput[k] ?? k).join(', ')) : ''; };
/** What a limit did, with the number that was in force at that decision; a decision recorded without its limits gets no number. */
function guardText(t: Strings, d: AiDecision, g: 'clamped' | 'stepped' | 'banded'): string {
  if (g === 'clamped') return t.aiGuard.clamped;
  const pts = guardPoints(d, g);
  return pts === null ? t.aiGuardOld[g] : t.aiGuardAt[g](pts);
}
/** The failure kind in a few words: the held reason, and the API's own kind when the record has it. */
const troubleKind = (t: Strings, f: AiFeed) => (f.trouble ? [t.aiHeld[f.trouble.held] ?? f.trouble.held, f.trouble.kind].filter(Boolean).join(' · ') : '');

/** The share it held, decision by decision, as steps from 0% to 100%. */
function TargetSteps({ ds }: { ds: AiDecision[] }) {
  const xs = ds.slice(-30);
  if (xs.length < 2) return null;
  const W = 160, H = 56, n = xs.length - 1;
  const y = (v: number) => (H - 4 - v * (H - 8)).toFixed(1);
  const d = xs.map((x, i) => `${i ? `H${((i / n) * W).toFixed(1)}V` : 'M0 '}${y(x.target)}`).join('');
  return (
    <svg className="aip-steps" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      <path d={`M0 ${y(1)}H${W}M0 ${y(0)}H${W}`} className="grid" />
      <path d={`${d}H${W}`} className="line" />
    </svg>
  );
}

const GUARDS = ['clamped', 'stepped', 'banded'] as const;
/** A whole percent that counts: "55%". */
const wholePct = (v: number) => `${Math.round(v)}%`;

/**
 * The latest decision in three beats, once, when it comes into view: what the model asked for, the limit the code
 * applied (if one did), the share that is held. Then its reason, written out. A decision that kept the previous
 * share says so in one beat. A new decision is a new element, so its beats play when it arrives.
 */
export function DecisionBeats({ d }: { d: AiDecision }) {
  const { t, lang } = useT();
  const guards = d.held ? [] : GUARDS.filter((g) => d.guard?.[g]);
  const asked = !d.held && d.proposed !== undefined;
  const beats: { k: string; text: ReactNode }[] = [
    ...(asked ? [{ k: 'ask', text: t.aiAsked(P(d.proposed!)) }] : []),
    ...guards.map((g) => ({ k: 'limit', text: guardText(t, d, g) })),
    { k: 'now', text: <>{d.held ? `${t.aiKept} · ${t.aiHeld[d.held] ?? d.held}` : t.aiNow} <b>{P(d.target)}</b></> },
  ];
  return (
    <Reveal className="aib">
      <ol className="aib-steps" aria-label={t.aiLog}>{beats.map((b, i) => <li key={i} className={b.k} style={{ '--beat': i } as CSSProperties}>{b.text}</li>)}</ol>
      <p className="aip-reason"><span>{t.aiReason}</span><Words text={reasonOf(d, lang)} after={beats.length * 300} /></p>
    </Reveal>
  );
}

/**
 * One coin's card in the market, in the market card's own shape (src/MarketCard.tsx): the mark and name, the share it
 * holds now where an agent's money would be, the steps of its past shares where the curve would be, then the latest
 * decision in beats, and the same two actions.
 */
export function AiCard({ f, onHire, onLog, open }: { f: AiFeed; onHire: (a: Agent) => void; onLog: () => void; open: boolean }) {
  const { t, lang } = useT();
  const a = aiAgent(f);
  const last = [...f.decisions].reverse().find((d) => !d.held) ?? f.decisions[f.decisions.length - 1];
  const decided = f.decisions.some((d) => !d.held);
  const p = f.paper;
  const off = f.state !== 'on';
  const missing = missingLine(t, f.decisions[f.decisions.length - 1]);
  return (
    <Reveal as="article" k={`ai-card-${f.asset}`} className={`mc ai aip-card${off ? ' off' : ''}`} style={{ '--fam': markColor('aiPilot') } as CSSProperties}>
      <header className="mc-top">
        <div className="mc-title">
          <Face rule="aiPilot" base={f.asset} size="lg" />
          <span className="mc-name">
            <b>{t.agNick.aiPilot} · {f.asset}</b>
            <span className={`mp-live${!off && !f.trouble ? ' on' : ''}`}><i aria-hidden />{f.trouble ? t.aiTrouble : f.state === 'on' ? t.ivTag['4h'] : t.d1AiResting}</span>
          </span>
        </div>
      </header>
      <div className="mc-body aip-result">
        {decided && last && !off ? (
          <div className="aip-now">
            <small>{t.aiNow}</small>
            <b><CountTo value={last.target * 100} from={0} format={wholePct} /></b>
            {/* The share as a bar that fills; the lighter fill behind it is what the model asked for. */}
            <Gauge value={last.target} ghost={last.held ? undefined : last.proposed} label={`${t.aiNow} ${P(last.target)}`} />
            <span>{when(last.at, lang)}</span>
            {last.target === 0 && <em className="aip-zero">{t.aiZeroLine}</em>}
          </div>
        ) : <p className="aip-wait">{off ? (decided && last ? t.d1AiLast(P(last.target), when(last.at, lang)) : t.d1AiRest) : t.aiWaiting}</p>}
        <TargetSteps ds={f.decisions} />
      </div>
      {decided && last && !off && <DecisionBeats key={last.hash} d={last} />}
      {f.trouble && <p className="aip-note warn">{t.aiTroubleSub(troubleKind(t, f))}</p>}
      {missing && <p className="aip-note">{missing}</p>}
      {scoreHead(t, f) && <p className="aip-note aip-score-line">{scoreHead(t, f)}</p>}
      <p className="aip-paper">
        {p ? <><b className={p.total > 0 ? 'pos' : ''}>{pct(p.total)}</b> {t.aiPaper} · {t.aiVsHold(pct(p.hold))}</> : t.aiPaperNone}
      </p>
      <footer className="mc-foot">
        <button className={`mp-run ghost${open ? ' on' : ''}`} onClick={onLog} aria-expanded={open}>{t.aiLog}{f.count ? ` · ${f.count}` : ''}</button>
        {!off && <button className="mp-run" onClick={() => onHire(a)}>{t.acHire}</button>}
      </footer>
    </Reveal>
  );
}

/**
 * Where a decision's transaction can be looked up: the explorer the server names, when it is a web address; else the
 * app's own. Nothing on a server whose chain is a local test chain: those transactions are on no public explorer.
 */
const txLink = (f: AiFeed, ref: AnchorRef) => (f.anchor?.local || !/^0x[0-9a-fA-F]{64}$/.test(ref.tx) ? null : `${f.anchor?.explorer && /^https:\/\/[^\s"'<>]+$/.test(f.anchor.explorer) ? f.anchor.explorer.replace(/\/+$/, '') : EXPLORER}/tx/${ref.tx}`);

/** Every recorded decision of one coin, newest first, with the paper result over all of them. */
export function AiLog({ f, onClose }: { f: AiFeed; onClose: () => void }) {
  const { t, lang } = useT();
  // "Check hash": the decision against its own hash; then, for one recorded on chain, against the transaction's input
  // read from the chain now (`chain`; "reading" while the node is asked).
  const [checked, setChecked] = useState<Record<string, { ok: boolean; chain?: ChainCheck | 'reading' }>>({});
  const ds = [...f.decisions].reverse();
  const p = f.paper;
  const refs = f.anchors ?? {};
  const onChain = ds.filter((d) => refs[d.hash]).length;
  const check = (d: AiDecision) => {
    const ok = verifyDecision(d), ref = refs[d.hash];
    setChecked((c) => ({ ...c, [d.hash]: { ok, ...(ok && ref ? { chain: 'reading' as const } : {}) } }));
    if (ok && ref) void checkOnChain(d, ref, txInput).then((chain) => setChecked((c) => ({ ...c, [d.hash]: { ok, chain } })));
  };
  return (
    <section className="aip-log" aria-label={t.aiLogTitle(f.asset)}>
      <header className="aip-log-head">
        <Face rule="aiPilot" base={f.asset} size="sm" />
        <b>{t.aiLogTitle(f.asset)}</b>
        <AiBadge sm />
        {f.model && <small>{t.aiModel(f.model)}</small>}
        <button type="button" className="btn-text" onClick={onClose}>{t.aiLogClose}</button>
      </header>
      <p className="aip-log-sub">{f.state !== 'on' ? `${stateLine(t, f)} ` : ''}{f.trouble ? `${t.aiTroubleSub(troubleKind(t, f))} ` : ''}{t.aiLogSub(f.count)}<a className="aip-log-raw" href={`/api/ai/decisions?asset=${f.asset}`} target="_blank" rel="noreferrer">{t.aiLogRaw} ↗</a></p>
      {/* One line on how many of the decisions shown are on chain. Nothing on a server that records none and has it off. */}
      {(onChain > 0 || (f.anchor && f.anchor.state !== 'off')) && (
        <p className="aip-chain"><b>{t.aiChainCount(onChain, ds.length)}</b>{f.anchor?.local ? ` ${t.aiChainLocal}` : ''}{f.anchor?.state === 'failing' ? ` ${t.aiChainFailing(f.anchor.reason ?? '')}` : ''}</p>
      )}
      {p && (
        <div className="aip-log-paper">
          <span><small>{t.aiPaper}</small><b className={sign(p.total)}>{pct(p.total)}</b></span>
          <span><small>{t.aiHold}</small><b className={sign(p.hold)}>{pct(p.hold)}</b></span>
          <p>{t.aiPaperNote(t.aiDays(Math.floor(p.days)))}</p>
        </div>
      )}
      {(f.scoreNext || f.score) && (
        <div className="aip-log-paper aip-score">
          <strong>{scoreHead(t, f)}</strong>
          {/* Only the changes are graded, each against keeping the share before it. No colour: a count of calls, not money. */}
          {((f.score ?? f.scoreNext)?.changes ?? 0) > 0 && (
            <table>
              <thead><tr><th /><th>{t.aiScoreAhead}</th><th>{t.aiScoreBehind}</th><th>{t.aiScoreSame}</th><th>{t.aiScoreWait}</th></tr></thead>
              <tbody>
                {([['next', f.scoreNext], ['day', f.score]] as const).map(([h, sc]) => sc && (
                  <tr key={h}><th>{h === 'next' ? t.aiScoreNext : t.aiScoreDay}</th><td>{sc.ahead}</td><td>{sc.behind}</td><td>{sc.same}</td><td>{sc.waiting}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <p>{t.r9aScoreNote(f.score?.noPrice ?? 0)}</p>
        </div>
      )}
      {!ds.length && <p className="muted">{t.aiLogEmpty}</p>}
      <ol className="aip-list">
        {ds.map((d, i) => {
          const moved = d.prev !== null && d.prev !== d.target;
          // Rows come in one after another; on the newest, the tags follow in order (asked, limit).
          let beat = 0;
          const tag = () => ({ '--beat': beat++ } as CSSProperties);
          const gs = ([['next', f.gradesNext?.[d.hash]], ['day', f.grades?.[d.hash]]] as const).filter((x) => x[1]);
          // A decision recorded on chain links to its transaction; one that is not says nothing about it.
          const ref = refs[d.hash], link = ref ? txLink(f, ref) : null, ck = checked[d.hash];
          return (
            <li key={d.hash} className={d.held ? 'held' : ''} style={{ '--i': Math.min(i, 8) } as CSSProperties}>
              <div className="aip-row">
                <time dateTime={new Date(d.at).toISOString()}>{when(d.at, lang)}</time>
                <b className="aip-t">{d.prev !== null && moved ? <>{P(d.prev)} <i aria-hidden>→</i> {P(d.target)}</> : P(d.target)}</b>
                {d.held && <span className="aip-tag warn" style={tag()}>{t.aiKept} · {t.aiHeld[d.held]}{d.fail && d.fail !== d.held ? ` · ${d.fail}` : ''}</span>}
                {!d.held && d.proposed !== undefined && d.proposed !== d.target && <span className="aip-tag" style={tag()}>{t.aiAsked(P(d.proposed))}</span>}
                {d.guard && (Object.keys(d.guard) as ('clamped' | 'stepped' | 'banded')[]).map((g) => <span key={g} className="aip-tag" style={tag()}>{guardText(t, d, g)}</span>)}
                {missingLine(t, d) && <span className="aip-tag warn" style={tag()}>{missingLine(t, d)}</span>}
              </div>
              <p className="aip-why">{reasonOf(d, lang)}</p>
              {gs.map(([h, g]) => <p key={h} className="aip-grade">{t.r9aGrade(h, g!.verdict, Math.abs(g!.diff * 100).toFixed(1))} <small>{f.asset} {pct(g!.move, 2)}</small></p>)}
              {d.signals.length > 0 && <p className="aip-sigs"><span>{t.aiSignals}</span>{d.signals.map((s) => <i key={s}>{sigName(s, lang)}</i>)}</p>}
              <div className="aip-hash">
                <code title={d.hash}>{d.hash.slice(0, 10)}…{d.hash.slice(-6)}</code>
                <button type="button" className="btn sm" onClick={() => check(d)}>{t.aiCheck}</button>
                {ref && (link ? <a className="aip-onchain" href={link} target="_blank" rel="noreferrer">{t.aiOnChain} ↗</a> : <span className="aip-onchain">{t.aiOnChain}</span>)}
                {ck && <span className={ck.ok ? 'jr-ok' : 'jr-bad'}>{ck.ok && <Tick />}{ck.ok ? t.aiOk : t.aiBad}</span>}
                {ck?.chain && <span className={`aip-chk ${ck.chain === 'same' ? 'jr-ok' : ck.chain === 'differs' || ck.chain === 'none' ? 'jr-bad' : 'wait'}`} role="status">{ck.chain === 'same' && <Tick />}{t.aiChain[ck.chain]}</span>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * The market's Moa AI spot for one coin: its heading, its card (the card's shape while the feed loads) and, opened
 * from the card, its decision log. The three are siblings, laid out by the market's grid (src/Agents.tsx). Nothing
 * when this server has no Moa AI for the coin. It sits apart from the tiers: it has no backtest.
 */
export function AiSection({ onHire, coin }: { onHire: (a: Agent) => void; coin: string }) {
  const { t } = useT();
  const feeds = useAiFeeds();
  const [open, setOpen] = useState<string | null>(null);
  const f = (COINS as string[]).includes(coin) ? feeds?.[coin as Asset] : undefined;
  if (feeds && !f) return null;
  return (
    <>
      <div className="mp-sec-head aip-head"><h2 className="mp-h2">{t.aiSecTitle} <AiBadge sm /></h2><p className="mp-sub">{t.aiSecSub}</p></div>
      {f ? <AiCard key={f.asset} f={f} open={open === coin} onHire={onHire} onLog={() => setOpen((o) => (o === coin ? null : coin))} /> : <CardSkel feat />}
      {open === coin && f && <AiLog f={f} onClose={() => setOpen(null)} />}
    </>
  );
}
