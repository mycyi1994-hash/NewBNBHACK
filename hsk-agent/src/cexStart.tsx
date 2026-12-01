// Starting a strategy on the HashKey exchange: the one flow behind every "시작" / "미리보기" on the CEX side (the
// columns under the chart, the agent market, the arbitrage tab). Anything may call `startCex(target)`; the sheet is
// mounted once at the app root by `CexStartProvider`, the way RemoveAgent.tsx mounts the delete confirmation.
// With the server's exchange orders OFF (the default, and production) there is no wizard (round 9): the sheet opens
// straight on one short honest page, `CexPreview`: what the strategy would do on the exchange, that orders are off on
// this server, one button for the same strategy on the DEX, and, quietly under it, that a key can still be
// connected to see the exchange balance (the key card, folded). While the switch is being read, a short wait.
// With them ON, the two steps below, as before:
//   Step 1, connect the exchange: the existing card (CexConnect.tsx), asked for here and not before. A wallet whose
//           key is already connected skips to step 2, with step 1 ticked.
//   Step 2, `CexStartStep`: what can be started. Two states, by the server's own switch (MOA_CEX_TRADING):
//           off (the default, and what production runs): the truth, as before: Moa does not send orders to the
//             exchange, so nothing starts there. One button offers what does work: the same strategy on the DEX.
//             The two exchange-only strategies have no DEX twin: two-sided arbitrage offers the spread hunter (one
//             side of it), funding offers nothing.
//           on: the beta notice, the wallet's own switch and limits, then the start itself (src/cexStep.tsx).
// The only ways out of this sheet with something started: the hire sheet's own Confirm (an agent, on either side),
// or the Confirm under a previewed order (arbitrage, carry), which runs from a single-use ticket.
//
// What every screen says about exchange orders follows ONE read of the server's switches, kept for the page:
// `cexSwitch()` / `useCexSwitch()` below (GET /api/cex/switch, no login). The wallet's own state (its key, its switch
// and limits) is read by `readCexStatus` when this sheet is open, and by nothing else on the page.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { authHeaders, useSession } from './account.ts';
import { CexOnStep } from './cexStep.tsx';
import { cexSwitch, useCexOn, useCexSwitch, type CexTradingStatus } from './cexTrade.ts';
import { agentById, type Agent } from './agents.ts';
import { agentName, Face, ruleLines } from './AgentCard.tsx';
import CexConnect from './CexConnect.tsx';
import { useT } from './i18n.ts';
import { Icon } from './Icons.tsx';
import type { Asset } from './intent.ts';
import { Tick } from './motion.tsx';
import type { ComboPart } from './recommend.ts';
import { Modal } from './ui.tsx';

/** What is being started. The first three are the shape other code calls with; `combo` is the recommended mix. */
export type CexTarget =
  | { kind: 'agent'; agent: Agent }
  | { kind: 'arb2'; asset: Asset }
  | { kind: 'carry'; asset: Asset }
  | { kind: 'combo'; parts: ComboPart[] };

/**
 * What "start on the exchange" hands over for an agent: the agent, with the venue said out loud. The app opens the
 * ordinary hire sheet in its exchange mode for it; the amounts are chosen there, and confirming hires it through the
 * app's one hire path. (Arbitrage and the carry are started and finished inside this sheet: src/cexStep.tsx.)
 */
export type CexStartRequest = { kind: 'agent'; agent: Agent; venue: 'cex' };

/** This wallet's exchange connection and trading state, as `GET /api/cex/status` says it. */
export interface CexStatus {
  connected: boolean;
  /** The key, masked, when one is connected and readable. */
  key?: string;
  /** The SERVER's switch for exchange orders. 'off' when the server does not say. */
  trading: 'off' | 'on';
  /** The perpetual's own switch on the server. 'off' when the server does not say. */
  futures: 'off' | 'on';
  /** Whether exchange orders were ever run against the real exchange. False today, and when the server does not say. */
  tradingVerified: boolean;
  /** This wallet's own switch and limits; absent when the server does not say. */
  mine?: NonNullable<CexTradingStatus['mine']>;
  /** The most a wallet may set its limits to on this server. */
  hardMax?: NonNullable<CexTradingStatus['hardMax']>;
}
/** The one place the wallet's connection is read. Null when it could not be read (logged out, or the server did not answer): not read, not "off". */
export async function readCexStatus(): Promise<CexStatus | null> {
  try {
    const r = await fetch('/api/cex/status', { headers: authHeaders(), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    const j = (await r.json()) as (Partial<CexTradingStatus> & { connected?: unknown; key?: unknown }) | null;
    if (!j || typeof j.connected !== 'boolean') return null;
    const usd = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    const m = j.mine, h = j.hardMax;
    const order = usd(m?.maxOrderUsd), day = usd(m?.maxDayUsd), hOrder = usd(h?.orderUsd), hDay = usd(h?.dayUsd);
    return {
      connected: j.connected, ...(typeof j.key === 'string' ? { key: j.key } : {}),
      trading: j.trading === 'on' ? 'on' : 'off', futures: j.futures === 'on' ? 'on' : 'off', tradingVerified: (j.tradingVerified as unknown) === true,
      ...(m && order !== null && day !== null ? { mine: { on: m.on === true, ...(typeof m.onAt === 'number' ? { onAt: m.onAt } : {}), maxOrderUsd: order, maxDayUsd: day, usedTodayUsd: typeof m.usedTodayUsd === 'number' ? m.usedTodayUsd : 0 } } : {}),
      ...(hOrder !== null && hDay !== null ? { hardMax: { orderUsd: hOrder, dayUsd: hDay } } : {}),
    };
  } catch { return null; }
}

// The server's switches (one read for the whole page) live in src/cexTrade.ts, so the key card can use them too.
export { cexSwitch, useCexOn, useCexSwitch };

let opener: ((target: CexTarget) => void) | null = null;
/** Open the start flow for a strategy on the exchange. A no-op before the app has mounted its provider. */
export function startCex(target: CexTarget): void { opener?.(target); }

/** The spread hunter for a coin, asked for when the flow offers it; `null` when it could not be read. */
function useHunter(asset: Asset | null): Agent | null | undefined {
  const [a, setA] = useState<Agent | null | undefined>(undefined);
  useEffect(() => {
    setA(undefined);
    if (!asset) return;
    let alive = true;
    agentById(`spread-${asset}`).then((x) => alive && setA(x), () => alive && setA(null));
    return () => { alive = false; };
  }, [asset]);
  return a;
}

interface StepProps {
  target: CexTarget;
  /** The connection as last read; null when it was not read. */
  status: CexStatus | null;
  /** What always works: the same agent, or the mix, on the DEX. */
  onDex: (a: Agent) => void; onDexCombo: (parts: ComboPart[]) => void;
  /** Start an agent on the exchange: the app opens its hire sheet in exchange mode. */
  onStartOnExchange?: (req: CexStartRequest) => void;
  /** Read the wallet's status again (after its switch or limits changed, or an order was sent). */
  onReload?: () => void;
}
export type CexStepProps = StepProps;

/** What works on the DEX for this target: one button and its line (or only a line when there is no DEX twin). */
export function DexOffer({ target, onDex, onDexCombo, quiet, bare }: Pick<StepProps, 'target' | 'onDex' | 'onDexCombo'> & { /** Beside a start on the exchange: the plain button, not the primary one. */ quiet?: boolean; /** No mark beside it (the preview shows the mark at its top). */ bare?: boolean }) {
  const { t } = useT();
  const hunter = useHunter(target.kind === 'arb2' ? target.asset : null);
  const cls = `${quiet ? 'b-secondary' : 'b-primary'} cs-dex`;
  // What works today, as one button; or one line that there is nothing.
  let offer: ReactNode = null;
  if (target.kind === 'agent') offer = <button className={cls} onClick={() => onDex(target.agent)}>{t.csDex}</button>;
  else if (target.kind === 'combo') offer = <button className={cls} onClick={() => onDexCombo(target.parts)}>{t.csDexCombo}</button>;
  else if (target.kind === 'arb2') offer = <button className={cls} disabled={!hunter?.runnable} onClick={() => hunter && onDex(hunter)}>{t.csHunter}</button>;
  const sub = target.kind === 'carry' ? t.csNoTwin : target.kind === 'arb2' ? (hunter !== undefined && !hunter?.runnable ? t.csHunterWait : t.csHunterSub) : t.csDexSub;
  return (
    <div className="cs-offer">
      {!bare && target.kind === 'agent' && <Face rule={target.agent.rule} base={target.agent.base} size="lg" />}
      {!bare && target.kind === 'arb2' && <Face rule="spread" base={target.asset} size="lg" />}
      <div className="cs-offer-text">{offer}<small>{sub}</small></div>
    </div>
  );
}

/** Step 2 while exchange orders are not on: the truth, and the one thing that does work. */
function NotYet(p: StepProps) {
  const { t } = useT();
  return (
    <div className="cs-two" data-trading="off">
      <div className="cs-truth" role="status">
        <b>{t.csTruthHead}</b>
        <p>{t.csTruth}</p>
      </div>
      <DexOffer {...p} />
    </div>
  );
}

/**
 * Step 2: what can be started, from the target, the server's switch and the wallet's status. Off (or not read) is
 * the state above, word for word what it always said. On is src/cexStep.tsx. "On" is the wallet's own status when
 * it was read, and the server's public switch when it was not (logged out): never a guess.
 */
export function CexStartStep(p: StepProps & { serverOn: boolean }) {
  const on = p.status ? p.status.trading === 'on' : p.serverOn;
  return on ? <CexOnStep {...p} /> : <NotYet {...p} />;
}

/**
 * The sheet with exchange orders off: what it would do there, the truth, one button for the DEX, and the key card
 * folded under it (a key still shows the exchange balance). Nothing on it starts anything on the exchange.
 */
function CexPreview({ target, slot, keyOpen, onKey, onDex, onDexCombo }: Pick<StepProps, 'target' | 'onDex' | 'onDexCombo'> & { slot: React.RefObject<HTMLDivElement | null>; keyOpen: boolean; onKey: () => void }) {
  const { t } = useT();
  const nick = (a: Agent) => a.made?.name ?? t.agNick[a.rule];
  return (
    <div className="cs-two cs-look" data-trading="off">
      <section className="cs-would">
        <small>{t.d1PvWould}</small>
        {target.kind === 'agent' && (
          <div className="cs-would-who">
            <Face rule={target.agent.rule} base={target.agent.base} size="lg" />
            <span><b>{agentName(t, target.agent)}</b><span>{target.agent.made ? ruleLines(t, target.agent)[0] : t.agPlain[target.agent.rule]}</span></span>
          </div>
        )}
        {(target.kind === 'arb2' || target.kind === 'carry') && (
          <div className="cs-would-who">
            <Face rule="spread" base={target.asset} size="lg" />
            <span><b>{t.hzCexOnly[target.kind][0]}</b><span>{t.hzCexOnly[target.kind][1]}</span></span>
          </div>
        )}
        {target.kind === 'combo' && <ul className="cs-would-parts">{target.parts.map((p) => <li key={p.role}><b>{p.share}%</b>{nick(p.agent)}</li>)}</ul>}
        {(target.kind === 'agent' || target.kind === 'combo') && <p>{target.kind === 'agent' ? t.d1PvSameRule : t.d1PvCombo}</p>}
      </section>
      <div className="cs-truth" role="status">
        <b>{t.d1PvOffHead}</b>
        <p>{t.csTruth}</p>
      </div>
      <DexOffer target={target} onDex={onDex} onDexCombo={onDexCombo} bare />
      <section className="cs-keybox">
        <p>{t.d1PvKey}</p>
        <button type="button" className="b-secondary b-sm cs-key-btn" aria-expanded={keyOpen} onClick={onKey}>{keyOpen ? t.d1PvKeyHide : t.d1PvKeyBtn}</button>
        {/* Mounted while folded, so what it knows (and what was typed) stays when it is opened and closed. */}
        <div className="cs-card" ref={slot} hidden={!keyOpen}><CexConnect /></div>
      </section>
    </div>
  );
}

function Sheet({ target, onClose, onHire, onCombo, onStartOnExchange }: { target: CexTarget; onClose: () => void; onHire: (a: Agent) => void; onCombo: (parts: ComboPart[]) => void; onStartOnExchange?: (req: CexStartRequest) => void }) {
  const { t } = useT();
  const token = useSession()?.token;
  const [step, setStep] = useState<1 | 2>(1);
  const [status, setStatus] = useState<CexStatus | null>(null);
  // The server's switch: undefined while it is read (once for the page), then off (or unreadable) or on.
  const sw = useCexSwitch();
  const serverOn = sw?.trading === 'on';
  const [keyOpen, setKeyOpen] = useState(false);
  const linked = !!status?.connected;
  // Read when the sheet opens, and again whenever the card changes state (a key connected or removed in it).
  const slot = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const turn = useRef(0);
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    let last: string | null | undefined;
    const read = () => {
      const state = el.querySelector('.cex-card')?.getAttribute('data-state');
      if (state === last) return;
      last = state;
      // The card is still asking, or mid-way through a connect: its next state is the one to read on.
      if (!token || state === 'loading' || state === 'checking') return;
      const mine = ++turn.current;
      void readCexStatus().then((s) => {
        if (mine !== turn.current) return;
        setStatus(s);
        // Already connected when the sheet opened: step 1 is done, move on. A key connected here stays on screen.
        if (first.current && s?.connected) setStep(2);
        first.current = false;
      });
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['data-state'], childList: true });
    return () => { mo.disconnect(); turn.current++; };
  }, [token, sw]);
  // After the wallet's switch or limits changed, or an order was sent: the same read again.
  const reload = useCallback(() => { const mine = ++turn.current; void readCexStatus().then((s) => { if (mine === turn.current) setStatus(s); }); }, []);
  const name = target.kind === 'agent' ? agentName(t, target.agent) : target.kind === 'combo' ? t.cbTitle : t.hzCexOnly[target.kind][0];
  const leave = (then: () => void) => { onClose(); then(); };

  // Exchange orders off (or not read yet): no steps, one honest page.
  if (sw === undefined) return <Modal title={t.d1PvTitle(name)} onClose={onClose} actions={<button className="b-secondary cs-close" onClick={onClose}>{t.csClose}</button>}><div className="cs" data-step="wait"><div className="skel-block" style={{ height: 120 }} /></div></Modal>;
  if (!serverOn) return (
    <Modal title={t.d1PvTitle(name)} onClose={onClose} actions={<button className="b-secondary cs-close" onClick={onClose}>{t.csClose}</button>}>
      <div className="cs" data-step="preview" data-kind={target.kind} data-linked={linked}>
        <CexPreview target={target} slot={slot} keyOpen={keyOpen} onKey={() => setKeyOpen((v) => !v)} onDex={(a) => leave(() => onHire(a))} onDexCombo={(parts) => leave(() => onCombo(parts))} />
      </div>
    </Modal>
  );

  return (
    <Modal title={t.csTitle(name)} onClose={onClose} actions={step === 1 ? <>
      <button className="btn-text" onClick={onClose}>{t.cancel}</button>
      <button className="btn-primary cs-next" onClick={() => setStep(2)}>{linked ? t.csNext : t.csSkip}</button>
    </> : <>
      <button className="btn-text cs-back" onClick={() => setStep(1)}>{t.csBack}</button>
      <button className="btn cs-close" onClick={onClose}>{t.csClose}</button>
    </>}>
      <div className="cs" data-step={step} data-kind={target.kind} data-linked={linked}>
        <ol className="cs-steps">
          {t.csStep.map((label, i) => (
            <li key={label} className={step === i + 1 ? 'on' : i + 1 < step ? 'done' : ''} aria-current={step === i + 1 ? 'step' : undefined}>
              <i>{i === 0 && linked ? <Tick size={12} /> : i + 1}</i>{i === 0 && linked ? t.csConnected : label}
            </li>
          ))}
        </ol>
        {/* The card stays mounted on step 2, so what it knows (and what was typed) is still there on the way back. */}
        <div className="cs-one" hidden={step !== 1}>
          <p className="cs-now" data-trading={serverOn ? 'on' : 'off'}><Icon name="info" size={16} /><span>{serverOn ? t.csNowOnlyOn : t.csNowOnly}</span></p>
          <div className="cs-card" ref={slot}><CexConnect /></div>
        </div>
        {step === 2 && <CexStartStep target={target} status={status} serverOn={serverOn} onReload={reload} onDex={(a) => leave(() => onHire(a))} onDexCombo={(parts) => leave(() => onCombo(parts))} onStartOnExchange={onStartOnExchange && ((req) => leave(() => onStartOnExchange(req)))} />}
      </div>
    </Modal>
  );
}

/**
 * Mounts the start flow once. `onHire` opens the ordinary hire sheet; `onCombo` the sheet that hires the mix;
 * `onStartOnExchange` opens the hire sheet in its exchange mode (only ever called where the server's switch is on
 * and the wallet has turned its own on).
 */
export function CexStartProvider({ onHire, onCombo, onStartOnExchange, open, children }: {
  onHire: (a: Agent) => void; onCombo: (parts: ComboPart[]) => void; onStartOnExchange?: (req: CexStartRequest) => void;
  /** Open on this target at once (the flow alone on a page, ?cexstart=, for its screen tests). */
  open?: CexTarget; children?: ReactNode;
}) {
  const [target, setTarget] = useState<CexTarget | null>(open ?? null);
  useEffect(() => { opener = setTarget; return () => { if (opener === setTarget) opener = null; }; }, []);
  // One function for the sheet's whole life: the dialog takes focus when its close handler changes, and a key is typed here.
  const close = useCallback(() => setTarget(null), []);
  return <>{children}{target && <Sheet key={target.kind === 'agent' ? target.agent.id : target.kind} target={target} onClose={close} onHire={onHire} onCombo={onCombo} onStartOnExchange={onStartOnExchange} />}</>;
}

/** `?cexstart=arb2:ETH` or `carry:BTC`: the target that page opens on, or null when it names none. */
export function soloTarget(spec: string | null): CexTarget | null {
  const [kind, asset] = (spec ?? '').split(':');
  return (kind === 'arb2' || kind === 'carry') && (asset === 'BTC' || asset === 'ETH' || asset === 'HSK') ? { kind, asset } : null;
}
