// Agents people made and shared: the market's "Made by people" tab (a ranking), the page a share link opens, the
// sheet that shares one of your own, and the creator's own list with what it has earned.
// Every number is real: the backtest runs in this browser on the same candles and code as every agent, the hire and
// like counts are the server's (one per wallet), and the fees received are read from the vaults' events on-chain.
// Nothing on this page adds to a count, pins an agent or orders the list by anything it did not compute or count.
// Shared agents are labelled for what they are: a person's rule, not verified by anyone; or one of the examples the
// Moa team wrote (src/sharedSeeds.ts), labelled as an example and never given a person's name.
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { Agent } from './agents.ts';
import { drop, ruleLines, Face } from './AgentCard.tsx';
import { CardChart, ChartLegend } from './MarketCard.tsx';
import { dropIn, MoneyHero, PeriodMarks, periodResult, usePeriod, type PeriodDays } from './Perf.tsx';
import { Reveal, SlidePill } from './motion.tsx';
import { Icon } from './Icons.tsx';
import { markColor } from './Mark.tsx';
import { Modal, StateBox, useToast } from './ui.tsx';
import { STRINGS, useT, type Lang, type Strings } from './i18n.ts';
import { logIn, nickOf, shortAddress, useSession, wallets, type WalletChoice } from './account.ts';
import * as cex from './cex.ts';
import { FEE_CHOICES, RANK_SORTS, excessOf, familyRuleOf, feeOn, feeText, rankShared, shareLink, type RankSort, type SharedAgent, type SharedRef } from './share.ts';
import type { RuleId } from './agents.ts';
import { isSeed } from './sharedSeeds.ts';
import { getShared, publishShared, scoreShared, tagOf, unpublishShared, useFeesLive, useFeesShared, useMineShared, useShared, type PublishWhy, type Scored } from './shareClient.ts';
import { money } from './hiredText.ts';
import type { MadeSpec } from './spec.ts';

const baseOf = (market: string) => cex.MARKETS.find((m) => m.symbol === market)?.base ?? '';
/**
 * Who made it: "Calm Otter · 0x12ab…9f0c" (the name the creator shared under, and the wallet the fee goes to), or
 * "the Moa team" for one of the built-in examples, which has no wallet and no nickname.
 */
export const whoText = (lang: Lang, s: Pick<SharedRef, 'id' | 'creator' | 'nick'>) => (isSeed(s.id) ? STRINGS[lang].shSeedWho : `${s.nick || nickOf(s.creator, lang)} · ${shortAddress(s.creator)}`);
/** The label a shared agent wears: a person's rule, not verified; or an example by the Moa team. */
export const sharedLabel = (t: Strings, s: Pick<SharedRef, 'id'>) => (isSeed(s.id) ? t.shSeedLabel : t.shLabel);
/** Its name in the reader's language (an example has one in each; a person's is what they typed). */
export const sharedName = (lang: Lang, s: Pick<SharedAgent, 'spec' | 'seed'>) => s.seed?.name[lang] ?? s.spec.name;
/** The scored agent as it leaves this page (to its backtest or the hire sheet): the name on screen, the server's latest counts. */
const outAgent = (lang: Lang, s: SharedAgent, a: Agent): Agent => ({ ...a, ...(a.made ? { made: { ...a.made, name: sharedName(lang, s) } } : {}), shared: tagOf(s) });
const feeLabel = (t: Strings, bps: number) => (bps > 0 ? t.shFee(feeText(bps)) : t.shFeeNone);
const linkOf = (id: string) => shareLink(location.origin, id);
/** The mark a shared agent wears: an example by the Moa team wears its family's (read from its rule); a person's rule the plain "made" mark. The hire sheet uses it too. */
export const markRule = (s: Pick<SharedAgent, 'id' | 'spec'>): RuleId => (isSeed(s.id) ? familyRuleOf(s.spec) : 'made');

/** The label as a chip: grey for a person's rule, Moa's tint for an example. */
export function SharedLabel({ s }: { s: Pick<SharedRef, 'id'> }) {
  const { t } = useT();
  return <p className={`sh-label${isSeed(s.id) ? ' seed' : ''}`}><Icon name={isSeed(s.id) ? 'sparkle' : 'info'} size={14} />{sharedLabel(t, s)}</p>;
}

/**
 * The like on a shared agent: a heart and the server's count (no number while it is zero). Pressing it sends one
 * like for the logged-in wallet, or takes it back, and the count that comes back is the one shown: nothing is added
 * here first. Logged out (a demo too) it says to log in; on your own agent it says so.
 */
export function LikeButton({ s, onLike }: { s: SharedAgent; onLike: (id: string, on: boolean) => Promise<boolean> }) {
  const { t } = useT();
  const toast = useToast();
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const own = !!session && session.address.toLowerCase() === s.creator.toLowerCase();
  const tip = !session ? t.lkLogin : own ? t.lkOwn : s.liked ? t.lkUnlike : s.likes === 0 ? t.lkFirst : t.lkLike;
  const press = async () => {
    if (!session) { toast(t.lkLogin, 'info'); return; }
    if (own) { toast(t.lkOwn); return; }
    setBusy(true);
    const ok = await onLike(s.id, !s.liked);
    setBusy(false);
    if (!ok) toast(t.lkFail);
  };
  return (
    <button className={`like${s.liked ? ' on' : ''}${s.likes === 0 ? ' zero' : ''}`} aria-pressed={!!s.liked} aria-busy={busy} disabled={busy} data-likes={s.likes} data-tip={tip} aria-label={s.likes > 0 ? `${tip} · ${t.lkCount(s.likes)}` : tip} onClick={() => void press()}>
      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden><path d="M12 20.3 4.6 13a4.9 4.9 0 0 1 0-7 4.9 4.9 0 0 1 7 0l.4.5.4-.5a4.9 4.9 0 0 1 7 0 4.9 4.9 0 0 1 0 7z" fill={s.liked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" /></svg>
      {/* A zero is not printed: the heart alone invites the first like. Any other count is the server's, as sent. */}
      {s.likes > 0 && <b>{s.likes}</b>}
    </button>
  );
}

function copy(text: string, done: () => void) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { if (document.execCommand('copy')) done(); } finally { ta.remove(); }
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
}

/**
 * One shared agent in full, in the market card's parts (src/MarketCard.tsx): its mark, name and maker, the label, the
 * rule in words (when it buys, when it sells), its money for the period with just holding under it and the curve,
 * whether it beat holding in each period, and the fee with the real hire and like counts. A share link opens it, and
 * so does "Details" in the ranking. `period` is the page's; on its own it reads the one this browser remembers.
 */
export function SharedCard({ s, a, period, like }: { s: SharedAgent; a: Scored['a']; period?: PeriodDays; /** The like button in place of the count, where the list can take a like. */ like?: ReactNode }) {
  const { t, lang } = useT();
  const [own] = usePeriod();
  const days = period ?? own;
  const ready = a && a !== 'fail' ? a : null;
  const base = baseOf(s.spec.market);
  const [buy, sell] = ruleLines(t, { rule: 'made', made: s.spec });
  return (
    <article className="mc sh-card flat" data-shared={s.id} style={{ '--fam': markColor(markRule(s)) } as CSSProperties}>
      <header className="mc-top">
        <div className="mc-title">
          <Face rule={markRule(s)} base={base} size="lg" />
          <span className="mc-name">
            <b>{sharedName(lang, s)}</b>
            <small className="sh-by">{s.seed ? s.seed.line[lang] : t.shBy(whoText(lang, s))}</small>
          </span>
        </div>
      </header>
      <SharedLabel s={s} />
      <ul className="sh-rule"><li>{buy}</li><li>{sell}</li></ul>
      <div className="mc-body">
        {ready ? <><MoneyHero a={ready} period={days} /><ChartLegend /><CardChart a={ready} days={days} /><PeriodMarks a={ready} active={days} /></>
          : a === undefined ? <p className="sh-wait" role="status"><span className="spin" aria-hidden />{t.shScoring}</p>
          : <p className="sh-wait">{t.shNoScore}</p>}
      </div>
      <ul className="sh-facts">
        <li className={s.feeBps ? 'fee' : ''}><Icon name="coin" size={14} />{feeLabel(t, s.feeBps)}</li>
        <li data-hires={s.hires}><Icon name="bot" size={14} />{t.shHires(s.hires)}</li>
        {like ? <li>{like}</li> : s.likes > 0 && <li data-likes={s.likes}><Icon name="heart" size={14} />{t.lkCount(s.likes)}</li>}
      </ul>
    </article>
  );
}

/** A row of the ranking with what it is ranked by: the backtest's return and holding's over the page's period. */
type Ranked = Scored & { total?: number; hold?: number };

/**
 * One row of the ranking: its place, mark (an example wears its family's) and name with the one line and the label
 * (an example by the Moa team, or a person's rule with who made it), the curve, the money for the period with just
 * holding under it, its worst drop over the same days, the like, the hires (only when someone hired it), and the two
 * actions every card has. "Details" opens the agent in full, on this page.
 * The row carries the figures it is ranked by (data-total, data-hold) and the server's counts (data-likes,
 * data-hires), so anyone can work the order out again from what the page received.
 */
function RankRow({ x, rank, period, onOpen, onHire, onLike }: { x: Ranked; rank: number | null; period: PeriodDays; onOpen: () => void; onHire: (a: Agent) => void; onLike: (id: string, on: boolean) => Promise<boolean> }) {
  const { t, lang } = useT();
  const { s } = x;
  const ready = x.a && x.a !== 'fail' ? x.a : null;
  const base = baseOf(s.spec.market);
  const line = s.seed ? s.seed.line[lang] : ruleLines(t, { rule: 'made', made: s.spec }).join(' · ');
  const worst = ready && x.total !== undefined ? dropIn(ready.equity, period) : undefined;
  const rule = markRule(s);
  return (
    <Reveal as="li" k={`rank-${s.id}`} dep={period} className="rk-cell">
      <div className={`rk-row${rank !== null && rank <= 3 ? ` top top-${rank}` : ''}`} data-shared={s.id} data-rank={rank ?? ''} data-seed={s.seed ? '1' : undefined} data-mark={rule}
        data-total={x.total ?? ''} data-hold={x.hold ?? ''} data-likes={s.likes} data-hires={s.hires} style={{ '--fam': markColor(rule) } as CSSProperties}>
        <span className="rk-n" aria-label={rank !== null ? t.rkRank(rank) : t.rkNoRank}>{rank ?? '–'}</span>
        <button className="rk-who" onClick={onOpen}>
          <Face rule={rule} base={base} size="lg" />
          <span className="rk-name">
            <b>{sharedName(lang, s)}</b>
            <small>{line}</small>
          </span>
        </button>
        <div className="rk-by">
          <SharedLabel s={s} />
          {!s.seed && <small className="rk-maker">{t.shBy(whoText(lang, s))}{s.feeBps > 0 ? ` · ${t.shFee(feeText(s.feeBps))}` : ''}</small>}
        </div>
        <div className="rk-chart">{ready && <CardChart a={ready} days={period} />}</div>
        <div className="rk-money">
          {ready ? <MoneyHero a={ready} period={period} size="sm" /> : <p className="sh-wait">{x.a === undefined ? <><span className="spin" aria-hidden />{t.shScoring}</> : t.shNoScore}</p>}
          {worst !== undefined && <small className="rk-drop" data-drop={worst}>{t.rkDrop(drop(worst))}</small>}
        </div>
        <div className="rk-social">
          <LikeButton s={s} onLike={onLike} />
          {/* nobody hired it yet: nothing is printed, rather than "0" */}
          {s.hires > 0 && <span className="rk-hires" data-tip={t.shHires(s.hires)}><Icon name="bot" size={15} />{t.rkHires(s.hires)}</span>}
        </div>
        <div className="rk-acts">
          <button className="mp-run ghost" onClick={onOpen}>{t.mpMore}</button>
          <button className="mp-run" disabled={!ready} onClick={() => ready && onHire(outAgent(lang, s, ready))}>{t.acHire}</button>
        </div>
      </div>
    </Reveal>
  );
}

/**
 * The market's "Made by people" tab: a ranking of everything shared, the Moa team's examples and people's agents by
 * the same rule. The order is by something the app computed or counted: the result against just holding over the
 * page's period (the default; src/share.ts `rankShared`), the server's likes, its hires, or the newest. With one coin
 * picked, its agents are ranked among themselves; with every coin, each is measured against holding its own coin.
 * The line under the heading says which, and that a past result promises nothing. `coin` narrows it (null: all).
 */
export function PeopleBoard({ onHire, onBuild, coin, period, controls }: {
  onHire: (a: Agent) => void; onBuild: () => void; coin: string | null; period: PeriodDays;
  /** The page's coin and period controls, shown in this tab's row beside the sort. */
  controls: ReactNode;
}) {
  const { t, lang } = useT();
  const { list, reload, like } = useShared();
  const [sort, setSort] = useState<RankSort>('result');
  // "Details": the agent in full, over the ranking. (The chart screen lists only Moa's agents and your own.)
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = Array.isArray(list) ? list.find((x) => x.s.id === openId) : undefined;
  const openedAgent = opened?.a && opened.a !== 'fail' ? opened.a : null;
  const rows = useMemo(() => (Array.isArray(list) ? list.filter((x) => !coin || baseOf(x.s.spec.market) === coin) : []), [list, coin]);
  // Only the Moa team's examples so far: the line under the heading says so, and that sharing puts one here.
  const seedsOnly = Array.isArray(list) && list.length > 0 && list.every((x) => isSeed(x.s.id));
  // The order waits for every backtest, so the places do not shuffle while they come in.
  const scoring = rows.some((x) => x.a === undefined);
  const ranked = useMemo(() => rankShared(rows.map((x): Ranked => {
    const r = x.a && x.a !== 'fail' ? periodResult(x.a, period) : undefined;
    return r ? { ...x, total: r.total, hold: r.hold } : { ...x };
  }), sort), [rows, sort, period]);
  let place = 0;
  return (
    <section className="mp-sec rk" aria-label={t.shHead}>
      <div className="mp-sec-head">
        <h2 className="mp-h2">{t.shHead}{rows.length > 0 && <small>{rows.length}</small>}</h2>
        <p className={`mp-sub${seedsOnly ? ' rk-seeds' : ''}`}>{seedsOnly ? t.rkSeedsOnly : t.rkSub}</p>
        <button className="btn sm sh-make" onClick={onBuild}><Icon name="plus" size={14} />{t.shMake}</button>
      </div>
      <div className="mp-filters rk-tools">
        {controls}
        <div className="rk-sort" role="group" aria-label={t.rkSortLabel}>
          <SlidePill dep={`${sort}${lang}`} />
          {RANK_SORTS.map((x) => <button key={x} data-sort={x} className={sort === x ? 'on' : ''} aria-pressed={sort === x} onClick={() => setSort(x)}>{t.rkSort[x]}</button>)}
        </div>
      </div>
      <p className="rk-how" data-sort={sort} data-coin={coin ?? 'all'}><Icon name="podium" size={16} /><span><b>{sort === 'result' ? t.rkSayVs(t.pfLong[period]) : t.rkSay(sort, t.pfLong[period])}</b> {sort === 'result' ? (coin ? t.rkHowCoin(coin) : t.rkHowAll) : t.rkCounts}</span></p>
      {list === 'fail' && <StateBox title={t.shFail} retry={t.retry} onRetry={reload} compact />}
      {(list === null || (rows.length > 0 && scoring)) && <ul className="rk-list" aria-hidden>{[0, 1, 2, 3].map((i) => <li key={i} className="rk-cell"><div className="rk-row rk-skel"><span className="skel" /></div></li>)}</ul>}
      {Array.isArray(list) && !rows.length && <p className="sh-empty"><Face rule="made" base={coin ?? undefined} size="md" />{coin && list.length ? t.amPeopleNone(coin) : t.shEmpty}</p>}
      {rows.length > 0 && !scoring && (
        <ol className="rk-list" data-sort={sort}>
          {ranked.map((x) => {
            // Under "result" an agent with no result for this period has no place; the others count on. Under likes or
            // hires, a count of zero is no place either: a tie at zero earns no medal.
            const rank = (sort === 'result' && excessOf(x) === undefined) || (sort === 'likes' && x.s.likes <= 0) || (sort === 'hires' && x.s.hires <= 0) ? null : ++place;
            return <RankRow key={x.s.id} x={x} rank={rank} period={period} onOpen={() => setOpenId(x.s.id)} onHire={onHire} onLike={like} />;
          })}
        </ol>
      )}
      {opened && (
        <Modal title={t.rkDetail} onClose={() => setOpenId(null)} actions={<>
          <button className="btn-text" onClick={() => setOpenId(null)}>{t.close}</button>
          <button className="btn-primary hire" disabled={!openedAgent} onClick={() => { if (openedAgent) { setOpenId(null); onHire(outAgent(lang, opened.s, openedAgent)); } }}>{t.acHire}</button>
        </>}>
          <div className="sh-link"><SharedCard s={opened.s} a={opened.a} period={period} like={<LikeButton s={opened.s} onLike={like} />} /></div>
        </Modal>
      )}
    </section>
  );
}

/** What a share link (`/?agent=<id>`) opens: that agent's backtest card, with "Hire" when it is still shared. */
export function SharedLink({ id, onClose, onHire }: { id: string; onClose: () => void; /** Not used: the card here is the agent in full. Kept so callers need not change. */ onOpen?: (a: Agent) => void; onHire: (a: Agent) => void }) {
  const { t, lang } = useT();
  const [s, setS] = useState<SharedAgent | null | 'fail' | undefined>(undefined);
  const [a, setA] = useState<Scored['a']>(undefined);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setS(undefined); setA(undefined);
    getShared(id).then((x) => {
      if (!alive) return;
      setS(x);
      if (x) scoreShared(x).then((v) => alive && setA(v), () => alive && setA('fail'));
    }, () => alive && setS('fail'));
    return () => { alive = false; };
  }, [id, n]);
  const ready = a && a !== 'fail' ? a : null;
  const live = s && s !== 'fail' && !s.removedAt;
  return (
    <Modal title={t.shLinkTitle} onClose={onClose} actions={<>
      <button className="btn-text" onClick={onClose}>{t.close}</button>
      {live && <button className="btn-primary hire" disabled={!ready} onClick={() => ready && onHire(outAgent(lang, s, ready))}>{t.acHire}</button>}
    </>}>
      <div className="sh-link">
        {s === undefined && <p className="sh-wait" role="status"><span className="spin" aria-hidden />{t.shScoring}</p>}
        {s === 'fail' && <StateBox title={t.shFail} retry={t.retry} onRetry={() => setN((x) => x + 1)} compact />}
        {s === null && <p className="hire-sub warn">{t.shMissing}</p>}
        {s && s !== 'fail' && (
          <>
            {s.removedAt && <p className="bd-alert warn">{t.shGone}</p>}
            <SharedCard s={s} a={a} />
          </>
        )}
      </div>
    </Modal>
  );
}

const why = (t: Strings, w: PublishWhy) => t.shWhy[w];

/**
 * Log in from inside the share sheet (a share goes under the wallet that logs in): the same login as the top bar
 * (account.ts `logIn`), with its two detours shown here, not behind the sheet: several wallets to choose from, or none.
 * Once logged in, the sheet reads the session and offers "Share it".
 * TODO(merge): if team F adds a shared login control (F9: what logging in changes), use it here.
 */
function useSheetLogin() {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<WalletChoice[] | null>(null);
  const [none, setNone] = useState(false);
  const [err, setErr] = useState('');
  const enter = async (walletId?: string) => {
    setBusy(true); setErr(''); setNone(false); setChoices(null);
    const r = await logIn(walletId);
    setBusy(false);
    if (r.ok) return;
    if (r.why === 'choose') setChoices(wallets());
    else if (r.why === 'nowallet') setNone(true);
    else setErr(r.why === 'rejected' ? t.acRejected : t.acFailed(r.detail ?? ''));
  };
  const button = <button className="btn-primary sh-login" disabled={busy} onClick={() => void enter()}>{busy ? <><span className="spin" aria-hidden />{t.acLoggingIn}</> : <><Icon name="user" size={16} />{t.acLogin}</>}</button>;
  const detour = (
    <>
      {choices && (
        <div className="sh-wallets" role="group" aria-label={t.acPick}>
          <b>{t.acPick}</b>
          {choices.map((w) => <button key={w.id} className="btn" onClick={() => void enter(w.id)}>{w.icon ? <img src={w.icon} alt="" width={20} height={20} /> : <Icon name="shield" size={16} />}{w.name}</button>)}
        </div>
      )}
      {none && <p className="bd-alert"><b>{t.acNoWalletTitle}</b> {t.acNoWallet} <a href="https://metamask.io/download/" target="_blank" rel="noreferrer">{t.acGetWallet} ↗</a></p>}
      {err && <p className="hire-sub warn" role="alert">{err}</p>}
    </>
  );
  return { button, detour };
}

/** Share one of your own agents: pick a fee, see the name it goes under, then copy the link. */
export function ShareSheet({ spec, onClose }: { spec: MadeSpec; onClose: () => void }) {
  const { t, lang } = useT();
  const toast = useToast();
  const session = useSession();
  const { mine, reload } = useMineShared();
  const had = mine && mine !== 'fail' ? mine.agents.find((x) => x.sourceId === spec.id && !x.removedAt) : undefined;
  // A fee can be picked only where a vault can pay it: the server says so (version-3 vaults). Unknown means no picker.
  const feesLive = useFeesLive();
  const [picked, setFee] = useState<number | null>(null);
  const fee = feesLive ? picked ?? 50 : 0;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState<SharedAgent | null>(null);
  const shared = done ?? had ?? null;
  const pool = ['BTC', 'ETH', 'HSK'].includes(baseOf(spec.market));
  const nick = session ? nickOf(session.address, lang) : '';
  const login = useSheetLogin();
  const go = async () => {
    setBusy(true); setErr('');
    const r = await publishShared(spec, fee, nick);
    setBusy(false);
    if (!r.ok) { setErr(why(t, r.why)); return; }
    setDone(r.agent); toast(t.shDone); reload();
  };
  const stop = async () => {
    if (!shared) return;
    setBusy(true);
    const ok = await unpublishShared(shared.id);
    setBusy(false);
    if (!ok) { setErr(t.shWhy.failed); return; }
    toast(t.shStopped); setDone(null); reload(); onClose();
  };
  const link = shared ? linkOf(shared.id) : '';
  return (
    <Modal title={t.shSheetTitle(spec.name)} onClose={onClose} actions={shared ? <>
      <button className="btn-text danger" disabled={busy} onClick={() => void stop()}>{t.shStop}</button>
      <button className="btn-primary" onClick={() => copy(link, () => toast(t.copied))}>{t.shCopyLink}</button>
    </> : <>
      <button className="btn-text" onClick={onClose}>{t.cancel}</button>
      {/* Logged out, the main button logs in (the share goes under that wallet); then it becomes "Share it". */}
      {!session && pool ? login.button
        : <button className="btn-primary" disabled={!session || !pool || busy || mine === null && !!session} onClick={() => void go()}>{busy ? <span className="spin" aria-hidden /> : <Icon name="share" size={16} />}{t.shGo}</button>}
    </>}>
      <div className="sh-sheet">
        <div className="hire-who"><Face rule="made" base={baseOf(spec.market)} size="lg" /><p>{spec.name}<small>{ruleLines(t, { rule: 'made', made: spec })[0]}</small></p></div>
        {shared ? (
          <>
            <p className="sh-ok"><Icon name="check" size={16} />{t.shDone}</p>
            <label className="field"><span>{t.shLink}</span>
              <div className="sh-linkbox"><input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label={t.shLink} /><button className="btn" onClick={() => copy(link, () => toast(t.copied))}>{t.copy}</button></div>
            </label>
            <ul className="sh-facts"><li className={shared.feeBps ? 'fee' : ''}><Icon name="coin" size={14} />{feeLabel(t, shared.feeBps)}</li><li><Icon name="bot" size={14} />{t.shHires(shared.hires)}</li><li><Icon name="heart" size={14} />{t.lkCount(shared.likes)}</li></ul>
          </>
        ) : (
          <>
            <p className="sh-lead">{t.shSheetSub}</p>
            {feesLive ? (
              <div className="field">
                <span>{t.shPickFee}</span>
                <div className="sh-fees" role="radiogroup" aria-label={t.shPickFee}>
                  {FEE_CHOICES.map((f) => <button key={f} type="button" role="radio" aria-checked={fee === f} className={fee === f ? 'on' : ''} onClick={() => setFee(f)}>{f ? feeText(f) : t.shFeeNone}</button>)}
                </div>
                <p className="sh-note">{fee ? `${t.shFeeEx(money(feeOn(100, fee)))} ` : ''}{t.shFeeHow}</p>
              </div>
            ) : <p className="sh-note">{t.shFeeLater}</p>}
            {session && <p className="sh-as"><span>{t.shAs}</span><b>{whoText(lang, { id: '', creator: session.address, nick })}</b></p>}
            <p className="sh-label"><Icon name="info" size={14} />{t.shLabel}</p>
            {!session && <p className="bd-alert warn">{t.shLogin}</p>}
            {!session && login.detour}
            {!pool && <p className="bd-alert warn">{t.shOnlyPool}</p>}
          </>
        )}
        {err && <p className="hire-sub warn" role="alert">{err}</p>}
      </div>
    </Modal>
  );
}

/** "Agents I shared": each with its real hire count and fee, and what the vaults have paid this wallet on-chain. */
export function MyShared({ onBuild }: { onBuild: () => void }) {
  const { t, lang } = useT();
  const toast = useToast();
  const session = useSession();
  const { mine, reload } = useMineShared();
  const list = mine && mine !== 'fail' ? mine.agents : [];
  const fees = useFeesShared();
  const live = useMemo(() => list.filter((x) => !x.removedAt).length, [list]);
  const when = (ms: number) => new Date(ms).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  return (
    <section className="sh-mine" aria-labelledby="sh-mine-title">
      <header className="sh-mine-head">
        <h2 id="sh-mine-title">{t.shMineTitle}</h2>
        {list.length > 0 && <span className="bd-count">{live}</span>}
      </header>
      {!session ? <p className="muted">{t.shMineLogin}</p> : mine === 'fail' ? <StateBox title={t.shFail} retry={t.retry} onRetry={reload} compact /> : (
        <>
          <div className="sh-earned">
            <span className="sh-earned-k">{t.shEarned}</span>
            {fees === null ? <b className="wait"><span className="spin" aria-hidden />{t.shChecking}</b>
              : fees.state === 'ok' ? <><b>${money(Number(fees.totalUsdt))} <small>USDT</small></b><small>{t.shEarnedSub(fees.payments, fees.vaults)}</small></>
              : <small className="warn">{t.shUnavail[fees.reason]}</small>}
          </div>
          {mine === null ? <div className="sh-mine-skel skel-block" /> : !list.length ? (
            <p className="sh-mine-empty">{t.shMineEmpty} <button className="btn-text" onClick={onBuild}>{t.navBuild} →</button></p>
          ) : (
            <ul className="sh-mine-list">
              {list.map((s) => (
                <li key={s.id} className={s.removedAt ? 'off' : ''}>
                  <Face rule="made" base={baseOf(s.spec.market)} size="sm" />
                  <span className="sh-mine-name"><b>{s.spec.name}</b><small>{baseOf(s.spec.market)} · {when(s.createdAt)}{s.removedAt ? ` · ${t.shStoppedTag}` : ''}</small></span>
                  <span className="sh-mine-num"><b>{s.hires}</b><small>{t.shHiresK}</small></span>
                  <span className="sh-mine-num"><b>{s.feeBps ? feeText(s.feeBps) : '0%'}</b><small>{t.shPickFee}</small></span>
                  <span className="sh-mine-act">
                    {!s.removedAt && <button className="btn" onClick={() => copy(linkOf(s.id), () => toast(t.copied))}><Icon name="copy" size={16} />{t.shCopyLink}</button>}
                    {!s.removedAt && <button className="btn-text danger" onClick={() => void unpublishShared(s.id).then((ok) => { toast(ok ? t.shStopped : t.shWhy.failed); reload(); })}>{t.shStop}</button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
