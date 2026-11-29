// "My agents" under the chart: every agent the user hired, as one compact card each that reads
// "agent · what it is doing · spent of its budget · what it holds · what it made". The total comes first, with the
// warning when the budgets ask for more than the vault holds, so both are seen without scrolling. The same place an
// exchange shows positions, so the answer to "how are mine doing" is on the trade screen itself.
import { useT } from './i18n.ts';
import type { Quote } from './market.ts';
import type { VaultInfo } from './parts.tsx';
import { Icon } from './Icons.tsx';
import { Face, pct } from './AgentCard.tsx';
import { book, pnl, statusOf, type HiredAgent } from './runner.ts';
import { hiredName, money, qtyText, signedMoney, statusText } from './hiredText.ts';
import { useRemoveAsk } from './RemoveAgent.tsx';

const cls = (v: number | undefined) => (v === undefined ? '' : v > 0.004 ? 'pos' : v < -0.004 ? 'neg' : '');

export default function MineDock({ hired, quotes, vault, now, sending, onOpen, onEdit, onPause, onResume }: {
  hired: HiredAgent[]; quotes: Quote[]; vault: VaultInfo | null; now: number; sending: Set<string>;
  onOpen: (id: string) => void; onEdit: (id: string) => void; onPause: (id: string) => void; onResume: (id: string) => void;
}) {
  const { t } = useT();
  const askRemove = useRemoveAsk();
  const rows = hired.map((h) => {
    const b = book(h);
    const price = quotes.find((q) => q.asset === h.asset)?.pool;
    return { h, b, st: statusOf(h, now), value: b.qty > 0 && price !== undefined ? b.qty * price : undefined, gain: pnl(h, price) };
  });
  const sum = rows.reduce((s, r) => ({
    spent: s.spent + r.b.spent, budget: s.budget + r.h.budgetUsd, value: s.value + (r.value ?? 0),
    gain: s.gain + (r.gain ?? 0), left: s.left + (r.h.paused ? 0 : Math.max(0, r.h.budgetUsd - r.b.spent)),
  }), { spent: 0, budget: 0, value: 0, gain: 0, left: 0 });
  const traded = rows.some((r) => r.gain !== undefined);
  // What the agents may still spend against what the vault holds: a budget is a promise only if the USDT is there.
  const usdt = vault?.configured ? Number(vault.usdtBalance ?? 0) : undefined;
  const short = usdt !== undefined && sum.left > usdt + 0.005;

  return (
    <div className="md">
      {/* The total first: it is the answer to "how are mine doing", and the warning under it is the next thing to do. */}
      <div className="md-foot" role="group" aria-label={t.mdTotal(rows.length)}>
        <b className="md-foot-title">{t.mdTotal(rows.length)}</b>
        <dl className="md-facts">
          <div className="md-budget"><dt>{t.thBudget}</dt><dd>${money(sum.spent)} <em>/ ${money(sum.budget)}</em></dd></div>
          {traded || sum.value > 0 ? <>
            <div className="md-num"><dt>{t.scValue}</dt><dd>{sum.value > 0 ? `$${money(sum.value)}` : t.scNone}</dd></div>
            <div className="md-num"><dt>{t.thPnl}</dt><dd className={traded ? cls(sum.gain) : 'none'}>{traded ? signedMoney(sum.gain) : t.scNone}</dd></div>
          </> : <div className="md-num"><dt>{t.scValue} · {t.thPnl}</dt><dd className="none">{t.pfNoTrade}</dd></div>}
          {usdt !== undefined && <div className="md-num"><dt>{t.mineVault}</dt><dd>${money(usdt)} <em>USDT</em></dd></div>}
        </dl>
      </div>
      {short && (
        <p className="md-warn" role="status">
          <Icon name="shield" size={16} />
          <span><b>{t.mdShortLead(money(sum.left - usdt!))}</b> {t.mdShortDo}<small>{t.mdShortWhy(money(sum.left), money(usdt!))}</small></span>
        </p>
      )}
      <ol className="md-list" aria-label={t.navMine}>
        {rows.map(({ h, b, st, value, gain }) => {
          const busy = !!h.pending && sending.has(h.pending.id);
          const used = h.budgetUsd > 0 ? Math.min(1, b.spent / h.budgetUsd) : 0;
          return (
            <li key={h.id} className={`md-row st-${st}`} data-hired={h.id}>
              <div className="md-who">
                {h.source.type === 'market' ? <Face rule={h.source.rule} base={h.source.base} size="sm" /> : <span className="face sm" aria-hidden><Icon name="chat" size={16} /></span>}
                <span className="md-main">
                  <button className="md-name" onClick={() => onOpen(h.id)}>{hiredName(t, h)}{h.mode === 'auto' && <span className="auto-tag">{t.autoBadge}</span>}</button>
                  <small><i className={`chip-dot ${st}`} aria-hidden /><span className="md-state">{busy ? t.stSending : statusText(t, h, now)}</span> · {h.asset} · {t.mdPer(money(h.perBuyUsd))}</small>
                </span>
                <span className="md-ctl">
                  {st === 'confirm' ? <button className="btn sm md-ask" onClick={() => onOpen(h.id)} disabled={busy}>{t.stReview}</button> : <>
                    <button className="icon-btn" onClick={() => onEdit(h.id)} aria-label={t.scEdit} data-tip={t.scEdit}><Icon name="edit" size={16} /></button>
                    {h.paused
                      ? <button className="icon-btn" onClick={() => onResume(h.id)} aria-label={t.stResume} data-tip={t.stResume}><Icon name="play" size={16} /></button>
                      : <button className="icon-btn" onClick={() => onPause(h.id)} disabled={st === 'done'} aria-label={t.stPause} data-tip={t.stPause}><Icon name="pause" size={16} /></button>}
                  </>}
                  <button className="icon-btn md-del" onClick={() => askRemove(h.id)} aria-label={t.mineRemove} data-tip={t.mineRemove}><Icon name="trash" size={16} /></button>
                </span>
              </div>
              <dl className="md-facts">
                <div className="md-budget">
                  <dt>{t.thBudget}</dt>
                  <dd>${money(b.spent)} <em>/ ${money(h.budgetUsd)}</em></dd>
                  <span className={`gauge${used >= 0.999 ? ' full' : ''}`} aria-hidden><i style={{ width: `${Math.round(used * 100)}%` }} /></span>
                </div>
                {/* Before its first trade there is nothing to value and nothing made: said once, not as two dashes. */}
                {value === undefined && gain === undefined ? <div className="md-num"><dt>{t.scValue} · {t.thPnl}</dt><dd className="none">{t.pfNoTrade}</dd></div> : <>
                  <div className="md-num"><dt>{t.scValue}</dt><dd>{value !== undefined ? <>${money(value)}<small>{qtyText(b.qty)} {h.asset}</small></> : t.scNone}</dd></div>
                  <div className="md-num"><dt>{t.thPnl}</dt><dd className={cls(gain)}>{gain !== undefined ? <>{signedMoney(gain)}{b.spent > 0 && <small>{pct(gain / b.spent)}</small>}</> : t.scNone}</dd></div>
                </>}
              </dl>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
