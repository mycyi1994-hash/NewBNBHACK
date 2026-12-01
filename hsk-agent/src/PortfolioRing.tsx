// The portfolio on "My agents": where the money is (a ring, by agent or by coin), the total and the result, and what
// is spent of the budgets. The ring and the agents' rows beside it share one colour per agent. Every figure comes from
// the agents' fills, the vault and the live pool price; with nothing at work yet the section says so and shows the way
// in. The ring itself (`Ring`) and the money formatting are shared with the tab under the chart (MineDock.tsx).
import { useId, useState, type ReactNode } from 'react';
import { useT } from './i18n.ts';
import type { Quote } from './market.ts';
import type { VaultInfo } from './parts.tsx';
import { RollNum, SlidePill } from './motion.tsx';
import { pct } from './AgentCard.tsx';
import { hiredName, money } from './hiredText.ts';
import { book } from './runner.ts';
import { coinSlices, totalPnl, type AgentRow, type PriceOf, type Slice } from './portfolio.ts';

/** Dollars with cents below $1,000 and thousands separators above. */
export const usd = (v: number) => (Math.abs(v) < 0.005 ? '$0' : `$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2, maximumFractionDigits: 2 })}`);
export const signedUsd = (v: number) => `${v > 0.004 ? '+' : v < -0.004 ? '−' : ''}${usd(v)}`;
export const tone = (v?: number) => (v === undefined ? '' : v > 0.004 ? 'pos' : v < -0.004 ? 'neg' : '');
export const share = (f: number) => `${f >= 0.995 || f < 0.005 ? Math.round(f * 100) : (f * 100).toFixed(f < 0.1 ? 1 : 0)}%`;

const R = 84, SW = 16, C = 2 * Math.PI * R, GAP = 3;

/** A donut of real slices. Hovering a slice (or its row) lifts it and the centre reads that slice instead of the total. Also the ring of the My agents tab under the chart (MineDock.tsx). */
export function Ring({ slices, active, onActive, running, children }: {
  slices: Slice[]; active: string | null; onActive: (k: string | null) => void; running: boolean; children: ReactNode;
}) {
  const mask = useId().replace(/:/g, '');
  const total = slices.reduce((s, x) => s + x.value, 0);
  const gap = slices.length > 1 ? GAP : 0;
  let at = 0;
  return (
    <div className={`pf-ring${running ? ' pf-on' : ''}${total > 0 ? '' : ' pf-zero'}`}>
      <svg viewBox="0 0 220 220" role="img" aria-hidden>
        <defs>
          <mask id={mask}><circle className="pf-sweep" pathLength={1} cx="110" cy="110" r={R} fill="none" stroke="#fff" strokeWidth={SW + 12} /></mask>
        </defs>
        {total === 0 && <circle className="pf-track" cx="110" cy="110" r={R} fill="none" strokeWidth={SW} />}
        {total > 0 && (
          <g mask={`url(#${mask})`} transform="rotate(-90 110 110)">
            {slices.map((s) => {
              const len = Math.max(0.0001, (s.value / total) * C - gap);
              const el = (
                <circle key={s.key} cx="110" cy="110" r={R} fill="none" stroke={s.color}
                  className={`pf-seg${active === s.key ? ' on' : ''}${active && active !== s.key ? ' dim' : ''}`}
                  strokeWidth={SW} strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-at - gap / 2}
                  onMouseEnter={() => onActive(s.key)} onMouseLeave={() => onActive(null)} />
              );
              at += (s.value / total) * C;
              return el;
            })}
          </g>
        )}
        {/* Something is at work: a quiet light travels the outer edge. */}
        {running && <g className="pf-orbit"><circle cx="110" cy="110" r={R + SW / 2 + 14} fill="none" stroke="none" /><circle cx="110" cy="110" r={R + SW / 2 + 9} fill="none" className="pf-orbit-track" /><circle cx="110" cy={110 - (R + SW / 2 + 9)} r="3.5" className="pf-orbit-dot" /></g>}
      </svg>
      <div className="pf-center">{children}</div>
    </div>
  );
}

/**
 * The portfolio beside the agents' rows on My agents: the ring of where the money is (by agent, or by coin), the total
 * and the result in its centre, what is spent of all the budgets, and when the prices were read. The agents themselves
 * are listed once, in the rows (MyAgents.tsx): pointing at a row lifts its slice here (`active`), and pointing at a
 * slice reads that agent in the centre. With nobody at work, the agent to start is the row above (one Start button). The figures are the ones the tab under the chart shows (MineDock.tsx):
 * agentRows / totalPnl / book, and the same formatting. With nothing at work it says so and shows the way in.
 */
export function Portfolio({ rows, hired, vault, quotes, priceOf, active, onActive, demo = false }: {
  rows: AgentRow[]; hired: Parameters<typeof coinSlices>[1]; vault: VaultInfo | null; quotes: Quote[]; priceOf: PriceOf; now: number;
  /** The agent pointed at, here or on its row. */
  active: string | null; onActive: (id: string | null) => void;
  /** No vault behind the agents: the 데모 badge and line, the count as a demo count and the ring as budgets (as the tab under the chart). */
  demo?: boolean;
}) {
  const { t, lang } = useT();
  const [view, setView] = useState<'agent' | 'coin'>('agent');
  const [coinHit, setCoinHit] = useState<string | null>(null);
  const has = rows.length > 0;
  const mode = has ? view : 'coin';
  const coins = coinSlices(vault, hired, priceOf);
  const slices: Slice[] = mode === 'agent' ? rows.map((r) => ({ key: r.h.id, value: r.value, color: r.color })) : coins.slices;
  const on = mode === 'agent' ? active : coinHit;
  const setOn = mode === 'agent' ? onActive : setCoinHit;
  const total = slices.reduce((s, x) => s + x.value, 0);
  const running = rows.filter((r) => r.running).length;
  const tp = totalPnl(rows);
  const sum = rows.reduce((s, r) => ({ spent: s.spent + book(r.h).spent, budget: s.budget + r.h.budgetUsd }), { spent: 0, budget: 0 });
  const used = sum.budget > 0 ? Math.min(1, sum.spent / sum.budget) : 0;
  const live = quotes.map((q) => (q.poolSource.state === 'live' ? q.poolSource.at : 0)).reduce((a, b) => Math.max(a, b), 0);
  const time = live ? new Date(live).toLocaleTimeString(lang === 'ko' ? 'ko-KR' : 'en-US', { hour: '2-digit', minute: '2-digit' }) : '';

  // The centre: the slice pointed at, or the whole.
  const hit = on ? slices.find((s) => s.key === on) : undefined;
  const hitRow = hit && mode === 'agent' ? rows.find((r) => r.h.id === hit.key) : undefined;
  const centerLabel = hit ? (hitRow ? hiredName(t, hitRow.h) : hit.key) : demo && mode === 'agent' ? t.d1Budget : mode === 'agent' || (!has && total === 0) ? t.pfCenterAgents : coins.source === 'vault' ? t.pfCenterVault : t.pfCenterBooks;
  const centerSub = hit
    ? <span className="pf-c-sub">{share(total > 0 ? hit.value / total : 0)}{hitRow?.pnl !== undefined && <em className={tone(hitRow.pnl)}>{signedUsd(hitRow.pnl)}</em>}</span>
    : tp ? <span className={`pf-c-sub ${tone(tp.usd)}`}><RollNum text={signedUsd(tp.usd)} />{tp.pct !== undefined && <em>{pct(tp.pct)}</em>}</span>
      : has ? <span className="pf-c-sub muted">{t.pfNoTrade}</span>
        : total > 0 ? <span className="pf-c-sub muted">{t.pfVaultOnly}</span> : <span className="pf-c-sub muted">{t.pfEmptyCenter}</span>;

  return (
    <section className={`pf pf-side${has ? '' : ' pf-none'}`} aria-labelledby="pf-title">
      <header className="pf-head">
        <h2 id="pf-title">{t.pfTitle}</h2>
        {demo && <span className="fork-badge">{t.offDemoTag}</span>}
        {demo && has ? <span className="pf-live" data-demo><i aria-hidden />{t.d1DemoCount(rows.length)}</span>
          : <span className={`pf-live${running ? ' on' : ''}`}><i aria-hidden />{running ? t.pfRunning(running) : t.pfNoneRunning}</span>}
        {has && (
          <div className="depth-switch has-pill pf-switch" role="tablist" aria-label={t.pfView}>
            <SlidePill dep={view} />
            {(['agent', 'coin'] as const).map((v) => <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => { setView(v); onActive(null); setCoinHit(null); }}>{v === 'agent' ? t.pfByAgent : t.pfByCoin}</button>)}
          </div>
        )}
      </header>

      <div className="pf-body">
        <Ring slices={slices} active={on} onActive={setOn} running={running > 0}>
          <small>{centerLabel}</small>
          {/* the total rolls when prices move; a slice pointed at just reads out, so pointing around stays calm */}
          {hit ? <b>{usd(hit.value)}</b> : <b><RollNum text={usd(total)} /></b>}
          {centerSub}
        </Ring>
        <div className="pf-facts">
          {/* no vault: the dock's demo line, beside the ring (leading the note when there is one), not as one more band */}
          {demo && !(has || total > 0) && <p className="pf-demo" role="note">{t.mdDemoLine}</p>}
          {has && (
            <div className="pf-spent">
              <small>{t.thBudget}</small>
              <b>${money(sum.spent)} <em>/ ${money(sum.budget)}</em></b>
              <span className={`gauge${used >= 0.999 ? ' full' : ''}`} role="img" aria-label={`${Math.round(used * 100)}%`}><i style={{ width: `${Math.round(used * 100)}%` }} /></span>
            </div>
          )}
          {mode === 'coin' && slices.length > 0 && (
            <ul className="pf-legend">
              {slices.map((s) => (
                <li key={s.key} className={coinHit === s.key ? 'on' : ''} onMouseEnter={() => setCoinHit(s.key)} onMouseLeave={() => setCoinHit(null)}>
                  <i style={{ background: s.color }} aria-hidden />
                  <span>{s.key}</span>
                  <b>{usd(s.value)}</b>
                  <small>{share(s.value / total)}</small>
                </li>
              ))}
            </ul>
          )}
          {(has || total > 0) && <p className="pf-note">{demo && <><b className="pf-demo" role="note">{t.mdDemoLine}</b> </>}{mode === 'agent' ? t.pfNoteAgents : coins.source === 'vault' ? t.pfNoteVault : t.pfNoteBooks}</p>}
          <p className="pf-price">{time ? t.pfPriceAt(time) : t.pfPriceWait}</p>
        </div>
      </div>

      {!has && (
        <div className="pf-empty">
          <h3>{t.pfEmptyTitle}</h3>
          <ol className="pf-steps">
            {t.pfSteps.map((s, i) => <li key={i} className={i === 0 ? 'on' : ''}><span aria-hidden>{i + 1}</span>{s}</li>)}
          </ol>
        </div>
      )}
    </section>
  );
}
