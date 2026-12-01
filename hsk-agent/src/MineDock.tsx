// "My agents" under the chart, as a small portfolio. Three zones, left to right:
//  - the portfolio: the ring of where the agents' money is with the total in its centre, spent of budget, the coins
//    they bought against the USDT still in the vault, and the warning when the budgets ask for more than the vault holds;
//  - the agents: one row each (mark, name, state, spent of budget, what it holds, its result, its controls);
//  - what happened: the latest things they did or decided, newest first (mineFeed.ts), and when the runner looks next.
// The zones sit side by side on a wide panel, the last two share a column on a middle one, and they stack on a phone.
// Every figure comes from the functions the My agents page uses (portfolio.ts, runner.ts, hiredText.ts), so the two
// agree number for number. With no agent hired the tab is one calm block that starts Moa's default for the coin on
// screen (MineEmpty.tsx), and it says so plainly when it is a demo, when nobody is logged in, while the vault is
// being read, and when the vault could not be read.
// Whenever there is no vault (a demo server, nobody logged in, the vault still being made) the tab wears the 데모
// badge with "주문은 어디에도 보내지 않아요" under its title, the ring is labelled 예산 (budgets, not money in a vault),
// and the count does not say "작동 중" in green (round 9: live, logged out, it read "2개 작동 중 · 에이전트 자산 $200").
import { createContext, useContext, useState, type CSSProperties, type PointerEvent } from 'react';
import { useT, type Lang, type Strings } from './i18n.ts';
import type { Quote } from './market.ts';
import { vaultWhy, type VaultInfo } from './parts.tsx';
import type { Agent } from './agents.ts';
import { Icon } from './Icons.tsx';
import { pct } from './AgentCard.tsx';
import { isRunning, Mark, ruleLine } from './AgentLive.tsx';
import { RollNum } from './motion.tsx';
import { budgetUsed, hasPaper, type HiredAgent } from './runner.ts';
import { perBuyOf } from './perBuy.ts';
import { hiredName, money, qtyText, skipText, statusText, whyText } from './hiredText.ts';
import { agentRows, totalPnl, type AgentRow, type PriceOf } from './portfolio.ts';
import { Ring, share, signedUsd, tone, usd } from './PortfolioRing.tsx';
import { ago, checkText, inTime, plainError, useRunnerStatus, type RunnerRead } from './RunnerPanel.tsx';
import { useRemoveAsk } from './RemoveAgent.tsx';
import { usd as vaultUsd } from './VaultCard.tsx';
import { useSession } from './account.ts';
import { fillMarks, lastMark } from './realFills.ts';
import { EXPLORER } from './vaultRead.ts';
import { feedWhen, mineFeed, type FeedItem } from './mineFeed.ts';
import { MineEmpty, MineSkeleton } from './MineEmpty.tsx';

/** What the panel under the chart tells this tab: the coin on screen, Moa's default for it, how to hire, and the way to the list beside it. */
export interface MineHost {
  coin: string;
  /** Moa's default for the coin, ready to hire. Undefined while the list is being worked out; null when the coin has none. */
  start?: Agent | null;
  onHire: (a: Agent) => void;
  /** Opens the "Agents" tab beside this one. */
  onList: () => void;
}
export const MineHostContext = createContext<MineHost | null>(null);

/** How many agents the tab lists before it sends the reader to the My agents page (a phone shows half of them, in CSS). */
const SHOWN = 8, SHOWN_NARROW = 4;
/** Up to this many agents the rows have room to say more (what each one does), and the ring gets its key. */
const ROOMY = 4;
/** One or two agents: each row opens up into its labelled numbers, since there is nothing to compare down a column yet. */
const SOLO = 2;
/** How many lines of "what happened" are kept on screen. */
const FEED = 12;
const loc = (lang: Lang) => (lang === 'ko' ? 'ko-KR' : 'en-US');

function whenText(t: Strings, lang: Lang, at: number, now: number): string {
  const w = feedWhen(at, now);
  if (w.kind === 'now') return t.agoNow;
  if (w.kind === 'min') return t.agoMin(w.n);
  return w.kind === 'time' ? w.date.toLocaleTimeString(loc(lang), { hour: 'numeric', minute: '2-digit' }) : w.date.toLocaleDateString(loc(lang), { month: 'short', day: 'numeric' });
}

/** One line of "what happened": the words, a quieter tail, the transaction when the record has one, and its tone. */
function feedLine(t: Strings, lang: Lang, h: HiredAgent, x: FeedItem): { text: string; tail?: string; link?: string; tone: 'trade' | 'ask' | 'bad' | 'calm' } {
  if (x.from === 'runner') {
    const c = x.c;
    // Moa AI and the other agents that hold a share: the share it keeps, and the AI's own reason when the look carries one.
    if (c.k === 'idle' && c.signal.kind === 'weight') {
      const ai = c.signal.decision?.ai;
      return { text: t.mdKeeps(Math.round(c.signal.target * 100)), tail: ai ? (lang === 'ko' ? ai.reasonKo ?? ai.reason : ai.reason) : undefined, tone: 'calm' };
    }
    const r = checkText(t, c);
    return { text: r.text, link: r.tx ? `${EXPLORER}/tx/${r.tx}` : undefined, tone: r.bad ? 'bad' : r.tx ? 'trade' : 'calm' };
  }
  const e = x.e;
  switch (e.k) {
    case 'filled': {
      // The link is the one the chart's marks use: only for a fill whose record holds a transaction (realFills.ts).
      const link = fillMarks(h).find((m) => m.at === e.fill.at && m.side === e.fill.side)?.link;
      const said = e.fill.side === 'buy' ? t.mdBought(money(e.fill.usd)) : t.mdSold(money(e.fill.usd));
      return { text: e.fill.paper ? t.s10PaperTag(said) : said, tail: `${qtyText(e.fill.qty)} ${h.asset}`, link, tone: 'trade' };
    }
    case 'asked': return { text: e.order.side === 'buy' ? t.stAskBuy(money(e.order.usd ?? 0)) : t.stAskSell, tail: `${whyText(t, e.order.why)} ${t.mdWaitsYou}`, tone: 'ask' };
    case 'failed': return e.demo ? { text: t.mdDemoNotSent, tone: 'calm' } : { text: t.mdNotSent(plainError(t, e.reason)), tone: 'bad' };
    case 'skipped': return { text: t.mdRested(skipText(t, e.why)), tone: 'calm' };
    case 'expired': return { text: t.evExpired, tone: 'calm' };
  }
}

/** When the runner looks next, in one line. Agents that ask each time are looked at by the app itself while it is open. */
function RunLine({ run, watching, anyAsk, now }: { run: RunnerRead; watching: boolean; anyAsk: boolean; now: number }) {
  const { t } = useT();
  if (!watching) return anyAsk ? <p className="md-run">{t.mdRunAsk}</p> : null;
  const r = run.s?.runner;
  if (!r) return <p className="md-run"><span>{t.rnTitle}</span><span className="st-pill off"><i aria-hidden />{run.failed ? t.rnUnknown : '…'}</span></p>;
  if (!r.on) return <p className="md-run"><span>{t.rnTitle}</span><span className="st-pill off"><i aria-hidden />{r.why === 'demo' ? t.rnDemo : t.rnStarting}</span></p>;
  const bad = !!r.error || !!run.s?.owner?.error;
  // The server's clock as seen from here: its `now` when it answered, plus the time since.
  const server = run.s!.now + (Math.max(now, run.gotAt) - run.gotAt);
  return (
    <p className="md-run">
      <span>{t.rnTitle}</span>
      <span className={`st-pill ${bad ? 'ask' : 'on'}`}><i aria-hidden />{bad ? t.rnTrouble : t.rnAlive}</span>
      <span className="md-run-next">{r.nextAt ? t.rnNext(inTime(t, r.nextAt - server)) : r.lastPassAt ? t.rnLast(ago(t, server - r.lastPassAt)) : t.rnFirst}</span>
    </p>
  );
}

export default function MineDock({ hired, quotes, vault, vaultFailed = false, now, sending, onOpen, onEdit, onPause, onResume, onChart, onAll, onReloadVault }: {
  hired: HiredAgent[]; quotes: Quote[]; vault: VaultInfo | null; now: number; sending: Set<string>;
  /** The last read of the vault failed: its numbers are not shown, and the tab offers to read it again. */
  vaultFailed?: boolean;
  onOpen: (id: string) => void; onEdit: (id: string) => void; onPause: (id: string) => void; onResume: (id: string) => void;
  /** Opens the coin's chart at this agent's last trade (offered on a row whose record holds one). */
  onChart?: (id: string) => void;
  /** Opens the My agents page: the rest of a long list, and every agent's whole record. */
  onAll: () => void;
  onReloadVault: () => void;
}) {
  const { t, lang } = useT();
  const host = useContext(MineHostContext);
  const signedIn = !!useSession();
  const askRemove = useRemoveAsk();
  // Pointing at an agent's row or its slice lifts the slice, and the ring's centre reads that agent (as on My agents).
  const [active, setActive] = useState<string | null>(null);
  const point = (e: PointerEvent, id: string) => { if (e.pointerType === 'mouse') setActive(id); };
  // The runner's state, from the reader the My agents page shares; only for a wallet that has something on it.
  const watching = hired.length > 0 && (signedIn || hired.some((h) => h.mode === 'auto'));
  const run = useRunnerStatus(undefined, watching);
  const why = vaultFailed ? 'failed' : vaultWhy(vault);
  // No vault behind these agents: nothing they decide is sent anywhere. (A vault that could not be read is not this.)
  const noVault = why === 'off' || why === 'login' || why === 'making';

  if (!hired.length) return why === 'wait' ? <MineSkeleton /> : <MineEmpty why={why} vault={vault} host={host} onReloadVault={onReloadVault} />;

  const priceOf: PriceOf = (a) => quotes.find((q) => q.asset === a)?.pool;
  const rows = agentRows(hired, priceOf, now);
  const total = rows.reduce((s, r) => s + r.value, 0);
  const tp = totalPnl(rows);
  const running = rows.filter((r) => r.running).length;
  const sum = rows.reduce((s, r) => {
    const spent = budgetUsed(r.h);   // the budget in use now, not lifetime buys (an in/out agent refills after selling)
    return { spent: s.spent + spent, budget: s.budget + r.h.budgetUsd, coins: s.coins + r.coins, left: s.left + (r.h.paused || r.h.venue === 'cex' ? 0 : Math.max(0, r.h.budgetUsd - spent)) };
  }, { spent: 0, budget: 0, coins: 0, left: 0 });
  // What the vault holds in USDT, only when it was read: an unread balance is never a zero.
  const read = why === 'on' && vault?.usdtBalance !== undefined ? Number(vault.usdtBalance) : NaN;
  const usdt = Number.isFinite(read) ? read : undefined;
  // What the agents may still spend against what the vault holds: a budget is a promise only if the USDT is there.
  const short = usdt !== undefined && sum.left > usdt + 0.005;
  const used = sum.budget > 0 ? Math.min(1, sum.spent / sum.budget) : 0;
  const inCoins = usdt !== undefined && sum.coins + usdt > 0 ? sum.coins / (sum.coins + usdt) : undefined;
  const live = quotes.map((q) => (q.poolSource.state === 'live' ? q.poolSource.at : 0)).reduce((a, b) => Math.max(a, b), 0);
  const priceTime = live ? new Date(live).toLocaleTimeString(loc(lang), { hour: '2-digit', minute: '2-digit' }) : '';
  const hit = active ? rows.find((r) => r.h.id === active) : undefined;

  const skew = run.s ? run.gotAt - run.s.now : 0;
  const feed = mineFeed(hired, run.s?.agents, { max: FEED, skew });
  const rowOf = (id: string): AgentRow | undefined => rows.find((r) => r.h.id === id);
  const clock = Math.max(now, run.gotAt);

  return (
    <div className={`md-tab${rows.length <= ROOMY ? ' roomy' : ''}${rows.length <= SOLO ? ' solo' : ''}`} data-agents={rows.length}>
      {/* ---- the portfolio ---- */}
      <section className="md-zone md-sum" aria-label={t.pfTitle}>
        <header className="md-head">
          <h3>{t.pfTitle}</h3>
          {noVault && <span className="fork-badge">{t.offDemoTag}</span>}
          {/* While the vault is read nothing is claimed; with no vault the count says demo, never "작동 중" in green. */}
          {why === 'wait' ? null : noVault ? <span className="pf-live" data-demo><i aria-hidden />{t.d1DemoCount(rows.length)}</span>
            : <span className={`pf-live${running ? ' on' : ''}`}><i aria-hidden />{running ? t.pfRunning(running) : t.pfNoneRunning}</span>}
        </header>
        {noVault && <p className="md-note md-demo" role="note">{t.mdDemoLine}</p>}
        {short && (
          <p className="md-warn" role="status">
            <Icon name="shield" size={16} />
            <span><b>{t.mdShortLead(money(sum.left - usdt!))}</b> {t.mdShortDo}<small>{t.mdShortWhy(money(sum.left), money(usdt!))}</small></span>
          </p>
        )}
        <div className="md-sum-body">
          <div className="md-ring">
            <Ring slices={rows.map((r) => ({ key: r.h.id, value: r.value, color: r.color }))} active={active} onActive={setActive} running={running > 0}>
              <small>{hit ? hiredName(t, hit.h) : noVault || why === 'wait' ? t.d1Budget : t.mdCenter}</small>
              {hit ? <b>{usd(hit.value)}</b> : <b><RollNum text={usd(total)} /></b>}
              {hit
                ? <span className="pf-c-sub">{share(hit.share)}{hit.pnl !== undefined && <em className={tone(hit.pnl)}>{signedUsd(hit.pnl)}</em>}</span>
                : tp ? <span className={`pf-c-sub ${tone(tp.usd)}`}><RollNum text={signedUsd(tp.usd)} />{tp.pct !== undefined && <em>{pct(tp.pct)}</em>}</span>
                  : <span className="pf-c-sub muted">{t.pfNoTrade}</span>}
            </Ring>
          </div>
          <dl className="md-facts">
            <div className="md-spent">
              <dt>{t.thBudget}</dt>
              <dd><b>${money(sum.spent)}</b> <em>/ ${money(sum.budget)}</em></dd>
              <dd className="md-bar"><span className={`gauge${used >= 0.999 ? ' full' : ''}`} role="img" aria-label={`${Math.round(used * 100)}%`}><i style={{ width: `${Math.round(used * 100)}%` }} /></span></dd>
            </div>
            {/* the coins the agents bought against the USDT still in the vault, as one bar and its two amounts */}
            {inCoins !== undefined && <dd className="md-split" aria-hidden><i style={{ width: `${(inCoins * 100).toFixed(1)}%` }} /></dd>}
            <div className="md-where">
              <dt><i className="md-key coins" aria-hidden />{t.mdCoins}</dt>
              <dd><b>${money(sum.coins)}</b></dd>
            </div>
            <div className={`md-where md-vault is-${why}`}>
              <dt><i className="md-key vault" aria-hidden />{t.mdVaultUsdt}</dt>
              <dd>
                {why === 'failed' ? <span className="md-unread">{t.mdUnread} <button className="link" onClick={onReloadVault}>{t.retry}</button></span>
                  : why === 'wait' ? <span className="skel md-skel-num" role="status" aria-label={t.vcWait} />
                    : usdt !== undefined ? <b>${vaultUsd(usdt)}</b>
                      : <span className="md-unread">{why === 'off' ? t.mdNoVault : why === 'login' ? t.mdLoginVault : why === 'making' ? t.vcMakingTag : t.scNone}</span>}
              </dd>
            </div>
          </dl>
        </div>
        {/* The ring's key, when the panel is tall enough for it: each agent's part, as the My agents page counts it. */}
        {rows.length > 1 && <ul className="md-legend">
          {rows.map((r) => (
            <li key={r.h.id} className={active === r.h.id ? 'on' : ''} onPointerEnter={(e) => point(e, r.h.id)} onPointerLeave={() => setActive(null)}>
              <i style={{ background: r.color }} aria-hidden /><span>{hiredName(t, r.h)}</span><b>{usd(r.value)}</b><small>{share(r.share)}</small>
            </li>
          ))}
        </ul>}
        <p className="md-note md-price">{priceTime ? t.pfPriceAt(priceTime) : t.pfPriceWait}</p>
      </section>

      <div className="md-side">
        {/* ---- the agents ---- */}
        <section className="md-zone md-agents" aria-label={t.mdAgents}>
          <header className="md-head">
            <h3>{t.mdAgents}<span className="md-count">{rows.length}</span></h3>
          </header>
          <div className="md-cols" aria-hidden><span>{t.thName}</span><span>{t.thBudget}</span><span>{t.scValue}</span><span>{t.thPnl}</span><span /></div>
          <ol className="md-list stagger" aria-label={t.navMine}>
            {rows.slice(0, SHOWN).map((r) => {
              const h = r.h, st = r.status;
              const busy = !!h.pending && sending.has(h.pending.id);
              const used = budgetUsed(h);
              const frac = h.budgetUsd > 0 ? Math.min(1, used / h.budgetUsd) : 0;
              const pill = st === 'confirm' ? 'ask' : isRunning(st) ? 'on' : 'off';
              const rule = ruleLine(t, h);
              return (
                <li key={h.id} className={`md-row st-${st}${active === h.id ? ' on' : ''}`} data-hired={h.id} style={{ '--agent': r.color } as CSSProperties}
                  onPointerEnter={(e) => point(e, h.id)} onPointerLeave={() => setActive(null)}>
                  <div className="md-who">
                    <Mark h={h} size="sm" />
                    <span className="md-main">
                      <span className="md-title"><button className="md-name" onClick={() => onOpen(h.id)}>{hiredName(t, h)}</button>{h.mode === 'auto' && <span className="auto-tag">{t.autoBadge}</span>}</span>
                      <span className="md-meta"><span className={`st-pill ${pill}`}><i aria-hidden />{busy ? t.stSending : statusText(t, h, now)}</span><small>{h.asset}{perBuyOf(h) !== undefined ? <> · {t.mdPer(money(h.perBuyUsd))}</> : null}</small></span>
                    </span>
                  </div>
                  {/* what it does, in its rule's own words: shown where a short list leaves the room */}
                  {rule && <p className="md-rule" title={rule}>{rule}</p>}
                  <dl className="md-nums">
                    <div className="md-budget">
                      <dt>{t.thBudget}</dt>
                      <dd>${money(used)} <em>/ ${money(h.budgetUsd)}</em><span className={`gauge${frac >= 0.999 ? ' full' : ''}`} aria-hidden><i style={{ width: `${Math.round(frac * 100)}%` }} /></span></dd>
                    </div>
                    {/* Before its first trade there is nothing to value and nothing made: said once, not as two dashes. */}
                    {r.pnl === undefined && r.qty === 0 ? <div className="md-none"><dt>{t.scValue} · {t.thPnl}</dt><dd>{t.pfNoTrade}</dd></div> : <>
                      <div className="md-val"><dt>{t.scValue}</dt><dd>{r.qty > 0 ? <>${money(r.coins)}<small data-tip={r.atCost ? t.pfAtCost : undefined}>{qtyText(r.qty)} {h.asset}</small></> : t.scNone}</dd></div>
                      <div className={`md-pnl ${hasPaper(h) ? '' : tone(r.pnl)}`} data-paper={hasPaper(h) ? '' : undefined}><dt>{t.thPnl}</dt><dd>{r.pnl !== undefined ? <>{signedUsd(r.pnl)}{r.pnlPct !== undefined && <small>{pct(r.pnlPct)}</small>}{hasPaper(h) && <small className="md-paper">{t.s10PaperShort}</small>}</> : t.scNone}</dd></div>
                    </>}
                  </dl>
                  <span className="md-ctl">
                    {/* While it asks, the question leads; it can still be paused (pausing drops the question). */}
                    {st === 'confirm' ? <>
                      <button className="b-secondary b-sm md-ask" onClick={() => onOpen(h.id)} disabled={busy}>{t.stReview}</button>
                      <button className="icon-btn md-pause" onClick={() => onPause(h.id)} disabled={busy} aria-label={t.stPause} data-tip={t.stPause}><Icon name="pause" size={16} /></button>
                    </> : <>
                      {onChart && lastMark(h) && <button className="icon-btn md-chart" onClick={() => onChart(h.id)} aria-label={t.fmOpen} data-tip={t.fmOpen}><Icon name="chart" size={16} /></button>}
                      <button className="icon-btn md-edit" onClick={() => onEdit(h.id)} aria-label={t.scEdit} data-tip={t.scEdit}><Icon name="edit" size={16} /></button>
                      {h.paused
                        ? <button className="icon-btn md-resume" onClick={() => onResume(h.id)} aria-label={t.stResume} data-tip={t.stResume}><Icon name="play" size={16} /></button>
                        : <button className="icon-btn md-pause" onClick={() => onPause(h.id)} disabled={st === 'done'} aria-label={t.stPause} data-tip={t.stPause}><Icon name="pause" size={16} /></button>}
                    </>}
                    <button className="icon-btn md-del" onClick={() => askRemove(h.id)} aria-label={t.mineRemove} data-tip={t.mineRemove}><Icon name="trash" size={16} /></button>
                  </span>
                </li>
              );
            })}
            {/* One or two agents leave room: the invitation to add another, as on My agents. */}
            {rows.length < 3 && host && (
              <li className="md-add">
                <button onClick={host.onList}>
                  <span className="md-add-ic" aria-hidden><Icon name="plus" size={16} /></span>
                  <span><b>{t.slotAdd}</b><small>{t.slotAddSub}</small></span>
                </button>
              </li>
            )}
          </ol>
          {/* A long list ends with the way to the rest of it; a phone lists fewer, so its count is its own. */}
          {rows.length > SHOWN_NARROW && (
            <button className={`md-more${rows.length > SHOWN ? '' : ' few'}`} onClick={onAll}>
              <span className="md-more-wide">{t.mdMore(rows.length - SHOWN)}</span><span className="md-more-narrow">{t.mdMore(rows.length - SHOWN_NARROW)}</span> →
            </button>
          )}
        </section>

        {/* ---- what happened ---- */}
        <section className="md-zone md-feed" aria-label={t.mdFeed}>
          <header className="md-head">
            <h3>{t.mdFeed}</h3>
            <RunLine run={run} watching={watching} anyAsk={hired.some((h) => h.mode !== 'auto')} now={clock} />
          </header>
          {feed.items.length > 0 ? (
            <ol className="md-evs">
              {feed.items.map((x) => {
                const r = rowOf(x.id);
                if (!r) return null;
                const line = feedLine(t, lang, r.h, x);
                return (
                  <li key={x.key} className={`md-ev is-${line.tone}`} data-agent={x.id} data-from={x.from} style={{ '--agent': r.color } as CSSProperties}>
                    <Mark h={r.h} size="sm" />
                    <span className="md-ev-main">
                      <span className="md-ev-top"><b>{hiredName(t, r.h)}</b><time dateTime={new Date(x.at).toISOString()} title={new Date(x.at).toLocaleString(loc(lang))}>{whenText(t, lang, x.at, clock)}</time></span>
                      <span className="md-ev-text" title={line.tail}>
                        <span>{line.text}</span>
                        {line.tail && <small>{line.tail}</small>}
                        {line.link && <a href={line.link} target="_blank" rel="noreferrer">{t.mdTx} ↗</a>}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="md-evs-none"><b>{t.mdQuiet}</b><p>{t.mdQuietSub}</p></div>
          )}
          {/* The agents with nothing on record: said, never filled in. */}
          {feed.items.length > 0 && feed.quiet.length > 0 && (
            <p className="md-quiet" data-quiet={feed.quiet.join(' ')}>
              <span className="md-quiet-who">{feed.quiet.map((id) => { const r = rowOf(id); return r ? <i key={id} style={{ background: r.color }} title={hiredName(t, r.h)} /> : null; })}</span>
              <span>{feed.quiet.map((id) => { const r = rowOf(id); return r ? hiredName(t, r.h) : ''; }).filter(Boolean).join(', ')} · {t.mdQuiet}</span>
            </p>
          )}
          {feed.more > 0 && <button className="md-more all" onClick={onAll}>{t.mdRecords} →</button>}
        </section>
      </div>
    </div>
  );
}
