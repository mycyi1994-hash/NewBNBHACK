// How an agent did, said the same way everywhere (market card, the rows under the chart, chat card, detail):
//  - the hero is the agent's OWN result as money ("100만원 → 93만원"), with "그냥 보유 159만원" right under it;
//    never a difference between two returns as a headline;
//  - one period for the whole page (3달 / 1년 / 3년), chosen once and remembered;
//  - three marks for "did it beat just holding" over 3달, 1년, 3년: ▲ ahead, = about even (within 1 point), ▼ behind;
//  - colour (round 9, one rule for every screen): green only when the money shown is above what was put in. A win
//    over holding on a loss is ink and says "덜 잃음"; behind holding is an outline in ink, not a red pill.
// The numbers come from each agent's own equity and holding curves; nothing is filled in. A period longer than the
// agent's record shows "—".
import { useEffect, useState } from 'react';
import { LIST_TIERS, byMerit, periodResult, tierOf, type Agent, type ListTier, type Period } from './agents.ts';
import { useT, type Strings } from './i18n.ts';
import { lineKind, stakeOf, toneOf, verdictOf, vsHold, won, type Tone, type Verdict } from './vsHold.ts';
import { CountTo, SlidePill } from './motion.tsx';

export type PeriodDays = 90 | 365 | 1095;
export const PERIODS: PeriodDays[] = [90, 365, 1095];
const DAY = 86_400;

/** One stretch of the record against holding: agents.ts keeps the one definition. */
export type PeriodResult = Period;
export { periodResult };

export { verdictOf, stakeOf, toneOf, won, type Tone, type Verdict };

/**
 * A period's mark for a result, by the colour rule: the class (`gain` green, `less` ink, `even`, `behind`), the arrow,
 * and the short word. A win over holding on a loss reads "▲ 덜 잃음" in ink, never a green "나음".
 */
export function periodMark(t: Strings, r: { total: number; hold: number }): { cls: Tone; mark: string; word: string; tip: string } {
  const v = verdictOf(r), tone = toneOf(r);
  return { cls: tone, mark: VERDICT_MARK[v], word: tone === 'less' ? t.d1Less : t.pfVerdictShort[v], tip: tone === 'less' ? t.d1LessTip : t.pfVerdict[v] };
}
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
        const r = periodResult(a, p), m = r && periodMark(t, r);
        return <span key={p} className={`pf-mark ${m ? m.cls : 'none'}${active === p ? ' on' : ''}`} data-tip={m ? t.pfMarkTip(t.pfName[p], m.tip) : t.pfNoData}>{t.pfName[p]}<i aria-hidden>{m ? m.mark : '–'}</i><span className="sr-only">{m ? m.tip : t.pfNoData}</span></span>;
      })}
    </span>
  );
}

/**
 * The agent's money against just holding, for the period on screen. Green only when the agent also made money;
 * ahead of holding but still down is grey and says "8만원 덜 잃음".
 */
export function VsHold({ r, short }: { r: { total: number; hold: number; vs?: 'none' | 'dca'; dca?: number }; /** The row's short form ("보유 +8만"), which fits a narrow column. */ short?: boolean }) {
  const { t, lang } = useT();
  // Buying a little every day is not compared with a lump sum bought on day one (agents.ts `Period.vs`): plain daily
  // buying has no badge; a tilted one is set against plain daily buying of the same days.
  if (r.vs === 'none') return null;
  if (r.vs === 'dca' && r.dca !== undefined) {
    const v = vsHold(lang, { total: r.total, hold: r.dca });
    if (v.verdict === 'even') return <span className="pf-vs even">{t.pfVsEven}</span>;
    const amt = (short ? shortWon : won)(lang, Math.abs(v.diff));
    return <span className="pf-vs even" data-vs="dca">{t.pfVsDca(`${v.diff > 0 ? '+' : '−'}${amt}`)}</span>;
  }
  return <VsBadge v={vsHold(lang, r)} short={short} />;
}
/** Money without its unit, for the short badge: "8만" in Korean, "$80" in English. */
const shortWon = (lang: 'ko' | 'en', v: number) => (lang === 'ko' ? won(lang, v).replace(/원$/, '') : won(lang, v));
/** The same badge from amounts worked out elsewhere (the recommended mix adds its parts up): one rule for the colour. */
export function VsBadge({ v: { verdict: v, diff, down, up }, short }: { v: { verdict: Verdict; diff: number; down: boolean; up: boolean }; short?: boolean }) {
  const { t, lang } = useT();
  const amt = (short ? shortWon : won)(lang, Math.abs(diff));
  if (v === 'even') return <span className="pf-vs even">{t.pfVsEven}</span>;
  if (v === 'ahead' && down) return <span className="pf-vs ahead down" title={short ? t.d1LessTip : undefined}>{t.pfVsLess(amt)}</span>;
  // Ahead of holding with the amount shown at what was put in ("100만원"): true, but not a gain, so not green.
  const signed = `${diff > 0 ? '+' : '−'}${amt}`;
  return <span className={`pf-vs ${v}${v === 'ahead' && !up ? ' down' : ''}`}>{short ? t.d1VsShort(signed) : t.pfVs(signed)}</span>;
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
 * an agent did earn the label. It reads the open tiers only, the rows a person sees (or `seen`, when given).
 */
export function HoldLine({ groups, period, className, seen, inline }: { groups: { tier: ListTier; agents: Agent[] }[]; period: PeriodDays; className: string; /** The rows on screen, where the list is not laid out by tier (the columns under the chart). */ seen?: Agent[]; /** Part of a longer line (under the chart it follows the side's caption): a span, not a paragraph. */ inline?: boolean }) {
  const { t, lang } = useT();
  const rows = seen ?? groups.filter((g) => !FOLDED.has(g.tier)).flatMap((g) => g.agents);
  if (!rows.length || groups.some((g) => g.tier === 'ahead')) return null;
  const span = Math.max(...rows.map((a) => a.days));
  const vs = rows.map((a) => periodResult(a, period)).filter((r): r is Period => !!r).map((r) => vsHold(lang, r));
  const kind = lineKind(vs);
  const text = t.pfLine(kind, t.pfLong[period], spanText(t, span), period >= span - 30, span < 1065, groups.some((g) => g.tier === 'default'));
  return inline ? <span className={className} data-kind={kind}>{text}</span> : <p className={className} data-kind={kind}>{text}</p>;
}
