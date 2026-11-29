// Connecting a HashKey Global account with an API key: one full-width card, no props.
// What it does: the server checks the key with the exchange, keeps it sealed, and shows the account's balances
// (server/cexKeys.ts, server/cexExchange.ts). Connecting a key orders nothing. What the card says about orders
// follows the server's switch (src/cexTrade.ts `useCexOn`): off, the default, it says none are sent; on, that they are
// sent only after the wallet turns trading on itself, and that a key that should trade needs the trade permission.
// The secret goes to Moa's server once, over the wallet session, and is never sent back: after connecting, this
// component forgets what was typed and shows the key masked. Not logged in, or on a server that cannot keep a key
// safely (a demo), the fields are disabled and nothing is sent.
// The exchange's API cannot tell Moa what a key may do, so the card says which key to make instead of claiming to
// refuse others.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { authHeaders, useSession } from './account.ts';
import { useCexOn } from './cexTrade.ts';
import { useT, type Lang, type Strings } from './i18n.ts';
import { Icon } from './Icons.tsx';
import { CoinMark } from './CoinMark.tsx';
import { WaitDots } from './motion.tsx';

interface Balance { asset: string; total: string }
/** What the server says about this wallet's key (server/cexKeys.ts, CexView). The secret is never part of it. */
type View =
  | { connected: false; canStore: boolean }
  | { connected: true; canStore: boolean; unreadable: true }
  | { connected: true; canStore: boolean; unreadable?: undefined; key: string; connectedAt: number; checkedAt: number; balances: Balance[] };
type Why = keyof Strings['cxFail'] | 'other';
interface Fail { why: Why; code?: string }
type Answer = { ok: true; view: View; deleted: boolean } | ({ ok: false } & Fail);

const WHYS: Why[] = ['login', 'format', 'noStore', 'rate', 'none', 'unreadable', 'key', 'expired', 'secret', 'ip', 'clock', 'permission', 'busy', 'unreachable', 'other'];
const isView = (j: unknown): j is View => !!j && typeof (j as View).connected === 'boolean';

/** One request to /api/cex/…; whatever happens comes back as the new view or as a reason. */
async function ask(path: 'status' | 'connect' | 'refresh' | 'disconnect', body?: Record<string, string>): Promise<Answer> {
  try {
    const r = await fetch(`/api/cex/${path}`, {
      method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...authHeaders() },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000),
    });
    const j = (await r.json().catch(() => null)) as (Partial<View> & { ok?: boolean; why?: string; code?: unknown; deleted?: unknown }) | null;
    const deleted = j?.deleted === true;
    if (r.ok && isView(j)) return { ok: true, view: j, deleted };
    const why = WHYS.find((w) => w === j?.why);
    return why ? { ok: false, why, ...(typeof j?.code === 'string' ? { code: j.code } : {}) } : { ok: false, why: r.status === 401 ? 'login' : 'server' };
  } catch {
    return { ok: false, why: 'server' };
  }
}

const failText = (t: Strings, f: Fail) => (f.why === 'other' ? t.cxFailOther(f.code) : t.cxFail[f.why]);

/** The exchange's own figure, grouped by thousands and cut (never rounded up) to 8 decimals. No arithmetic on it. */
function showTotal(total: string): string {
  const [whole, frac = ''] = total.split('.');
  const cut = frac.slice(0, 8).replace(/0+$/, '');
  return `${whole.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+$)/g, ',')}${cut ? `.${cut}` : ''}`;
}
const when = (ms: number, lang: Lang) => new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ms);

export default function CexConnect() {
  const { t, lang } = useT();
  const token = useSession()?.token;
  // What is true of exchange orders on this server; while it is not read, the card says what it always said.
  const tradingOn = useCexOn();
  const truth = tradingOn ? t.cxTruthOn : t.cxTruth;
  const [view, setView] = useState<View | null>(null);
  const [load, setLoad] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [busy, setBusy] = useState<'connect' | 'refresh' | 'disconnect' | null>(null);
  const [fail, setFail] = useState<Fail | null>(null);
  const [gone, setGone] = useState(false);
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [show, setShow] = useState(false);
  /** Answers that arrive after the wallet changed belong to someone else's card and are dropped. */
  const turn = useRef(0);

  const read = useCallback(() => {
    const mine = ++turn.current;
    setLoad('loading');
    void ask('status').then((r) => {
      if (mine !== turn.current) return;
      if (r.ok) { setView(r.view); setLoad('idle'); } else if (r.why === 'login') { setView(null); setLoad('idle'); setFail(r); } else setLoad('failed');
    });
  }, []);
  // Another wallet (or none): forget everything that was typed or shown, then read that wallet's own state.
  useEffect(() => {
    turn.current++;
    setView(null); setFail(null); setGone(false); setKey(''); setSecret(''); setShow(false); setBusy(null); setLoad('idle');
    if (token) read();
  }, [token, read]);

  const act = async (what: 'connect' | 'refresh' | 'disconnect', body: Record<string, string>) => {
    if (busy) return;
    const mine = turn.current;
    setBusy(what); setFail(null); setGone(false);
    const r = await ask(what, body);
    if (mine !== turn.current) return;
    setBusy(null);
    if (!r.ok) { setFail(r); return; }
    setView(r.view);
    // What was typed is not needed again: the server has it, and the card never shows it back.
    if (what !== 'refresh') { setKey(''); setSecret(''); setShow(false); }
    // "Deleted" is said only when the server says it deleted the record.
    if (what === 'disconnect') setGone(r.deleted);
  };
  const connect = (e: FormEvent) => { e.preventDefault(); if (ready) void act('connect', { key: key.trim(), secret: secret.trim() }); };

  const loggedIn = !!token && !(fail?.why === 'login' && !view);
  const linked = loggedIn && view?.connected ? view : null;
  const demo = loggedIn && !!view && !view.canStore && !view.connected;
  const off = !loggedIn || demo || !view || !!busy;
  const ready = !off && key.trim().length > 0 && secret.trim().length > 0;
  const failLine = fail && loggedIn ? <p className="cex-fail" role="alert"><Icon name="info" size={16} /><span>{failText(t, fail)}</span></p> : null;

  return (
    <section className="cex-card" aria-label={t.cxTitle} data-state={linked ? 'connected' : !loggedIn ? 'login' : demo ? 'demo' : load === 'loading' && !view ? 'loading' : load === 'failed' && !view ? 'unread' : busy === 'connect' ? 'checking' : fail ? 'failed' : 'form'}>
      <header className="cex-head">
        <span className="cex-ic" aria-hidden><Icon name="shield" size={18} /></span>
        <div className="cex-title"><b>{t.cxTitle}</b><small>{t.cxSub}</small></div>
        {linked && !linked.unreadable && <span className="cex-on"><Icon name="check" size={14} />{t.cxConnected}</span>}
      </header>

      {linked ? (
        <div className="cex-body">
          {linked.unreadable ? (
            <p className="cex-fail" role="alert"><Icon name="info" size={16} /><span>{t.cxFail.unreadable}</span></p>
          ) : (
            <>
              <dl className="cex-facts">
                <div><dt>{t.cxKey}</dt><dd className="cex-mono">{linked.key}</dd></div>
                <div><dt>{t.cxChecked}</dt><dd>{when(linked.checkedAt, lang)}</dd></div>
              </dl>
              <div className="cex-bal">
                <h4>{t.cxBalances}</h4>
                {linked.balances.length > 0 ? (
                  <ul>{linked.balances.map((b) => <li key={b.asset}><CoinMark base={b.asset} /><span>{b.asset}</span><b>{showTotal(b.total)}</b></li>)}</ul>
                ) : <p className="cex-note">{t.cxNoBal}</p>}
              </div>
              <ul className="cex-notes" data-trading={tradingOn ? 'on' : 'off'}><li>{truth}</li><li>{t.cxKept}</li></ul>
            </>
          )}
          {!linked.unreadable && failLine}
          <div className="cex-act">
            {!linked.unreadable && <button type="button" className="btn" disabled={!!busy} onClick={() => void act('refresh', {})}>{busy === 'refresh' ? <>{t.cxChecking}<WaitDots /></> : t.cxRefresh}</button>}
            <button type="button" className="btn cex-cut" disabled={!!busy} onClick={() => void act('disconnect', {})}>{busy === 'disconnect' ? <>{t.cxDisconnecting}<WaitDots /></> : t.cxDisconnect}</button>
          </div>
        </div>
      ) : (
        <div className="cex-body">
          {!loggedIn && <p className="cex-lead">{t.cxLogin}</p>}
          {demo && <p className="cex-lead">{t.cxDemo}</p>}
          {loggedIn && !view && load === 'loading' && <p className="cex-lead" role="status">{t.cxLoading}</p>}
          {loggedIn && !view && load === 'failed' && <p className="cex-lead" role="alert">{t.cxStatusFail} <button type="button" className="link" onClick={read}>{t.cxRetry}</button></p>}
          {gone && <p className="cex-done" role="status"><Icon name="check" size={16} /><span>{t.cxGone}</span></p>}
          <form className="cex-form" onSubmit={connect} autoComplete="off">
            <label className="cex-field">
              <span>{t.cxKey}</span>
              <input type="text" name="cex-api-key" value={key} onChange={(e) => setKey(e.target.value)} disabled={off} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={200} />
            </label>
            <label className="cex-field">
              <span>{t.cxSecret}</span>
              <span className="cex-secret">
                <input type={show ? 'text' : 'password'} name="cex-api-secret" value={secret} onChange={(e) => setSecret(e.target.value)} disabled={off} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={300} />
                <button type="button" className="cex-eye" disabled={off} aria-pressed={show} onClick={() => setShow((v) => !v)}>{show ? t.cxHide : t.cxShow}</button>
              </span>
            </label>
            <button type="submit" className="btn-primary cex-go" disabled={!ready}>{busy === 'connect' ? <>{t.cxChecking}<WaitDots /></> : t.cxConnect}</button>
          </form>
          {failLine}
          <ul className="cex-notes" data-trading={tradingOn ? 'on' : 'off'}><li><b>{tradingOn ? t.cxAdviceOn : t.cxAdvice}</b> {tradingOn ? t.cxPermOn : t.cxPerm}</li><li>{truth}</li></ul>
        </div>
      )}
    </section>
  );
}
