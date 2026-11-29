// "DEX 전략 / CEX 전략" under the chart: the two-option switch, and the parts of each side that are not the agent list.
//  - DEX is where every agent trades today: on HSKSwap, from the user's own vault. Besides the agents it has one
//    more group, the strategies that work on the pool itself: the spread hunter (run from the Spread tab) and the
//    liquidity strategies (run in the liquidity studio). They are entries here, not copies of those screens.
//  - CEX is for strategies that would trade on the HashKey exchange with the user's own exchange account. Nothing
//    trades there yet, and the side says so: the card that connects an API key, what works now, what does not.
// Which side an agent belongs to comes from agents.ts (`tradesOn`); nothing here decides it.
import { useEffect, useMemo, useState } from 'react';
import CexConnect from './CexConnect.tsx';
import { Face } from './AgentCard.tsx';
import { VENUES, type Venue } from './agents.ts';
import { Icon, type IconName } from './Icons.tsx';
import type { Asset } from './intent.ts';
import { ASSETS } from './intent.ts';
import { useT } from './i18n.ts';
import { LP_STRATEGIES, type LpStrategy } from './lpStrategies.ts';
import { markColor } from './Mark.tsx';
import { SlidePill } from './motion.tsx';
import { gapHistory, hunterAgent, hunterState, KEEP_DAYS, type GapPoint } from './spread.ts';
import type { CSSProperties } from 'react';

/** The two-option switch. DEX first: it is the side that works. */
export function VenueSwitch({ value, onChange }: { value: Venue; onChange: (v: Venue) => void }) {
  const { t } = useT();
  return (
    <div className="vn-switch" role="group" aria-label={t.vnLabel}>
      <SlidePill dep={value} />
      {VENUES.map((v) => <button key={v} data-venue={v} className={value === v ? 'on' : ''} aria-pressed={value === v} onClick={() => onChange(v)}>{t.vnName[v]}</button>)}
    </div>
  );
}

/** The CEX side: the connect card in a full-width slot, then what works now and what does not yet. No agent list: nothing trades there. */
export function CexSide({ onDex }: { onDex: () => void }) {
  const { t } = useT();
  return (
    <div className="vn-cex">
      <div className="vn-cex-slot"><CexConnect /></div>
      <section className="vn-cex-now" aria-label={t.vnCexHead}>
        <b>{t.vnCexHead}</b>
        <ul>
          <li className="ok"><Icon name="check" size={16} /><span>{t.vnCexWorks}</span></li>
          <li className="no"><Icon name="close" size={16} /><span>{t.vnCexNotYet}</span></li>
        </ul>
        <p>{t.vnCexNote}</p>
        <button className="btn sm" onClick={onDex}>{t.vnCexToDex}</button>
      </section>
    </div>
  );
}

const LP_ICON: Record<LpStrategy['goal'], IconName> = { buy: 'dip', sell: 'trend', both: 'collect' };

/** The spread hunter's record for a coin, read once from the server's gap records (no chain read). */
function useHunter(asset: Asset | null) {
  const [hist, setHist] = useState<GapPoint[] | null | 'error'>(null);
  useEffect(() => {
    if (!asset) return;
    let alive = true;
    setHist(null);
    gapHistory(asset, KEEP_DAYS).then((xs) => alive && setHist(xs), () => alive && setHist('error'));
    return () => { alive = false; };
  }, [asset]);
  return hist;
}

/**
 * The DEX side's own group for the pool: the spread hunter, then the liquidity strategies. The hunter's card says
 * what the Spread tab says about it (still recording, no buy yet, or its result) and leads there; a liquidity card
 * opens the studio with that strategy. A coin with no pool has neither, and the group says so.
 */
export function PoolGroup({ coin, onSpread, onLp }: { coin: string; onSpread: () => void; onLp?: (s: LpStrategy) => void }) {
  const { t } = useT();
  const asset = (ASSETS as string[]).includes(coin) ? coin as Asset : null;
  const hist = useHunter(asset);
  const all = Array.isArray(hist) ? hist : null;
  const hunter = useMemo(() => (asset && all ? hunterAgent(asset, all) : null), [asset, all]);
  const hs = all ? hunterState(all) : null;
  const span = (ms: number) => (ms >= 86_400_000 ? t.sxDaysN(Math.floor(ms / 86_400_000)) : ms >= 3_600_000 ? t.sxHoursN(Math.floor(ms / 3_600_000)) : t.sxMinsN(Math.max(0, Math.floor(ms / 60_000))));
  const pc = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(1)}%`;
  return (
    <section className="tk-lp tk-pool" aria-label={t.vnPoolTitle}>
      <header className="tk-head"><b>{t.vnPoolTitle}</b><small>{asset ? t.vnPoolSub : t.vnNoPool(coin)}</small></header>
      {asset && (
        <ul className="tk-list">
          <li className="ar-row pl-hunter" data-agent={`spread-${asset}`} data-venue="dex" style={{ '--fam': markColor('spread') } as CSSProperties}>
            <div className="pl-open">
              <Face rule="spread" base={asset} size="md" />
              <span className="ar-main">
                <b>{asset} {t.agNick.spread}</b>
                <small>{t.agPlain.spread}</small>
              </span>
              {/* Honest about a thin record: it is not hireable, and shows no result, until a day of gap records has a buy in it. */}
              <span className="pl-state">
                {hist === null ? <span className="skel ar-skel" />
                  : hist === 'error' || !hunter || !hs ? t.sxHistErr
                  : hs.building ? t.vnHunterBuilding(span(hs.spanMs))
                  : hunter.trades === 0 ? t.vnHunterNoBuys(span(hunter.days * 86_400_000))
                  : <>{t.mpVsHold} <b className={hunter.total - hunter.hold >= 0 ? 'pos' : 'neg'}>{pc(hunter.total - hunter.hold)}</b> · {t.sxRecorded(span(hunter.days * 86_400_000))}</>}
              </span>
            </div>
            <button className="btn sm pl-go" onClick={onSpread}>{t.vnToSpread}<Icon name="chevron" size={12} /></button>
          </li>
          {onLp && LP_STRATEGIES.map((x) => (
            <li key={x.id} className="pl-lp">
              <button className={`tk-lp-tile g-${x.goal}`} onClick={() => onLp(x)}>
                <span className="lps-goal-ico"><Icon name={LP_ICON[x.goal]} size={16} /></span>
                <span className="pl-main"><b>{t.lpsStrat[x.id][0]}</b><small>{t.lpsStrat[x.id][1]}</small></span>
                <span className="pl-foot"><em>{t.lpsGoal[x.goal][0]}</em><i>{t.vnOpen}<Icon name="chevron" size={12} /></i></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {asset && onLp && <p className="pl-note">{t.vnLpNote}</p>}
    </section>
  );
}
