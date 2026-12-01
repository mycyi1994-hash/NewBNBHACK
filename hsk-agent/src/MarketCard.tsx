// The agent market's one card, used for every agent on that page (Moa's agents, the default up front, the exchange
// side): the mark, the name, one plain line; the agent's money for the period with just holding under it
// (MoneyHero, the same figure the list under the chart shows); a small curve over holding; "Details" and "Hire".
// On the exchange side the same card wears the venue's chip and its action is "Start".
// Colour: green only when the money shown is above what was put in. Nothing on a card is red.
import type { CSSProperties, ReactNode } from 'react';
import { MorphPaths, Reveal } from './motion.tsx';
import { useT } from './i18n.ts';
import { useCexOn } from './cexTrade.ts';
import { needsLabConfirm, type Agent } from './agents.ts';
import { agentName, ruleLines, Face } from './AgentCard.tsx';
import { markColor } from './Mark.tsx';
import { MoneyHero, periodResult, type PeriodDays } from './Perf.tsx';
import { vsHold } from './vsHold.ts';
import type { Pt } from './tween.ts';

const W = 240, H = 64, PAD = 5;

/**
 * The card's curve over the period on screen: the agent's money (solid) over just holding the coin (grey, dashed),
 * both from the same start, with a faint line at what was put in. A flat stretch is the agent sitting in cash.
 * It is drawn left to right when the card first comes into view (the stylesheet, under the card's data-m) and
 * travels to its new shape when the period changes (MorphPaths); the dot at its end follows.
 */
export function CardChart({ a, days }: { a: Agent; days: PeriodDays }) {
  const { lang } = useT();
  const from = (a.equity[a.equity.length - 1]?.time ?? 0) - days * 86_400;
  const cut = <T extends { time: number }>(xs: T[]) => xs.filter((p) => p.time >= from);
  const thin = <T,>(xs: T[]) => xs.filter((_, i) => i % Math.max(1, Math.floor(xs.length / 64)) === 0 || i === xs.length - 1);
  const eq = thin(cut(a.equity)), bn = thin(cut(a.bench));
  if (eq.length < 2) return <div className="mc-chart" />;
  const e0 = eq[0].value || 1, b0 = bn[0]?.value || 1;
  const ev = eq.map((p) => p.value / e0), bv = bn.map((p) => p.value / b0);
  const lo = Math.min(...ev, ...bv, 1), hi = Math.max(...ev, ...bv, 1), span = hi - lo || 1;
  const y = (v: number) => H - PAD - ((v - lo) / span) * (H - PAD * 2);
  const line = (vs: number[]) => vs.map((v, i) => `${i ? 'L' : 'M'}${((i / (vs.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const at = (vs: number[]) => (): Pt[] => vs.map((v, i) => [(i / (vs.length - 1)) * W, y(v)]);
  const d = line(ev), y1 = y(1), end = y(ev[ev.length - 1]);
  // Green follows the amount on the card (vsHold: the rounded figure is above what was put in), never the curve alone.
  const r = periodResult(a, days), up = !!r && vsHold(lang, r).up;
  const stroke = { fill: 'none', vectorEffect: 'non-scaling-stroke' as const };
  return (
    <div className={`mc-chart ${up ? 'up' : 'flat'}`}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
        <MorphPaths w={W} curves={[
          { className: 'base', d: `M0,${y1.toFixed(1)}L${W},${y1.toFixed(1)}`, pts: () => [[0, y1], [W, y1]], ...stroke },
          ...(bv.length > 1 ? [{ className: 'hold', d: line(bv), pts: at(bv), ...stroke }] : []),
          { className: 'area', d: `${d}L${W},${H}L0,${H}Z`, pts: at(ev), floor: H },
          { className: 'line', d, pts: at(ev), ...stroke },
        ]} />
      </svg>
      <i className="mc-dot" aria-hidden style={{ top: `${((end / H) * 100).toFixed(1)}%` }} />
    </div>
  );
}

/** What the two lines of a card's curve are, said once (on the card up front). */
export function ChartLegend() {
  const { t } = useT();
  return <span className="mc-legend" aria-hidden><i className="me" />{t.amLegend.me}<i className="hold" />{t.amLegend.hold}</span>;
}

/** The star in a card's corner: saved in this browser. */
function Star({ on, onClick }: { on: boolean; onClick: () => void }) {
  const { t } = useT();
  return (
    <button className={`mp-star${on ? ' on' : ''}`} onClick={onClick} aria-pressed={on} aria-label={t.agStar} data-tip={t.agStar}>
      <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden><path d="M10 2.5l2.3 4.8 5.2.7-3.8 3.6.9 5.2-4.6-2.5-4.6 2.5.9-5.2L2.5 8l5.2-.7L10 2.5z" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
    </button>
  );
}

/**
 * One agent as a card. `feat` is the card up front (Moa's default): the same parts, larger, with the chart's legend
 * and a filled "Hire". `tag` is a small label over the title (the tier it is shown for). `cex` is the card on the
 * exchange side: the same agent and the same past results, a chip naming the HashKey exchange, and "Start" as its
 * action (the page's `onHire` then opens the exchange start flow, where the API key is asked for).
 */
export function MarketCard({ a, period, feat, tag, cex, starred, onStar, onOpen, onHire }: {
  a: Agent; period: PeriodDays; feat?: boolean; tag?: ReactNode; cex?: boolean; starred: boolean; onStar: () => void; onOpen: (a: Agent) => void; onHire: (a: Agent) => void;
}) {
  const { t } = useT();
  const cexOn = useCexOn();   // exchange orders on this server: off means the action previews
  return (
    <Reveal as="article" k={`${feat ? 'feat' : 'card'}-${a.id}`} dep={period} className={`mc${feat ? ' feat' : ''}`} data-agent={a.id} data-venue={cex ? 'cex' : 'dex'} style={{ '--fam': markColor(a.rule) } as CSSProperties}>
      {(tag || cex) && <div className="mc-tags">{tag}{cex && <VenueChip />}</div>}
      <header className="mc-top">
        <button className="mc-title" onClick={() => onOpen(a)}>
          <Face rule={a.rule} base={a.base} size={feat ? 'xl' : 'lg'} />
          <span className="mc-name">
            <b>{agentName(t, a)}{a.live && a.kind === 'position' && <i className="mc-live" role="img" aria-label={t.frHolding} data-tip={t.frHolding} />}</b>
            <small>{a.made ? ruleLines(t, a)[0] : t.agPlain[a.rule]}</small>
          </span>
        </button>
        <Star on={starred} onClick={onStar} />
      </header>
      <div className="mc-body">
        <MoneyHero a={a} period={period} size={feat ? 'lg' : 'md'} />
        {feat && <ChartLegend />}
        <CardChart a={a} days={period} />
      </div>
      <footer className="mc-foot">
        <button className="mp-run ghost" onClick={() => onOpen(a)}>{t.mpMore}</button>
        <button className={`mp-run${(cex && !cexOn) || needsLabConfirm(a) ? ' ghost' : ''}`} data-act={cex ? 'start' : 'hire'} onClick={() => onHire(a)} disabled={!a.runnable}>{cex ? (cexOn ? t.amCexStart : t.d1Preview) : t.acHire}</button>
      </footer>
    </Reveal>
  );
}

/** The chip a card on the exchange side wears: the venue's name, nothing about what it has done there. */
export function VenueChip() {
  const { t } = useT();
  return <span className="mc-tag venue"><i aria-hidden />{t.amCexChip}</span>;
}

/**
 * One of the two strategies that exist only with an exchange account (two-sided arbitrage, collecting funding), in
 * the card's shape: its mark, name and one plain line. It shows no money: its numbers are worked out in the Trade
 * screen's Arbitrage tab, which "See the numbers" opens. "Start" opens the exchange start flow.
 */
export function CexOnlyCard({ kind, asset, onNumbers, onStart }: { kind: 'arb2' | 'carry'; asset: string; onNumbers: () => void; onStart: () => void }) {
  const { t } = useT();
  const cexOn = useCexOn();   // exchange orders on this server: off means the action previews
  const rule = kind === 'arb2' ? 'spread' : 'smart';
  return (
    <Reveal as="article" k={`only-${kind}-${asset}`} className="mc only" data-only={kind} data-venue="cex" style={{ '--fam': markColor(rule) } as CSSProperties}>
      <div className="mc-tags"><span className="mc-tag plain">{t.amCexOnlyChip}</span><VenueChip /></div>
      <header className="mc-top">
        <div className="mc-title">
          <Face rule={rule} base={asset} size="lg" />
          <span className="mc-name"><b>{kind === 'arb2' ? t.amArb2(asset) : t.amCarry(asset)}</b><small>{kind === 'arb2' ? t.amArb2Line : t.amCarryLine}</small></span>
        </div>
      </header>
      <p className="mc-only-note">{t.amCexOnlyNote}</p>
      <footer className="mc-foot">
        <button className="mp-run ghost" onClick={onNumbers}>{t.amCexNumbers}</button>
        <button className={`mp-run${cexOn ? '' : ' ghost'}`} data-act="start" onClick={onStart}>{cexOn ? t.amCexStart : t.d1Preview}</button>
      </footer>
    </Reveal>
  );
}

/** A card that is still loading, in the card's own shape. */
export function CardSkel({ feat }: { feat?: boolean }) {
  return (
    <div className={`mc mp-skel${feat ? ' feat' : ''}`} aria-hidden>
      <div className="mc-top"><span className="skel sk-face" /><span className="mc-name"><span className="skel sk-a" /><span className="skel sk-b" /></span></div>
      <div className="mc-body"><span className="skel sk-b" /><span className="skel sk-num" /><span className="skel sk-chart" /></div>
      <div className="mc-foot"><span className="skel sk-btn" /><span className="skel sk-btn" /></div>
    </div>
  );
}
