// The Arbitrage tab under the chart (both CEX and HSKSwap views). Three strategies on the gap between HSKSwap and the
// HashKey exchange, one card each, in the same shape (a name, one plain line, the number that matters now in money,
// one action, its state):
//  1. hunt:  buy on HSKSwap when it is cheaper, sell back there when the gap closes. Works today, from the vault:
//            the spread hunter (src/spread.ts) is hired from this card.
//  2. arb2:  buy on HSKSwap and sell on the exchange at the same moment. Needs exchange orders.
//  3. carry: hold the coin and short its perpetual to be paid funding. Needs the exchange too.
// Cards 2 and 3 hand over to the exchange start flow (src/cexStart.tsx). Their state line follows the server's switch
// (one read for the page, src/cexTrade.ts): off, the default, it says plainly that no exchange order is sent yet; on,
// that exchange orders are on in beta (and, on the carry, when the perpetual's own switch is off). Under the cards: the
// recorded gap against the vault's own round-trip band (buy and sell back on HSKSwap at $100: what the vault can act on),
// and the last funding settlements per coin.
// On a narrow tab (the owner's 1210 window, a phone) each card is a compact row (its name, one line, the number now,
// its state and its action) that opens to the amounts, costs and rules; side by side on a wide tab they are open.
// The hunter cannot be hired before a day of records: in place of a button that cannot be pressed, the card says
// when it opens.
// Every number is read or recorded; one that was not read says so. A figure that depends on something still to happen
// (the gap closing, an exchange sale the vault cannot make) says so on its label and is never green.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Agent } from './agents.ts';
import type { Asset } from './intent.ts';
import { useT } from './i18n.ts';
import ReadStamp from './ReadStamp.tsx';
import { Icon } from './Icons.tsx';
import { authHeaders, useSession } from './account.ts';
import { book, type HiredAgent } from './runner.ts';
import { hiredNow } from './store.ts';
import * as cex from './cex.ts';
import { breakEvenDays, carryMoney, carryOf } from './carry.ts';
import { startCex } from './cexStart.tsx';
import { useCexSwitch } from './cexTrade.ts';
import { gapHistory, gapOf, hunterAgent, hunterRun, hunterState, KEEP_DAYS, lastOf, liveSpread, MIN_MOVES, POOL_FEE, REF_USD, roundTrip, TAKER_FEE, tripAmounts, usualGross, usualSeries, usualTrip, vaultStats, type GapPoint, type Spread } from './spread.ts';

/** The three strategies, in card order. `hunt` is the spread hunter (agent id `spread-<ASSET>`). */
export const ARB_KINDS = ['hunt', 'arb2', 'carry'] as const;
export type ArbKind = (typeof ARB_KINDS)[number];
/** The position the carry card's money line is for. */
export const CARRY_USD = 1000;
/** The coins with a perpetual on HashKey Global: the funding strips under the cards. */
const PERP_COINS = cex.MARKETS.filter((m) => m.kind === 'perp');

/** A share as a signed percentage; one that rounds to nothing is a plain 0%. */
const pc = (v: number, d = 2) => (Number(Math.abs(v * 100).toFixed(d)) === 0 ? '0%' : `${v > 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(d)}%`);
const usd = (v: number) => (v >= 1_000_000 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v).toLocaleString('en-US')}`);
/** Money with its sign; under ten cents a third decimal, so a small amount does not round to nothing. */
const money = (v: number) => { const a = Math.abs(v); return `${v > 0 ? '+' : v < 0 ? '−' : ''}$${a > 0 && a < 0.095 ? a.toFixed(3) : a.toFixed(2)}`; };

/**
 * The gap over time against the vault's round trip (buy and sell back on HSKSwap at $100), drawn either side of the
 * pool's usual gap (round 10: each pool keeps a steady gap to the exchange, so the band sits on it, not on zero): a dot
 * below the band is a record where the pool was cheaper than usual by more than that round trip, what the vault could
 * act on. Records before the usual gap is known have no band. `all` is the whole record, so the usual gap at the start
 * of the window is measured from the records before it.
 */
function GapChart({ pts, all, from, to }: { pts: GapPoint[]; all: GapPoint[]; from: number; to: number }) {
  const { t } = useT();
  const W = 600, H = 150, P = 6;
  const shown = new Set(pts);
  const rows = usualSeries(all).filter((x) => shown.has(x.p)).map(({ p, g, base }) => ({ t: p.t, g, band: base === undefined ? undefined : [base - roundTrip(p), base + roundTrip(p)] as [number, number] }));
  if (rows.length < 2) return null;
  const banded = rows.filter((r): r is typeof r & { band: [number, number] } => !!r.band);
  const lo = Math.min(...rows.map((r) => Math.min(r.g, r.band?.[0] ?? r.g))), hi = Math.max(...rows.map((r) => Math.max(r.g, r.band?.[1] ?? r.g)));
  const pad = (hi - lo) * 0.12 || 0.001, y0 = lo - pad, y1 = hi + pad;
  const x = (tt: number) => ((tt - from) / (to - from || 1)) * W;
  const y = (v: number) => P + (1 - (v - y0) / (y1 - y0)) * (H - 2 * P);
  const band = banded.length ? `${banded.map((r, i) => `${i ? 'L' : 'M'}${x(r.t).toFixed(1)},${y(r.band[1]).toFixed(1)}`).join('')}${[...banded].reverse().map((r) => `L${x(r.t).toFixed(1)},${y(r.band[0]).toFixed(1)}`).join('')}Z` : '';
  const line = rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.t).toFixed(1)},${y(r.g).toFixed(1)}`).join('');
  const out = banded.filter((r) => r.g < r.band[0]);
  return (
    <div className="sx-chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t.sxHistory}>
        {band && <path d={band} className="sx-band" />}
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="sx-zero" vectorEffect="non-scaling-stroke" />
        <path d={line} className="sx-line" fill="none" vectorEffect="non-scaling-stroke" />
        {out.map((r) => <circle key={r.t} cx={x(r.t)} cy={y(r.g)} r="2.6" className="sx-dot cheap" vectorEffect="non-scaling-stroke" />)}
      </svg>
      <span className="sx-axis top">{pc(y1, 1)}</span>
      <span className="sx-axis zero" style={{ top: `${(y(0) / H) * 100}%` }}>0%</span>
      <span className="sx-axis bottom">{pc(y0, 1)}</span>
    </div>
  );
}

/** One coin's last settlements as a step line around zero: above the line the short was paid, below it paid. */
function FundStrip({ coin, xs }: { coin: string; xs: cex.Funding[] | 'error' | undefined }) {
  const { t } = useT();
  const c = Array.isArray(xs) ? carryOf(xs) : null;
  const W = 300, H = 60, P = 5;
  let body = <div className="skel-block" style={{ height: H }} />;
  if (xs === 'error' || (Array.isArray(xs) && !c)) body = <p className="sx-none">{t.sxFundErr}</p>;
  else if (Array.isArray(xs) && c) {
    const lo = Math.min(0, c.low), hi = Math.max(0, c.high), pad = (hi - lo) * 0.12 || 0.00002, y0 = lo - pad, y1 = hi + pad;
    const x = (i: number) => (i / Math.max(1, xs.length)) * W;
    const y = (v: number) => P + (1 - (v - y0) / (y1 - y0)) * (H - 2 * P);
    const d = xs.map((p, i) => `${i ? 'V' : `M0,`}${y(p.rate).toFixed(1)}H${x(i + 1).toFixed(1)}`).join('');
    body = (
      <div className="sx-chart sx-fchart">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${coin} ${t.sxFunding}`}>
          <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="sx-zero" vectorEffect="non-scaling-stroke" />
          <path d={d} className="sx-line" fill="none" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="sx-axis top">{pc(y1, 2)}</span>
        <span className="sx-axis bottom">{pc(y0, 2)}</span>
      </div>
    );
  }
  return (
    <div className="sx-fund" data-coin={coin}>
      <p className="sx-fund-head"><b>{coin}</b>{c && <span>{t.sxFundAvg(pc(c.per, 3))}</span>}</p>
      {body}
    </div>
  );
}

export default function SpreadPanel({ asset, onHire, focus }: {
  asset: Asset; onHire: (a: Agent) => void;
  /** Bring one strategy's card into view (a link from elsewhere to "the carry card"). */
  focus?: ArbKind;
}) {
  const { t, lang } = useT();
  const [now, setNow] = useState<Spread | null | 'loading'>('loading');
  const [hist, setHist] = useState<GapPoint[] | null | 'error'>(null);
  const [days, setDays] = useState<1 | 7>(1);
  useEffect(() => {
    let alive = true;
    setNow('loading'); setHist(null);
    const read = () => liveSpread(asset).then((s) => alive && setNow(s), () => alive && setNow(null));
    const load = () => gapHistory(asset, KEEP_DAYS).then((xs) => alive && setHist(xs), () => alive && setHist('error'));
    void read(); void load();
    const a = setInterval(read, 60_000), b = setInterval(load, 5 * 60_000);
    return () => { alive = false; clearInterval(a); clearInterval(b); };
  }, [asset]);

  // Funding: the last settlements of every perpetual (the strips), and this coin's rate now. Kept for five minutes in cex.ts.
  const perp = cex.perpOf(asset);
  const [fund, setFund] = useState<Record<string, cex.Funding[] | 'error'>>({});
  const [fnow, setFnow] = useState<cex.FundingNow | null | 'error'>(null);
  useEffect(() => {
    let alive = true;
    setFnow(null);
    const load = () => {
      for (const m of PERP_COINS) cex.fundingHistory(m).then((xs) => alive && setFund((cur) => ({ ...cur, [m.base]: xs })), () => alive && setFund((cur) => ({ ...cur, [m.base]: 'error' })));
      if (perp) cex.fundingNow(perp).then((x) => alive && setFnow(x), () => alive && setFnow('error'));
    };
    load();
    const id = setInterval(load, 10 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [asset]); // eslint-disable-line react-hooks/exhaustive-deps

  // What the logged-in wallet's vault allows per trade, read once: it caps the amounts on the first card.
  const ses = useSession();
  const [cap, setCap] = useState<number | undefined>(undefined);
  useEffect(() => {
    setCap(undefined);
    if (!ses) return;
    let alive = true;
    fetch('/api/vault', { headers: authHeaders(), signal: AbortSignal.timeout(10_000) }).then((r) => r.json())
      .then((j: { configured?: boolean; maxTradeUsdt?: string }) => { if (alive && j.configured && j.maxTradeUsdt !== undefined && Number(j.maxTradeUsdt) > 0) setCap(Number(j.maxTradeUsdt)); }, () => undefined);
    return () => { alive = false; };
  }, [ses?.token]);
  const amounts = tripAmounts(cap);
  const [picked, setPicked] = useState<number>(REF_USD);
  const amount = amounts.includes(picked) ? picked : amounts[amounts.length - 1];

  const all = Array.isArray(hist) ? hist : [];
  const shown = useMemo(() => lastOf(all, days * 86_400_000), [all, days]);
  // The footer reads the window against the usual gap measured from the whole record (as the hunter does).
  const stats = useMemo(() => { const win = new Set(shown); return vaultStats(all, (p) => win.has(p)); }, [all, shown]);
  const hunter = useMemo(() => hunterAgent(asset, all), [asset, all]);
  const run = useMemo(() => hunterRun(all), [all]);
  const hs = hunterState(all);

  // The user's own hunter on this coin, if one is hired: read from what this browser saved (the app keeps it there).
  const [mine, setMine] = useState<HiredAgent | undefined>(undefined);
  useEffect(() => {
    const read = () => setMine((had) => {
      const h = hiredNow().find((x) => x.source.type === 'market' && x.source.agentId === `spread-${asset}`);
      return had?.id === h?.id && had?.fills.length === h?.fills.length ? had : h;
    });
    read();
    const id = setInterval(read, 5_000);
    return () => clearInterval(id);
  }, [asset, ses?.address]);

  const root = useRef<HTMLDivElement>(null);
  // The card opened to its details on a narrow tab (CSS shows every card whole where they stand side by side).
  const [open, setOpen] = useState<ArbKind | null>(focus ?? null);
  useEffect(() => { if (focus) { setOpen(focus); root.current?.querySelector(`[data-kind="${focus}"]`)?.scrollIntoView({ block: 'nearest' }); } }, [focus]);
  const cardClass = (kind: ArbKind) => `sx-card${open === kind ? ' open' : ''}`;
  const toggle = (kind: ArbKind) => <button className="sx-tog" aria-expanded={open === kind} onClick={() => setOpen(open === kind ? null : kind)}>{open === kind ? t.p10Less : t.p10More}<Icon name="down" size={14} /></button>;

  // The time axis covers what was recorded inside the window: with only an hour of records the hour fills the chart.
  const to = Date.now(), from = Math.max(to - days * 86_400_000, shown[0]?.t ?? 0);
  const span = (ms: number) => (ms >= 86_400_000 ? t.sxDaysN(Math.floor(ms / 86_400_000)) : ms >= 3_600_000 ? t.sxHoursN(Math.floor(ms / 3_600_000)) : t.sxMinsN(Math.max(0, Math.floor(ms / 60_000))));
  const locale = lang === 'ko' ? 'ko-KR' : 'en-US';
  const when = (ms: number) => new Date(ms).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const day = (ms: number) => new Date(ms).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  const s = now === 'loading' ? null : now;

  /* ----- card 1: what a round trip from the vault costs and leaves, for the amount picked ----- */
  // Measured from the pool's usual gap (spread.ts `usualGap`, from the record): a steady gap is not a discount. Without
  // a usual gap there is no figure (it is not assumed to be zero).
  const usual = Array.isArray(hist) ? run.usual : undefined;
  const cheaper = s && usual !== undefined ? usualGross(s.gap, usual) > 0 : false;
  const trip = s?.state && usual !== undefined ? usualTrip(s.gap, usual, s.state, amount) : undefined;
  const at100 = s?.state && usual !== undefined ? usualTrip(s.gap, usual, s.state, REF_USD) : undefined;
  // Why the hunter waits, from the record it decides on (the last recorded gap against the usual one), not from the live read above.
  const lastRec = run.pts[run.pts.length - 1];
  const lastD = lastRec && usual !== undefined ? gapOf(lastRec)! - usual : 0;
  const waitWhy = !lastRec ? t.s10WaitDear : usual === undefined ? t.s10WaitUsual : lastD >= 0 ? t.s10WaitDear : lastD >= -roundTrip(lastRec) ? t.sxWaitSmall
    : run.moves < MIN_MOVES ? t.s10WaitQuiet : !run.reverted ? t.sxWaitRecord : t.sxWaitSmall;
  const mineBook = mine ? book(mine) : null;
  const lastFill = mine?.fills[mine.fills.length - 1];
  const lastBuy = mine ? [...mine.fills].reverse().find((f) => f.side === 'buy') : undefined;
  const link = (f: { explorerUrl?: string } | undefined, text: string) => (f?.explorerUrl ? <a href={f.explorerUrl} target="_blank" rel="noreferrer">{text} ↗</a> : text);
  const hunterLine = hist === null ? <span className="skel" style={{ display: 'inline-block', height: 14, width: '70%' }} />
    : hist === 'error' ? t.sxHistErr
    : hs.building ? t.p10Collecting(span(hs.spanMs))
    : mine && mineBook && mineBook.qty > 0 && lastBuy ? link(lastBuy, t.sxMineHolding(when(lastBuy.at)))
    : mine && lastFill ? link(lastFill, t.sxMineLast(lastFill.side, when(lastFill.at)))
    : mine ? t.sxMineWait(run.holding && run.since ? t.sxPaperHolding(when(run.since)) : waitWhy)
    : run.holding && run.since ? t.sxPaperHolding(when(run.since))
    : waitWhy;
  const hunterState1 = hist === null || hist === 'error' ? 'none' : hs.building ? 'building' : mineBook && mineBook.qty > 0 ? 'holding' : mine ? 'hired' : run.holding ? 'paper' : 'waiting';

  /* ----- card 2: what is left per $100 if the other side could be sold on the exchange right now ----- */
  const net100 = s?.sizes.find((z) => z.usd === REF_USD)?.net;
  const crossOk = net100 !== undefined && !Number.isNaN(net100) && Number.isFinite(net100);

  /* ----- card 3: what the last settlements add up to ----- */
  const fh = perp ? fund[asset] : undefined;
  const carry = Array.isArray(fh) ? carryOf(fh) : null;
  const cm = carry ? carryMoney(carry, CARRY_USD) : null;
  // Days of the average funding to pay back buying the coin on HSKSwap and selling it back there, at CARRY_USD (the
  // pool's depth from the live read above). null: funding does not pay the short, so it never pays back.
  const be = carry && s?.state ? breakEvenDays(carry, s.state, CARRY_USD) : undefined;
  const lastSettled = Array.isArray(fh) ? fh[fh.length - 1] : undefined;
  const rateNow = fnow && fnow !== 'error' ? fnow.rate : undefined;

  const more = (lines: string[]) => <details className="sx-more"><summary>{t.sxMore}</summary>{lines.map((x) => <p key={x}>{x}</p>)}</details>;
  // What is true of exchange orders on this server. While it is not read, the cards say what they always said.
  const sw = useCexSwitch();
  const cexOn = sw?.trading === 'on';
  const cexState = (futures = false) => (cexOn && !(futures && sw?.futures !== 'on')
    ? <p className="sx-state" data-state="beta"><i aria-hidden />{t.sxCexOn}</p>
    : <p className="sx-state" data-state="off"><i aria-hidden />{cexOn ? t.sxCexFuturesOff : t.sxNoCexOrders}</p>);

  return (
    <div className="sx" ref={root}>
      <div className="sx-cards">
        {/* 1. From the vault, today: the spread hunter. */}
        <article className={cardClass('hunt')} data-kind="hunt" data-asset={asset} data-rt={at100?.cost} data-net={at100?.left} data-gross={at100?.gross} data-usual={usual} data-moves={Array.isArray(hist) ? run.moves : undefined}>
          <header>
            <span className="sx-tag ok">{t.sxVaultTag}</span>
            <h3>{t.sxKind.hunt.name}</h3>
            <p>{t.s10HuntLine}</p>
          </header>
          {toggle('hunt')}
          <div className="sx-num">
            <div className="sx-now" aria-label={t.sxNow}>
              <small>{t.sxNow}{s ? ` · ${t.sxVs(s.venue)}` : ''}</small>
              {now === 'loading' ? <div className="skel" style={{ height: 30, width: '60%' }} /> : !s ? <p className="sx-none">{t.sxUnavailable}</p> : <>
                <b className={s.gap < 0 ? 'cheap' : 'dear'}>{pc(s.gap)}</b>
                <span className="sx-side">{s.gap < 0 ? t.sxCheap : t.sxDear}</span>
              </>}
              {/* the pool price above: the block it was read at (it rides on the read itself) and how long ago */}
              {s?.at !== undefined && <ReadStamp block={s.block} at={s.at} />}
              {/* what the conditional figure rests on: the pool's usual gap, and whether anyone trades it */}
              {Array.isArray(hist) && hist.length > 0 && <p className="sx-usual">{usual !== undefined && <>{t.s10Usual(pc(usual))} · </>}{t.s10Moves(run.moves)}</p>}
            </div>
            {s && (hist === null ? <div className="skel" style={{ height: 30, width: '70%' }} /> : usual === undefined ? <p className="sx-none">{t.s10UsualUnknown}</p> : cheaper ? <>
              <div className="sx-pick">
                <span>{t.sxAmount}</span>
                <div className="seg" role="group" aria-label={t.sxAmount}>
                  {amounts.map((a) => <button key={a} className={amount === a ? 'on' : ''} aria-pressed={amount === a} data-amount={a} onClick={() => setPicked(a)}>${a}</button>)}
                </div>
                {cap !== undefined && <small className="sx-cap">{t.sxCap(String(cap))}</small>}
              </div>
              {trip ? (
                <div className="sx-trip" data-amount={amount}>
                  <small>{t.s10IfUsual}</small>
                  <b className="sx-left" data-v={trip.left}>{money(trip.left * amount)}</b>
                  {/* how that number comes about: how much cheaper than usual, in money, less what the two swaps cost */}
                  <span className="sx-cost" data-v={trip.cost} data-gross={trip.gross}>{t.s10TripSum(money(trip.gross * amount).replace('+', ''), money(trip.cost * amount).replace('+', ''))}</span>
                </div>
              ) : <p className="sx-none">{t.sxNoDepth}</p>}
            </> : <p className="sx-flat">{t.s10NotCheaperUsual}</p>)}
          </div>
          {/* No button that cannot be pressed: before a day of records the card says when it opens. */}
          {hunter.runnable ? <button className="b-primary b-block sx-go" onClick={() => onHire(hunter)}>{t.sxHire}</button>
            : Array.isArray(hist) && hs.building ? <p className="sx-go sx-opens">{t.p10ArbOpens}</p> : null}
          <p className="sx-state" data-state={hunterState1}><i aria-hidden /><span>{hunterLine}</span></p>
          {Array.isArray(hist) && !hs.building && <p className="sx-rec">{hunter.trades === 0 ? t.sxNoBuysYet : t.sxPast(hunter.trades, span(hunter.days * 86_400_000), pc(hunter.total - hunter.hold, 1))}</p>}
          {more([t.s10RuleIn, t.s10Exit])}
        </article>

        {/* 2. Both venues at once: needs exchange orders (off unless the server's owner switched them on). */}
        <article className={cardClass('arb2')} data-kind="arb2" data-asset={asset}>
          <header>
            <span className="sx-tag">{t.sxNeedsCex}</span>
            <h3>{t.sxKind.arb2.name}</h3>
            <p>{s?.side === 'poolDear' ? t.sxArb2Dear : t.sxKind.arb2.line}</p>
          </header>
          {toggle('arb2')}
          <div className="sx-num">
            <small>{t.sxPer100}</small>
            {now === 'loading' ? <div className="skel" style={{ height: 30, width: '50%' }} />
              : !s || !crossOk ? <b className="sx-big none">{t.sxNotRead}</b>
              : <b className="sx-big" data-v={net100}>{money(net100! * REF_USD)}</b>}
            {/* A break-even under the smallest size is no opportunity anyone can use: say so, not "worth it up to $2". */}
            {s && <p className="sx-sub">{s.breakEven === undefined ? t.sxNoDepth : s.breakEven >= (s.sizes[0]?.usd ?? 0) ? t.sxBreak(usd(s.breakEven)) : s.breakEven > 0 ? t.sxTiny(usd(s.breakEven)) : t.sxNoBreak}</p>}
          </div>
          {/* Team D1: with exchange orders off this only previews (cexStart.tsx); it never looks like a start. */}
          <button className="b-secondary b-block sx-go" data-cex="arb2" data-preview={cexOn ? undefined : ''} onClick={() => startCex({ kind: 'arb2', asset })}>{cexOn ? t.sxStart : t.d1Preview}</button>
          {cexState()}
          {more([t.sxCosts(`${(POOL_FEE * 100).toFixed(1)}%`, `${(TAKER_FEE * 100).toFixed(1)}%`), t.sxNotCounted])}
        </article>

        {/* 3. Funding carry: needs perpetual orders and margin on the exchange. */}
        <article className={cardClass('carry')} data-kind="carry" data-asset={asset}>
          <header>
            <span className="sx-tag">{t.sxNeedsCex}</span>
            <h3>{t.sxKind.carry.name}</h3>
            <p>{t.sxKind.carry.line}</p>
          </header>
          {toggle('carry')}
          {!perp ? <div className="sx-num"><p className="sx-flat">{t.sxNoPerp(asset)}</p></div> : (
            <div className="sx-num">
              {fh === undefined ? <div className="skel" style={{ height: 30, width: '80%' }} />
                : !carry || !cm ? <b className="sx-big none">{t.sxFundErr}</b>
                : <b className={`sx-big words${cm.side === 'pay' ? ' pay' : ''}`} data-side={cm.side} data-day={carry.day}>{(cm.side === 'pay' ? t.sxCarryPay : t.sxCarryEarn)(CARRY_USD.toLocaleString('en-US'), cm.day.toFixed(2))}</b>}
              {/* how long the average funding takes to pay back the pool's round trip at this size */}
              {carry && cm && <p className="sx-sub sx-be" data-days={be ? Math.round(be.days) : be === null ? 'never' : ''}>{be ? t.sxBreakEven(Math.max(1, Math.round(be.days)).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US'), money(be.cost * CARRY_USD).replace('+', '')) : be === null ? t.sxNoBreakEven : s === null ? t.sxBreakEvenUnread : null}</p>}
              <dl className="sx-rates">
                <div data-k="now"><dt>{rateNow !== undefined || !lastSettled ? t.sxFundNow : t.sxFundLast}<small>{t.sxPer8h}</small></dt><dd>{rateNow !== undefined ? pc(rateNow, 3) : lastSettled ? pc(lastSettled.rate, 3) : t.sxNotRead}</dd></div>
                <div data-k="day"><dt>{t.sxPerDay}</dt><dd>{carry ? pc(carry.day, 3) : t.sxNotRead}</dd></div>
                <div data-k="year"><dt>{t.sxPerYear}</dt><dd>{carry ? pc(carry.year, 1) : t.sxNotRead}</dd></div>
              </dl>
              {carry && <p className="sx-sub sx-range">{t.sxFundRange(day(carry.from), day(carry.to), carry.n)}</p>}
            </div>
          )}
          {perp && <button className="b-secondary b-block sx-go" data-cex="carry" data-preview={cexOn && sw?.futures === 'on' ? undefined : ''} onClick={() => startCex({ kind: 'carry', asset })}>{cexOn && sw?.futures === 'on' ? t.sxStart : t.d1Preview}</button>}
          {cexState(true)}
          <p className="sx-rec sx-left-out">{t.sxCarryLeftOut}</p>
          {more([t.sxCarryNeg])}
        </article>
      </div>

      <div className="sx-lower">
        <section className="sx-hist" aria-label={t.sxHistory}>
          <header>
            <b>{t.sxHistory}</b>
            <span className="sx-legend"><i className="band" />{t.sxBand}</span>
            <div className="seg" role="group" aria-label={t.sxHistory}>
              {([1, 7] as const).map((d) => <button key={d} className={days === d ? 'on' : ''} aria-pressed={days === d} onClick={() => setDays(d)}>{d === 1 ? t.sxDay : t.sxWeek}</button>)}
            </div>
          </header>
          {hist === null ? <div className="skel-block" style={{ height: 150 }} />
            : hist === 'error' ? <p className="sx-none">{t.sxHistErr}</p>
            : shown.length < 2 ? <p className="sx-none">{shown.length ? t.sxFew(shown.length) : t.sxNoRecords}</p>
            : <GapChart pts={shown} all={all} from={from} to={to} />}
          {shown.length >= 2 && <p className="sx-hist-foot">{t.s10Outside(stats.beat, stats.n)} · {t.sxEvery}</p>}
        </section>
        <section className="sx-funds" aria-label={t.sxFunding}>
          <header><b>{t.sxFunding}</b><span className="sx-legend">{t.sxFundEvery}</span></header>
          <div className="sx-funds-row">{PERP_COINS.map((m) => <FundStrip key={m.base} coin={m.base} xs={fund[m.base]} />)}</div>
        </section>
      </div>
    </div>
  );
}
