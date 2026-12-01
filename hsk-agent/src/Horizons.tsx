// The "Agents" tab under the chart, on either side of the DEX / CEX switch: four columns, no long scroll.
//   장기 | 중기 | 단기 | 추천 조합
// Each of the first three is a horizon (agents.ts `horizonOf`): its name, one line on what it means, its first few
// agents as rows of one shape (mark, name without the coin: the chart over it says which, the money now and how
// that compares with holding, the action), then
// "더 보러가기 · N개", which asks the app for the agent market at that horizon and coin. Which agents come first is a rule
// (horizons.ts), not a ranking. The fourth is Moa's recommended mix (recommend.ts `comboFor`): its parts as a split
// bar, what the mix would be now, one action.
// The sides differ only in the action and in what cannot exist on one of them:
//   DEX: "맡기기" opens the hire sheet. The spread hunter is a 단기 row that leads to its own tab. One entry under
//        the columns opens the liquidity studio.
//   CEX: with exchange orders off on this server (production) every action is a grey "미리보기": a short honest page
//        (cexStart.tsx), nothing that looks like a start. With them on, "시작" opens the start flow, which asks for the
//        exchange key there, not here. No spread hunter and no liquidity. Two entries under the columns for the
//        strategies that exist only on an exchange.
// Over the columns: ONE line, the side's caption and what the badges show together (round 9: the caption and the
// grey note were two layers). Then Moa AI, in one slot at every size: a row pinned above the columns, never inside
// one. While it is not deciding on this server it shows its last recorded decision, read-only, or a calm line.
// Layout by the panel's own width: four columns side by side; three with the mix as a band under them; on a phone
// one list at a time behind a four-way switch.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { agentById, CEX_ONLY, defaultRuleFor, isRunnable, needsLabConfirm, tradesOn, type Agent, type CexOnly, type Venue } from './agents.ts';
import { agentName, drop, Face } from './AgentCard.tsx';
import { AiBadge, AiLog, useAiFeeds } from './AiPanel.tsx';
import { aiAgent, COINS as AI_COINS, type AiFeed } from './aiPilot.ts';
import { startCex } from './cexStart.tsx';
import { useCexOn } from './cexTrade.ts';
import { columns, HORIZONS, layoutFor, listedOn, ROWS, type BoardLayout, type Horizon } from './horizons.ts';
import type { Lang } from './i18n.ts';
import { useT } from './i18n.ts';
import { Icon } from './Icons.tsx';
import type { Asset } from './intent.ts';
import { LP_STRATEGIES } from './lpStrategies.ts';
import { markColor } from './Mark.tsx';
import { CountTo, Gauge, Reveal, SlidePill } from './motion.tsx';
import { HoldLine, VsBadge, VsHold, byTier, periodResult, stakeOf, won, type PeriodDays } from './Perf.tsx';
import { comboFor, comboMoney, type ComboPart } from './recommend.ts';
import { StateBox } from './ui.tsx';
import { useScoring } from './agentsClient.ts';

/**
 * The ONE call that places agents in the three columns and orders them (team N owns the rule: horizons.ts / agents.ts).
 * Everything on this board and the detail view's stepping goes through here, so a new column function drops in at
 * this line. Moa AI is never passed in: it has its own slot above the columns.
 */
export const boardColumns = (list: Agent[]): Record<Horizon, Agent[]> => columns(list.filter((a) => !a.ai));

/** What "더 보러가기" asks for: the agent market, at this horizon and coin, on this side of the DEX / CEX switch. */
export interface MoreRequest { horizon: Horizon; coin: string; side: Venue }
/** Where the columns lead: the agent market at a horizon, and the sheet that hires the mix. The app provides both. */
export interface BoardLinks {
  /** Open the agent market for this request. */
  more: (ask: MoreRequest) => void;
  /** How many agents the catalog has for it (horizons.ts `catalogFor`); undefined while the market's list loads. */
  count: (ask: MoreRequest) => number | undefined;
  /** Open the sheet that hires the mix. */
  combo: (parts: ComboPart[]) => void;
}
const Links = createContext<BoardLinks>({ more: () => undefined, count: () => undefined, combo: () => undefined });
export const BoardLinksProvider = Links.Provider;

/** The panel's layout, from its own width (not the window's: Moa's column takes a third of a desktop). */
function useLayout(): [React.RefObject<HTMLDivElement | null>, BoardLayout] {
  const ref = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<BoardLayout>('wide');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setLayout(layoutFor(el.clientWidth, parseFloat(getComputedStyle(document.documentElement).fontSize) || 14));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, layout];
}

/**
 * The coin's default when the chart's list does not carry it (the exchange chart lists no buy-on-a-schedule agent,
 * and HSK's default is one): scored once, so 장기 still leads with it and the mix has its core.
 */
function useDefault(coin: string, list: Agent[] | null): Agent | null {
  const rule = defaultRuleFor(coin);
  const missing = !!list && !!rule && isRunnable(coin) && !list.some((a) => a.rule === rule && a.base === coin);
  const [got, setGot] = useState<Agent | null>(null);
  useEffect(() => {
    setGot(null);
    if (!missing || !rule) return;
    let alive = true;
    agentById(`${rule}-${coin}`).then((a) => { if (alive && a) setGot(a); }, () => undefined);
    return () => { alive = false; };
  }, [missing, rule, coin]);
  return missing ? got : null;
}

/** One row, the same shape for every agent: the mark, the name, what it would be now with the badge against holding, the action. */
function Row({ a, period, scope, action, onOpen, feed }: { a: Agent; period: PeriodDays; scope: string; action: ReactNode; onOpen: () => void; /** Moa AI's feed, on its row: the share it holds instead of a past result. */ feed?: AiFeed }) {
  const { t, lang } = useT();
  const r = feed ? undefined : periodResult(a, period);
  const stake = stakeOf(lang);
  const lab = needsLabConfirm(a);
  const off = !!feed && feed.state !== 'on';
  // The share in force: the last decision's, once the model has decided at least once.
  const now = feed && !off && feed.decisions.some((d) => !d.held) ? feed.decisions[feed.decisions.length - 1].target : undefined;
  // Not deciding here: its last recorded decision (the server's record), read-only, or one calm line.
  const last = feed && off ? lastDecision(feed) : undefined;
  return (
    <Reveal as="li" className={`hz-row${feed ? ' ai' : ''}${lab ? ' lab' : ''}`} k={`${scope}-${a.id}`} dep={period} data-agent={a.id} data-venue={tradesOn(a)} style={{ '--fam': markColor(a.rule) } as CSSProperties}>
      <button className="hz-open" onClick={onOpen}>
        <Face rule={a.rule} base={a.base} size="md" />
        <span className="hz-main">
          <b>
            <span className="hz-name" title={feed ? (off ? undefined : t.tkAiSub) : agentName(t, a)}>{a.made?.name ?? t.agNick[a.rule]}</span>
            {feed && <AiBadge sm />}
            {/* The share it holds, as a bar beside its name: it fills, and moves when a new decision arrives. */}
            {feed && now !== undefined && <Gauge value={now} label={`${t.aiNow} ${Math.round(now * 100)}%`} />}
            {a.live && a.kind === 'position' && !feed && <i className="ar-live" role="img" aria-label={t.frHolding} data-tip={t.frHolding} />}
            {lab && <span className="hz-lab" title={t.tierLabWarn}>{t.tierName.lab}</span>}
          </b>
          {feed ? (
            <span className={`hz-money${feed.trouble && !off ? ' warn' : ''}${off ? ' rest' : ''}`}>
              {off ? <em>{last ? t.d1AiLast(`${Math.round(last.target * 100)}%`, aiWhen(last.at, lang)) : t.d1AiRest}</em>
                : feed.trouble ? t.aiTrouble : now === 0 ? <em>{t.aiZeroRow}</em> : <>{now !== undefined && <CountTo className="end" value={now * 100} from={0} format={(v) => t.hzAiNow(`${Math.round(v)}%`)} />}<em>{t.tkAiNoPast}</em></>}
            </span>
          ) : (
            <span className="hz-money">{r ? <><CountTo className="end" value={stake * (1 + r.total)} from={stake} format={(v) => won(lang, v)} /><VsHold r={r} short few={a} /></> : <em>{t.pfShort}</em>}</span>
          )}
        </span>
      </button>
      {action}
    </Reveal>
  );
}

/** Moa AI's last decision on the server's record (one it made, not a held call), or undefined when there is none. */
const lastDecision = (f: AiFeed) => [...f.decisions].reverse().find((d) => !d.held);
const aiWhen = (ms: number, lang: Lang) => new Date(ms).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** A row that is still being worked out, in the row's own shape. */
const SkelRow = () => <li className="hz-row skel-row" aria-hidden><span className="skel hz-sk-face" /><span className="hz-main"><span className="skel hz-sk-a" /><span className="skel hz-sk-b" /></span></li>;

/** The mix as a card: the split bar with its parts, what it would be now beside holding, one action. */
function ComboCard({ parts, period, side, coin, cexOn, onAct }: { parts: ComboPart[] | null; period: PeriodDays; side: Venue; coin: string; cexOn: boolean; onAct: (parts: ComboPart[]) => void }) {
  const { t, lang } = useT();
  if (!parts) return <p className="hz-none">{t.cbNone(coin)}</p>;
  const m = comboMoney(parts, period, lang);
  const name = (p: ComboPart) => p.agent.made?.name ?? t.agNick[p.agent.rule];
  const noMid = !parts.some((p) => p.role === 'mid');
  return (
    <Reveal className="mix" k={`combo-${side}-${coin}`} dep={period} data-combo={parts.map((p) => `${p.agent.id}:${p.share}`).join(',')}>
      <div className="mix-bar" role="img" aria-label={parts.map((p) => `${name(p)} ${p.share}%`).join(', ')}>
        {parts.map((p) => <i key={p.role} data-role={p.role} style={{ flexGrow: p.share }} />)}
      </div>
      <ul className="mix-parts">
        {(m?.rows ?? parts.map((part) => ({ part, put: 0, now: undefined as number | undefined }))).map(({ part: p, now }) => (
          <li key={p.role} data-part={p.agent.id} data-share={p.share} data-role={p.role}>
            <i className="mix-dot" aria-hidden />
            <span className="mix-name">{name(p)}{p.agent.ai && <AiBadge sm />}</span>
            <b className="mix-share">{p.share}%</b>
            <span className="mix-now" data-now={now ?? ''}>{now !== undefined ? won(lang, now) : '—'}</span>
          </li>
        ))}
      </ul>
      {noMid && <p className="mix-left" data-nomid>{t.cbNoMid(coin)}</p>}
      <div className="mix-money">
        {m ? (
          <>
            <small>{t.pfIf(t.pfName[period], won(lang, stakeOf(lang)))}</small>
            <p className="mix-sum">
              {m.left.length > 0 && <span className="mix-put" data-put={m.put}>{won(lang, m.put)} →</span>}
              <b data-now={m.now}><CountTo className="end" value={m.now} from={m.put} format={(v) => won(lang, v)} /></b>
            </p>
            <p className="mix-hold"><span data-hold={m.hold}>{t.pfHold(won(lang, m.hold))}</span><VsBadge v={m} /></p>
            {/* The mix's combined worst drop, once team N's comboMoney carries it (N9d: `maxDd`, 0..1); nothing until then. */}
            {(() => { const dd = (m as { maxDd?: unknown }).maxDd; return typeof dd === 'number' ? <p className="mix-hold" data-dd={dd}>{t.thDd} {drop(dd)}</p> : null; })()}
            {m.left.length > 0 && <p className="mix-left">{t.cbLeft(m.left.map(name).join(', '), won(lang, m.left.reduce((s, p) => s + stakeOf(lang) * p.share / 100, 0)))}</p>}
          </>
        ) : <p className="mix-left">{t.cbNoResult}</p>}
      </div>
      {side === 'cex' && !cexOn
        ? <button className="b-secondary b-block mix-go" data-preview onClick={() => onAct(parts)}>{t.d1Preview}</button>
        : <button className="b-primary b-block mix-go" onClick={() => onAct(parts)}>{side === 'cex' ? t.cbStart : t.cbHire}</button>}
    </Reveal>
  );
}

export default function HorizonBoard({ side, coin, chart, list, failed, period, asOf, onRetry, onOpen, onHire, onSpread, onLp }: {
  side: Venue; coin: string;
  /** When the list was scored ("4분 전 기준"): the end of the board's one line. */
  asOf?: ReactNode;
  /** Which chart this is under ('cex' or 'dex'): names the rows' entrance, once per list per page view. */
  chart: string;
  list: Agent[] | null; failed: boolean; period: PeriodDays; onRetry?: () => void;
  /** Open an agent's backtest here; hire one (the DEX side's action). */
  onOpen: (a: Agent) => void; onHire: (a: Agent) => void;
  /** The tab the spread hunter lives in, and the liquidity studio. Missing where the coin has no pool. */
  onSpread?: () => void; onLp?: () => void;
}) {
  const { t } = useT();
  const scoring = useScoring();
  const links = useContext(Links);
  const [ref, layout] = useLayout();
  // The server's switch for exchange orders: off (or not read yet) makes every CEX action a preview.
  const cexOn = useCexOn();
  const pool = (AI_COINS as string[]).includes(coin);
  const feeds = useAiFeeds();
  const feed = pool ? feeds?.[coin as Asset] : undefined;
  const ai = useMemo(() => (feed ? aiAgent(feed) : null), [feed]);
  const [log, setLog] = useState(false);
  useEffect(() => setLog(false), [coin, side]);
  const def = useDefault(coin, list);
  const all = useMemo(() => listedOn(side, [...(list ?? []), ...(def ? [def] : [])]), [side, list, def]);
  const cols = useMemo(() => boardColumns(all), [all]);
  const combo = useMemo(() => (list ? comboFor(all, coin, ai) : null), [list, all, coin, ai]);
  // Moa AI has one slot at every size: pinned over the columns (and over the phone's switch).
  const pinned = ai;
  const [tab, setTab] = useState<Horizon | 'combo'>('long');
  // A coin the vault cannot trade has no page in the market: its columns open in place instead.
  const [openHere, setOpenHere] = useState<Horizon[]>([]);
  useEffect(() => setOpenHere([]), [coin, side]);
  const hunter = side === 'dex' && pool && !!onSpread;
  const act = (a: Agent) => (side === 'cex' ? startCex({ kind: 'agent', agent: a }) : onHire(a));
  const actionOf = (a: Agent) => {
    // Moa AI while it is not deciding here: no hire button at all (not a disabled one); its log when it has a record.
    if (a.ai && a.ai.state !== 'on') return feed && lastDecision(feed) ? <button className="b-secondary b-sm hz-act" data-log onClick={() => setLog((v) => !v)}>{t.aiLog}</button> : null;
    if (!a.runnable && !a.ai) return <span className="hz-only">{t.wzSignalOnly}</span>;
    if (side === 'cex' && !cexOn) return <button className="b-secondary b-sm hz-act" data-preview onClick={() => act(a)}>{t.d1Preview}</button>;
    return <button className={`${needsLabConfirm(a) ? 'b-secondary' : 'b-primary'} b-sm hz-act`} onClick={() => act(a)}>{side === 'cex' ? t.hzStart : t.acHire}</button>;
  };
  const rowOf = (a: Agent) => <Row key={a.id} a={a} period={period} scope={`dock-${chart}-${side}`} feed={a.ai && feed ? feed : undefined} action={actionOf(a)} onOpen={() => (a.ai ? setLog((v) => !v) : onOpen(a))} />;

  // The rows on screen, column by column: what the line over them speaks about.
  const shown = (h: Horizon): { rows: Agent[]; rest: number } => {
    const mine = cols[h].filter((a) => a !== pinned);
    const room = ROWS[layout] - (h === 'short' && hunter ? 1 : 0);
    const rows = openHere.includes(h) ? mine : mine.slice(0, room);
    return { rows, rest: mine.length - rows.length };
  };
  const seen = HORIZONS.flatMap((h) => shown(h).rows).filter((a) => !a.ai);
  const tiers = useMemo(() => byTier(all), [all]);

  const column = (h: Horizon) => {
    const { rows, rest } = shown(h);
    const n = isRunnable(coin) ? links.count({ horizon: h, coin, side }) : undefined;
    return (
      <section key={h} className="hz-col" data-horizon={h} aria-label={t.hz[h]} hidden={layout === 'phone' && tab !== h}>
        <header className="hz-head">
          <b>{t.hz[h]}</b>
          {h === 'short' && <span className="hz-warn">{t.hzCost}</span>}
          <small>{t.hzSub[h]}</small>
        </header>
        <ol className="hz-list">
          {!list && !failed && Array.from({ length: ROWS[layout] }, (_, i) => <SkelRow key={i} />)}
          {rows.map(rowOf)}
          {/* The spread hunter lives in its own tab (it reads the pool's gap, not candles): its row leads there. */}
          {h === 'short' && hunter && list && (
            <li className="hz-row" data-agent={`spread-${coin}`} data-venue="dex" style={{ '--fam': markColor('spread') } as CSSProperties}>
              <button className="hz-open" onClick={onSpread}>
                <Face rule="spread" base={coin} size="md" />
                <span className="hz-main"><b><span className="hz-name">{t.agNick.spread}</span></b><span className="hz-money"><em>{t.hzHunterSub}</em></span></span>
              </button>
              <button className="b-secondary b-sm hz-act" onClick={onSpread}>{t.hzSee}</button>
            </li>
          )}
          {list && !rows.length && !(h === 'short' && hunter) && <li className="hz-none">{t.hzNone}</li>}
        </ol>
        {list && (isRunnable(coin)
          ? <button className="hz-more" onClick={() => links.more({ horizon: h, coin, side })}>{t.hzMore(n)}<Icon name="chevron" size={14} /></button>
          : rest > 0 ? <button className="hz-more" onClick={() => setOpenHere((cur) => [...cur, h])}>{t.hzMoreHere(rest)}<Icon name="down" size={14} /></button>
          : openHere.includes(h) ? <button className="hz-more" onClick={() => setOpenHere((cur) => cur.filter((x) => x !== h))}>{t.hzLess}</button> : null)}
      </section>
    );
  };

  return (
    <div className="hz" ref={ref} data-layout={layout} data-side={side}>
      {failed && <StateBox compact title={t.errAgents} text={t.agFailed} retry={t.retry} onRetry={onRetry} />}
      {/* One line: where this side trades, then how to read the badges under it and why Moa starts with its default. */}
      <p className="tk-line">
        <span className="vn-line" data-trading={side === 'cex' && cexOn ? 'on' : undefined}>{side === 'dex' ? t.d1LineDex : cexOn ? t.vnLineCexOn : t.vnLine.cex}</span>
        {list && !failed && <> <HoldLine groups={tiers} seen={seen} period={period} className="hz-line" inline /></>}
        {list && asOf && <> {asOf}</>}
      </p>
      {pinned && <ol className="hz-list hz-pin">{rowOf(pinned)}</ol>}
      {/* A freshly started server is still scoring: said in words over the skeletons (agentsClient.ts), never scored here. */}
      {!list && !failed && scoring && <p className="hz-scoring" role="status">{t.s10Scoring}</p>}
      {log && feed && <div className="hz-log"><AiLog f={feed} onClose={() => setLog(false)} /></div>}
      {layout === 'phone' && (
        <div className="hz-tabs" role="group" aria-label={t.hzPick}>
          <SlidePill dep={tab} />
          {([...HORIZONS, 'combo'] as const).map((k) => <button key={k} className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => setTab(k)}>{k === 'combo' ? t.cbTab : t.hz[k]}</button>)}
        </div>
      )}
      {!failed && (
        <div className="hz-grid">
          {HORIZONS.map(column)}
          <section className="hz-col hz-combo" data-horizon="combo" aria-label={t.cbTitle} hidden={layout === 'phone' && tab !== 'combo'}>
            <header className="hz-head"><b>{t.cbTitle}</b><small>{t.cbSub}</small></header>
            {list ? <ComboCard parts={combo} period={period} side={side} coin={coin} cexOn={cexOn} onAct={(parts) => (side === 'cex' ? startCex({ kind: 'combo', parts }) : links.combo(parts))} /> : <div className="mix skel-row" aria-hidden><span className="skel hz-sk-a" /><span className="skel hz-sk-b" /><span className="skel hz-sk-a" /></div>}
          </section>
        </div>
      )}
      {/* What exists on this side only: one quiet strip under the columns. */}
      {pool && !failed && (side === 'cex' || onLp) && (
        <div className="hz-extra" data-only={side}>
          <span className="hz-extra-h">{t.hzOnly[side]}</span>
          {side === 'dex'
            ? <button className="hz-entry" data-entry="lp" onClick={onLp}><b>{t.hzLp(LP_STRATEGIES.length)}</b><small>{t.hzLpSub}</small><Icon name="chevron" size={14} /></button>
            : CEX_ONLY.map((k: CexOnly) => <button key={k} className="hz-entry" data-entry={k} onClick={() => startCex({ kind: k, asset: coin as Asset })}><b>{t.hzCexOnly[k][0]}</b><small>{t.hzCexOnly[k][1]}</small><Icon name="chevron" size={14} /></button>)}
        </div>
      )}
    </div>
  );
}
