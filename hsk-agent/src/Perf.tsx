// How an agent did, said the same way everywhere (market card, list rows, chat card, detail):
//  - the hero is the agent's OWN result as money ("100만원 → 93만원"), with "그냥 보유 159만원" right under it;
//    never a difference between two returns as a headline;
//  - one period for the whole page (3달 / 1년 / 3년), chosen once and remembered;
//  - three marks for "did it beat just holding" over 3달, 1년, 3년: ▲ ahead, = about even (within 1 point), ▼ behind.
// The numbers come from each agent's own equity and holding curves; nothing is filled in. A period longer than the
// agent's record shows "—".
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Face } from './AgentCard.tsx';
import { CoinMark } from './CoinMark.tsx';
import { markColor } from './Mark.tsx';
import { LIST_TIERS, byMerit, periodResult, tierOf, type Agent, type ListTier, type Period } from './agents.ts';
import { useT, type Strings } from './i18n.ts';
import { lineKind, stakeOf, verdictOf, vsHold, won, type Verdict } from './vsHold.ts';
import { CountTo, Reveal, SlidePill } from './motion.tsx';

export type PeriodDays = 90 | 365 | 1095;
export const PERIODS: PeriodDays[] = [90, 365, 1095];
const DAY = 86_400;

/** One stretch of the record against holding: agents.ts keeps the one definition. */
export type PeriodResult = Period;
export { periodResult };

export { verdictOf, stakeOf, won, type Verdict };
export const VERDICT_MARK: Record<Verdict, string> = { ahead: '▲', even: '=', behind: '▼' };

/** The worst drop of a curve inside the last `days` (0..1). */
export function dropIn(pts: { time: number; value: number }[], days: number): number {
  if (!pts.length) return 0;
  const from = pts[pts.length - 1].time - days * DAY;
  let peak = 0, worst = 0;
  for (const p of pts) { if (p.time < from) continue; peak = Math.max(peak, p.value); if (peak > 0) worst = Math.max(worst, 1 - p.value / peak); }
  return worst;
}

/** The page's period: one for every card, remembered in this browser. */
export function usePeriod(): [PeriodDays, (p: PeriodDays) => void] {
  const [p, setP] = useState<PeriodDays>(() => { try { const v = Number(localStorage.getItem('moa.period')); return (PERIODS as number[]).includes(v) ? v as PeriodDays : 365; } catch { return 365; } });
  const pick = (v: PeriodDays) => { setP(v); try { localStorage.setItem('moa.period', String(v)); } catch { /* storage unavailable */ } };
  // Another list on screen changed it: follow.
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === 'moa.period' && (PERIODS as number[]).includes(Number(e.newValue))) setP(Number(e.newValue) as PeriodDays); };
    addEventListener('storage', on);
    return () => removeEventListener('storage', on);
  }, []);
  return [p, pick];
}

export function PeriodSwitch({ value, onChange }: { value: PeriodDays; onChange: (p: PeriodDays) => void }) {
  const { t } = useT();
  return (
    <div className="pf-switch" role="group" aria-label={t.pfPeriod}>
      <SlidePill dep={value} />
      {PERIODS.map((p) => <button key={p} className={value === p ? 'on' : ''} aria-pressed={value === p} onClick={() => onChange(p)}>{t.pfName[p]}</button>)}
    </div>
  );
}

/** "3달 ▲ · 1년 ▲ · 3년 ▼": did it beat just holding in each period. */
export function PeriodMarks({ a, active }: { a: Agent; active?: PeriodDays }) {
  const { t } = useT();
  return (
    <span className="pf-marks" aria-label={t.pfMarksLabel}>
      {PERIODS.map((p) => {
        const r = periodResult(a, p), v = r && verdictOf(r);
        return <span key={p} className={`pf-mark ${v ?? 'none'}${active === p ? ' on' : ''}`} data-tip={r ? t.pfMarkTip(t.pfName[p], t.pfVerdict[v!]) : t.pfNoData}>{t.pfName[p]}<i aria-hidden>{v ? VERDICT_MARK[v] : '–'}</i><span className="sr-only">{v ? t.pfVerdict[v] : t.pfNoData}</span></span>;
      })}
    </span>
  );
}

/**
 * The agent's money against just holding, for the period on screen. Green only when the agent also made money;
 * ahead of holding but still down is grey and says "8만원 덜 잃음".
 */
export function VsHold({ r }: { r: { total: number; hold: number } }) {
  const { t, lang } = useT();
  const { verdict: v, diff, down, up } = vsHold(lang, r), amt = won(lang, Math.abs(diff));
  if (v === 'even') return <span className="pf-vs even">{t.pfVsEven}</span>;
  if (v === 'ahead' && down) return <span className="pf-vs ahead down">{t.pfVsLess(amt)}</span>;
  // Ahead of holding with the amount shown at what was put in ("100만원"): true, but not a gain, so not green.
  return <span className={`pf-vs ${v}${v === 'ahead' && !up ? ' down' : ''}`}>{t.pfVs(`${diff > 0 ? '+' : '−'}${amt}`)}</span>;
}

/**
 * The hero: "1년 · 100만원 맡겼다면", the agent's money, then "그냥 보유 …". Same slot and size up or down.
 * Inside a Reveal the amount counts up from what was put in, and travels to the new figure when the period changes.
 */
export function MoneyHero({ a, period, size = 'md' }: { a: Agent; period: PeriodDays; size?: 'md' | 'lg' | 'sm' }) {
  const { t, lang } = useT();
  const r = periodResult(a, period), stake = stakeOf(lang);
  if (!r) return <div className={`pf-hero ${size}`}><small>{t.pfIf(t.pfName[period], won(lang, stake))}</small><b className="pf-none">—</b><span className="pf-hold">{t.pfShort}</span></div>;
  return (
    <div className={`pf-hero ${size}`}>
      <small>{t.pfIf(t.pfName[period], won(lang, stake))}</small>
      <b><CountTo value={stake * (1 + r.total)} from={stake} format={(v) => won(lang, v)} /></b>
      <span className="pf-hold">{t.pfHold(won(lang, stake * (1 + r.hold)))}<VsHold r={r} /></span>
    </div>
  );
}

/**
 * Just holding the coin, as a row in a list of agents: the benchmark every number in the list is read against.
 * With `note` (the list under the chart) it is a card like the agents beside it: the coin's mark, the name, that
 * one line, the amount.
 */
export function HoldRow({ coin, a, period, note }: { coin: string; a: Agent | undefined; period: PeriodDays; note?: string }) {
  const { t, lang } = useT();
  const r = a && periodResult(a, period);
  return (
    <li className={`pf-holdrow${note ? ' card' : ''}`}>
      {note && <CoinMark base={coin} big />}
      <span className="pf-holdrow-name">{t.pfHoldName(coin)}{note && <small>{note}</small>}</span>
      <span className="pf-holdrow-v">{r ? <CountTo className="end" value={stakeOf(lang) * (1 + r.hold)} format={(v) => won(lang, v)} /> : '—'}</span>
    </li>
  );
}

/* ---------- lists by tier, not rank ---------- */

export { LIST_TIERS };
export type { ListTier };
/** Folded by default: the classics, and the lab with its one-line warning. */
export const FOLDED: ReadonlySet<ListTier> = new Set<ListTier>(['classic', 'lab']);

/** Each agent's tier, from the one rule in agents.ts (`tierOf`). */
export function tiersOf(list: Agent[]): Map<string, ListTier> {
  return new Map(list.map((a) => [a.id, tierOf(a)]));
}

/** Group a list by tier, each group in Moa's own order. Empty groups are left out. */
export function byTier(list: Agent[]): { tier: ListTier; agents: Agent[] }[] {
  const tiers = tiersOf(list);
  return LIST_TIERS.map((tier) => ({ tier, agents: list.filter((a) => tiers.get(a.id) === tier).sort(byMerit) })).filter((g) => g.agents.length);
}

/** "5분 전 기준": when the list on screen was scored (the server's cache), said quietly. */
export function AsOf({ at, t }: { at?: number | null; t: Strings }) {
  if (!at) return null;
  return <span className="pf-asof">{t.listAsOf(Math.floor((Date.now() - at) / 60_000))}</span>;
}

/** How long a record is, in the words a person uses: "3년", "1년 10개월". */
export function spanText(t: Strings, days: number): string {
  const months = Math.round(days / 30.44);
  return t.pfSpan(Math.floor(months / 12), months % 12);
}

/**
 * The one line over a list where no agent earned "ahead": what the badges under it show for the period on screen,
 * then the label rule (the whole record, past luck), so the two cannot be read against each other. Nothing when
 * an agent did earn the label. It reads the open tiers only, the rows a person sees.
 */
export function HoldLine({ groups, period, className }: { groups: { tier: ListTier; agents: Agent[] }[]; period: PeriodDays; className: string }) {
  const { t, lang } = useT();
  const rows = groups.filter((g) => !FOLDED.has(g.tier)).flatMap((g) => g.agents);
  if (!rows.length || groups.some((g) => g.tier === 'ahead')) return null;
  const span = Math.max(...rows.map((a) => a.days));
  const vs = rows.map((a) => periodResult(a, period)).filter((r): r is Period => !!r).map((r) => vsHold(lang, r));
  const kind = lineKind(vs);
  return <p className={className} data-kind={kind}>{t.pfLine(kind, t.pfLong[period], spanText(t, span), period >= span - 30, span < 1065, groups.some((g) => g.tier === 'default'))}</p>;
}

/**
 * One agent as a list row: mark, name with a live dot, its one line, its own money for the period and how that
 * compares with just holding; the list ends with just holding as a row. No rank. `pending` shows the
 * row before its number is worked out, with only the number shimmering. When the row first comes into view its
 * amount counts up from what was put in and the badge lands after it; a change of period carries both.
 */
export function AgentRow({ a, period, onOpen, hire, pending, scope = 'list', venue }: { a: Pick<Agent, 'rule' | 'base' | 'made' | 'live' | 'kind'> & Partial<Agent>; period: PeriodDays; onOpen?: () => void; hire?: ReactNode; pending?: boolean; /** Which list this row is in: its count-up plays once per list per page view. */ scope?: string; /** Where it trades (agents.ts `tradesOn`), when the list is split by it. */ venue?: string }) {
  const { t, lang } = useT();
  const r = !pending && a.equity && a.bench ? periodResult(a as Agent, period) : undefined;
  const stake = stakeOf(lang);
  return (
    <Reveal as="li" className="ar-row" k={pending ? undefined : `${scope}-${a.id}`} dep={period} data-agent={a.id} data-venue={venue} style={{ '--fam': markColor(a.rule) } as CSSProperties}>
      <button className="ar-open" onClick={onOpen} disabled={!onOpen}>
        <Face rule={a.rule} base={a.base} size="md" />
        <span className="ar-main">
          <b>{a.made?.name ?? `${a.base} ${t.agNick[a.rule]}`}{a.live && a.kind === 'position' && <i className="ar-live" aria-label={t.frHolding} />}</b>
          <small>{a.made ? '' : t.agPlain[a.rule]}</small>
        </span>
        <span className="ar-num">{pending ? <span className="skel ar-skel" /> : r ? <><CountTo className="end" value={stake * (1 + r.total)} from={stake} format={(v) => won(lang, v)} /><VsHold r={r} /></> : <span>—</span>}</span>
      </button>
      {hire}
    </Reveal>
  );
}
