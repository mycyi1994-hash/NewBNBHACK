// Agent market: one page with one job. A first-timer reads what an agent is, sees where Moa starts them (the coin's
// default, up front, with the one honest line about holding), compares a few by money ("100만원 맡겼다면 → N만원"
// against "그냥 보유") and presses Hire. Everything else is one click away.
//  - "DEX 전략 | CEX 전략" at the top: DEX is every agent there is (all trade on HSKSwap from the user's vault);
//    CEX holds only the card that connects an exchange API key and the line that exchange orders are not sent yet.
//  - One coin and one period (3달 / 1년 / 3년) for the whole page; a search by name and "saved" show their matches
//    as one grid, each card labelled with its tier.
//  - Start here: Moa's default as the large card, Moa AI beside it under its own heading (it has no backtest and
//    is never the recommendation).
//  - Then the tiers in Moa's order (src/Perf.tsx `byTier`): the open ones as a grid of the same card, two rows until
//    asked for more; the classics and the lab folded, the lab with its warning on the fold.
//  - Last, agents people made and shared (src/Shared.tsx), labelled as not verified.
// Each agent appears once. Every number comes from each agent's own curves; no ranks, no followers, no popularity.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { go, SlidePill } from './motion.tsx';
import { StateBox } from './ui.tsx';
import { useT } from './i18n.ts';
import { AiSection } from './AiPanel.tsx';
import { tradesOn, type Agent } from './agents.ts';
import { agentName } from './AgentCard.tsx';
import { CoinMark } from './CoinMark.tsx';
import { Icon, Spark } from './Icons.tsx';
import { SharedMarket } from './Shared.tsx';
import CexConnect from './CexConnect.tsx';
import { CardSkel, MarketCard } from './MarketCard.tsx';
import { AsOf, byTier, FOLDED, HoldLine, PeriodSwitch, usePeriod, type PeriodDays, type ListTier } from './Perf.tsx';

type Venue = 'dex' | 'cex';
const VENUES: Venue[] = ['dex', 'cex'];
const COINS = ['BTC', 'ETH', 'HSK'];

function readStars(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem('moa.stars') ?? '[]') as string[]); } catch { return new Set(); }
}

/** How many columns a grid has right now, so a folded list can end on a full row. 0 until it is measured. */
function useCols(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setCols(getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, cols];
}
/** The cards a list shows before "Show all": two full rows on a wide page, a few more rows where the rows are short. */
const firstRows = (cols: number) => (cols >= 3 ? cols * 2 : cols === 2 ? 6 : 4);

interface CardActions { period: PeriodDays; stars: Set<string>; onStar: (id: string) => void; onOpen: (a: Agent) => void; onHire: (a: Agent) => void }

/** A tier's cards: all of them, or the first rows with "Show all N" under them. */
function CardGrid({ list, all, act, tagOf }: { list: Agent[]; all: boolean; act: CardActions; /** A small label over a card's title (search results say each card's tier). */ tagOf?: (a: Agent) => ReactNode }) {
  const { t } = useT();
  const [ref, cols] = useCols();
  const [open, setOpen] = useState(false);
  const cap = firstRows(cols);
  const shown = all || open ? list : list.slice(0, cap);
  return (
    <>
      <div className="mp-grid" ref={ref}>
        {shown.map((a) => <MarketCard key={a.id} a={a} period={act.period} tag={tagOf?.(a)} starred={act.stars.has(a.id)} onStar={() => act.onStar(a.id)} onOpen={act.onOpen} onHire={act.onHire} />)}
      </div>
      {!all && list.length > cap && (
        <button className={`mp-all${open ? ' on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? t.amShowLess : t.amShowAll(list.length)}<Icon name="down" size={16} /></button>
      )}
    </>
  );
}

/**
 * One tier: its name, how many, its one line, its cards. The classics and the lab are folded (the lab's line is its
 * warning, on the fold itself) and their cards are only made once opened.
 */
function TierBlock({ tier, list, act }: { tier: ListTier; list: Agent[]; act: CardActions }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const head = <><h2 className="mp-h2">{t.tierName[tier]}<small>{list.length}</small></h2><p className={`mp-sub${tier === 'lab' ? ' warn' : ''}`}>{t.pfTierSub[tier]}</p></>;
  if (!FOLDED.has(tier)) return <section className="mp-sec" data-tier={tier}><div className="mp-sec-head">{head}</div><CardGrid list={list} all={false} act={act} /></section>;
  return (
    <details className="mp-sec mp-fold" data-tier={tier} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{head}<Icon name="down" size={18} /></summary>
      {open && <CardGrid list={list} all act={act} />}
    </details>
  );
}

export default function Agents({ agents, failed, onRetry, onHire, onOpen, onRecommend, onBuild, at }: {
  agents: Agent[] | null; failed: boolean; onRetry: () => void; onHire: (a: Agent) => void; onOpen: (a: Agent) => void; onRecommend: () => void;
  onBuild: () => void;
  /** When the list was scored (ms, from the server's cache), for "5분 전 기준". */
  at?: number | null;
}) {
  const { t } = useT();
  const [venue, setVenue] = useState<Venue>('dex');
  const [period, setPeriod] = usePeriod();
  const [coin, setCoin] = useState('BTC');
  const [q, setQ] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const [stars, setStars] = useState<Set<string>>(readStars);

  // The DEX side is every agent that can be hired; nothing trades on the exchange today (`tradesOn`).
  const dex = useMemo(() => (agents ?? []).filter((a) => a.runnable && tradesOn(a) === 'dex'), [agents]);
  const coins = useMemo(() => (agents ? COINS.filter((c) => dex.some((a) => a.base === c)) : COINS), [agents, dex]);
  const board = coins.includes(coin) ? coin : coins[0] ?? coin;
  const mine = useMemo(() => dex.filter((a) => a.base === board), [dex, board]);
  const tiers = useMemo(() => byTier(mine), [mine]);
  const needle = q.trim().toLowerCase();
  const saved = savedOnly && stars.size > 0;
  const filtering = !!needle || saved;
  // A search or the saved filter: every match in one grid, in the tiers' order, each card saying its tier (a lab
  // agent wears the lab's warning).
  const found = useMemo(() => byTier(mine.filter((a) => (!saved || stars.has(a.id)) && (!needle || agentName(t, a).toLowerCase().includes(needle)))).flatMap((g) => g.agents.map((a) => ({ a, tier: g.tier }))), [mine, saved, stars, needle, t]);
  const tierOfFound = useMemo(() => new Map(found.map((x) => [x.a.id, x.tier])), [found]);
  const tierTag = (a: Agent) => { const tier = tierOfFound.get(a.id) ?? 'classic'; return <span className={`mc-tag tip-tap${tier === 'lab' ? ' warn' : tier === 'default' ? '' : ' plain'}`} tabIndex={0} data-tip={tier === 'lab' ? t.tierLabWarn : t.tierWhy[tier]}>{t.tierName[tier]}</span>; };
  // Up front: the coin's default. With a search or a filter on, it is one of the matches like any other.
  const lead = filtering ? undefined : tiers.find((g) => g.tier === 'default')?.agents[0];
  const blocks = filtering ? [] : tiers.map((g) => (g.tier === 'default' ? { ...g, agents: g.agents.slice(1) } : g)).filter((g) => g.agents.length);
  const star = (id: string) => setStars((cur) => {
    const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id);
    try { localStorage.setItem('moa.stars', JSON.stringify([...next])); } catch { /* storage unavailable */ }
    return next;
  });
  const act: CardActions = { period, stars, onStar: star, onOpen, onHire };
  const clear = () => { setQ(''); setSavedOnly(false); };

  return (
    <div className="page market-page">
      <header className="mp-head">
        <h1>{t.agTitle}</h1>
        <p>{t.amSub}</p>
        <button className="btn-dark" onClick={onRecommend}><Spark size={14} />{t.barRecommend}</button>
      </header>

      <div className="mp-filters">
        <div className="mp-venue" role="group" aria-label={t.amVenueLabel}>
          <SlidePill dep={venue} />
          {VENUES.map((v) => <button key={v} data-venue={v} className={venue === v ? 'on' : ''} aria-pressed={venue === v} onClick={() => v !== venue && go(() => setVenue(v))}>{t.amVenue[v]}</button>)}
        </div>
        {venue === 'dex' && (
          <>
            <div className="mp-coins" role="group" aria-label={t.topCoin}>
              <SlidePill dep={`${board}${coins.length}`} />
              {coins.map((c) => <button key={c} className={board === c ? 'on' : ''} aria-pressed={board === c} onClick={() => setCoin(c)}><CoinMark base={c} />{c}</button>)}
            </div>
            <PeriodSwitch value={period} onChange={setPeriod} />
            <label className="mp-search"><Icon name="search" size={18} /><input id="mp-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.mpSearch} aria-label={t.mpSearch} autoComplete="off" /></label>
            {stars.size > 0 && <button className={`mp-saved${saved ? ' on' : ''}`} aria-pressed={saved} onClick={() => setSavedOnly((v) => !v)}><span aria-hidden>★</span>{t.amSaved}<b>{stars.size}</b></button>}
          </>
        )}
      </div>

      {venue === 'cex' && (
        <section className="mp-cex" aria-label={t.amVenue.cex}>
          <p className="mp-cex-line"><Icon name="info" size={16} />{t.amCexLine}</p>
          <CexConnect />
        </section>
      )}

      {venue === 'dex' && failed && <StateBox title={t.errAgents} text={t.agFailed} retry={t.retry} onRetry={onRetry} />}

      {venue === 'dex' && !failed && (
        <>
          {!filtering && (
            <section className="mp-start" aria-label={t.amStart}>
              {(lead || !agents) && (
                <>
                  {/* No agent earns "beat holding" under the label rule today: the line says so, and why Moa starts with its default. */}
                  <div className="mp-sec-head"><h2 className="mp-h2">{t.amStart}</h2><HoldLine groups={tiers} period={period} className="mp-sub" /></div>
                  {lead
                    ? <MarketCard feat a={lead} period={period} starred={stars.has(lead.id)} onStar={() => star(lead.id)} onOpen={onOpen} onHire={onHire}
                        tag={<span className="mc-tag tip-tap" tabIndex={0} data-tip={t.tierWhy.default}>{t.tierName.default}</span>} />
                    : <CardSkel feat />}
                </>
              )}
              <AiSection onHire={onHire} coin={board} />
            </section>
          )}

          {!agents && (
            <section className="mp-sec" aria-hidden>
              <div className="mp-sec-head"><span className="skel sk-h" /></div>
              <div className="mp-grid">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <CardSkel key={i} />)}</div>
            </section>
          )}

          {blocks.map((g) => <TierBlock key={g.tier} tier={g.tier} list={g.agents} act={act} />)}

          {filtering && found.length > 0 && (
            <section className="mp-sec" aria-label={t.amFound(found.length)}>
              <div className="mp-sec-head"><h2 className="mp-h2">{t.amFound(found.length)}</h2></div>
              <CardGrid list={found.map((x) => x.a)} all act={act} tagOf={tierTag} />
            </section>
          )}
          {agents && filtering && !found.length && (
            <div className="mp-none"><Icon name="search" size={22} /><b>{t.mpNone}</b><button className="btn" onClick={clear}>{t.amClear}</button></div>
          )}

          <SharedMarket onOpen={onOpen} onHire={onHire} onBuild={onBuild} coin={board} q={needle} period={period} filtering={filtering} />
          <p className="mp-note"><span>{t.amFoot}</span><AsOf at={at} t={t} /></p>
        </>
      )}
    </div>
  );
}
