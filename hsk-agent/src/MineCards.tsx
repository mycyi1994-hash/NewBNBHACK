// Two cards in Moa's conversation about the user's own hired agents:
//  - MineCard: every hired agent with its state and money, the total, and what the vault holds. The numbers are the
//    summary chatAgents.ts builds from the same functions "My agents" uses; the card writes none of its own.
//  - AgentChangeCard: a change Moa proposed (amounts, pause, resume, pace) as before → after, with one Confirm.
//    The card checks the change against the agents as they are now each time it draws and again on the press; the
//    press calls what the buttons on "My agents" call (App.tsx, applyChange). It never sends a trade.
import { useState, type CSSProperties } from 'react';
import { useT } from './i18n.ts';
import { Icon } from './Icons.tsx';
import { pct } from './AgentCard.tsx';
import { Mark, StatePill } from './AgentLive.tsx';
import { checkChange, type AgentChange, type Checked, type Diff, type MineAgent, type MineSummary } from './chatAgents.ts';
import { editSteps } from './hireSteps.ts';
import { money, qtyText, signedMoney } from './hiredText.ts';
import type { VaultInfo } from './parts.tsx';
import type { HiredAgent } from './runner.ts';

/** How many agents the card lists; the rest are one tap away on "My agents". */
const SHOWN = 6;
const tone = (v: number | null) => (v === null ? '' : v > 0.004 ? 'pos' : v < -0.004 ? 'neg' : '');
const coinName = (symbol: string) => symbol.replace(/^W(?=BTC|ETH|HSK)/, '');

export function MineCard({ mine, hired, colorOf, vault, now, showVault = true, onOpen }: {
  mine: MineSummary; hired: HiredAgent[]; colorOf: (id: string) => string; vault: VaultInfo | null; now: number;
  /** False when the vault was just said in words above the card. */
  showVault?: boolean; onOpen: () => void;
}) {
  const { t } = useT();
  const rows = mine.agents.slice(0, SHOWN);
  const more = mine.total.count - rows.length;
  const tot = mine.total;
  const pnlCell = (usd: number | null, frac: number | null, spent: number) => (usd !== null
    ? <b className={tone(usd)}>{signedMoney(usd)}{frac !== null && <small>{pct(frac)}</small>}</b>
    : <b className="none">{spent > 0 ? t.caNoPrice : t.pfNoTrade}</b>);
  return (
    <div className="mnc" role="group" aria-label={t.mineTitle}>
      <header className="mnc-head">
        <b>{t.mineTitle}</b>
        {mine.demo && <span className="fork-badge">{t.offDemoTag}</span>}
      </header>
      <ol className="mnc-list">
        {rows.map((a) => {
          const h = hired.find((x) => x.id === a.id);
          return (
            <li key={a.id} className={`mnc-row st-${a.state}`} style={{ '--agent': colorOf(a.id) } as CSSProperties} data-agent={a.id}>
              <div className="mnc-who">
                {h && <Mark h={h} size="sm" />}
                <b>{a.name}</b>
                {h && <StatePill h={h} now={now} />}
              </div>
              <dl className="mnc-nums">
                <div><dt>{t.thBudget}</dt><dd><b>${money(a.spentUsd)} <em>/ ${money(a.budgetUsd)}</em></b></dd></div>
                <div><dt>{t.scValue}</dt><dd>{a.holds > 0 ? <b>${money(a.valueUsd)}<small>{qtyText(a.holds)} {a.coin}{a.atCost ? ` · ${t.caAtCost}` : ''}</small></b> : <b className="none">{t.scNone}</b>}</dd></div>
                <div><dt>{t.thPnl}</dt><dd>{pnlCell(a.pnlUsd, a.pnlPct, a.spentUsd)}</dd></div>
              </dl>
            </li>
          );
        })}
      </ol>
      {more > 0 && <p className="mnc-more">{t.caMore(more)}</p>}
      <dl className="mnc-nums mnc-total">
        <div><dt>{t.mdTotal(tot.count)}</dt><dd><b>${money(tot.spentUsd)} <em>/ ${money(tot.budgetUsd)}</em></b></dd></div>
        <div><dt>{t.scValue}</dt><dd><b className={tot.valueUsd > 0 ? '' : 'none'}>{tot.valueUsd > 0 ? `$${money(tot.valueUsd)}` : t.scNone}</b></dd></div>
        <div><dt>{t.thPnl}</dt><dd>{pnlCell(tot.pnlUsd, tot.pnlPct, tot.spentUsd)}</dd></div>
      </dl>
      {showVault && vault?.configured && (
        <p className="mnc-vault">
          <Icon name="shield" size={14} /><span>{t.caVault}</span>
          <b>USDT ${money(Number(vault.usdtBalance ?? 0))}</b>
          {(vault.holdings ?? []).map((x) => <b key={x.symbol}>{coinName(x.symbol)} {qtyText(Number(x.amount))}{x.valueUsdt !== undefined ? ` ($${money(Number(x.valueUsdt))})` : ''}</b>)}
          {!(vault.holdings ?? []).length && <em>{t.caVaultNoCoins}</em>}
        </p>
      )}
      {mine.demo && <p className="mnc-demo">{t.caDemoLine}</p>}
      <button className="btn sm mnc-open" onClick={onOpen}>{t.caOpen}</button>
    </div>
  );
}

type Ok = Extract<Checked, { ok: true }>;
type Step = { at: 'open' } | { at: 'no' } | { at: 'done' | 'sheet' | 'gone'; was: Ok };

export function AgentChangeCard({ change, mine, hired, vault, onApply }: {
  change: AgentChange; mine: MineSummary; hired: HiredAgent[]; vault: VaultInfo | null;
  /** Applies a checked change through the app's own functions; says whether it was saved, sent to the sheet, or no longer fits. */
  onApply: (c: Ok) => 'done' | 'sheet' | 'gone';
}) {
  const { t } = useT();
  const [step, setStep] = useState<Step>({ at: 'open' });
  const [first] = useState(() => checkChange(change, mine.agents));
  // While the card is open the difference is read from the agents as they are now; once pressed, it is kept as it was.
  const live = checkChange(change, mine.agents);
  const r: Checked = 'was' in step ? step.was : step.at === 'no' && !live.ok ? first : live;
  const act = change.action;
  const many = r.ok && r.diffs.length > 1;
  const agentOf = (id: string): MineAgent | undefined => mine.agents.find((a) => a.id === id);
  const name = r.ok ? r.diffs[0].name : agentOf(change.agent)?.name ?? '';
  const title = many && (act === 'pause' || act === 'resume') ? (act === 'pause' ? t.caAsk.pauseAll : t.caAsk.resumeAll)(r.diffs.length) : t.caAsk[act](name);
  const h = hired.find((x) => x.id === change.agent);
  const wallet = r.ok && act === 'amounts' && !!h && !!r.to && (() => { const n = editSteps(vault, h, r.to!); return n.session || n.budget; })();
  const label = (d: Diff) => (many ? d.name : t.caRow[d.what]);
  const value = (d: Diff, v: Diff['from'] | Diff['to']) => (d.what === 'state' ? t.caState[v as keyof typeof t.caState] : d.what === 'pace' ? t.caPace[v as keyof typeof t.caPace] : `$${money(v as number)}`);
  // Deleting, in one honest line: nothing is sold; with a vault what it bought stays there; on auto it stops.
  const removal = r.ok && act === 'remove' ? [t.caRemove.sells, ...(mine.demo ? [] : [t.caRemove.stay]), ...(r.notes.includes('autoStops') ? [t.caRemove.auto] : [])].join(' ') : '';
  const press = () => { if (live.ok) setStep({ at: onApply(live), was: live }); else setStep({ at: 'no' }); };
  const off = step.at === 'no' || step.at === 'gone' || !r.ok;
  return (
    <div className={`proposal agx${off ? ' off' : ''}`} role="group" aria-label={title} data-action={act}>
      <b>{title}{mine.demo && <span className="fork-badge">{t.offDemoTag}</span>}</b>
      {r.ok && <dl className="vcx-diff">{r.diffs.map((d) => <div key={`${d.id}${d.what}`}><dt>{label(d)}</dt><dd><s>{value(d, d.from)}</s> → <b>{value(d, d.to)}</b></dd></div>)}</dl>}
      {r.ok && step.at === 'open' && (act === 'remove' ? (
        <ul className="agx-notes"><li>{removal}</li><li>{t.caRemove.gone}</li></ul>
      ) : (
        <ul className="agx-notes">
          {r.notes.map((n) => (n === 'keepsCoins' || n === 'autoStops' ? null : <li key={n}>{n === 'spentOver' ? t.caNote.spentOver(money(agentOf(change.agent)?.spentUsd ?? 0)) : t.caNote[n]}</li>))}
          {/* The order waiting for an answer was sized on the old amounts: saving drops it (App.tsx applyEdit). */}
          {act === 'amounts' && h?.pending && <li>{t.r9aAskRedo}</li>}
          <li>{wallet ? t.caWallet : mine.demo ? t.caDemoBody : t.caNoTrade}</li>
        </ul>
      ))}
      {step.at === 'done' ? <p className="vcx-ok"><Icon name="check" size={14} />{t.caDone[act]}</p>
        : step.at === 'sheet' ? <p className="muted small">{t.caSheetOpen}</p>
          : step.at === 'no' ? <p className="muted small">{t.caCancelled}</p>
            : step.at === 'gone' || !r.ok ? <p className="muted small">{t.caGone}</p> : (
              <div className="proposal-act">
                <button className="btn-text" onClick={() => setStep({ at: 'no' })}>{t.cancel}</button>
                <button className={act === 'remove' ? 'btn danger' : 'btn-primary'} onClick={press}>{wallet ? t.caOpenSheet : act === 'remove' ? t.mineRemove : t.caConfirm}</button>

              </div>
            )}
    </div>
  );
}
