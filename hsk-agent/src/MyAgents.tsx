// My agents: one compact row per agent, the portfolio beside the rows wherever the page is 560px or wider (the owner's
// 1210 window with Moa open, and a wide monitor, where the page grows past the usual width). A row says who it is and what it is doing, how much of
// its budget it has spent, what its coins are worth now and its result, with "Pause" (or "Review") and a ⋯ menu for the
// rest (change, records, ask Moa, remove); a row with a real trade also offers its chart. The portfolio beside the
// rows is the ring of where the money is, with the total and the result in its centre.
// Every figure is worked out by the same functions as the My agents tab under the chart (src/MineDock.tsx):
// portfolio.ts `agentRows` / `totalPnl`, runner.ts `book`, and the same formatting (PortfolioRing.tsx, hiredText.ts),
// so the two agree number for number for the same agents. The bar of chips on other screens is not shown on this page
// (it would list the same agents a second time).
// Someone with no agent gets one ready to start, and one empty place invites another. The vault under them is the
// wallet they trade from, with the limits it enforces.
import { JournalBox, journalOf } from './Journal.tsx';
import { useMemo, useState } from 'react';
import { VaultCard } from './VaultCard.tsx';
import { useT } from './i18n.ts';
import type { Quote } from './market.ts';
import type { VaultInfo } from './parts.tsx';
import type { Execution } from './store.ts';
import { useRemoveAsk } from './RemoveAgent.tsx';
import { Icon, Spark } from './Icons.tsx';
import { budgetUsed, type HiredAgent } from './runner.ts';
import { eventLine, hiredName, money, qtyText, statusText } from './hiredText.ts';
import { isRunning } from './AgentLive.tsx';
import { vaultWhy } from './parts.tsx';
import type { Agent } from './agents.ts';
import { agentName, Face, ruleLines } from './AgentCard.tsx';
import { readLevel, recommend } from './recommend.ts';
import { agentRows } from './portfolio.ts';
import { Portfolio, signedUsd, tone } from './PortfolioRing.tsx';
import { pct } from './AgentCard.tsx';
import type { CSSProperties } from 'react';
import { MyShared } from './Shared.tsx';
import RunnerPanel from './RunnerPanel.tsx';
import { useSession } from './account.ts';
import { lastMark } from './realFills.ts';
import { Menu } from './ui.tsx';

const loc = () => (document.documentElement.lang === 'en' ? 'en-US' : 'ko-KR');
const when = (t: number) => new Date(t).toLocaleString(loc(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');

export default function MyAgents({ hired, quotes, vault, execs, now, agents, agentsFailed, onEdit, onPause, onResume, onOpen, onChart, onRecommend, onStart, onMarket, onBuild, onReloadVault }: {
  hired: HiredAgent[]; quotes: Quote[]; vault: VaultInfo | null; execs: Execution[]; now: number;
  agents: Agent[] | null; agentsFailed: boolean;
  onEdit: (id: string) => void; onPause: (id: string) => void; onResume: (id: string) => void;
  onOpen: (id: string) => void; onRecommend: () => void;
  /** Opens the coin's chart at this agent's last trade (offered only on a row whose record holds one). */
  onChart?: (id: string) => void;
  /** Opens the hire sheet for the agent that is ready: it asks how much to give it, then the agent starts. */
  onStart: (a: Agent) => void; onMarket: () => void; onBuild: () => void;
  /** After a step of the move to a new vault: read the vault again. */
  onReloadVault: () => void;
}) {
  const { t } = useT();
  const signedIn = !!useSession();
  // Deleting asks first, in the one confirmation every screen shares (RemoveAgent.tsx).
  const askRemove = useRemoveAsk();
  const [open, setOpen] = useState<string | null>(null);
  // Pointing at a row lifts its slice in the ring beside it, and the ring's centre reads that agent.
  const [active, setActive] = useState<string | null>(null);
  // Someone with no agent yet gets one ready to start: Moa's pick for bitcoin at the level they chose.
  const ready = useMemo(() => (hired.length || !agents ? null : recommend(agents, { coin: 'BTC', level: readLevel() })?.pick ?? null), [hired.length, agents]);
  const priceOf = (a: string) => quotes.find((q) => q.asset === a)?.pool;
  const rows = agentRows(hired, priceOf, now);
  // No vault behind these agents (a demo server, nobody logged in, the vault being made): said as the tab under the chart says it.
  const why = vaultWhy(vault);
  const demo = why === 'off' || why === 'login' || why === 'making';
  return (
    <div className="page mine-page">
      <header className="page-head">
        <h1>{t.mineTitle}</h1>
        <button className="b-secondary" onClick={onRecommend}><Spark size={14} />{t.barRecommend}</button>
      </header>
      <p className="page-sub">{t.mineSub}</p>

      <div className={`mine-grid${hired.length ? '' : ' none'}`} data-agents={hired.length}>
      <ol className="slots" aria-label={t.mineTitle}>
        {rows.map((r) => {
          const h = r.h, st = r.status;
          const log = [...h.log].reverse();
          const used = budgetUsed(h);   // the budget in use now (runner.budgetUsed), the same figure as the tab under the chart
          const frac = h.budgetUsd > 0 ? Math.min(1, used / h.budgetUsd) : 0;
          const isOpen = open === h.id;
          return (
            <li key={h.id} className={`slot mine st-${st}${r.running ? ' run' : ''}${active === h.id ? ' on' : ''}`} data-hired={h.id} style={{ '--agent': r.color } as CSSProperties}
              onPointerEnter={(e) => { if (e.pointerType === 'mouse') setActive(h.id); }} onPointerLeave={() => setActive(null)}>
              <div className="slot-row">
                <span className={`slot-face${r.running ? ' orbit' : ''}`}>{h.source.type === 'market' ? <Face rule={h.source.rule} base={h.source.base} /> : <Icon name="bot" size={22} />}</span>
                <span className="slot-main">
                  <span className="slot-name"><button className="tbl-link" onClick={() => onOpen(h.id)}>{hiredName(t, h)}</button>{/* An agent on the exchange is always run by the server: its one tag says where, in place of "auto". */}{h.venue === 'cex' ? <span className="cex-tag" title={t.cexTagTip}>{t.cexTag}</span> : h.mode === 'auto' && <span className="auto-tag">{t.autoBadge}</span>}</span>
                  <span className="state">
                    <span className={`st-pill ${st === 'confirm' ? 'ask' : isRunning(st) ? 'on' : 'off'}`}><i aria-hidden />{statusText(t, h, now)}</span>
                  </span>
                </span>
                {/* The same three figures as the tab under the chart, from the same functions and in the same format.
                    One line under the name on a narrow list (beside the portfolio at 1210, a phone); cells of their own on a wide one. */}
                <span className="slot-figs">
                <span className="slot-num slot-money">
                  <small>{t.thBudget}</small>
                  <b>${money(used)} <em>/ ${money(h.budgetUsd)}</em></b>
                  <span className={`gauge${frac >= 0.999 ? ' full' : ''}`} role="img" aria-label={`${Math.round(frac * 100)}%`}><i style={{ width: `${Math.round(frac * 100)}%` }} /></span>
                </span>
                {/* Before its first trade there is nothing to value and nothing made: said once, not as two dashes. */}
                {r.pnl === undefined && r.qty === 0 ? (
                  <span className="slot-num slot-none"><small>{t.scValue} · {t.thPnl}</small><b>{t.pfNoTrade}</b></span>
                ) : <>
                  <span className="slot-num slot-holds">
                    <small>{t.scValue}</small>
                    <b>{r.qty > 0 ? `$${money(r.coins)}` : t.scNone}</b>
                    {r.qty > 0 && <small className="slot-qty" data-tip={r.atCost ? t.pfAtCost : undefined}>{qtyText(r.qty)} {h.asset}</small>}
                  </span>
                  <span className={`slot-num slot-pnl ${tone(r.pnl)}`}>
                    <small>{t.thPnl}</small>
                    {r.pnl !== undefined ? <><b>{signedUsd(r.pnl)}</b>{r.pnlPct !== undefined && <em>{pct(r.pnlPct)}</em>}</> : <b>{t.scNone}</b>}
                  </span>
                </>}
                </span>
                <span className="tbl-actions">
                  {st === 'confirm'
                    ? <button className="b-secondary b-sm slot-act ask" onClick={() => onOpen(h.id)}>{t.stReview}</button>
                    : h.paused
                      ? <button className="b-secondary b-sm slot-act" onClick={() => onResume(h.id)} data-tip={t.stResume}><Icon name="play" size={14} /><span className="slot-act-txt">{t.stResume}</span></button>
                      : <button className="b-secondary b-sm slot-act" onClick={() => onPause(h.id)} disabled={st === 'done'} data-tip={t.stPause}><Icon name="pause" size={14} /><span className="slot-act-txt">{t.stPause}</span></button>}
                  {onChart && lastMark(h) && <button className="icon-btn to-chart" onClick={() => onChart(h.id)} aria-label={t.fmOpen} data-tip={t.fmOpen}><Icon name="chart" size={18} /></button>}
                  <Menu label={t.mnMore} items={[
                    { label: t.scEdit, onSelect: () => onEdit(h.id) },
                    { label: isOpen ? t.mnLogClose : t.mnLogOpen(h.log.length), onSelect: () => setOpen(isOpen ? null : h.id) },
                    { label: t.acAsk, onSelect: () => onOpen(h.id) },
                    { label: t.mineRemove, danger: true, onSelect: () => askRemove(h.id) },
                  ]} />
                </span>
              </div>
              {isOpen && (
                <ol className="tbl-log">
                  {!log.length && <li className="muted">{t.mineNoLog}</li>}
                  {log.slice(0, 40).map((e, i) => {
                    const x = eventLine(t, h, e);
                    // The order an event is about, with the inputs it was decided on (journal.ts).
                    const jr = journalOf(h, e);
                    return (
                      <li key={i}>
                        <time>{when(e.at)}</time>
                        <b>{x.label}</b>
                        <span>{x.detail}</span>
                        {x.link ? <a href={x.link} target="_blank" rel="noreferrer">{t.viewTx} ↗</a> : <span />}
                        {jr && <JournalBox j={jr} link={x.link} />}
                      </li>
                    );
                  })}
                </ol>
              )}
            </li>
          );
        })}

        {!hired.length && (
          <li className="slot ready">
            <div className="slot-row">
              {ready ? <>
                <span className="slot-face"><Face rule={ready.rule} base={ready.base} /></span>
                <span className="slot-main">
                  <span className="slot-name"><b>{agentName(t, ready)}</b><span className="ready-tag"><i aria-hidden />{t.slotReadyTag}</span></span>
                  <span className="slot-rules">{ready.made ? ruleLines(t, ready)[0] : t.agPlain[ready.rule]}</span>
                  <small className="muted">{t.slotReadySub}</small>
                </span>
                <span className="slot-go">
                  <button className="btn btn-primary" onClick={() => onStart(ready)}><Icon name="play" size={16} />{t.slotStart}</button>
                  <button className="btn-text" onClick={onMarket}>{t.slotSwap}</button>
                </span>
              </> : <>
                <span className="slot-face skel" aria-hidden />
                <span className="slot-main"><span className="slot-name"><b>{agentsFailed ? t.slotReadyFail : t.slotReadyLoading}</b></span></span>
                {agentsFailed && <span className="slot-go"><button className="btn" onClick={onMarket}>{t.slotMarket}</button></span>}
              </>}
            </div>
          </li>
        )}

        {/* One invitation to add another: each agent gets its own money. */}
        <li className="slot add">
          <div className="slot-row">
            <span className="slot-face plus" aria-hidden><Icon name="plus" size={20} /></span>
            <span className="slot-main">
              <span className="slot-name"><b>{t.slotAdd}</b></span>
              <small className="muted">{t.slotAddSub}</small>
            </span>
            <span className="slot-go">
              <button className="btn" onClick={onMarket}>{t.slotMarket}</button>
              <button className="btn-text" onClick={onBuild}>{t.slotBuild}</button>
            </span>
          </div>
        </li>
      </ol>

      <Portfolio rows={rows} hired={hired} vault={vault} quotes={quotes} priceOf={priceOf} now={now} active={active} onActive={setActive} demo={demo} />
      </div>

      {/* The agents this wallet made and shared, with their real hires and the fees the vaults paid it. */}
      <MyShared onBuild={onBuild} />

      {(signedIn || hired.some((h) => h.mode === 'auto')) && <RunnerPanel hired={hired} />}
      <VaultCard vault={vault} onReload={onReloadVault} />
      <p className="muted small">{t.mineStopNote} <a href="?trust">{t.navTrust}</a></p>

      {execs.length > 0 && (
        <section>
          <h2 className="home-h2">{t.mineManual}</h2>
          <div className="tbl">
            {execs.slice(0, 20).map((x, i) => (
              <div key={i} className="tbl-row exec">
                <span className="state"><i className={`chip-dot ${x.ok ? 'working' : 'paused'}`} aria-hidden />{x.side === 'buy' ? t.buy : t.sell} {x.asset}</span>
                <span className="muted">{x.ok ? `${x.amountIn} ${x.tokenIn} → ${Number(x.amountOut).toPrecision(6)} ${x.tokenOut}` : x.reason}</span>
                <span className="muted">{when(x.at)}</span>
                {x.explorerUrl ? <a href={x.explorerUrl} target="_blank" rel="noreferrer">{short(x.txHash)} ↗</a> : <span />}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
