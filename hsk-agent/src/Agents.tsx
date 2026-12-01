// Agent market: three tabs under one heading, all in the same card and the same words.
//  1. Recommended: where Moa starts a first-timer. The coin's default as the large card with the one honest line
//     about holding, Moa AI beside it under its own heading (it has no backtest and is never the recommendation),
//     one row of other agents, and two links onward. It is short on purpose.
//  2. Marketplace: every agent. Filters for the coin (or all of them), how long it holds (long / mid / short term),
//     which list (the main list, which always holds the top of each column for each coin as the board under the
//     chart shows them; the classics; the lab; or everything), saved ones and a search by name; a sort that
//     is said in words (Moa's order, the period's result, the smallest worst drop, the name); a page of cards and
//     "Show more". The lab is never shown without its warning, and hiring from it still asks for the confirmation.
//  3. Made by people: the ranking of shared agents (src/Shared.tsx `PeopleBoard`), the Moa team's examples included
//     and labelled as examples. It opens on the coin on screen and ranks by the result against holding that coin.
// The marketplace keeps its controls to two rows at every width (`fitOf`): what does not fit is in one Filters sheet.
// "DEX 전략 | CEX 전략" (tabs 1 and 2): the same catalog in the same cards. DEX trades on HSKSwap from the user's vault
// and its action is "Hire". CEX lists what could run from an exchange account (`onCex`: not the pool's spread
// hunter), each card wearing the exchange's chip, plus the two strategies that exist only there; its action is
// "Start", which opens the exchange start flow (src/cexStart.tsx), and that is where an API key is asked for. No key
// field is on this page. The past results on a CEX card are the same backtests, worked out with HSKSwap's costs, and
// the page says so. `tradesOn` is untouched: nothing here says an agent has traded on the exchange.
// The page can be opened from elsewhere on a tab with a filter: `startTab`, `startFilter`, `startKey` (src/marketStart.ts).
// Each agent appears once per list. Every number comes from each agent's own curves.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { go, SlidePill } from './motion.tsx';
import { Modal, StateBox } from './ui.tsx';
import { useT } from './i18n.ts';
import { AiSection } from './AiPanel.tsx';
import { useCexOn } from './cexTrade.ts';
import { HORIZONS, byMerit, horizonOf, onCex, periodResult, tradesOn, type Agent, type Horizon } from './agents.ts';
import { agentName } from './AgentCard.tsx';
import { CoinMark } from './CoinMark.tsx';
import { Icon, Spark } from './Icons.tsx';
import { PeopleBoard } from './Shared.tsx';
import { startCex, type CexTarget } from './cexStart.tsx';
import type { Asset } from './intent.ts';
import { CardSkel, CexOnlyCard, MarketCard } from './MarketCard.tsx';
import { AsOf, byTier, dropIn, FOLDED, HoldLine, PeriodSwitch, tiersOf, usePeriod, type ListTier } from './Perf.tsx';
import { MARKET_TABS, type MarketFilter, type MarketTab } from './marketStart.ts';
import { columnPicks } from './horizons.ts';
import { useScoring } from './agentsClient.ts';

type Venue = 'dex' | 'cex';
const VENUES: Venue[] = ['dex', 'cex'];
const COINS = ['BTC', 'ETH', 'HSK'];
const ALL = 'all';
/** Which list the marketplace shows: the open tiers, the classics, the lab, or all three. */
type TierPick = 'main' | 'classic' | 'lab' | 'all';
const TIER_PICKS: TierPick[] = ['main', 'classic', 'lab', 'all'];
const inPick = (pick: TierPick, tier: ListTier) => pick === 'all' || (pick === 'main' ? !FOLDED.has(tier) : tier === pick);
type Sort = 'moa' | 'result' | 'drop' | 'name';
const SORTS: Sort[] = ['moa', 'result', 'drop', 'name'];

function readStars(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem('moa.stars') ?? '[]') as string[]); } catch { return new Set(); }
}

/** How many columns a grid has right now, so a page of cards ends on a full row. 0 until it is measured. The grid may come and go with its tab. */
function useCols(): [(el: HTMLDivElement | null) => void, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [cols, setCols] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    // Not while the page is kept out of sight (an agent it opened is on the trade screen): it comes back as it was left.
    const read = () => { if (el.getClientRects().length) setCols(getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length); };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, cols];
}
/** How wide an element is right now (0 until it is measured). */
function useWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => { if (el.getClientRects().length) setW(el.getBoundingClientRect().width); };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w];
}
/**
 * How the marketplace's controls are laid out, by the page's own width (at most two rows of controls):
 *  - wide: the side, the coin and the period; under them how long it holds, the list, the sort, saved ones, the search.
 *  - mid (the owner's 1210 window, with Moa open): the same first row; under it how long it holds, the search and
 *    "Filters", which holds the list, the sort and saved ones.
 *  - phone: the side and "Filters"; under them the coins. Everything else is in the Filters sheet.
 * The first tab's row (the side, the coin, the period) follows the same fit, so the period stays on that row.
 * Before the first measure it is laid out wide.
 */
type Fit = 'wide' | 'mid' | 'phone';
const fitOf = (w: number): Fit => (w === 0 || w >= 800 ? 'wide' : w > 560 ? 'mid' : 'phone');

/** A page of the marketplace: three full rows on a wide page, a few more rows where the rows are short. */
const pageOf = (cols: number) => (cols >= 3 ? cols * 3 : cols === 2 ? 8 : 6);
/** The other agents on the first tab: one row, or a few where a row is one or two cards. */
const picksOf = (cols: number) => (cols >= 3 ? cols : cols === 2 ? 4 : 3);

/**
 * The exchange start flow belongs to src/cexStart.tsx. The page says what was pressed (an event anyone may hear, and
 * the screen tests do) and hands over.
 */
function beginCex(x: CexTarget) {
  window.dispatchEvent(new CustomEvent('moa:cex-start', { detail: x.kind === 'agent' ? { kind: x.kind, agent: x.agent.id } : x.kind === 'combo' ? { kind: x.kind } : { kind: x.kind, asset: x.asset } }));
  startCex(x);
}

/** The coin pills: one coin, or with `all` every coin at once. */
function CoinPills({ coins, value, onChange, all }: { coins: string[]; value: string; onChange: (c: string) => void; all?: boolean }) {
  const { t } = useT();
  return (
    <div className="mp-coins" role="group" aria-label={t.topCoin}>
      <SlidePill dep={`${value}${coins.length}`} />
      {all && <button data-coin={ALL} className={value === ALL ? 'on' : ''} aria-pressed={value === ALL} onClick={() => onChange(ALL)}>{t.amAllCoins}</button>}
      {coins.map((c) => <button key={c} data-coin={c} className={value === c ? 'on' : ''} aria-pressed={value === c} onClick={() => onChange(c)}><CoinMark base={c} />{c}</button>)}
    </div>
  );
}

export default function Agents({ agents, failed, onRetry, onHire, onOpen, onRecommend, onBuild, onArbitrage, at, startTab, startFilter, startKey }: {
  agents: Agent[] | null; failed: boolean; onRetry: () => void; onHire: (a: Agent) => void; onOpen: (a: Agent, side?: Venue) => void; onRecommend: () => void;
  onBuild: () => void;
  /** "See the numbers" on the two exchange-only strategies: open the Trade screen's Arbitrage tab for that coin. */
  onArbitrage?: (asset: string) => void;
  /** When the list was scored (ms, from the server's cache), for "5분 전 기준". */
  at?: number | null;
  /** The tab to open on. Changing it while the page is on screen switches the tab. */
  startTab?: MarketTab;
  /** A filter to open the marketplace with (how long it holds, the coin). Given without a tab, it opens the marketplace. */
  startFilter?: MarketFilter;
  /** Change it to apply the same tab and filter again (the person changed the filters since). */
  startKey?: number;
}) {
  const { t, lang } = useT();
  const scoring = useScoring();
  const coinOf = (c: string | undefined) => { const u = (c ?? '').toUpperCase(); return COINS.includes(u) ? u : ALL; };
  const horizonIn = (h: string | undefined): Horizon | typeof ALL => HORIZONS.find((x) => x === h) ?? ALL;
  const [tab, setTab] = useState<MarketTab>(() => MARKET_TABS.find((x) => x === startTab) ?? (startFilter ? 'market' : 'start'));
  const [venue, setVenue] = useState<Venue>(() => (startFilter?.venue === 'cex' ? 'cex' : 'dex'));
  const [period, setPeriod] = usePeriod();
  const [coin, setCoin] = useState(() => coinOf(startFilter?.coin));
  const [horizon, setHorizon] = useState<Horizon | typeof ALL>(() => horizonIn(startFilter?.horizon));
  // A horizon asked for from outside is asked of every list: most short-term agents are in the lab (shown with its warning).
  const [pick, setPick] = useState<TierPick>(() => (horizonIn(startFilter?.horizon) !== ALL ? 'all' : 'main'));
  const [sort, setSort] = useState<Sort>('moa');
  const [q, setQ] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const [stars, setStars] = useState<Set<string>>(readStars);
  const [pages, setPages] = useState(1);
  // The ranking's coin: the coin on screen until one is picked on that tab ("all" ranks each against its own coin).
  const [peopleCoin, setPeopleCoin] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [panelRef, panelW] = useWidth();
  const fit = fitOf(panelW);

  // Opened again from outside while on screen: the tab and the filter asked for, everything else back to plain.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (startTab === undefined && !startFilter && startKey === undefined) return;
    setTab(MARKET_TABS.find((x) => x === startTab) ?? (startFilter ? 'market' : 'start'));
    if (startFilter) { const hz = horizonIn(startFilter.horizon); setCoin(coinOf(startFilter.coin)); setHorizon(hz); setPick(hz !== ALL ? 'all' : 'main'); if (VENUES.includes(startFilter.venue as Venue)) setVenue(startFilter.venue as Venue); }
    setQ(''); setSavedOnly(false); setPages(1); setPeopleCoin(startFilter?.coin ? coinOf(startFilter.coin) : null);
    window.scrollTo(0, 0);
  }, [startTab, startFilter?.horizon, startFilter?.coin, startFilter?.venue, startKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every agent that can be hired trades on HSKSwap today (`tradesOn`); the exchange side lists the ones that could run there.
  const dex = useMemo(() => (agents ?? []).filter((a) => a.runnable && tradesOn(a) === 'dex'), [agents]);
  const pool = useMemo(() => (venue === 'cex' ? dex.filter(onCex) : dex), [dex, venue]);
  const cex = venue === 'cex';
  const cexOn = useCexOn();   // exchange orders on this server (off in production)
  const coins = useMemo(() => (agents ? COINS.filter((c) => dex.some((a) => a.base === c)) : COINS), [agents, dex]);
  /** The one coin the first tab is about: the coin picked, or the first one while "all" is picked. */
  const board = coins.includes(coin) ? coin : coins[0] ?? COINS[0];
  const pickCoin = coin === ALL || coins.includes(coin) ? coin : ALL;

  const star = (id: string) => setStars((cur) => {
    const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id);
    try { localStorage.setItem('moa.stars', JSON.stringify([...next])); } catch { /* storage unavailable */ }
    return next;
  });
  const act = cex ? (a: Agent) => beginCex({ kind: 'agent', agent: a }) : onHire;
  const card = (a: Agent, tag?: ReactNode, feat?: boolean) => <MarketCard key={a.id} a={a} period={period} feat={feat} tag={tag} cex={cex} starred={stars.has(a.id)} onStar={() => star(a.id)} onOpen={(x) => onOpen(x, venue)} onHire={act} />;
  const only = (asset: string) => (['arb2', 'carry'] as const).map((kind) => <CexOnlyCard key={kind} kind={kind} asset={asset} onNumbers={() => onArbitrage?.(asset)} onStart={() => beginCex({ kind, asset: asset as Asset })} />);
  const tierTagOf = (tier: ListTier) => <span className={`mc-tag tip-tap${tier === 'lab' ? ' warn' : tier === 'default' ? '' : ' plain'}`} tabIndex={0} data-tier={tier} data-tip={tier === 'lab' ? t.tierLabWarn : t.tierWhy[tier]}>{t.tierName[tier]}</span>;

  /* ---------- tab 1: where to start ---------- */
  const mine = useMemo(() => pool.filter((a) => a.base === board), [pool, board]);
  const tiers = useMemo(() => byTier(mine), [mine]);
  const lead = tiers.find((g) => g.tier === 'default')?.agents[0];
  const others = useMemo(() => tiers.filter((g) => !FOLDED.has(g.tier)).flatMap((g) => g.agents).filter((a) => a.id !== lead?.id), [tiers, lead]);
  const [picksRef, pickCols] = useCols();

  /* ---------- tab 2: the marketplace ---------- */
  const tierOfId = useMemo(() => tiersOf(pool), [pool]);
  // The main list always holds the top of each column for each coin, as the board under the chart shows them (round
  // 10: on ETH it was the default alone, "에이전트 1", beside 40 more in the other lists).
  const columnTops = useMemo(() => new Set(columnPicks(pool).map((a) => a.id)), [pool]);
  const needle = q.trim().toLowerCase();
  const saved = savedOnly && stars.size > 0;
  // Everything but the list picked: so an empty list can say how many matches the other lists hold.
  const matches = useMemo(() => pool.filter((a) => (pickCoin === ALL || a.base === pickCoin) && (horizon === ALL || horizonOf(a) === horizon) && (!saved || stars.has(a.id)) && (!needle || agentName(t, a).toLowerCase().includes(needle))), [pool, pickCoin, horizon, saved, stars, needle, t]);
  const found = useMemo(() => {
    const list = matches.filter((a) => inPick(pick, tierOfId.get(a.id) ?? 'classic') || (pick === 'main' && columnTops.has(a.id)));
    const res = (a: Agent) => periodResult(a, period)?.total ?? -Infinity;
    const coinAt = (a: Agent) => COINS.indexOf(a.base);
    const byName = (a: Agent, b: Agent) => agentName(t, a).localeCompare(agentName(t, b), lang);
    return list.sort(sort === 'moa' ? (a, b) => byMerit(a, b) || coinAt(a) - coinAt(b)
      : sort === 'result' ? (a, b) => res(b) - res(a) || byName(a, b)
      : sort === 'drop' ? (a, b) => dropIn(a.equity, period) - dropIn(b.equity, period) || byName(a, b)
      : byName);
  }, [matches, pick, tierOfId, columnTops, sort, period, t, lang]);
  const elsewhere = matches.length - found.length;
  const filtering = !!needle || saved || horizon !== ALL || pick !== 'main' || pickCoin !== ALL;
  const picks = others.slice(0, picksOf(pickCols));
  const pickTiers = [...new Set(picks.map((a) => tierOfId.get(a.id) ?? 'classic'))];
  const pickTier = pickTiers.length === 1 ? pickTiers[0] : undefined;
  const [gridRef, cols] = useCols();
  const shown = found.slice(0, pageOf(cols) * pages);
  const hasLab = shown.some((a) => tierOfId.get(a.id) === 'lab');
  const plain = () => { setQ(''); setSavedOnly(false); setHorizon(ALL); setPick('main'); setCoin(ALL); setPages(1); };
  // A new question starts at the first page again.
  useEffect(() => { setPages(1); }, [venue, pickCoin, horizon, pick, sort, needle, saved]);

  // One plain line, as the dock says it: while this server sends no exchange orders, that is all there is to know.
  const cexLine = cex && <p className="mp-cex-line" role="note" data-trading={cexOn ? 'on' : 'off'}><Icon name="info" size={16} /><span>{cexOn ? <><b>{t.amCexLine}</b> {t.amCexNote}</> : <b>{t.amCexOff}</b>}</span></p>;
  const note = <p className="mp-note"><span>{t.amFoot}</span><AsOf at={at} t={t} /></p>;
  const venueSwitch = (
    <div className="mp-venue" role="group" aria-label={t.amVenueLabel}>
      <SlidePill dep={venue} />
      {VENUES.map((v) => <button key={v} data-venue={v} className={venue === v ? 'on' : ''} aria-pressed={venue === v} aria-label={t.amVenue[v]} onClick={() => v !== venue && go(() => setVenue(v))}>{fit === 'wide' ? t.amVenue[v] : t.mfVenueShort[v]}</button>)}
    </div>
  );

  /* ---------- the marketplace's controls, placed by fitOf ---------- */
  // How many choices differ from plain among those in the sheet at this width: the Filters button says so.
  const inSheet = [pick !== 'main', sort !== 'moa', saved, ...(fit === 'phone' ? [horizon !== ALL, !!needle] : [])].filter(Boolean).length;
  const filterBtn = (
    <button className={`mp-fbtn${inSheet ? ' on' : ''}`} aria-haspopup="dialog" aria-expanded={sheet} onClick={() => setSheet(true)}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      {inSheet ? t.mfFilterOn(inSheet) : t.mfFilter}
    </button>
  );
  const hzPills = (
    <div className="mp-hz" role="group" aria-label={t.hzLabel}>
      <SlidePill dep={horizon} />
      {[ALL, ...HORIZONS].map((h) => <button key={h} data-hz={h} className={horizon === h ? 'on' : ''} aria-pressed={horizon === h} onClick={() => setHorizon(h as Horizon | typeof ALL)}>{h === ALL ? t.hzAll : t.hz[h as Horizon]}</button>)}
    </div>
  );
  const tierSelect = (
    <label className="mp-select"><span>{t.amTierLabel}</span>
      <select id="mp-tier" value={pick} onChange={(e) => setPick(e.target.value as TierPick)}>{TIER_PICKS.map((x) => <option key={x} value={x}>{t.amTier[x]}</option>)}</select>
    </label>
  );
  const sortSelect = (
    <label className="mp-select"><span>{t.amSortLabel}</span>
      <select id="mp-sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>{SORTS.map((x) => <option key={x} value={x}>{t.amSort[x]}</option>)}</select>
    </label>
  );
  const savedBtn = stars.size > 0 && <button className={`mp-saved${saved ? ' on' : ''}`} aria-pressed={saved} onClick={() => setSavedOnly((v) => !v)}><span aria-hidden>★</span>{t.amSaved}<b>{stars.size}</b></button>;
  const searchBox = <label className="mp-search"><Icon name="search" size={18} /><input id="mp-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.mpSearch} aria-label={t.mpSearch} autoComplete="off" /></label>;
  // Back to the full layout: the sheet has nothing to hold.
  useEffect(() => { if (fit === 'wide') setSheet(false); }, [fit]);
  const shownPeople = peopleCoin ?? (pickCoin === ALL ? board : pickCoin);

  return (
    <div className="page market-page" data-tab={tab} data-venue={venue} ref={panelRef}>
      <header className="mp-head">
        <h1>{t.agTitle}</h1>
        <p>{t.amSub}</p>
        <button className="b-primary" onClick={onRecommend}><Spark size={14} />{t.barRecommend}</button>
      </header>

      <div className="mp-tabs" role="tablist" aria-label={t.amTabsLabel}>
        {MARKET_TABS.map((x) => <button key={x} role="tab" id={`mp-tab-${x}`} data-tab={x} aria-selected={tab === x} className={tab === x ? 'on' : ''} onClick={() => x !== tab && go(() => { setTab(x); setPages(1); })}>{t.amTab[x]}</button>)}
      </div>
      {/* Round 10: a freshly started server is still scoring the lists (agentsClient.ts): said, never scored here. */}
      {!agents && !failed && scoring && <p className="hz-scoring" role="status">{t.s10Scoring}</p>}

      {tab === 'start' && (
        <div className="mp-panel" role="tabpanel" aria-labelledby="mp-tab-start">
          <div className="mp-filters mp-startbar" data-fit={fit}>
            {venueSwitch}
            <CoinPills coins={coins} value={board} onChange={setCoin} />
            <PeriodSwitch value={period} onChange={setPeriod} />
          </div>
          {cexLine}
          {failed ? <StateBox title={t.errAgents} text={t.agFailed} retry={t.retry} onRetry={onRetry} /> : (
            <>
              <section className="mp-start" aria-label={t.amStart}>
                {(lead || !agents) && (
                  <>
                    {/* No agent earns "beat holding" under the label rule today: the line says so, and why Moa starts with its default. */}
                    <div className="mp-sec-head"><h2 className="mp-h2">{t.amStart}</h2><HoldLine groups={tiers} period={period} className="mp-sub" /></div>
                    {lead ? card(lead, tierTagOf('default'), true) : <CardSkel feat />}
                  </>
                )}
                {cex ? (
                  <>
                    <div className="mp-sec-head mp-only-head"><h2 className="mp-h2">{t.amCexOnly}</h2><p className="mp-sub">{t.amCexOnlySub}</p></div>
                    <div className="mp-only">{only(board)}</div>
                  </>
                ) : <AiSection onHire={onHire} coin={board} />}
              </section>

              {(!agents || others.length > 0) && (
                <section className="mp-sec mp-picks" aria-label={t.amMoreHead}>
                  {/* The one line is the tier's own, when the row is all one tier; a mixed row says each card's tier instead. */}
                  <div className="mp-sec-head"><h2 className="mp-h2">{t.amMoreHead}</h2>{pickTier && <p className="mp-sub">{t.pfTierSub[pickTier]}</p>}</div>
                  <div className="mp-grid" ref={picksRef}>
                    {agents ? picks.map((a) => card(a, pickTier ? undefined : tierTagOf(tierOfId.get(a.id) ?? 'classic'))) : [0, 1, 2, 3].slice(0, picksOf(pickCols) || 4).map((i) => <CardSkel key={i} />)}
                  </div>
                </section>
              )}

              <nav className="mp-next" aria-label={t.amNextLabel}>
                <button data-to="market" onClick={() => go(() => { setCoin(board); setTab('market'); window.scrollTo(0, 0); })}>
                  <span className="mp-next-ic"><Icon name="market" size={20} /></span>
                  <span><b>{t.amTab.market}</b><small>{agents ? t.amToMarket(pool.length) : t.amToMarketWait}</small></span>
                  <Icon name="chevron" size={18} />
                </button>
                <button data-to="people" onClick={() => go(() => { setTab('people'); window.scrollTo(0, 0); })}>
                  <span className="mp-next-ic people"><Icon name="podium" size={20} /></span>
                  <span><b>{t.amTab.people}</b><small>{t.amToPeople}</small></span>
                  <Icon name="chevron" size={18} />
                </button>
              </nav>
              {note}
            </>
          )}
        </div>
      )}

      {tab === 'market' && (
        <div className="mp-panel" role="tabpanel" aria-labelledby="mp-tab-market">
          {/* At most two rows of controls (see fitOf); what does not fit is in the Filters sheet. */}
          <div className="mp-filters mp-bar" data-fit={fit}>
            {venueSwitch}
            {fit === 'phone' ? filterBtn : <><CoinPills coins={coins} value={pickCoin} onChange={setCoin} all /><PeriodSwitch value={period} onChange={setPeriod} /></>}
          </div>
          <div className="mp-filters mp-tools" data-fit={fit}>
            {fit === 'phone' ? <CoinPills coins={coins} value={pickCoin} onChange={setCoin} all /> : <>
              {hzPills}
              {fit === 'wide' && <>{tierSelect}{sortSelect}{savedBtn}</>}
              {searchBox}
              {fit === 'mid' && filterBtn}
            </>}
          </div>
          {sheet && fit !== 'wide' && (
            <Modal title={t.mfFilter} onClose={() => setSheet(false)} actions={<>
              <button className="btn-text" data-act="reset" onClick={() => { setHorizon(ALL); setPick('main'); setSort('moa'); setSavedOnly(false); setQ(''); }}>{t.mfReset}</button>
              <button className="btn-primary" data-act="done" onClick={() => setSheet(false)}>{t.mfDone}</button>
            </>}>
              <div className="mp-sheet" data-fit={fit}>
                {fit === 'phone' && <div className="mp-sheet-row"><span>{t.mfPeriod}</span><PeriodSwitch value={period} onChange={setPeriod} /></div>}
                {fit === 'phone' && <div className="mp-sheet-row"><span>{t.hzLabel}</span>{hzPills}</div>}
                <div className="mp-sheet-row mp-sheet-pair">{tierSelect}{sortSelect}</div>
                {stars.size > 0 && <div className="mp-sheet-row">{savedBtn}</div>}
                {fit === 'phone' && <div className="mp-sheet-row">{searchBox}</div>}
              </div>
            </Modal>
          )}
          {cexLine}
          {failed ? <StateBox title={t.errAgents} text={t.agFailed} retry={t.retry} onRetry={onRetry} /> : (
            <>
              {cex && !needle && !saved && horizon === ALL && (pick === 'main' || pick === 'all') && (
                <section className="mp-sec mp-onlysec" aria-label={t.amCexOnly}>
                  <div className="mp-sec-head"><h2 className="mp-h2">{t.amCexOnly}<small>2</small></h2><p className="mp-sub">{t.amCexOnlySub}</p></div>
                  <div className="mp-grid">{only(pickCoin === ALL ? COINS[0] : pickCoin)}</div>
                </section>
              )}
              <section className="mp-sec mp-list" aria-label={t.amTab.market}>
                <div className="mp-sec-head">
                  <h2 className="mp-h2">{t.amListHead}{agents && <small>{found.length}</small>}</h2>
                  <p className="mp-sub mp-sortsay" data-sort={sort}>{t.amSortSay(sort, t.pfLong[period])}</p>
                </div>
                {hasLab && <p className="mp-sub warn mp-labwarn" role="note">{t.tierLabWarn}</p>}
                <div className="mp-grid" ref={gridRef}>
                  {agents ? shown.map((a) => card(a, tierTagOf(tierOfId.get(a.id) ?? 'classic'))) : [0, 1, 2, 3, 4, 5, 6, 7].map((i) => <CardSkel key={i} />)}
                </div>
                {found.length > shown.length && <button className="mp-all mp-more" onClick={() => setPages((n) => n + 1)}>{t.amMore(found.length - shown.length)}<Icon name="down" size={16} /></button>}
                {agents && !found.length && (
                  <div className="mp-none"><Icon name="search" size={22} /><b>{t.mpNone}</b>
                    {elsewhere > 0 && <span>{t.amElsewhere(elsewhere)}</span>}
                    <span className="mp-none-acts">{elsewhere > 0 && <button className="btn" data-act="everything" onClick={() => setPick('all')}>{t.amSeeAll}</button>}{filtering && <button className="btn" data-act="clear" onClick={plain}>{t.amClear}</button>}</span>
                  </div>
                )}
                {agents && found.length > 0 && elsewhere > 0 && found.length <= shown.length && (
                  <p className="mp-else">{t.amElsewhere(elsewhere)} <button className="btn-text" data-act="everything" onClick={() => setPick('all')}>{t.amSeeAll}</button></p>
                )}
              </section>
              {note}
            </>
          )}
        </div>
      )}

      {tab === 'people' && (
        <div className="mp-panel" role="tabpanel" aria-labelledby="mp-tab-people">
          <PeopleBoard coin={shownPeople === ALL ? null : shownPeople} period={period} onHire={onHire} onBuild={onBuild}
            controls={<><CoinPills coins={coins} value={shownPeople} onChange={setPeopleCoin} all /><PeriodSwitch value={period} onChange={setPeriod} /></>} />
          {note}
        </div>
      )}
    </div>
  );
}
