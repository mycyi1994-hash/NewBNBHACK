// The shell. Three screens (trade, agent market, my agents), the "My agents" bar on top of all of them,
// and one Moa conversation docked on the right of all of them. On small screens Moa slides up as a sheet.
// The agent market shows, Moa picks and explains, hired agents work:
//  - a hired agent's amounts change in one function (applyEdit): from the hire sheet's Save, or from the Confirm under a
//    change Moa proposed in the chat, which also calls the same pause, resume and delete the buttons call (applyChange)

//  - the runner below decides each hired agent's next order from its rule, and every order waits for the
//    user's OK in Moa's conversation before it goes to the vault (which enforces its limits again)
//  - pausing works from the bar without Moa or the AI
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { loadQuotes, type Quote } from './market.ts';
import { useExecutions, useHired } from './store.ts';
import { LangContext, STRINGS, initialLang, saveLang, useT, type Lang } from './i18n.ts';
import { Icon, type IconName } from './Icons.tsx';
import Trade, { type FillFocus, type ShowAgent } from './Trade.tsx';
import { lastMark } from './realFills.ts';
import { VaultMini } from './VaultCard.tsx';
import AccountButton from './Account.tsx';
import { authHeaders, logOut, useSession } from './account.ts';
import Builder, { type BuildDraft } from './Builder.tsx';
import Agents from './Agents.tsx';
import { openMarket, useMarketStart } from './marketStart.ts';
import MyAgents from './MyAgents.tsx';
import MyAgentsBar from './MyAgentsBar.tsx';
import MineDock from './MineDock.tsx';
import type { LpPlan } from './lp.ts';
import MoaFeed, { type MoaAsk, type MoaContext, type MoaInject } from './MoaFeed.tsx';
import HireSheet, { type HireTarget } from './HireSheet.tsx';
import { RemoveProvider } from './RemoveAgent.tsx';
import ComboSheet, { type ComboHire } from './ComboSheet.tsx';
import { CexStartProvider, soloTarget } from './cexStart.tsx';
import { BoardLinksProvider, type BoardLinks, type MoreRequest } from './Horizons.tsx';
import { catalogFor } from './horizons.ts';
import type { ComboPart } from './recommend.ts';
import { agentById, type Agent } from './agents.ts';
import { allAgents } from './agentsClient.ts';
import type { Asset, Every } from './intent.ts';
import type { Checked } from './chatAgents.ts';
import { editSteps } from './hireSteps.ts';
import { agentSignal, chainNote, decide, hasPaper, newId, paperFill, type HireChoice, type HiredAgent, type Signal } from './runner.ts';
import { POOL_FEE } from './fills.ts';
import { hiredName } from './hiredText.ts';
import { agentName } from './AgentCard.tsx';
import { autoList, autoPut, autoRemove, sendAgentTrade } from './moaClient.ts';
import type { VaultInfo } from './parts.tsx';
import { Modal, ToastProvider, useToast } from './ui.tsx';
import { SharedLink } from './Shared.tsx';
import { countHire, scoreHired } from './shareClient.ts';
import { linkedId } from './share.ts';
import VaultView from './VaultView.tsx';
import Trust from './Trust.tsx';
import { flyTo, go as move } from './motion.tsx';
import CexConnect from './CexConnect.tsx';

import { SHOWCASE_VAULT, agentAt, urlFor, viewAt, type Side, type View } from './routes.ts';
import { onBackForward, useBackCloses } from './backStack.ts';
import './shell.css';

/** The screen the address names: ?vault=0x… (any vault, read only; ?vault alone lists them), ?trust, or #market and the others (src/routes.ts). */
const urlView = (): View | null => viewAt(window.location.search, window.location.hash);
const NARROW = '(max-width: 1180px)';

function useQuotes() {
  const [quotes, setQuotes] = useState<Quote[]>([]);
  useEffect(() => {
    let alive = true;
    const tick = () => loadQuotes().then((q) => alive && setQuotes(q)).catch(() => undefined);
    tick();
    const t = setInterval(tick, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return quotes;
}

/**
 * The logged-in wallet's vault. A wallet that logs in for the first time has none yet: the server makes it (and pays
 * for it) once, here, without the user signing anything. Logged out, or on a server without the vault service, the
 * answer is "not configured" and the app stays a demo.
 */
function useVault() {
  const s = useSession();
  const token = s?.token;
  const [v, setV] = useState<VaultInfo | null>(null);
  /** The last read did not come back as a vault's state (no answer, or an error instead of one): for the screens that must not show it as a demo or a zero. */
  const [failed, setFailed] = useState(false);
  const [make, setMake] = useState<{ for: string; busy: boolean; error?: string } | null>(null);
  const load = useCallback(() => {
    fetch('/api/vault', { headers: authHeaders() }).then((r) => r.json()).then((j: VaultInfo) => {
      // The server no longer knows this session (it expired, or the server restarted with a new secret).
      if (token && j.signedIn === false) logOut();
      setV(j);
      setFailed(typeof j?.configured !== 'boolean');
      // One failed check (the server restarting, the network) keeps what was known instead of flipping to "demo".
    }).catch(() => { setFailed(true); setV((had) => had ?? { configured: false }); });
  }, [token]);
  useEffect(() => { setV(null); setFailed(false); load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  const create = useCallback((address: string) => {
    setMake({ for: address, busy: true });
    fetch('/api/vault/create', { method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders() }, body: '{}' })
      .then((r) => r.json()).then((j: { ok?: boolean; reason?: string; error?: string }) => { setMake({ for: address, busy: false, error: j.ok ? undefined : j.reason ?? j.error ?? 'unknown error' }); load(); })
      .catch((e: unknown) => setMake({ for: address, busy: false, error: e instanceof Error ? e.message : String(e) }));
  }, [load]);
  const address = s?.address;
  useEffect(() => {
    if (address && v?.signedIn && v.service && !v.configured && make?.for !== address) create(address);
  }, [address, v, make, create]);
  const mine = make && make.for === address ? make : null;
  const vault: VaultInfo | null = v && !v.configured && mine ? { ...v, making: mine.busy, makeError: mine.error } : v;
  return { vault, vaultFailed: failed, reloadVault: load, retryVault: () => { if (address) create(address); } };
}

/** A clock that ticks, so time-based states ("bought today", "next buy") move on their own. */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}


/* ---------- shell ---------- */

function Sidebar({ view, go, hired, vault, onOpenHired, onVault }: { view: View; go: (v: View) => void; hired: HiredAgent[]; vault: VaultInfo | null; onOpenHired: (id: string) => void; onVault: () => void }) {
  const { t, lang, setLang } = useT();
  const item = (label: string, v: View, icon: IconName, more?: 'chevron' | 'down') => (
    <button className={`nav-item${view === v ? ' active' : ''}`} onClick={() => go(v)} aria-current={view === v ? 'page' : undefined} data-tip={label} data-fly={v}>
      <span className="nav-icon"><Icon name={icon} size={18} /></span>
      <span className="nav-text">{label}</span>
      {more && <span className={`nav-more ${more}`} aria-hidden><Icon name="chevron" size={16} /></span>}
    </button>
  );
  return (
    <aside className="sidebar">
      <div className="brand"><span className="orb sm" aria-hidden /><span className="nav-text">moa</span></div>
      {item(t.navTrade, 'trade', 'chart', 'chevron')}
      {item(t.navAgents, 'agents', 'market')}
      {item(t.navBuild, 'build', 'plus')}
      {item(t.navMine, 'mine', 'bot', hired.length ? 'down' : 'chevron')}
      {hired.length > 0 && (
        <div className="nav-sub">
          {hired.slice(0, 4).map((h) => <button key={h.id} className="nav-subitem" onClick={() => onOpenHired(h.id)}>{hiredName(t, h)}</button>)}
          <button className="nav-all" onClick={() => go('mine')}>{t.navAll} →</button>
        </div>
      )}
      <div className="sidebar-foot">
        <button className={`nav-item${view === 'trust' ? ' active' : ''}`} onClick={() => go('trust')} data-tip={t.navTrust}>
          <span className="nav-icon"><Icon name="info" size={18} /></span>
          <span className="nav-text">{t.navTrust}</span>
        </button>
        <VaultMini vault={vault} onOpen={onVault} active={view === 'vault'} />
        <button className="nav-item" onClick={() => setLang(lang === 'en' ? 'ko' : 'en')} data-tip={t.langLabel}>
          <span className="nav-icon"><Icon name="globe" size={18} /></span>
          <span className="nav-text">{t.langLabel}</span>
        </button>
      </div>
    </aside>
  );
}

function TabBar({ view, go, count, asks, onMoa, onMore }: { view: View; go: (v: View) => void; count: number; asks: number; onMoa: () => void; onMore: () => void }) {
  const { t } = useT();
  const tab = (label: string, v: View, icon: IconName, badge?: number) => (
    <button className={`tab${view === v ? ' on' : ''}`} onClick={() => go(v)} aria-current={view === v ? 'page' : undefined} data-fly={v}>
      <span className="tab-icon"><Icon name={icon} /></span>{label}{badge ? <span className="nav-badge">{badge}</span> : null}
    </button>
  );
  // "More" holds what the sidebar has and the tab bar has no room for: make an agent, fees and risks, the vault, the language.
  const more = view === 'build' || view === 'trust' || view === 'vault';
  return (
    <nav className="tabbar" aria-label="Main">
      {tab(t.navTrade, 'trade', 'chart')}
      {tab(t.navAgents, 'agents', 'market')}
      {tab(t.navMine, 'mine', 'bot', count)}
      <button className={`tab tab-more${more ? ' on' : ''}`} onClick={onMore} aria-haspopup="dialog" data-tab="more">
        <span className="tab-icon"><Icon name="menu" /></span>{t.navMore}
      </button>
      <button className="tab" onClick={onMoa} aria-label={t.openMoa}>
        <span className="tab-icon"><span className="orb sm" /></span>{t.navMoa}{asks ? <span className="nav-badge ask">{asks}</span> : null}
      </button>
    </nav>
  );
}

/** The phone's "More" sheet: the sidebar's other doors. */
function MoreSheet({ vault, onGo, onVault, onClose }: { vault: VaultInfo | null; onGo: (v: View) => void; onVault: () => void; onClose: () => void }) {
  const { t, lang, setLang } = useT();
  const row = (icon: IconName, label: string, act: () => void, sub?: string) => (
    <li><button type="button" className="more-row" onClick={() => { onClose(); act(); }}><span className="more-ic" aria-hidden><Icon name={icon} size={18} /></span><span className="more-text"><b>{label}</b>{sub && <small>{sub}</small>}</span><Icon name="chevron" size={16} /></button></li>
  );
  return (
    <Modal title={t.moreTitle} onClose={onClose} actions={<button className="btn-text" onClick={onClose}>{t.close}</button>}>
      <ul className="more-list">
        {row('plus', t.navBuild, () => onGo('build'))}
        {row('info', t.navTrust, () => onGo('trust'))}
        {row('shield', vault?.configured ? t.moreVaultMine : t.moreVault, onVault, vault?.configured ? undefined : t.promiseVault)}
      </ul>
      <div className="more-lang" role="group" aria-label={t.moreLang}>
        <span><Icon name="globe" size={16} />{t.moreLang}</span>
        <span className="seg">
          <button type="button" className={lang === 'ko' ? 'on' : ''} aria-pressed={lang === 'ko'} onClick={() => setLang('ko')}>한국어</button>
          <button type="button" className={lang === 'en' ? 'on' : ''} aria-pressed={lang === 'en'} onClick={() => setLang('en')}>English</button>
        </span>
      </div>
    </Modal>
  );
}

/** What Moa does, in one line, where the trade screen begins; and the door to a real vault to look inside and test. */
function PromiseLine({ onVault, className = '' }: { onVault: () => void; className?: string }) {
  const { t } = useT();
  return (
    <p className={`promise ${className}`}>
      <span className="promise-text">{t.promise}</span>
      <button type="button" className="promise-vault" onClick={onVault}><Icon name="shield" size={13} />{t.promiseVault}</button>
    </p>
  );
}

function Topbar({ title, lead, vault, onMenu, onReload, onRetryVault }: { title: string; lead?: ReactNode; vault: VaultInfo | null; onMenu: () => void; onReload: () => void; onRetryVault: () => void }) {
  return (
    <header className="topbar">
      <div className="topbar-title">
        <button className="menu-btn desktop-only" onClick={onMenu} aria-label="Menu"><Icon name="menuFold" size={18} /></button>
        <span className="brand mobile-only"><span className="orb sm" aria-hidden /> moa</span>
        {lead ?? <span className="desktop-only">{title}</span>}
      </div>
      <div className="topbar-right">
        <AccountButton vault={vault} onReload={onReload} onRetryVault={onRetryVault} />
      </div>
    </header>
  );
}

function Shell() {
  const { t } = useT();
  const toast = useToast();
  const [view, setView] = useState<View>(() => urlView() ?? 'trade');
  const quotes = useQuotes();
  const { vault, vaultFailed, reloadVault, retryVault } = useVault();
  const { hired, add, update, remove } = useHired();
  const { execs, record } = useExecutions();
  const now = useNow(30_000);
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [agentsFailed, setAgentsFailed] = useState(false);
  /** When the market's list was scored (the server's cache time), for "5분 전 기준". */
  const [agentsAt, setAgentsAt] = useState<number | null>(null);
  const [extra, setExtra] = useState<Record<string, Agent>>({});
  const [tradeCtx, setTradeCtx] = useState<MoaContext>({ label: '' });
  const [inject, setInject] = useState<MoaInject | null>(null);
  const injectN = useRef(0);
  const [show, setShow] = useState<ShowAgent | null>(null);
  const [build, setBuild] = useState<BuildDraft | null>(null);
  const buildN = useRef(0);
  /** Open the builder: empty, on the coin on screen, with a sentence to read, or on a saved agent. */
  const openBuilder = (x: Omit<BuildDraft, 'n'> = {}) => { setBuild({ ...x, n: ++buildN.current }); go('build'); if (window.matchMedia(NARROW).matches) setMoaOpen(false); };
  const showN = useRef(0);
  // "See its last trade on the chart" from My agents: the trade screen opens that coin's chart at that trade.
  const [fillFocus, setFillFocus] = useState<FillFocus | null>(null);
  const focusN = useRef(0);
  const openFill = (id: string) => {
    const h = hiredRef.current.find((x) => x.id === id), m = h && lastMark(h);
    if (!h || !m) return;
    setFillFocus({ asset: h.asset, at: m.at, id: m.id, n: ++focusN.current });
    go('trade');
    if (window.matchMedia(NARROW).matches) setMoaOpen(false);
  };
  const [sheet, setSheet] = useState<HireTarget | null>(null);
  // The recommended mix: its own sheet, and (on a vault that needs the wallet per agent) the parts still to hire one by one.
  const [combo, setCombo] = useState<ComboPart[] | null>(null);
  const [queue, setQueue] = useState<{ rest: ComboHire[]; of: number } | null>(null);
  // "더 보러가기" under the chart: what the market was last asked to open on (horizon, coin, side), until the market
  // is opened plainly again. The market page takes it as its start filter (see `onMore` below).
  const [marketAsk, setMarketAsk] = useState<MoreRequest | null>(null);
  // A share link (/?agent=<id>) opens that shared agent's card over whatever screen is first.
  const [linked, setLinked] = useState<string | null>(() => linkedId(window.location.search));
  const closeLink = () => { setLinked(null); try { window.history.replaceState(null, '', window.location.pathname + window.location.hash); } catch { /* the address stays */ } };
  // The liquidity studio's plan: the HSKSwap screen edits it, Moa fills it from the conversation. Null when closed.
  const [lp, setLp] = useState<LpPlan | null>(null);
  const [moaOpen, setMoaOpen] = useState(false);
  // On a small screen the chat is a sheet over the page: the browser's Back closes it first.
  useBackCloses(moaOpen && window.matchMedia(NARROW).matches, () => setMoaOpen(false));
  const [navMini, setNavMini] = useState(false);
  const [sending, setSending] = useState<Set<string>>(new Set());
  const sendingRef = useRef(sending); sendingRef.current = sending;
  const hiredRef = useRef(hired); hiredRef.current = hired;
  const quotesRef = useRef(quotes); quotesRef.current = quotes;
  const vaultRef = useRef(vault); vaultRef.current = vault;

  /**
   * The market's "자세히" opened one agent on the trade screen: the market stays mounted (hidden) with its tab, filters
   * and list, and its scroll is kept, until the person goes back to it (✕ on that agent, or the browser's Back) or
   * goes somewhere else. `pushed`: this app put the trade screen's entry on the history, so Back returns to the market.
   */
  const [back, setBack] = useState<{ id: string; y: number; pushed: boolean } | null>(null);
  const backRef = useRef(back); backRef.current = back;
  const [moreOpen, setMoreOpen] = useState(false);
  /** Changes when the address changes the page on screen without changing the screen (one vault to another). */
  const [, setAddrN] = useState(0);

  // Leaving the trade screen forgets its market, so coming back never reports the one from the visit before.
  // Every move is a step in the browser's history (#trade, #market, #mine, #build, ?vault=…), so Back and Forward move
  // between screens and a reload lands on the screen that was open. `from: 'pop'` is the browser moving: nothing is pushed.
  const go = (v: View, how: { vault?: string; from?: 'pop'; keepBack?: boolean } = {}) => {
    if (v !== 'trade') setTradeCtx({ label: '' });
    // The market opens plain unless "더 보러가기" asks for a horizon and coin right after this (onMore).
    if (v === 'agents') setMarketAsk(null);
    let pushed = false;
    if (how.from !== 'pop') {
      const url = urlFor(v, window.location, how.vault);
      if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        try { window.history.pushState({ moa: v }, '', url); pushed = true; } catch { /* the address stays */ }
      }
    }
    // Back on the market that opened an agent: it is still there as it was left, at the same scroll.
    const was = backRef.current;
    const y = v === 'agents' && was ? was.y : 0;
    // The kept market is let go in the same update that changes the screen: letting it go a frame earlier unmounted it
    // (the screen changes inside a view transition), and it came back on its first tab with its filters reset.
    const letGo = !how.keepBack && !!was && v !== 'trade';
    setAddrN((n) => n + 1);
    // On a phone the chat sheet does not stay over the screen the person moved to.
    if (window.matchMedia(NARROW).matches) setMoaOpen(false);
    // The screens cross-fade briefly (motion.tsx); going to the screen already open is not a move.
    restoreY.current = y > 0 ? y : null;
    if (v === view) { if (letGo) setBack(null); window.scrollTo(0, y); return pushed; }
    move(() => { setView(v); if (letGo) setBack(null); window.scrollTo(0, y); }, { scope: 'screen' });
    return pushed;
  };
  const goRef = useRef(go); goRef.current = go;
  // Back on the market at the scroll it was left at: applied once the market is on screen again, over the next frames
  // (the screen change runs through a view transition, and the page is only that tall once the market is laid out).
  const restoreY = useRef<number | null>(null);
  useEffect(() => {
    const y = restoreY.current;
    if (y === null || view !== 'agents') return;
    restoreY.current = null;
    let n = 0, raf = 0, held = 0;
    const put = () => {
      if (Math.abs(window.scrollY - y) > 1) { window.scrollTo(0, y); held = 0; } else held++;
      if (++n < 40 && held < 6) raf = requestAnimationFrame(put);
    };
    put();
    // A scroll by the person ends it at once.
    const stop = () => cancelAnimationFrame(raf);
    window.addEventListener('wheel', stop, { passive: true, once: true });
    window.addEventListener('touchstart', stop, { passive: true, once: true });
    return () => { cancelAnimationFrame(raf); window.removeEventListener('wheel', stop); window.removeEventListener('touchstart', stop); };
  }, [view]);
  // The browser's Back and Forward: the screen the address names now (src/backStack.ts first lets an open sheet take a
  // Back). Forward onto a step a sheet had (its sheet now closed) changes nothing. An address with one agent
  // (#trade?agent=…) opens that agent again.
  useEffect(() => onBackForward(() => {
    if ((window.history.state as Record<string, unknown> | null)?.moaSheet) return;
    const v = urlView() ?? 'trade';
    const deep = v === 'trade' ? agentAt(window.location.hash) : null;
    if (deep) openDeepRef.current(deep);
    else goRef.current(v, { from: 'pop' });
  }), []);
  /** The sidebar's vault: one's own vault page when logged in with one, else the real vault Moa's agent trades from. */
  const openVault = () => go('vault', { vault: vault?.configured && vault.vault ? vault.vault : SHOWCASE_VAULT });
  // The agent market opened from elsewhere on a tab, with a filter (`openMarket` in src/marketStart.ts).
  const marketStart = useMarketStart(() => go('agents'));
  const tell = (x: MoaAsk) => setInject({ ...x, n: ++injectN.current });
  const attention = () => { if (window.matchMedia(NARROW).matches) setMoaOpen(true); };
  /** Opening the liquidity studio also starts Moa's walk-through; closing it ends the plan. */
  const openLp = (p: LpPlan | null) => { setLp((had) => { if (p && !had) setTimeout(() => tell({ kind: 'lp' }), 0); return p; }); };

  // Agent scores for the market, Moa's picks and the runner. Refreshed every 10 minutes so live signals move.
  const [agentsTry, setAgentsTry] = useState(0);
  useEffect(() => {
    let alive = true;
    setAgentsFailed(false);
    const load = () => allAgents().then((x) => { if (alive) { setAgents(x.agents); setAgentsAt(x.at); setAgentsFailed(false); } }, () => { if (alive) setAgentsFailed(true); });
    load();
    const x = setInterval(load, 10 * 60_000);
    return () => { alive = false; clearInterval(x); };
  }, [agentsTry]);

  // Hired agents that are not in the market listing (e.g. hired from the tiles of a spot market) load on their own.
  const missing = hired.flatMap((h) => (h.source.type === 'market' && !agents?.some((a) => a.id === (h.source as { agentId: string }).agentId) ? [h.source.agentId] : []));
  const missingKey = [...new Set(missing)].sort().join(',');
  useEffect(() => {
    if (!missingKey) return;
    let alive = true;
    // A shared agent is not in this browser's own store: it is scored from the rule its hire carries.
    const byId = (id: string) => agentById(id).then((a) => a ?? scoreHired(hiredRef.current.find((h) => h.source.type === 'market' && h.source.agentId === id)));
    const load = () => Promise.all(missingKey.split(',').map((id) => byId(id).catch(() => null))).then((xs) => {
      if (alive) setExtra((cur) => { const next = { ...cur }; for (const a of xs) if (a) next[a.id] = a; return next; });
    });
    void load();
    const x = setInterval(load, 10 * 60_000);
    return () => { alive = false; clearInterval(x); };
  }, [missingKey]);

  const agentFor = (id: string) => agents?.find((a) => a.id === id) ?? extra[id];
  const signalOf = (h: HiredAgent): Signal | undefined => {
    if (h.source.type === 'custom') return { kind: 'custom', price: quotes.find((q) => q.asset === h.asset)?.pool };
    const a = agentFor(h.source.agentId);
    if (!a) return undefined;
    // Moa AI asks for nothing until the server's AI is on and has set a target.
    if (a.ai && a.target === undefined) return undefined;
    return agentSignal(a, h);
  };
  const maxTradeUsd = vault?.configured && vault.maxTradeUsdt ? Number(vault.maxTradeUsdt) : undefined;
  // What is left of the vault's daily limit: an agent filling its budget asks no slice the vault would refuse for it.
  const dayLeftUsd = vault?.configured && vault.remainingTodayUsdt !== undefined ? Number(vault.remainingTodayUsdt) : undefined;

  // The runner: while the app is open, each hired agent's rule decides its next order. Orders only wait for an answer.
  useEffect(() => {
    const at = Date.now();
    for (const h of hired) {
      if (h.mode === 'auto' || h.venue === 'cex') continue;   // the server runs these, app open or not (an exchange agent is never run from here: this loop asks the vault)
      const s = signalOf(h);
      if (!s) continue;
      const d = decide(h, s, at, { maxTradeUsd, dayLeftUsd });
      if (d.type === 'order') {
        const order = { ...d.order, id: newId(), at };
        update(h.id, (x) => (x.pending || x.paused ? x : { ...x, pending: order, declined: undefined, log: [...x.log, { at, k: 'asked', order }] }));
      } else if (d.type === 'skip') {
        update(h.id, (x) => (x.lastRunAt !== h.lastRunAt ? x : { ...x, lastRunAt: at, log: [...x.log, { at, k: 'skipped', why: d.why }] }));
      } else if (d.type === 'cancel') {
        update(h.id, (x) => (x.pending && !sendingRef.current.has(x.pending.id) ? { ...x, pending: undefined, log: [...x.log, { at, k: 'expired', orderId: x.pending.id }] } : x));
      } else if (d.clearDeclined) {
        update(h.id, (x) => ({ ...x, declined: undefined }));
      }
    }
  }, [hired, agents, extra, quotes, now, maxTradeUsd, dayLeftUsd]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The user said yes: send this one order to the vault and record exactly what came back. */
  const approve = async (id: string, orderId: string) => {
    const h = hiredRef.current.find((x) => x.id === id);
    const o = h?.pending;
    if (!h || !o || o.id !== orderId || sendingRef.current.has(orderId)) return;
    if (h.venue === 'cex') return;   // an exchange agent's orders are the server's alone; nothing of it goes to the vault
    setSending((cur) => new Set(cur).add(orderId));
    const amount = o.side === 'buy' ? o.usd ?? 0 : o.qty ?? 0;
    const enName = h.source.type === 'market' ? agentName(STRINGS.en, h.source) : STRINGS.en.customName(h.asset);
    // Demo (no vault: not logged in, or this server has no vault service): the answer is recorded, nothing is sent.
    const demo = !vaultRef.current?.configured;
    const r = demo ? { ok: false as const, reason: 'No vault is connected (demo).' } : await sendAgentTrade({ asset: h.asset, side: o.side, amount, note: chainNote(enName, o.why, 'ask', o.journal?.hash), shared: h.shared?.id, agent: h.id });
    const at = Date.now();
    // Demo (round 10): the approved order is recorded as a "모의" fill at the pool price read now, so the position and
    // its result show; with no price read, nothing is filled and the record says it was not sent, as before.
    const paper = demo ? paperFill(h, o, quotesRef.current.find((q) => q.asset === h.asset)?.pool, at, POOL_FEE) : undefined;
    const position = h.source.type === 'market' && h.source.kind === 'position';
    const key = 'key' in o.why ? o.why.key : undefined;
    update(id, (x) => {
      const base = { ...x, pending: x.pending?.id === orderId ? undefined : x.pending, fired: key && !x.fired.includes(key) ? [...x.fired, key] : x.fired };
      if (r.ok) {
        const fill = { at, side: o.side, usd: Number(o.side === 'buy' ? r.amountIn : r.amountOut), qty: Number(o.side === 'buy' ? r.amountOut : r.amountIn), txHash: r.txHash, explorerUrl: r.explorerUrl };
        return { ...base, fills: [...x.fills, fill], lastRunAt: o.side === 'buy' ? at : x.lastRunAt, log: [...x.log, { at, k: 'filled', orderId, fill }] };
      }
      if (paper) return { ...base, fills: [...x.fills, paper], lastRunAt: o.side === 'buy' ? at : x.lastRunAt, log: [...x.log, { at, k: 'filled', orderId, fill: paper }] };
      return { ...base, declined: position ? o.side : x.declined, lastRunAt: position || o.side === 'sell' ? x.lastRunAt : at, log: [...x.log, { at, k: 'failed', orderId, reason: r.reason, demo }] };
    });
    setSending((cur) => { const next = new Set(cur); next.delete(orderId); return next; });
    reloadVault();
  };

  // A real vault is connected now: the demo's "모의" fills are not in it, so they leave the books (their lines stay in
  // the record, marked "모의"), and every agent starts from what the vault really holds for it.
  const real = !!vault?.configured;
  useEffect(() => {
    if (!real) return;
    for (const h of hiredRef.current) if (hasPaper(h)) update(h.id, (x) => ({ ...x, fills: x.fills.filter((f) => !f.paper) }));
  }, [real, hired.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const decline = (id: string, orderId: string) => update(id, (x) => {
    const o = x.pending;
    if (!o || o.id !== orderId || sendingRef.current.has(orderId)) return x;
    const at = Date.now();
    const position = x.source.type === 'market' && x.source.kind === 'position';
    const key = 'key' in o.why ? o.why.key : undefined;
    return {
      ...x, pending: undefined, declined: position ? o.side : x.declined, lastRunAt: position || o.side === 'sell' ? x.lastRunAt : at,
      fired: key ? [...x.fired, key] : x.fired, log: [...x.log, { at, k: 'declined', orderId }],
    };
  });

  const pauseLocal = (id: string) => update(id, (x) => {
    if (x.paused) return x;
    const at = Date.now();
    const drop = x.pending && !sendingRef.current.has(x.pending.id) ? x.pending : undefined;
    return { ...x, paused: true, pending: drop ? undefined : x.pending, log: [...x.log, ...(drop ? [{ at, k: 'expired' as const, orderId: drop.id }] : []), { at, k: 'paused' }] };
  });
  const resumeLocal = (id: string) => update(id, (x) => (x.paused ? { ...x, paused: false, pausedWhy: undefined, declined: undefined, log: [...x.log, { at: Date.now(), k: 'resumed' }] } : x));

  /* ----- agents that work on their own: the server holds them, this browser shows them ----- */
  const session = useSession();
  /** Tell the server about an auto agent (new, new amounts, paused or resumed). If it refuses, the agent goes back to asking. */
  const pushAuto = (h: HiredAgent) => {
    void autoPut(h).then((r) => {
      if (r.ok) return;
      // An exchange agent cannot fall back to asking (asking is for vault orders): it is paused, and says so.
      if (h.venue === 'cex') { update(h.id, (x) => (x.paused ? x : { ...x, paused: true, log: [...x.log, { at: Date.now(), k: 'paused' }] })); toast(t.cwAutoFailed, 'info'); return; }
      update(h.id, (x) => ({ ...x, mode: 'ask' }));
      toast(r.why === 'noVault' || r.why === 'login' ? t.hsAutoLogin : t.autoFailed, 'info');
    });
  };
  const autoOf = (id: string) => { const h = hiredRef.current.find((x) => x.id === id); return h?.mode === 'auto' ? h : undefined; };
  // Every change of state says so in one toast (pause, resume, new amounts, a hire), the same pattern everywhere.
  const nameOf = (id: string) => { const h = hiredRef.current.find((x) => x.id === id); return h ? hiredName(t, h) : ''; };
  const pause = (id: string) => { const a = autoOf(id), was = hiredRef.current.find((x) => x.id === id); pauseLocal(id); if (a) pushAuto({ ...a, paused: true }); if (was && !was.paused) toast(t.tsPaused(nameOf(id))); };
  const resume = (id: string) => { const a = autoOf(id), was = hiredRef.current.find((x) => x.id === id); resumeLocal(id); if (a) pushAuto({ ...a, paused: false }); if (was?.paused) toast(t.tsResumed(nameOf(id))); };
  const removeHired = (id: string) => { if (autoOf(id)) void autoRemove(id); remove(id); };
  const token = session?.token;
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const pull = () => void autoList().then((list) => {
      if (!alive || !list) return;
      for (const s of list) {
        const local = hiredRef.current.find((x) => x.id === s.id);
        if (!local) { add(s); continue; }
        if (local.mode !== 'auto') continue;
        if (s.fills.length === local.fills.length && s.log.length === local.log.length && s.paused === local.paused) continue;
        update(s.id, () => s);
        if (s.fills.length > local.fills.length) { toast(t.autoFilled(hiredName(t, s))); tell({ kind: 'status', hiredId: s.id }); }
      }
      // An auto agent the server does not have yet (hired a moment ago, or the server lost its file): send it.
      for (const l of hiredRef.current) if (l.mode === 'auto' && !list.some((s) => s.id === l.id)) void autoPut(l);
    });
    pull();
    const x = setInterval(pull, 30_000);
    return () => { alive = false; clearInterval(x); };
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * A hired agent's new amounts (and way of working), saved. The one path for it: the hire sheet's Save calls this,
   * and so does the Confirm under a change Moa proposed in the chat.
   */
  const applyEdit = (hired: HiredAgent, choice: HireChoice) => {
    const at = Date.now();
    const v = { perBuyUsd: choice.perBuyUsd, budgetUsd: choice.budgetUsd };
    const mode = choice.mode;
    const from = { perBuyUsd: hired.perBuyUsd, budgetUsd: hired.budgetUsd };
    const was = hired.mode;
    // An order still waiting for an answer was sized on the old amounts: it is dropped (and the agent asks again on the
    // new ones at its next look), never left asking for a buy the new budget does not allow.
    const resized = v.perBuyUsd !== from.perBuyUsd || v.budgetUsd !== from.budgetUsd;
    update(hired.id, (x) => {
      const drop = x.pending && !sendingRef.current.has(x.pending.id) && (mode === 'auto' || resized) ? x.pending : undefined;
      return { ...x, ...v, mode, pending: drop ? undefined : x.pending, log: [...x.log, ...(drop ? [{ at, k: 'expired' as const, orderId: drop.id }] : []), { at, k: 'changed', from, to: v }] };
    });
    if (mode === 'auto') pushAuto({ ...hired, ...v, mode, pending: undefined });
    // Back to asking: the server lets go of it, and what it did there comes home with it.
    else if (was === 'auto') void autoRemove(hired.id).then((last) => { if (last) update(last.id, (x) => ({ ...last, ...v, mode: 'ask', paused: x.paused })); });
    tell({ kind: 'hired', hiredId: hired.id, changed: { from, to: v } });
    toast(t.tsChanged(hiredName(t, hired)));
  };
  /** How often a plan made in the chat buys. Market agents have no such setting (chatAgents.ts refuses it for them). */
  const setPace = (hired: HiredAgent, every: Every) => {
    if (hired.source.type !== 'custom') return;
    const steps = hired.source.plan.steps;
    const acc = steps.find((s) => s.kind === 'accumulate' && s.asset === hired.asset);
    if (!acc || acc.kind !== 'accumulate') return;
    const source = { ...hired.source, plan: { ...hired.source.plan, steps: steps.map((s) => (s === acc ? { ...acc, every } : s)) } };
    update(hired.id, (x) => ({ ...x, source, log: [...x.log, { at: Date.now(), k: 'paced', from: acc.every ?? 'day', to: every }] }));
    if (hired.mode === 'auto') pushAuto({ ...hired, source });
    tell({ kind: 'status', hiredId: hired.id });
  };
  /**
   * The Confirm under a change Moa proposed (already checked against the agents as they are, chatAgents.ts). It calls
   * what the buttons on "My agents" call: pause, resume, delete (removeHired), and the sheet's save. Amounts the vault
   * also keeps on chain are not saved from here: the sheet opens on them, because only there the owner's wallet is
   * asked. No trade is sent, and deleting sells nothing.
   */
  const applyChange = (c: Extract<Checked, { ok: true }>): 'done' | 'sheet' | 'gone' => {
    if (c.change.action === 'pause' || c.change.action === 'resume') { c.diffs.forEach((d) => (c.change.action === 'pause' ? pause(d.id) : resume(d.id))); return 'done'; }
    const h = hiredRef.current.find((x) => x.id === c.change.agent);
    if (!h) return 'gone';
    if (c.change.action === 'remove') { removeHired(h.id); return 'done'; }

    if (c.change.action === 'pace') { setPace(h, c.change.every); return 'done'; }
    if (!c.to) return 'gone';
    const need = editSteps(vaultRef.current, h, c.to);
    if (need.session || need.budget) { setSheet({ kind: 'edit', hired: h, to: c.to }); return 'sheet'; }
    applyEdit(h, { ...c.to, mode: h.mode });
    return 'done';
  };

  /**
   * A market agent becomes a hired agent: the only place one is created. The hire sheet's button calls it for one
   * agent, and the mix's sheet for each of its parts. `quiet`: the caller says it once for all of them.
   * `choice.venue === 'cex'` (the hire sheet's exchange mode) makes it an agent on the HashKey exchange: the same
   * record with `venue: 'cex'`, always on auto, run by the server with the owner's own exchange key.
   */
  const hireAgent = (a: Agent, choice: HireChoice, quiet = false): HiredAgent => {
    const at = Date.now();
    const v = { perBuyUsd: choice.perBuyUsd, budgetUsd: choice.budgetUsd };
    setExtra((cur) => ({ ...cur, [a.id]: a }));
    const h: HiredAgent = { id: choice.id ?? newId(), createdAt: at, source: { type: 'market', agentId: a.id, kind: a.kind, rule: a.rule, base: a.base }, asset: a.base as Asset, ...v, mode: choice.mode, ...(choice.venue === 'cex' ? { venue: 'cex' as const } : {}), spec: a.made, paused: false, fired: [], fills: [], log: [{ at, k: 'hired', to: v }] };
    // Someone else's agent: who made it and their fee travel with it, and the server counts the hire.
    if (a.shared) { h.shared = { id: a.shared.id, creator: a.shared.creator, ...(a.shared.nick ? { nick: a.shared.nick } : {}), feeBps: a.shared.feeBps }; if (session) void countHire(a.shared.id); }
    add(h);
    if (choice.mode === 'auto') pushAuto(h);
    if (!quiet) { toast(t.hiredSay(hiredName(t, h))); tell({ kind: 'hired', hiredId: h.id }); }
    return h;
  };
  /** The agent's mark travels from the sheet to where "My agents" lives (sidebar, or the tab on a phone). */
  const flyHome = () => flyTo(document.querySelector('.modal .hire-who .face, .modal .hire-ai .aip-badge, .modal .mixs-part .face'), [...document.querySelectorAll('[data-fly="mine"]')].find((el) => el.getClientRects().length > 0) ?? null);

  /** The hire sheet's button: a new agent through hireAgent (or a plan made in the chat); an edit through applyEdit. */
  const confirmSheet = (choice: HireChoice) => {
    if (!sheet) return;
    const at = Date.now();
    const v = { perBuyUsd: choice.perBuyUsd, budgetUsd: choice.budgetUsd };
    const mode = choice.mode;
    if (sheet.kind === 'edit') {
      applyEdit(sheet.hired, choice);
    } else if (sheet.kind === 'agent') {
      flyHome();
      hireAgent(sheet.agent, choice);
    } else {
      const first = sheet.plan.steps.find((s) => 'asset' in s) as { asset?: Asset } | undefined;
      const h: HiredAgent = { id: choice.id ?? newId(), createdAt: at, source: { type: 'custom', goal: sheet.goal, plan: sheet.plan }, asset: first?.asset ?? 'HSK', ...v, mode, paused: false, fired: [], fills: [], log: [{ at, k: 'hired', to: v }] };
      add(h);
      flyHome();
      if (mode === 'auto') pushAuto(h);
      toast(t.hiredSay(hiredName(t, h)));
      tell({ kind: 'hired', hiredId: h.id });
    }
    // A mix being hired one by one: the next part's sheet opens, with its share of the budget.
    const next = sheet.kind === 'agent' ? queue?.rest[0] : undefined;
    if (queue && next) { setQueue({ ...queue, rest: queue.rest.slice(1) }); setSheet({ kind: 'agent', agent: next.part.agent, budgetUsd: next.amounts.budgetUsd }); return; }
    setQueue(null);
    setSheet(null);
  };
  /** The hire sheet closed without a yes. In the middle of a mix, the parts not hired yet are let go, and it says how far it got. */
  const closeSheet = () => {
    if (queue) { toast(t.cbStopped(queue.of - queue.rest.length - 1, queue.of), 'info'); setQueue(null); }
    setSheet(null);
  };

  /** The mix's Confirm: every part through hireAgent, each asking first; said once. */
  const hireCombo = (hires: ComboHire[]) => {
    flyHome();
    const made = hires.map(({ part, amounts }) => hireAgent(part.agent, { ...amounts, mode: 'ask' }, true));
    setCombo(null);
    toast(t.cbDone(made.length));
    tell({ kind: 'note', text: t.cbSaid(made.map((h) => hiredName(t, h)).join(', ')) });
  };
  /** The mix on a vault that asks the wallet per agent: the ordinary hire sheet for each part in turn. */
  const hireComboOneByOne = (hires: ComboHire[]) => {
    setCombo(null);
    const [first, ...rest] = hires;
    if (!first) return;
    setQueue({ rest, of: hires.length });
    setSheet({ kind: 'agent', agent: first.part.agent, budgetUsd: first.amounts.budgetUsd });
  };
  /**
   * "더 보러가기" under the chart: go to the agent market and keep what was asked for. The market page is to open on
   * it: `marketAsk` is `{ horizon, coin, side }`, for the `Agents` component's start filter (`startFilter={marketAsk}`
   * with its marketplace tab), also when that page is already on screen. Until the page takes it, the link opens the
   * market as it is.
   */
  const onMore = (ask: MoreRequest) => {
    // The market page opens on its marketplace tab with this filter (src/marketStart.ts); `marketAsk` records the ask.
    openMarket({ tab: 'market', filter: { horizon: ask.horizon, coin: ask.coin, venue: ask.side } });
    setMarketAsk(ask);
    if (window.matchMedia(NARROW).matches) setMoaOpen(false);
  };
  const board: BoardLinks = {
    more: onMore,
    count: (ask) => (agents ? catalogFor(agents, ask.side, ask.coin, ask.horizon).length : undefined),
    combo: setCombo,
  };

  // The chat's chip names the page on screen (the vault and the risks page used to say "내 에이전트").
  const ctx: MoaContext = view === 'trade' ? tradeCtx : { label: { agents: t.ctxMarket, build: t.ctxBuild, mine: t.ctxMine, vault: t.vvTitle, trust: t.trTitle }[view] };
  const asks = hired.filter((h) => h.pending).length;
  const title = { trade: t.navTrade, agents: t.agTitle, build: t.navBuild, mine: t.mineTitle, vault: t.vvTitle, trust: t.trTitle }[view];
  const askMoaAbout = (a: Agent) => tell({ kind: 'agent', agent: a });
  // "See the backtest" from Moa's card or the agent market: the trade screen opens that agent on its own chart.
  const openBacktest = (a: Agent, side?: Side) => {
    setShow({ agent: a, n: ++showN.current, ...(side ? { venue: side } : {}) });
    // From the market: it stays as it is, and closing this agent goes back to it (with the browser's Back when this
    // app put the step on the history).
    const fromMarket = view === 'agents', y = window.scrollY;
    const pushed = go('trade', { keepBack: true });
    setBack(fromMarket ? { id: a.id, y, pushed } : null);
    if (window.matchMedia(NARROW).matches) setMoaOpen(false);
  };
  const backToMarket = () => { if (back?.pushed) window.history.back(); else go('agents'); };
  /**
   * An address that names one agent (#trade?agent=<id>, src/routes.ts): a reload, a link, or Forward after closing it.
   * The agent is looked up in the market's list (or scored here when it is not listed, e.g. one made in this browser)
   * and opened on the side the address says. From Forward over the market, closing it goes back to the market again.
   */
  const [deep, setDeep] = useState<{ id: string; side: Side } | null>(() => agentAt(window.location.hash));
  const openDeep = (d: { id: string; side: Side }) => {
    if (view !== 'trade') {
      const fromMarket = view === 'agents', y = window.scrollY;
      goRef.current('trade', { from: 'pop', keepBack: true });
      setBack(fromMarket ? { id: d.id, y, pushed: true } : null);
    }
    setDeep(d);
  };
  const openDeepRef = useRef(openDeep); openDeepRef.current = openDeep;
  useEffect(() => {
    if (!deep || (!agents && !agentsFailed)) return;
    let alive = true;
    const listed = agents?.find((a) => a.id === deep.id) ?? extra[deep.id];
    void (listed ? Promise.resolve(listed) : agentById(deep.id).catch(() => null)).then((a) => {
      if (!alive) return;
      setDeep(null);
      if (a) setShow({ agent: a, n: ++showN.current, venue: deep.side });
    });
    return () => { alive = false; };
  }, [deep, agents, agentsFailed]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <RemoveProvider hired={hired} onRemove={removeHired}>
    <CexStartProvider onHire={(a) => setSheet({ kind: 'agent', agent: a })} onCombo={setCombo} onStartOnExchange={(req) => setSheet({ kind: 'agent', agent: req.agent, venue: req.venue })}>
    <BoardLinksProvider value={board}>
    <div className={`app${moaOpen ? ' moa-open' : ''}${navMini ? ' nav-mini' : ''}`}>
      <Sidebar view={view} go={go} hired={hired} vault={vault} onOpenHired={(id) => tell({ kind: 'status', hiredId: id })} onVault={openVault} />
      {/* data-market-ask: what "더 보러가기" asked the market to open on (side:coin:horizon), while the market is on screen. */}
      <main className="main" data-market-ask={view === 'agents' && marketAsk ? `${marketAsk.side}:${marketAsk.coin}:${marketAsk.horizon}` : undefined}>
        <Topbar title={title} lead={view === 'trade' ? <PromiseLine onVault={openVault} className="desktop-only" /> : undefined} vault={vault} onMenu={() => setNavMini((v) => !v)} onReload={reloadVault} onRetryVault={retryVault} />
        {view === 'trade' && <PromiseLine onVault={openVault} className="mobile-only promise-phone" />}
        {/* On the trade screen the agents have their own tab under the chart, with the numbers; elsewhere, the bar. */}
        {view !== 'trade' && <MyAgentsBar hired={hired} quotes={quotes} now={now} sending={sending}
          onOpen={(id) => tell({ kind: 'status', hiredId: id })} onPause={pause} onResume={resume} />}
        {view === 'trade' && <Trade quotes={quotes} show={show} hired={hired} focus={fillFocus} lp={{ plan: lp, setPlan: openLp, vault, say: (text) => tell({ kind: 'note', text }) }}
          mine={{ count: hired.length, asks, node: <MineDock hired={hired} quotes={quotes} vault={vault} vaultFailed={vaultFailed} now={now} sending={sending} onOpen={(id) => tell({ kind: 'status', hiredId: id })} onEdit={(id) => { const h = hired.find((x) => x.id === id); if (h) setSheet({ kind: 'edit', hired: h }); }} onPause={pause} onResume={resume} onChart={openFill} onAll={() => go('mine')} onReloadVault={reloadVault} /> }} onContext={setTradeCtx} onAsk={askMoaAbout} onBuild={(coin) => openBuilder({ coin })} onHire={(a) => setSheet({ kind: 'agent', agent: a })}
          back={back ? { id: back.id, go: backToMarket } : undefined} />}
        {/* While an agent the market opened is on the trade screen, the market stays mounted out of sight, as it was left. */}
        {(view === 'agents' || back) && <div className="screen-keep" hidden={view !== 'agents'}>
          <Agents agents={agents} at={agentsAt} failed={agentsFailed && !agents} onRetry={() => setAgentsTry((n) => n + 1)} onHire={(a) => setSheet({ kind: 'agent', agent: a })} onOpen={openBacktest} onRecommend={() => tell({ kind: 'recommend' })} onBuild={() => openBuilder({})}
            {...marketStart} onArbitrage={() => go('trade')} />
        </div>}
        {view === 'build' && <Builder draft={build} onOpen={openBacktest} onHire={(a) => setSheet({ kind: 'agent', agent: a })} />}
        {view === 'vault' && <VaultView address={new URLSearchParams(window.location.search).get('vault')} quotes={quotes} />}
        {view === 'trust' && <Trust quotes={quotes} />}
        {view === 'mine' && (
          <MyAgents hired={hired} quotes={quotes} vault={vault} execs={execs} now={now} agents={agents} agentsFailed={agentsFailed}
            onStart={(a) => setSheet({ kind: 'agent', agent: a })} onMarket={() => go('agents')} onBuild={() => openBuilder({})}
            onEdit={(id) => { const h = hired.find((x) => x.id === id); if (h) setSheet({ kind: 'edit', hired: h }); }}
            onPause={pause} onResume={resume} onOpen={(id) => tell({ kind: 'status', hiredId: id })} onChart={openFill}
            onRecommend={() => tell({ kind: 'recommend' })} onReloadVault={reloadVault} />
        )}
      </main>
      <div className="moa-col">
        <MoaFeed lp={lp} onLp={setLp} quotes={quotes} vault={vault} inject={inject} context={ctx} agents={agents} agentsFailed={agentsFailed}
          hired={hired} sending={sending} now={now}
          onHire={setSheet} onEdit={(id) => { const h = hiredRef.current.find((x) => x.id === id); if (h) setSheet({ kind: 'edit', hired: h }); }}
          onPause={pause} onResume={resume} onApprove={(id, o) => void approve(id, o)} onDecline={decline}
          onExecuted={(x) => { record(x); reloadVault(); }} onGoto={(v) => { go(v); if (window.matchMedia(NARROW).matches) setMoaOpen(false); }} onShow={openBacktest} onBuild={(text) => openBuilder({ text, coin: tradeCtx.asset })}
          onAttention={attention} onClose={() => setMoaOpen(false)} onVaultChanged={reloadVault} onChange={applyChange} />
      </div>
      {moaOpen && <div className="moa-scrim" onClick={() => setMoaOpen(false)} aria-hidden />}
      {!moaOpen && (
        <button className="moa-fab" onClick={() => setMoaOpen(true)} aria-label={t.openMoa}>
          <span className="orb sm breathe" aria-hidden /> Moa{asks ? <span className="nav-badge ask">{asks}</span> : null}
        </button>
      )}
      <TabBar view={view} go={go} count={hired.length} asks={asks} onMoa={() => setMoaOpen((v) => !v)} onMore={() => { setMoaOpen(false); setMoreOpen(true); }} />
      {moreOpen && <MoreSheet vault={vault} onGo={(v) => go(v)} onVault={openVault} onClose={() => setMoreOpen(false)} />}
      {linked && !sheet && <SharedLink id={linked} onClose={closeLink} onOpen={(a) => { closeLink(); openBacktest(a); }} onHire={(a) => { closeLink(); setSheet({ kind: 'agent', agent: a }); }} />}
      {sheet && <HireSheet key={sheet.kind === 'agent' ? `${sheet.agent.id}${sheet.venue ?? ''}` : sheet.kind} target={sheet} vault={vault} onClose={closeSheet} onConfirm={confirmSheet} onReloadVault={reloadVault} />}
      {combo && !sheet && <ComboSheet parts={combo} vault={vault} onClose={() => setCombo(null)} onConfirm={hireCombo} onOneByOne={hireComboOneByOne} />}
    </div>
    </BoardLinksProvider>
    </CexStartProvider>
    </RemoveProvider>
  );
}

export default function App() {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const setLang = (l: Lang) => { setLangState(l); saveLang(l); };
  const t = STRINGS[lang];
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  return (
    <LangContext.Provider value={{ lang, t, setLang }}>
      <ToastProvider>
        {/* ?cexcard: the exchange-key card alone, for its screen tests (tests/ui/cex.test.mjs) */}
        {new URLSearchParams(window.location.search).has('cexcard') ? <main className="cex-solo"><CexConnect /></main>
          /* ?cexstart=arb2:ETH: the exchange start flow alone, for its screen tests (tests/ui/cexstart.test.mjs) */
          : soloTarget(new URLSearchParams(window.location.search).get('cexstart')) ? <CexStartProvider open={soloTarget(new URLSearchParams(window.location.search).get('cexstart'))!} onHire={() => undefined} onCombo={() => undefined}><main className="cex-solo" /></CexStartProvider>
          : <Shell />}
      </ToastProvider>
    </LangContext.Provider>
  );
}
