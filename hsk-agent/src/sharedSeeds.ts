// Ten example agents, written by the Moa team, so the "Made by people" tab has something to open, backtest, hire and
// rank before anyone has shared their own. They are what they say they are:
//  - real rules in the builder's own data (src/spec.ts), checked by `problems()` like any made agent, scored by the
//    same backtest, hired like any shared agent;
//  - labelled everywhere as an example by the Moa team: no nickname, no wallet, nobody invented;
//  - no creator fee, and nobody can stop sharing them (the server serves them beside what people shared);
//  - their hires and likes are the server's real counts and start at zero. Nothing here, or anywhere, adds to them.
// The rules are common textbook shapes on daily candles. None was tuned on Moa's data, and none is a recommendation.
import type { SharedAgent, TwoLang } from './share.ts';
import type { Cond, Term, TermKind } from './spec.ts';

const P: Term = { k: 'price' };
const T = (k: TermKind, n: number): Term => ({ k, n });
const up = (a: Term, b: Term): Cond => ({ a, op: 'above', b });
const dn = (a: Term, b: Term): Cond => ({ a, op: 'below', b });
const ZERO = T('num', 0);

const BTC = 'BTCUSDT-PERPETUAL', ETH = 'ETHUSDT-PERPETUAL', HSK = 'HSKUSDT';

/** The examples have no maker's wallet: the zero address, which nobody holds and no fee is ever sent to (the fee is 0). */
export const SEED_CREATOR = '0x0000000000000000000000000000000000000000';
/** The day they were written, 28 Nov 2026 (UTC), a minute apart so "newest" has an order. */
const WRITTEN = Date.UTC(2026, 10, 28);

interface SeedDef { id: string; market: string; name: TwoLang; line: TwoLang; buy: Cond[]; sell: Cond[] }
const DEFS: SeedDef[] = [
  {
    id: 'moaex01', market: BTC,
    name: { ko: 'BTC 느긋한 추세', en: 'BTC Easy Rider' },
    line: { ko: '200일 평균 위에서, 50일 평균도 그 위일 때만 타요.', en: 'Rides only above the 200-day average, with the 50-day above it too.' },
    buy: [up(P, T('sma', 200)), up(T('sma', 50), T('sma', 200))], sell: [dn(P, T('sma', 200))],
  },
  {
    id: 'moaex02', market: BTC,
    name: { ko: 'BTC 눌림목 줍기', en: 'BTC Dip Picker' },
    line: { ko: '큰 흐름이 위일 때, 잠깐 눌리면 사요.', en: 'Buys a short dip while the long trend is up.' },
    buy: [up(P, T('sma', 200)), dn(T('rsi', 14), T('num', 35))], sell: [up(T('rsi', 14), T('num', 60))],
  },
  {
    id: 'moaex03', market: BTC,
    name: { ko: 'BTC 신고가 따라가기', en: 'BTC New-High Chaser' },
    line: { ko: '30일 최고가를 넘으면 타고, 15일 최저가를 깨면 내려요.', en: 'Gets on at a 30-day high, off at a 15-day low.' },
    buy: [up(P, T('high', 30))], sell: [dn(P, T('low', 15))],
  },
  {
    id: 'moaex04', market: BTC,
    name: { ko: 'BTC 일주일 기세', en: 'BTC One-Week Push' },
    line: { ko: '일주일 전보다 올랐고 10일 평균선 위면 타요.', en: 'Rides when it is up on the week and above its 10-day line.' },
    buy: [up(T('ret', 7), ZERO), up(P, T('ema', 10))], sell: [dn(T('ret', 7), ZERO)],
  },
  {
    id: 'moaex05', market: ETH,
    name: { ko: 'ETH 반년의 물결', en: 'ETH Half-Year Tide' },
    line: { ko: '반년 전보다 올랐고 100일 평균 위일 때만 들어요.', en: 'Holds only when it is up on six months and above the 100-day average.' },
    buy: [up(T('ret', 180), ZERO), up(P, T('sma', 100))], sell: [dn(P, T('sma', 100))],
  },
  {
    id: 'moaex06', market: ETH,
    name: { ko: 'ETH 두 줄 교차', en: 'ETH Two Lines' },
    line: { ko: '20일 평균선이 60일 평균선 위로 가면 타요.', en: 'Rides while the 20-day line is above the 60-day line.' },
    buy: [up(T('ema', 20), T('ema', 60))], sell: [dn(T('ema', 20), T('ema', 60))],
  },
  {
    id: 'moaex07', market: ETH,
    name: { ko: 'ETH 오르막의 쉼표', en: 'ETH Uptrend Pause' },
    line: { ko: '오르는 흐름에서 며칠 쉬어 갈 때 사요.', en: 'Buys when an uptrend takes a few days off.' },
    buy: [up(P, T('sma', 60)), dn(T('ret', 5), ZERO)], sell: [dn(P, T('sma', 60))],
  },
  {
    id: 'moaex08', market: ETH,
    name: { ko: 'ETH 잔잔한 오름', en: 'ETH Calm Climb' },
    line: { ko: '과열 없이 20일 평균 위에 있을 때 들어가요.', en: 'Gets in above the 20-day average while it is not stretched.' },
    buy: [up(P, T('sma', 20)), dn(P, T('bollUp', 20))], sell: [dn(P, T('bollLo', 20))],
  },
  {
    id: 'moaex09', market: HSK,
    name: { ko: 'HSK 짧은 파도', en: 'HSK Short Wave' },
    line: { ko: '4일 평균선이 12일 평균선 위로 가면 타요.', en: 'Rides while the 4-day line is above the 12-day line.' },
    buy: [up(T('ema', 4), T('ema', 12))], sell: [dn(T('ema', 4), T('ema', 12))],
  },
  {
    id: 'moaex10', market: HSK,
    name: { ko: 'HSK 급락 뒤 반등', en: 'HSK Bounce' },
    line: { ko: '며칠 크게 빠지면 사고, 되돌아오면 팔아요.', en: 'Buys after a few hard days down, sells when it comes back.' },
    buy: [dn(T('rsi', 7), T('num', 25))], sell: [up(T('rsi', 7), T('num', 55))],
  },
];

/** The ids of the examples. A person's share gets ten hex characters from the server, so the two can never meet. */
const IDS: ReadonlySet<string> = new Set(DEFS.map((d) => d.id));
export const isSeed = (id: string | undefined) => !!id && IDS.has(id);

/**
 * The examples as the server lists them, before its counts: no hires and no likes. The rule's own name is the English
 * one (a rule carries one name); screens show `seed.name` in the reader's language.
 */
export const seedAgents = (): SharedAgent[] => DEFS.map((d, i) => ({
  id: d.id, creator: SEED_CREATOR, feeBps: 0, createdAt: WRITTEN + i * 60_000, hires: 0, likes: 0,
  seed: { name: d.name, line: d.line },
  spec: { id: d.id, name: d.name.en, market: d.market, buy: d.buy, sell: d.sell, createdAt: WRITTEN + i * 60_000 },
}));
