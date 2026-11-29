// Step 2 of the exchange start flow (src/cexStart.tsx) on a server whose owner has switched exchange orders on.
// Top to bottom, in the order a person has to take them:
//   1. the beta notice: these orders have never been run against the real exchange. Always there, never dismissed.
//   2. the wallet's own switch: off until turned on here, with its two limits (per order, per day; the defaults and
//      the most they may be come from the server) and what today's orders have used.
//   3. the start itself, once the wallet is on:
//        an agent      "거래소에서 시작" hands over to the app, which opens the hire sheet in its exchange mode;
//        arbitrage     an amount → a preview of exactly what would be sent → one Confirm → what happened;
//        the carry     the same for opening, and "닫기" when Moa has one open; only where the perpetual is on;
//        the mix       cannot start here in one go, and says so.
//   4. the record of this wallet's exchange orders, on request.
// Every order that moves money runs from a single-use ticket: the preview IS the ticket (server/cexTrade.ts), so what
// is confirmed is what was shown. An outcome the exchange did not report is shown as not confirmed, with what to look
// at over there: never as failed, never as done.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { DexOffer, type CexStatus, type CexStepProps } from './cexStart.tsx';
import * as api from './cexTrade.ts';
import type { ArbEdge, ArbResult, CarryCloseResult, CarryOpenResult, CexAsset, CexOrder, CexOrders, CexPreview, CexTicket, CexTradeWhy, Refused, VaultLeg } from './cexTrade.ts';
import { money, qtyText } from './hiredText.ts';
import { useT, type Lang, type Strings } from './i18n.ts';
import { Icon } from './Icons.tsx';
import { WaitDots } from './motion.tsx';

const when = (ms: number, lang: Lang) => new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ms);
/** A share as a percentage with its sign: 0.0242 → "+2.42%". */
const pc = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(2)}%`;
/** One refusal in a sentence, with the exchange's own code when it gave one. */
export const whyText = (t: Strings, why: CexTradeWhy, code?: string) => `${t.cwWhy[why] ?? t.cwWhy.other}${code ? t.cwWhyCode(code) : ''}`;
const AMOUNT = /^\d+(\.\d{1,2})?$/;

/* ---------- 2. the wallet's own switch ---------- */

function WalletSwitch({ status, onReload }: { status: CexStatus & { mine: NonNullable<CexStatus['mine']> }; onReload: () => void }) {
  const { t, lang } = useT();
  const m = status.mine, hard = status.hardMax;
  const [order, setOrder] = useState(String(m.maxOrderUsd));
  const [day, setDay] = useState(String(m.maxDayUsd));
  const [busy, setBusy] = useState<'on' | 'off' | 'save' | null>(null);
  const [fail, setFail] = useState<CexTradeWhy | null>(null);
  // Off: the limits are part of turning it on. On: they fold away behind one button, so the start is what is seen.
  const [edit, setEdit] = useState(false);
  const showCaps = !m.on || edit;
  useEffect(() => { setOrder(String(m.maxOrderUsd)); setDay(String(m.maxDayUsd)); }, [m.maxOrderUsd, m.maxDayUsd]);
  const inRange = (v: string, max: number | undefined) => AMOUNT.test(v) && Number(v) >= 1 && (max === undefined || Number(v) <= max);
  const ok = inRange(order, hard?.orderUsd) && inRange(day, hard?.dayUsd);
  const changed = Number(order) !== m.maxOrderUsd || Number(day) !== m.maxDayUsd;
  const send = async (what: 'on' | 'off' | 'save') => {
    if (busy) return;
    setBusy(what); setFail(null);
    const r = await api.setTrading(what !== 'off', what === 'off' ? {} : { maxOrderUsd: Number(order), maxDayUsd: Number(day) });
    setBusy(null);
    if (!r.ok) setFail(r.why);
    onReload();
  };
  const field = (id: string, label: string, value: string, set: (v: string) => void, max: number | undefined) => (
    <label className="cs-cap" htmlFor={id}>
      <span>{label}{max !== undefined && <small>{t.cwMax(money(max))}</small>}</span>
      <span className="fund-input sm"><input id={id} inputMode="decimal" autoComplete="off" value={value} onChange={(e) => set(e.target.value.trim())} aria-invalid={!inRange(value, max)} disabled={!!busy} /><span>USD</span></span>
    </label>
  );
  return (
    <section className="cs-wallet" data-on={m.on} aria-label={t.cwSwitch}>
      <header>
        <b>{t.cwSwitch}</b>
        <span className={`cs-pill${m.on ? ' on' : ''}`}>{m.on ? t.cwOn : t.cwOff}</span>
        <button type="button" role="switch" aria-checked={m.on} aria-label={t.cwSwitch} className={`switch${m.on ? ' on' : ''}`} disabled={!!busy || (!m.on && !ok)} onClick={() => void send(m.on ? 'off' : 'on')}><i /></button>
      </header>
      <p className="cs-wallet-line">{m.on ? `${m.onAt ? `${t.cwOnLine(when(m.onAt, lang))} ` : ''}${t.cwUsed(money(m.usedTodayUsd), money(m.maxDayUsd))}` : t.cwOffLine}</p>
      {showCaps && <div className="cs-caps">
        {field('cs-cap-order', t.cwPerOrder, order, setOrder, hard?.orderUsd)}
        {field('cs-cap-day', t.cwPerDay, day, setDay, hard?.dayUsd)}
      </div>}
      {!showCaps && <p className="cs-caps-now">{t.cwCapsNow(money(m.maxOrderUsd), money(m.maxDayUsd))}</p>}
      {showCaps && !ok && <p className="cs-warn" role="alert">{t.cwCapsBad(hard ? money(hard.orderUsd) : '…', hard ? money(hard.dayUsd) : '…')}</p>}
      {fail && <p className="cs-warn" role="alert">{whyText(t, fail)}</p>}
      <div className="cs-wallet-act">
        {m.on
          ? <>{edit
            ? <button type="button" className="btn cs-caps-save" disabled={!ok || !changed || !!busy} onClick={() => void send('save')}>{busy === 'save' ? <>{t.cwSaving}<WaitDots /></> : t.cwSaveCaps}</button>
            : <button type="button" className="btn-text cs-caps-edit" onClick={() => setEdit(true)}>{t.cwEditCaps}</button>}
            <button type="button" className="btn-text cs-turn-off" disabled={!!busy} onClick={() => void send('off')}>{t.cwTurnOff}</button></>
          : <button type="button" className="btn-primary cs-turn-on" disabled={!ok || !!busy} onClick={() => void send('on')}>{busy === 'on' ? <>{t.cwSaving}<WaitDots /></> : t.cwTurnOn}</button>}
      </div>
    </section>
  );
}

/* ---------- 3. arbitrage and the carry: amount → preview → confirm → what happened ---------- */

type Kind = 'arb' | 'carryOpen' | 'carryClose';
type Outcome = ArbResult | CarryOpenResult | CarryCloseResult;
type Stage =
  | { at: 'form' }
  | { at: 'asking' }
  | { at: 'refused'; why: CexTradeWhy; code?: string; edge?: ArbEdge; sent?: boolean }
  | { at: 'preview'; ticket: CexTicket; preview: CexPreview }
  | { at: 'sending'; ticket: CexTicket; preview: CexPreview }
  | { at: 'result'; out: Outcome };

/** The lines of a preview: exactly what will be sent, in order, and what happens if the second leg fails. */
function PreviewLines({ kind, asset, usd, p }: { kind: Kind; asset: CexAsset; usd: number; p: CexPreview }) {
  const { t } = useT();
  if (kind === 'arb') return (
    <ol className="cs-pv-lines">
      <li data-leg="exchange"><b>{t.cwPvSell(p.symbol, p.qty, p.limit)}</b><small>{t.cwPvLast(p.last)}</small></li>
      <li data-leg="vault"><b>{t.cwPvBuy(asset, p.vaultUsd !== undefined ? money(p.vaultUsd) : '…')}</b></li>
      {p.edge && <li data-leg="edge" className="cs-pv-edge">{t.cwPvEdge(pc(p.edge.net), pc(p.edge.margin).replace('+', ''))}</li>}
      <li className="cs-pv-note">{t.cwPvHeld}</li>
      <li className="cs-pv-note">{t.cwPvStands}</li>
    </ol>
  );
  if (kind === 'carryOpen') return (
    <ol className="cs-pv-lines">
      <li data-leg="vault"><b>{t.cwPvCarryBuy(money(usd), asset)}</b></li>
      <li data-leg="exchange"><b>{t.cwPvCarryShort(p.symbol, p.qty, p.limit)}</b><small>{t.cwPvCarryNote} {t.cwPvLast(p.last)}</small></li>
      <li className="cs-pv-note">{t.cwPvCarryStands}</li>
    </ol>
  );
  return (
    <ol className="cs-pv-lines">
      <li data-leg="exchange"><b>{t.cwPvCloseShort(p.symbol, p.qty, p.limit)}</b><small>{t.cwPvLast(p.last)}</small></li>
      <li data-leg="vault"><b>{t.cwPvCloseSell(asset)}</b></li>
      <li className="cs-pv-note">{t.cwPvCloseStands}</li>
    </ol>
  );
}

/** The order numbers a person can look up at the exchange, and the vault's transaction when there is one. */
function Proof({ order, vault }: { order?: CexOrder; vault?: VaultLeg }) {
  const { t } = useT();
  if (!order && !(vault && vault.ok)) return null;
  return (
    <ul className="cs-proof">
      {order && <li data-k="order">{t.cwOrderNo(order.id)}</li>}
      {order?.orderId && <li data-k="exchange">{t.cwExchangeNo(order.orderId)}</li>}
      {vault?.ok && <li data-k="vault"><a href={vault.explorerUrl} target="_blank" rel="noreferrer">{t.cwVaultTx} ↗</a></li>}
    </ul>
  );
}

/** What happened, in plain words, for every state an action can end in. */
export function resultWords(t: Strings, kind: Kind, asset: CexAsset, out: Outcome): { tone: 'done' | 'half' | 'none' | 'unknown' | 'refused'; head: string; text: string; more?: string; order?: CexOrder; vault?: VaultLeg } {
  if (out.state === 'refused') {
    const sent = !!out.order?.sent;
    return { tone: 'refused', head: sent ? t.cwRefusedByExchange : t.cwRefusedHead, text: whyText(t, out.why, out.code), order: sent ? out.order : undefined, vault: 'vault' in out ? out.vault : undefined, more: 'vault' in out && out.vault && !out.vault.ok ? t.cwVaultSaid(out.vault.reason) : undefined };
  }
  const q = (v: string | undefined) => (v !== undefined ? qtyText(Number(v)) : '?');
  if (kind === 'arb') {
    const o = out as Exclude<ArbResult, Refused>;
    if (o.state === 'both') return { tone: 'done', head: t.cwDone, text: t.cwArbBoth(q(o.sell.filledQty), asset, money(o.sell.filledUsd ?? 0), money(Number(o.vault.amountIn))), order: o.sell, vault: o.vault };
    if (o.state === 'exchangeOnly') return { tone: 'half', head: t.cwPartly, text: t.cwArbHalf(q(o.sell.filledQty), asset, money(o.sell.filledUsd ?? 0)), more: t.cwVaultSaid(o.vault.reason), order: o.sell };
    if (o.state === 'unfilled') return { tone: 'none', head: t.cwNothing, text: t.cwArbUnfilled, order: o.sell };
    return { tone: 'unknown', head: t.cwUnknownHead, text: t.cwArbUnknown, order: o.sell };
  }
  if (kind === 'carryOpen') {
    const o = out as Exclude<CarryOpenResult, Refused>;
    const bought = q(o.vault.amountOut);
    if (o.state === 'both') return { tone: 'done', head: t.cwDone, text: t.cwCarryBoth(bought, asset, o.contracts), more: o.unhedgedQty > 1e-9 ? t.cwCarryUnhedged(qtyText(o.unhedgedQty), asset) : undefined, order: o.short, vault: o.vault };
    if (o.state === 'vaultOnly') return { tone: 'half', head: t.cwPartly, text: t.cwCarryVaultOnly(bought, asset), more: o.short.why ? whyText(t, o.short.why, o.short.code) : undefined, order: o.short.sent ? o.short : undefined, vault: o.vault };
    return { tone: 'unknown', head: t.cwUnknownHead, text: t.cwCarryUnknown(bought, asset), order: o.short, vault: o.vault };
  }
  const o = out as Exclude<CarryCloseResult, Refused>;
  if (o.state === 'both') return { tone: 'done', head: t.cwDone, text: t.cwCloseBoth(o.contracts, q(o.vault.amountIn), asset), order: o.close, vault: o.vault };
  if (o.state === 'perpOnly') return { tone: 'half', head: t.cwPartly, text: t.cwCloseHalf(o.contracts), more: t.cwVaultSaid(o.vault.reason), order: o.close };
  if (o.state === 'unfilled') return { tone: 'none', head: t.cwNothing, text: t.cwCloseUnfilled, order: o.close };
  return { tone: 'unknown', head: t.cwUnknownHead, text: t.cwCloseUnknown, order: o.close };
}

/** One action: the amount (except to close), the preview, the one Confirm, and what happened. */
function Action({ kind, asset, maxUsd, onDone }: { kind: Kind; asset: CexAsset; maxUsd: number; onDone: () => void }) {
  const { t } = useT();
  const [usdText, setUsdText] = useState(String(Math.min(20, maxUsd)));
  const [stage, setStage] = useState<Stage>({ at: 'form' });
  const usd = Number(usdText);
  const amountOk = kind === 'carryClose' || (AMOUNT.test(usdText) && usd > 0 && usd <= maxUsd);
  const preview = async () => {
    if (!amountOk) return;
    setStage({ at: 'asking' });
    const r = await api.propose(kind === 'carryClose' ? { kind, asset } : { kind, asset, usd });
    if (r.ok && r.ticket.preview) setStage({ at: 'preview', ticket: r.ticket, preview: r.ticket.preview });
    else if (r.ok) setStage({ at: 'refused', why: 'other' });
    else setStage({ at: 'refused', why: r.why, code: r.code, ...('edge' in r && r.edge ? { edge: r.edge } : {}) });
  };
  const confirm = async (ticket: CexTicket, p: CexPreview) => {
    setStage({ at: 'sending', ticket, preview: p });
    const out = await (kind === 'arb' ? api.arb(ticket.token) : kind === 'carryOpen' ? api.carryOpen(ticket.token) : api.carryClose(ticket.token));
    setStage({ at: 'result', out });
    onDone();
  };
  const again = <button type="button" className="btn-text cs-again" onClick={() => setStage({ at: 'form' })}>{t.cwAgain}</button>;

  if (stage.at === 'result') {
    const w = resultWords(t, kind, asset, stage.out);
    return (
      <div className="cs-result" data-kind={kind} data-state={stage.out.state} data-tone={w.tone} role="status">
        <b className="cs-result-head">{w.head}</b>
        <p>{w.text}</p>
        {w.more && <p className="cs-result-more">{w.more}</p>}
        <Proof order={w.order} vault={w.vault} />
        {again}
      </div>
    );
  }
  if (stage.at === 'preview' || stage.at === 'sending') {
    const busy = stage.at === 'sending';
    return (
      <div className="cs-pv" data-kind={kind}>
        <b className="cs-pv-head">{t.cwPvHead}</b>
        <PreviewLines kind={kind} asset={asset} usd={usd} p={stage.preview} />
        <small className="cs-pv-five">{t.cwFiveMin}</small>
        <div className="cs-pv-act">
          <button type="button" className="btn-text cs-again" disabled={busy} onClick={() => setStage({ at: 'form' })}>{t.cwAgain}</button>
          <button type="button" className="btn-primary cs-confirm" disabled={busy} onClick={() => void confirm(stage.ticket, stage.preview)}>{busy ? <>{t.cwSending}<WaitDots /></> : t.cwConfirm}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="cs-form" data-kind={kind}>
      {kind !== 'carryClose' && (
        <label className="cs-cap" htmlFor={`cs-amount-${kind}`}>
          <span>{t.cwAmount}<small>{t.cwAmountMax(money(maxUsd))}</small></span>
          <span className="fund-input sm"><input id={`cs-amount-${kind}`} inputMode="decimal" autoComplete="off" value={usdText} onChange={(e) => setUsdText(e.target.value.trim())} aria-invalid={!amountOk} disabled={stage.at === 'asking'} /><span>USD</span></span>
        </label>
      )}
      <button type="button" className={`${kind === 'carryClose' ? 'btn' : 'btn-primary'} cs-preview`} data-kind={kind} disabled={!amountOk || stage.at === 'asking'} onClick={() => void preview()}>
        {stage.at === 'asking' ? <>{t.cwReading}<WaitDots /></> : kind === 'carryClose' ? t.cwCarryClose : t.cwPreview}
      </button>
      {stage.at === 'refused' && (
        <div className="cs-refused" role="alert" data-why={stage.why}>
          <b>{t.cwRefusedHead}</b>
          <p>{whyText(t, stage.why, stage.code)}</p>
          {stage.edge && <p className="cs-result-more">{t.cwPvEdge(pc(stage.edge.net), pc(stage.edge.margin).replace('+', ''))}</p>}
        </div>
      )}
    </div>
  );
}

/* ---------- 4. the record ---------- */

function OrdersLog({ tick }: { tick: number }) {
  const { t, lang } = useT();
  const [log, setLog] = useState<CexOrders | 'fail' | null>(null);
  useEffect(() => {
    let alive = true;
    void api.orders().then((r) => { if (alive) setLog('orders' in r ? r : 'fail'); });
    return () => { alive = false; };
  }, [tick]);
  if (log === null) return <div className="cs-log" aria-busy><div className="skel-block" style={{ height: 48 }} /></div>;
  if (log === 'fail') return <div className="cs-log"><p className="cs-log-none">{t.cwLogFail}</p></div>;
  if (!log.orders.length) return <div className="cs-log"><p className="cs-log-none">{t.cwLogNone}</p></div>;
  return (
    <ol className="cs-log" aria-label={t.cwLog}>
      {log.orders.slice(0, 20).map((o) => (
        <li key={o.id} data-state={o.state}>
          <time>{when(o.at, lang)}</time>
          <b>{o.symbol} · {t.cwLogSide[o.side]}</b>
          <span className={`cs-log-st ${o.state}`}>{o.state === 'refused' && o.sent ? t.cwLogState.refusedSent : t.cwLogState[o.state]}</span>
          <small>{o.state === 'filled' && o.filledQty ? t.cwLogFilled(o.filledQty, o.avgPrice ?? o.price ?? '?') : o.why ? whyText(t, o.why, o.code) : o.state === 'unknown' ? t.cwOrderNo(o.id) : ''}</small>
        </li>
      ))}
    </ol>
  );
}

/* ---------- the step ---------- */

export function CexOnStep({ target, status, onDex, onDexCombo, onStartOnExchange, onReload }: CexStepProps) {
  const { t } = useT();
  const [tick, setTick] = useState(0);
  const [showLog, setShowLog] = useState(false);
  // The carry Moa has open for this coin (its own record), read with the wallet on: it decides whether "닫기" is offered.
  const [carry, setCarry] = useState<number | undefined>(undefined);
  // Once a close was offered it stays on screen for this sheet, so its result is not swept away when the count reads zero.
  const [closing, setClosing] = useState(false);
  const on = !!status?.mine?.on;
  const asset = target.kind === 'carry' || target.kind === 'arb2' ? (target.asset as CexAsset) : undefined;
  useEffect(() => {
    if (target.kind !== 'carry' || !on) return;
    let alive = true;
    void api.orders().then((r) => { if (!alive || !('orders' in r)) return; const n = r.carry[target.asset as CexAsset] ?? 0; setCarry(n); if (n >= 1) setClosing(true); });
    return () => { alive = false; };
  }, [target, on, tick]);
  const done = useCallback(() => { setTick((n) => n + 1); onReload?.(); }, [onReload]);
  const beta = (
    <div className="cs-beta" role="note">
      <Icon name="shield" size={20} />
      <div><b>{t.cwBetaHead}</b><p>{t.cwBeta}</p></div>
    </div>
  );

  let body: ReactNode;
  if (!status) body = <p className="cs-warn" role="alert">{t.cwUnread}</p>;
  else if (!status.connected) body = <p className="cs-warn" role="alert">{t.cwNeedKey}</p>;
  else if (!status.mine) body = <p className="cs-warn" role="alert">{t.cwUnread}</p>;
  else {
    const m = status.mine;
    const room = Math.max(0, Math.min(m.maxOrderUsd, m.maxDayUsd - m.usedTodayUsd));
    body = <>
      <WalletSwitch status={{ ...status, mine: m }} onReload={() => onReload?.()} />
      {m.on && target.kind === 'agent' && (
        <div className="cs-start">
          <button type="button" className="btn-primary cs-go" onClick={() => onStartOnExchange?.({ kind: 'agent', agent: target.agent, venue: 'cex' })}>{t.cwAgentGo}</button>
          <small>{t.cwAgentSub}</small>
        </div>
      )}
      {m.on && target.kind === 'combo' && <p className="cs-lead">{t.cwComboNo}</p>}
      {m.on && target.kind === 'arb2' && asset && <>
        <p className="cs-lead">{t.cwArbLead}</p>
        <Action kind="arb" asset={asset} maxUsd={room} onDone={done} />
      </>}
      {m.on && target.kind === 'carry' && asset && (status.futures !== 'on'
        ? <p className="cs-lead cs-futures-off" role="status">{t.cwFuturesOff}</p>
        : <>
          <p className="cs-lead">{t.cwCarryLead}</p>
          {closing && (
            <div className="cs-open-carry" data-contracts={carry ?? 0}>
              {carry !== undefined && carry >= 1 && <p>{t.cwCarryOpenNow(carry, asset)}</p>}
              <Action kind="carryClose" asset={asset} maxUsd={room} onDone={done} />
            </div>
          )}
          <Action kind="carryOpen" asset={asset} maxUsd={room} onDone={done} />
        </>)}
    </>;
  }
  return (
    <div className="cs-two" data-trading="on" data-wallet={on ? 'on' : 'off'}>
      {beta}
      {body}
      {/* What works without the exchange stays one press away. */}
      {(target.kind === 'agent' || target.kind === 'combo') && <DexOffer target={target} onDex={onDex} onDexCombo={onDexCombo} quiet />}
      {status?.connected && (
        <div className="cs-logbox">
          <button type="button" className="btn-text cs-log-btn" aria-expanded={showLog} onClick={() => setShowLog((v) => !v)}><Icon name="list" size={16} />{showLog ? t.cwLogHide : t.cwLog}</button>
          {showLog && <OrdersLog tick={tick} />}
        </div>
      )}
    </div>
  );
}
