// Moa's agents: one fixed rule on one coin. One scoring module serves the agent market, the agents under
// the chart, Moa's cards and the server's recommend tool, so the same agent shows the same numbers everywhere.
//  - Position agents: long or flat, decided at each daily close on HashKey Global candles. The published
//    classics come first (12-month time-series momentum, the Turtle 20/10 breakout, the 200-day average timing
//    rule, the 50/200 golden cross), then standard indicator rules (MA50, EMA 20/50, RSI bounce, Bollinger).
//  - Collect agents (daily, smart, trend-filter and RSI-weighted DCA): a buy every day on Gate daily candles,
//    bigger on some days, smaller or skipped on others. Their returns are on the money put in so far, and a period's
//    result is a fresh DCA started at the period's start (`periodResult`).
// Every agent of a coin is scored over the same window, the last three years, or for a younger coin from the same
// start date for all of its agents (`coinWindow`), so returns, holding and worst drops compare like for like.
// Decisions and live signals read closed daily candles only (the candle still forming is left out). HashKey's own candles only go back to its listing dates
// (2024-05-29 for the BTC and ETH perpetuals), so the days before that are Gate spot daily candles joined in
// front; an agent whose window crosses the join says so (`seam`).
// Runnable: HSKSwap has a pool for the coin (HSK, ETH, BTC), so the agent can trade from the vault.
// Costs: every trade (and every DCA buy) pays the one side-cost function (fills.ts `sideCost`): on HSKSwap the 0.3%
// fee, the pool's moving gap to the exchange and price impact at the hire sheet's default amounts; 0.1% per trade
// for signal-only agents (HashKey Global). Nothing here is invented: every number comes from the candles the
// exchanges return and the pool read on chain.
import * as cex from './cex.ts';
import { gateDailyRange } from './gate.ts';
import * as I from './indicators.ts';
import type { Asset } from './intent.ts';
import { INTERVAL_SECONDS, PER_DAY, WINDOW_DAYS, intervalOf, series, specLines, specNeed, specPane, specPositions, type MadeSpec, type SpecInterval } from './spec.ts';
import { DCA_BUY_USD, exchangeModel, haircutModel, impact, measureBasis, poolModel, sideCost, usableFill, type FillModel } from './fills.ts';
import type { Decision } from './journal.ts';
import { poolDetail, poolState } from './dex.ts';
import { MADE_PREFIX, madeById, madeList } from './madeStore.ts';
import { spreadAgent } from './spread.ts';
import { aiAgentOf, SIGNAL_KEYS, type AiDecision, type AiState, type Paper } from './aiPilot.ts';
import type { SharedTag } from './share.ts';

export type PositionRule =
  | 'tsmom' | 'multiTrend' | 'dualMom' | 'trend200' | 'golden' | 'break' | 'turtle2' | 'donchian' | 'ma520' | 'triple'
  | 'macd' | 'ichimoku' | 'keltner' | 'psar' | 'adx' | 'aroon' | 'cryptoMom' | 'rsi2' | 'double7'
  | 'trend' | 'ema' | 'rsi' | 'boll' | ShortRule | QuantRule | 'spread' | 'aiPilot';
/**
 * Short-term agents: standard rules run on hourly or 4-hour candles, so they trade in hours and days instead of
 * weeks. Where the source is a daily rule this is Moa's shorter version, with no published test (PROOF 'none').
 */
export type ShortRule = 'rsi2h' | 'rsi2q' | 'ema921h' | 'macd4h' | 'bollh' | 'rsih' | 'donch1h' | 'donch4h';
/**
 * The research set (scratchpad/quant-research.md, "implement in this order" #1–#7), daily candles:
 *  - holding a share of the money between 0 and 1 (WEIGHT_RULES): volatility-targeted holding (B1), the Donchian
 *    ensemble with midpoint stops and volatility sizing (A1), multi-horizon momentum (A3), core plus trend (B3) and
 *    the price-above-average ensemble (A2);
 *  - in or out with a chandelier stop (C1): the 20-day breakout (A4) and the Turtle/Donchian rules with the stop added.
 */
export type QuantRule = WeightRule | 'brkAtr' | 'breakC' | 'turtle2C' | 'donchianC';
export type WeightRule = 'volTarget' | 'donchEns' | 'tsmom3' | 'coreTrend' | 'maEns' | 'basket';
/**
 * The default basket (research/strategy-selection.md §2 and §6), chosen from the literature before looking at Moa's
 * backtests: half of the money always in the coin, the other half × a slow trend blend, the share of the 3-, 6- and
 * 12-month returns that are positive (a third each; Hurst, Ooi & Pedersen 2017 blend several horizons equally).
 * Checked once a month (on the first daily candle of a UTC month), and it trades only when its target moves 25
 * points or more: a wide no-trade band (Novy-Marx & Velikov 2016; Gârleanu & Pedersen 2013 on trading toward the
 * target because of costs). Targets are 50%, 67%, 83% or 100%, so with the band it trades on a change of at least
 * two signals and then goes all the way: the "partway" refinement is left out to keep the backtest and the live
 * runner (which rebalances to the target) the same. Equal weighting over picking: DeMiguel, Garlappi & Uppal 2009.
 */
export const BASKET_BAND = 0.25;
/** Each weight rule's rebalance band: the share held only moves when its target moves this far (research: B1 15 points, the others 10). */
export const BAND: Record<WeightRule, number> = { volTarget: 0.15, donchEns: 0.10, tsmom3: 0.10, coreTrend: 0.10, maEns: 0.10, basket: BASKET_BAND };
export const isWeightRule = (rule: RuleId): rule is WeightRule => rule in BAND;
/**
 * Retired by the research: the evidence is against them on BTC and ETH (large coins show momentum, not reversal) or
 * they cannot survive the costs. Hidden from the market, rankings and Moa's picks; still scored for anyone who hired one.
 */
export const isRetired = (a: { rule: RuleId; base: string }) => a.rule === 'macd' || ((a.rule === 'rsi2' || a.rule === 'double7' || a.rule === 'boll') && (a.base === 'BTC' || a.base === 'ETH'));
/** Demoted to "classic": single-setting rules the research says newer ensembles supersede, or with no crypto evidence. */
// 12-month time-series momentum is promoted out of it (with the 1/3/12 blend and dual momentum): the research's strongest prior.
export const DEMOTED: ReadonlySet<RuleId> = new Set<RuleId>(['golden', 'ichimoku', 'trend200', 'break', 'turtle2', 'donchian', 'psar', 'adx', 'aroon', 'keltner']);
export type CollectRule = 'daily' | 'smart' | 'trendDca' | 'rsiDca';
/** `made` is an agent someone built themselves (its rule is data: see spec.ts). */
export type RuleId = PositionRule | CollectRule | 'made';
export type Style = 'trend' | 'revert' | 'collect';
export type Risk = 1 | 2 | 3;

/**
 * Where a rule comes from, which is also the first key of every default order:
 *  1: a published strategy with a record in the industry or the literature
 *     (tsmom: Moskowitz, Ooi and Pedersen 2012, the core of managed-futures funds; break: the Turtle traders'
 *     System 1 entry and exit, Dennis and Eckhardt 1983; trend200: Faber's 10-month average timing rule, 2007,
 *     checked daily here; golden: the 50/200-day cross, the most widely followed long-term trend signal);
 *  2: a standard indicator rule traders know (MA50, EMA cross, Wilder's RSI, Bollinger bands, plain DCA);
 *  3: Moa's own variation of one of those.
 * The names and the caveats shown to the user are in i18n (agOrigin, agOriginNote).
 */
export type Tier = 1 | 2 | 3;
export const TIER: Record<RuleId, Tier> = {
  tsmom: 1, multiTrend: 1, dualMom: 1, trend200: 1, golden: 1, break: 1, turtle2: 1, donchian: 1, ma520: 1, triple: 1,
  macd: 1, ichimoku: 1, keltner: 1, psar: 1, adx: 1, aroon: 1, cryptoMom: 1, rsi2: 1, double7: 1, daily: 1,
  trend: 2, ema: 2, rsi: 2, boll: 2,
  smart: 3, trendDca: 3, rsiDca: 3, made: 3,
  // Standard indicator rules on shorter candles (the indicator itself has no preferred candle length) ...
  ema921h: 2, macd4h: 2, bollh: 2, rsih: 2,
  // ... and shorter versions of published daily systems: Moa's own variation.
  rsi2h: 3, rsi2q: 3, donch1h: 3, donch4h: 3,
  // The research set: published strategies (tier 1), and Moa's combinations of published parts (tier 3).
  volTarget: 1, donchEns: 1, tsmom3: 1, maEns: 1, brkAtr: 1, coreTrend: 3, breakC: 3, turtle2C: 3, donchianC: 3,
  // The default basket: a fixed combination of published parts.
  basket: 3,
  // The spread hunter (src/spread.ts): Moa's own rule, read off recorded HSKSwap vs exchange gaps.
  spread: 3,
  // Moa AI (src/aiPilot.ts): an AI model decides, inside fixed limits. No rule, no backtest.
  aiPilot: 3,
};
/**
 * What stands behind a rule, said plainly on every agent:
 *  paper: tested in a published paper; record: run with real money and published afterwards;
 *  book: published by its author and widely used, with no formal test of this exact rule;
 *  common: a widely followed signal with no single author; none: nothing published, only the backtest here.
 */
export type Proof = 'paper' | 'record' | 'book' | 'common' | 'none';
/**
 * How long an agent holds the coin once it buys: days (short, 단기 "며칠 안에"), weeks (swing, 중기 "몇 주"), or months
 * (long, 장기 "몇 달씩"). Measured: the median holding time of its backtest's round trips (`medianHoldDays`, kept on
 * the agent as `holdDays`), cut at SHORT_MAX_DAYS and SWING_MAX_DAYS. It is how the agent behaves, not how well it did.
 * HORIZON below is the fallback from the length of the history the rule looks at, for an agent with no measured
 * round trip (Moa AI, a hunter with no buy yet, a rule that never traded).
 */
export type Horizon = 'long' | 'swing' | 'short';
export const HORIZONS: Horizon[] = ['long', 'swing', 'short'];
/** 단기 says "within days": at most ten days held (a week and a half), weighted by days (`medianHoldDays`). */
export const SHORT_MAX_DAYS = 10;
/** 중기 says "weeks": up to about two months (eight to nine weeks). Longer than that is months: 장기. */
export const SWING_MAX_DAYS = 60;
/** The column for a median holding time in days. */
export const horizonForDays = (days: number): Horizon => (days <= SHORT_MAX_DAYS ? 'short' : days <= SWING_MAX_DAYS ? 'swing' : 'long');
/**
 * How long the backtest typically held the coin, weighted by time: the length of the holding that covers the middle
 * day of all the days it was in the coin. A plain median of round trips is dominated by quick whipsaws (a 200-day trend
 * rule with many 2-day false starts and a few 150-day holds would read "4 days"); weighting by days says how long your
 * money is actually held. Each round trip runs from an entry (a buy that is not a resize) to its exit (a sell that is
 * not a resize); a position still open at `to` counts up to `to`. A DCA agent never sells, so each buy is held until
 * `to`. Undefined when it never bought.
 */
export function medianHoldDays(a: Pick<Agent, 'marks' | 'to' | 'kind'>): number | undefined {
  const spans: number[] = [];
  const marks = [...a.marks].sort((x, y) => x.time - y.time);
  if (a.kind === 'collect') for (const m of marks) { if (m.side === 'buy') spans.push((a.to - m.time) / DAY); }
  else {
    let open: number | undefined;
    for (const m of marks) {
      if (m.resize) continue;
      if (m.side === 'buy' && open === undefined) open = m.time;
      else if (m.side === 'sell' && open !== undefined) { spans.push((m.time - open) / DAY); open = undefined; }
    }
    if (open !== undefined) spans.push((a.to - open) / DAY);
  }
  if (!spans.length) return undefined;
  const s = spans.filter((x) => x > 0).sort((x, y) => x - y);
  if (!s.length) return 0;
  const half = s.reduce((acc, x) => acc + x, 0) / 2;
  let run = 0;
  for (const x of s) { run += x; if (run >= half) return x; }
  return s[s.length - 1];
}
export const HORIZON: Record<Exclude<RuleId, 'made'>, Horizon> = {
  tsmom: 'long', multiTrend: 'long', dualMom: 'long', trend200: 'long', golden: 'long', turtle2: 'long',
  daily: 'long', smart: 'long', trendDca: 'long', rsiDca: 'long',
  break: 'swing', donchian: 'swing', macd: 'swing', ichimoku: 'swing', keltner: 'swing', adx: 'swing', aroon: 'swing', cryptoMom: 'swing', trend: 'swing', ema: 'swing', boll: 'swing',
  ma520: 'short', triple: 'short', psar: 'short', rsi2: 'short', double7: 'short', rsi: 'short',
  rsi2h: 'short', rsi2q: 'short', ema921h: 'short', macd4h: 'short', bollh: 'short', rsih: 'short', donch1h: 'short', donch4h: 'short',
  volTarget: 'long', coreTrend: 'long', basket: 'long', turtle2C: 'long', donchEns: 'swing', tsmom3: 'swing', maEns: 'swing', brkAtr: 'swing', breakC: 'swing', donchianC: 'swing',
  spread: 'short',
  aiPilot: 'short',
};
/**
 * The column an agent belongs to: by its measured median holding time when it has one (`holdDays`), else by its rule
 * (HORIZON); a made rule with no round trip yet by the longest stretch of days any of its conditions looks at.
 */
export function horizonOf(a: { rule: RuleId; made?: MadeSpec; holdDays?: number }): Horizon {
  if (a.holdDays !== undefined && Number.isFinite(a.holdDays)) return horizonForDays(a.holdDays);
  if (a.rule !== 'made') return HORIZON[a.rule];
  const days = Math.max(0, ...[...(a.made?.buy ?? []), ...(a.made?.sell ?? [])].flatMap((c) => [c.a, c.b]).filter((x) => x.k !== 'num').map((x) => x.n ?? 0));
  return days >= 100 ? 'long' : days >= 15 ? 'swing' : 'short';
}

export const PROOF: Record<RuleId, Proof> = {
  tsmom: 'paper', multiTrend: 'paper', dualMom: 'paper', trend200: 'paper', cryptoMom: 'paper',
  break: 'record', turtle2: 'record',
  donchian: 'book', ma520: 'book', triple: 'book', macd: 'book', ichimoku: 'book', keltner: 'book', psar: 'book', adx: 'book', aroon: 'book', rsi2: 'book', double7: 'book', daily: 'book',
  golden: 'common',
  trend: 'none', ema: 'none', rsi: 'none', boll: 'none', smart: 'none', trendDca: 'none', rsiDca: 'none', made: 'none',
  rsi2h: 'none', rsi2q: 'none', ema921h: 'none', macd4h: 'none', bollh: 'none', rsih: 'none', donch1h: 'none', donch4h: 'none',
  // Peer-reviewed or working-paper tests (each text says which, and that the costs and assets differed); a practitioner
  // rule for the chandelier stop; nothing published for the 50/50 blend.
  // The basket's parts are published (its text says which); the mix itself is not, so like core-plus-trend it is 'none'.
  volTarget: 'paper', donchEns: 'paper', tsmom3: 'paper', maEns: 'paper', brkAtr: 'paper', coreTrend: 'none', basket: 'none', breakC: 'book', turtle2C: 'book', donchianC: 'book',
  spread: 'none',
  aiPilot: 'none',
};
/** The candles a short-term rule decides on. Every other rule is daily. */
export const SHORT_INTERVAL: Record<ShortRule, Exclude<SpecInterval, '1d'>> = {
  rsi2h: '1h', rsi2q: '4h', ema921h: '1h', macd4h: '4h', bollh: '1h', rsih: '1h', donch1h: '1h', donch4h: '4h',
};
/** The candle interval any rule decides on. */
export const ruleInterval = (rule: RuleId): SpecInterval => (rule in SHORT_INTERVAL ? SHORT_INTERVAL[rule as ShortRule] : '1d');
/** Short-term rules that are an existing rule unchanged, only on shorter candles. */
const SAME_AS: Partial<Record<ShortRule, PositionRule>> = { macd4h: 'macd', bollh: 'boll', rsih: 'rsi', donch1h: 'break', donch4h: 'break' };
/** Days of history a rule needs before its first decision (the slow ones need their long averages). */
const NEED: Partial<Record<RuleId, number>> = { tsmom: 365, multiTrend: 365, dualMom: 365, trend200: 200, golden: 200, rsi2: 200, double7: 200, ichimoku: 90, rsi2h: 200, rsi2q: 200, donchEns: 151, tsmom3: 92, coreTrend: 92, maEns: 100, basket: 365 };

export const POSITION_RULES: { id: PositionRule; style: Style; risk: Risk }[] = [
  { id: 'tsmom', style: 'trend', risk: 2 },
  { id: 'multiTrend', style: 'trend', risk: 2 },
  { id: 'dualMom', style: 'trend', risk: 2 },
  { id: 'trend200', style: 'trend', risk: 2 },
  { id: 'golden', style: 'trend', risk: 2 },
  { id: 'break', style: 'trend', risk: 3 },
  { id: 'turtle2', style: 'trend', risk: 2 },
  { id: 'donchian', style: 'trend', risk: 3 },
  { id: 'ma520', style: 'trend', risk: 3 },
  { id: 'triple', style: 'trend', risk: 3 },
  { id: 'macd', style: 'trend', risk: 3 },
  { id: 'ichimoku', style: 'trend', risk: 2 },
  { id: 'keltner', style: 'trend', risk: 3 },
  { id: 'psar', style: 'trend', risk: 3 },
  { id: 'adx', style: 'trend', risk: 3 },
  { id: 'aroon', style: 'trend', risk: 3 },
  { id: 'cryptoMom', style: 'trend', risk: 3 },
  { id: 'rsi2', style: 'revert', risk: 2 },
  { id: 'double7', style: 'revert', risk: 2 },
  { id: 'trend', style: 'trend', risk: 2 },
  { id: 'ema', style: 'trend', risk: 2 },
  { id: 'rsi', style: 'revert', risk: 3 },
  { id: 'boll', style: 'revert', risk: 1 },
  { id: 'rsi2h', style: 'revert', risk: 3 },
  { id: 'rsi2q', style: 'revert', risk: 3 },
  { id: 'ema921h', style: 'trend', risk: 3 },
  { id: 'macd4h', style: 'trend', risk: 3 },
  { id: 'bollh', style: 'revert', risk: 3 },
  { id: 'rsih', style: 'revert', risk: 3 },
  { id: 'donch1h', style: 'trend', risk: 3 },
  { id: 'donch4h', style: 'trend', risk: 3 },
  { id: 'basket', style: 'trend', risk: 1 },
  { id: 'volTarget', style: 'trend', risk: 2 },
  { id: 'donchEns', style: 'trend', risk: 2 },
  { id: 'tsmom3', style: 'trend', risk: 2 },
  { id: 'coreTrend', style: 'trend', risk: 2 },
  { id: 'maEns', style: 'trend', risk: 2 },
  { id: 'brkAtr', style: 'trend', risk: 3 },
  { id: 'breakC', style: 'trend', risk: 3 },
  { id: 'turtle2C', style: 'trend', risk: 2 },
  { id: 'donchianC', style: 'trend', risk: 3 },
];
export const COLLECT_RULES: { id: CollectRule; risk: Risk }[] = [
  { id: 'daily', risk: 1 },
  { id: 'smart', risk: 1 },
  { id: 'trendDca', risk: 1 },
  { id: 'rsiDca', risk: 2 },
];
const COLLECT_IDS = new Set<string>(COLLECT_RULES.map((r) => r.id));

/** Coins with an HSKSwap pool: the only ones the vault can trade. */
export const RUNNABLE: Asset[] = ['HSK', 'ETH', 'BTC'];
export const isRunnable = (base: string): base is Asset => (RUNNABLE as string[]).includes(base);
/** Markets in the agent market. BTC and ETH follow their perpetuals; the rest are HashKey spot pairs. */
export const SIGNAL_MARKETS = ['BTCUSDT-PERPETUAL', 'ETHUSDT-PERPETUAL', 'HSKUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'DOGEUSDT']
  .map((s) => cex.MARKETS.find((m) => m.symbol === s))
  .filter((m): m is cex.Market => !!m);

export const FEE_HSKSWAP = 0.003;
export const FEE_HASHKEY = 0.001;
const DAY = 86_400;
const WARMUP = 60;          // days of indicator warm-up before the first decision
export const WINDOW = 1095; // every agent is scored over the last three years
const MIN_DAYS = 200;       // a coin with less than this to score an agent on does not get that agent
const DEPTH = 1900;         // days of history wanted: three years, a year of look-back, and room for "all history"
const BASE_USD = DCA_BUY_USD; // collect backtests buy $10 × the day's multiplier
/** The warm-ups the daily rules need (12-month momentum and the basket: a year; most rules WARMUP). */
const NEEDS = [WARMUP, ...Object.values(NEED)];
/**
 * The days every daily agent of a coin is scored over, from how many daily candles the coin has: the last three
 * years, or for a younger coin everything after the longest warm-up of the rules it has enough history for (MIN_DAYS
 * left after the warm-up), so that every agent of the coin starts on the same day and shows the same "holding". DCA
 * agents use the same rule on their own candles, which start on the same day. A rule that needs more warm-up than
 * that gets no agent on the coin (too little left to score).
 */
export function coinWindow(bars: number): number {
  const need = Math.max(WARMUP, ...NEEDS.filter((n) => bars - 1 - n >= MIN_DAYS));
  return Math.max(0, Math.min(WINDOW, bars - 1 - need));
}

export interface Agent {
  id: string;
  kind: 'position' | 'collect';
  rule: RuleId;
  style: Style;
  risk: Risk;
  tier: Tier;
  base: string;
  runnable: boolean;
  source: 'hashkey' | 'gate';
  /** HashKey market the signal reads (position agents). */
  market?: cex.Market;
  fee: number;
  days: number; from: number; to: number;
  /** Position: strategy return. Collect: value ÷ money put in, minus 1. */
  total: number;
  /** Buying once at the start of the window and holding. */
  hold: number;
  /** Worst peak-to-trough drop of the equity curve, 0..1. */
  maxDd: number;
  sharpe: number;
  /** Position: entries. Collect: buys. */
  trades: number;
  inMarket: number;
  /** Position agents: the average share of the money held in the coin (1 while in for an in/out rule), and every
   *  trade made (entries, exits and a weight agent's resizes), so the fee drag can be read off. */
  exposure?: number;
  moves?: number;
  /** A weight agent: today's target share of its budget (before the band) and the band it rebalances on. */
  target?: number;
  band?: number;
  /**
   * How its trades were filled in the backtest (see fills.ts): on the HSKSwap pool with the measured gap and the
   * pool's depth, with a stated haircut when the gap could not be measured, or on the exchange for a coin with no pool.
   * `cost` is one side of a trade of `amountUsd`, everything included.
   */
  fill?: { source: FillModel['source']; fee: number; slip: number; basis?: number; samples: number; impactPct: number; amountUsd: number; cost: number };
  /** The median days held per round trip in the backtest (`medianHoldDays`): what places it in 장기 / 중기 / 단기. */
  holdDays?: number;
  /**
   * The same backtest cut in three at fixed points (see `run`):
   *  - `early`: from the start to the ranking year;
   *  - `pick`: the year that ends where the holdout starts, shown in the detail view (`oosEdge`), plus `rank`: the
   *    worst drop, steadiness and entries of everything before the holdout;
   *  - `holdout`: the last twelfth of the window (three months of three years), shown on its own in the detail view.
   * Nothing ranks or picks on these parts: "beats holding" (`beatsHold`) reads the whole window, the default is fixed
   * in advance, and the list order is the tiers, working now and the worst drop (`byMerit`). No rule's numbers were
   * tuned on any of this data (published or standard settings).
   */
  split?: {
    at: number; holdoutAt: number;
    early: { total: number; hold: number };
    pick: { total: number; hold: number; exposure: number };
    holdout: { total: number; hold: number; exposure: number };
    rank: { maxDd: number; sharpe: number; trades: number; total: number };
  };
  /** What the rule saw on its last candle: the inputs the runner journals with each order (journal.ts). */
  decision?: Decision;
  equity: { time: number; value: number }[];
  /** Buying once at the start and holding, on the same days as `equity` (the line the agent is compared with). */
  bench: { time: number; value: number }[];
  /** The three twelve-month blocks of the window against holding, oldest first (fewer for a younger coin). */
  yearly?: Period[];
  /** What the backtest did and when: every entry and exit (position), every buy with its size (collect). */
  marks: Mark[];
  /** Position: holding right now. Collect: today is a buying day. */
  live: boolean;
  /** Collect: today's buy as a multiple of the base amount (0 = skip). Position: 1 holding, 0 flat. */
  mult: number;
  /** Last close of the candles the agent reads. */
  price: number;
  /** Set when the window starts before the exchange listed the market: days before this time are Gate spot candles. */
  seam?: number;
  /** A made agent's own rule. */
  made?: MadeSpec;
  /** Someone else made it and shared it (see share.ts): who, their fee and the real number of hires. */
  shared?: SharedTag;
  /** The candles it decides on, when they are not daily (a made agent on 4-hour or hourly candles). `days` stays in
   *  days either way; `trades`, `equity` and `marks` are per candle. */
  interval?: SpecInterval;
  /** Moa AI (aiPilot.ts): no backtest; whether the server's AI is deciding, and its recorded decisions and paper result. */
  ai?: { state: AiState; model: string | null; every: number; count: number; decisions: AiDecision[]; paper: Paper | null };
}

/** One action of the backtest, at the close of the day `time` opens. */
export interface Mark {
  time: number;
  side: 'buy' | 'sell';
  price: number;
  /** Collect: the buy as a multiple of the base amount. */
  mult?: number;
  /** Position exits: return of that round trip after fees. */
  ret?: number;
  /** A weight agent changing the size it holds (not an entry or an exit); `mult` is the new share. */
  resize?: true;
}

/* ---------- candles, cached for 10 minutes so live signals refresh ---------- */

type Bar = cex.Candle;
const TTL = 10 * 60_000;
const cache = new Map<string, { at: number; p: Promise<Bar[]> }>();
function cached(key: string, load: () => Promise<Bar[]>, ttl = TTL): Promise<Bar[]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.p;
  const p = load();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => { if (cache.get(key)?.p === p) cache.delete(key); });
  return p;
}
/** Where each HashKey market's own candles begin, when older Gate days were joined in front of them. */
const seams = new Map<string, number>();
/**
 * Daily candles for a HashKey market, with the days before its listing taken from Gate spot. If Gate cannot be
 * reached the HashKey candles are used alone (shorter history, never invented days).
 */
export const dailyHistory = (m: cex.Market) => cached(`hk:${m.symbol}`, async () => {
  const own = await cex.klines(m, '1d', 1000);
  if (!own.length) return own;
  const from = own[own.length - 1].time - DEPTH * DAY;
  if (own[0].time <= from) return own;
  // Prices only: another exchange's volume says nothing about this market, so the joined days carry none.
  const older = (await gateDailyRange(m.base, from, own[0].time - DAY).catch(() => [])).filter((b) => b.time < own[0].time).map((b) => ({ ...b, volume: 0 }));
  if (older.length) seams.set(m.symbol, own[0].time);
  return [...older, ...own];
});
/**
 * The daily candles every daily agent decides on: `dailyHistory` without the candle still forming, so a live signal
 * (holding or not, today's buy) is read off a closed candle, as Moa AI's snapshot is (server/aiPilot.ts), and cannot
 * flip and flip back during the day. The chart keeps drawing the forming candle (`dailyHistory`).
 */
const hashkeyDaily = (m: cex.Market) => dailyHistory(m).then((bars) => closedOnly(bars, '1d'));
/** The longest look-back a condition can ask for (TERM_N's maximum), plus room for the indicators to settle. */
const LOOKBACK_BARS = 460;
/**
 * Closed candles of a made agent's interval, oldest first, from HashKey Global: daily is `dailyHistory`; 4-hour and
 * hourly are paged back (1,000 per request) far enough for the scoring window and the longest look-back. The candle
 * still forming is left out, so a decision is only ever made on a closed candle and cannot flip within the hour.
 * Refreshed every two minutes, so an hourly agent sees a new candle soon after it closes.
 */
export function madeHistory(m: cex.Market, interval: SpecInterval, now = Date.now()): Promise<Bar[]> {
  if (interval === '1d') return dailyHistory(m).then((bars) => closedOnly(bars, '1d', now));
  return cached(`hk:${m.symbol}:${interval}`, async () => {
    const want = WINDOW_DAYS[interval] * PER_DAY[interval] + LOOKBACK_BARS;
    let out: Bar[] = [];
    let end: number | undefined;
    for (let page = 0; page < 4 && out.length < want; page++) {
      const xs = await cex.klines(m, interval, 1000, end);
      if (!xs.length) break;
      out = [...xs.filter((b) => !out.length || b.time < out[0].time), ...out];
      if (xs.length < 1000) break;
      end = xs[0].time * 1000 - 1;
    }
    return closedOnly(out, interval, now);
  }, 2 * 60_000);
}
/** Drop the last candle while it is still open (its interval has not ended yet). */
export const closedOnly = (bars: Bar[], interval: SpecInterval, now = Date.now()) =>
  bars.length && bars[bars.length - 1].time + INTERVAL_SECONDS[interval] > now / 1000 ? bars.slice(0, -1) : bars;
/** Gate daily candles for a coin with an HSKSwap pool (the collect agents and the HSKSwap chart). */
export const collectHistory = (a: Asset) => cached(`gate:${a}`, () => { const now = Math.floor(Date.now() / 1000); return gateDailyRange(a, now - DEPTH * DAY, now + DAY); });
/** The same, closed candles only: what the collect agents decide and are scored on. */
const gateDaily = (a: Asset) => collectHistory(a).then((bars) => closedOnly(bars, '1d'));

/* ---------- fills: the pool a runnable coin trades on (fills.ts) ---------- */

const models = new Map<string, { at: number; p: Promise<FillModel> }>();
const modelsReady = new Map<string, FillModel>();
/** The fill model of a market already read, else the stated one (exchange for a coin with no pool, the haircut for a pool). */
export const fillModel = (m: cex.Market): FillModel => modelsReady.get(m.symbol) ?? (isRunnable(m.base) ? haircutModel() : exchangeModel());
/** A fill model read elsewhere (the server's cache sends the one its list was scored with): used here without reading the chain again. */
export function seedFillModel(symbol: string, model: FillModel, at = Date.now()) {
  modelsReady.set(symbol, model);
  models.set(symbol, { at, p: Promise.resolve(model) });
}
/**
 * How long a read fill model is used before the pool is read again. Reading it is a day of the pool's swaps (44 log
 * reads a pool): every half hour and at every start, that was most of what this server asked the node, and the node
 * stops answering a caller that asks too much. A measured model moves slowly; a haircut may be a failed read, so it
 * is tried again sooner. But a haircut from a read that worked and found too few swaps (`quiet`: the BTC and ETH
 * pools go days without one) is as good an answer as a measured gap: asking again every hour was 88 log reads an
 * hour for nothing.
 */
export const fillKeepMs = (model: FillModel | undefined, quiet = false) => (model?.source === 'pool' || quiet ? 6 * 3_600_000 : 3_600_000);
/** Markets whose last pool read worked (depth and swaps both read) and still gave the haircut: a quiet pool, not a failed read. */
const quietPools = new Set<string>();
/**
 * Read the pool a runnable coin trades on: its depth, and a day of its swaps against the exchange's hourly candles
 * for the gap. Kept for fillKeepMs. Anything that cannot be read falls back to the haircut, never to a better fill.
 */
/** The chain read in flight (or last finished) per market: what `settledFillModel` waits on. */
const reads = new Map<string, Promise<FillModel>>();
export function fillModelFor(m: cex.Market): Promise<FillModel> {
  if (!isRunnable(m.base)) return Promise.resolve(exchangeModel());
  const hit = models.get(m.symbol);
  if (hit && Date.now() - hit.at < fillKeepMs(modelsReady.get(m.symbol), quietPools.has(m.symbol))) return hit.p;
  const asset = m.base as Asset;
  const read = (async () => {
    const [depth, detail, hours] = await Promise.all([poolState(asset).catch(() => undefined), poolDetail(asset, 1).catch(() => null), madeHistory(m, '1h').catch(() => [] as Bar[])]);
    const model = poolModel(depth, detail && hours.length ? measureBasis(detail.swaps, hours) : null);
    if (model.source === 'haircut' && depth && detail && hours.length) quietPools.add(m.symbol); else quietPools.delete(m.symbol);
    return model;
  })();
  reads.set(m.symbol, read);
  // A slow chain read does not hold the agents back: they use the haircut now, and the measured model once it arrives
  // (it then replaces the answer kept below, which would otherwise stay the haircut for as long as a model is kept).
  // A read that came back without the pool's depth never replaces a model that has it (a failed read is not news).
  const at = Date.now();
  void read.then((x) => {
    const had = modelsReady.get(m.symbol);
    const take = usableFill(x) || !usableFill(had) ? x : had!;
    modelsReady.set(m.symbol, take);
    if (models.get(m.symbol)?.at === at) models.set(m.symbol, { at, p: Promise.resolve(take) });
  }, () => undefined);
  const timeout = new Promise<FillModel>((ok) => setTimeout(() => ok(modelsReady.get(m.symbol) ?? haircutModel()), 25_000));
  const p = Promise.race([read.catch(() => haircutModel()), timeout]).then((x) => {
    const had = modelsReady.get(m.symbol);
    if (!had) modelsReady.set(m.symbol, x);
    return usableFill(x) || !usableFill(had) ? x : had;
  });
  models.set(m.symbol, { at, p });
  return p;
}

/**
 * The fill model a list may be PUBLISHED with (the server's cache): it waits for the chain read itself (up to `waitMs`)
 * instead of taking the haircut after 25 seconds, and answers only with a model that has the pool's depth (or the
 * exchange model for a coin with no pool): the read's, else the last one kept (read earlier, or seeded from disk at a
 * start). Null when there is none: the caller then publishes nothing for that market and keeps what it had, because a
 * list scored without the pool's depth leaves out price impact and shows better numbers than a hire would get.
 */
export async function settledFillModel(m: cex.Market, waitMs = 180_000): Promise<FillModel | null> {
  if (!isRunnable(m.base)) return exchangeModel();
  const quick = await fillModelFor(m);
  if (usableFill(quick)) return quick;
  const read = reads.get(m.symbol);
  let late: ReturnType<typeof setTimeout> | undefined;
  const got = read ? await Promise.race([read.catch(() => undefined), new Promise<undefined>((ok) => { late = setTimeout(() => ok(undefined), waitMs); })]) : undefined;
  clearTimeout(late);
  if (usableFill(got)) return got;
  const kept = modelsReady.get(m.symbol);
  return usableFill(kept) ? kept : null;
}

/* ---------- position agents ---------- */

/* ----- the series the rules read (also drawn on the chart, so a buy or sell can be read off it) ----- */

const NANS = (n: number) => new Array<number>(n).fill(NaN);
/** Highest high / lowest low of the n days before each day (today not included). */
const prevHigh = (bars: Bar[], n: number) => bars.map((_, i) => { if (i < n) return NaN; let v = -Infinity; for (let j = i - n; j < i; j++) v = Math.max(v, bars[j].high); return v; });
const prevLow = (bars: Bar[], n: number) => bars.map((_, i) => { if (i < n) return NaN; let v = Infinity; for (let j = i - n; j < i; j++) v = Math.min(v, bars[j].low); return v; });
/** Midpoint of the n-day range ending today (Ichimoku's lines). */
const mid = (bars: Bar[], n: number) => bars.map((_, i) => { if (i < n - 1) return NaN; let h = -Infinity, l = Infinity; for (let j = i - n + 1; j <= i; j++) { h = Math.max(h, bars[j].high); l = Math.min(l, bars[j].low); } return (h + l) / 2; });
const shift = (xs: number[], by: number) => xs.map((_, i) => (i >= by ? xs[i - by] : NaN));
/** EMA of a series that starts with empty values. */
const emaFrom = (xs: number[], n: number) => { const at = xs.findIndex((v) => Number.isFinite(v)); if (at < 0) return NANS(xs.length); return [...NANS(at), ...I.ema(xs.slice(at), n)]; };
/** Wilder's average true range, one value per day. */
function atrSeries(bars: Bar[], n: number): number[] {
  const out = NANS(bars.length);
  let a = 0;
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close));
    if (i <= n) { a += tr / n; if (i === n) out[i] = a; } else { a = (a * (n - 1) + tr) / n; out[i] = a; }
  }
  return out;
}
/** Wilder's parabolic stop-and-reverse (step 0.02, maximum 0.20): the stop, and whether the trend is up. */
function psar(bars: Bar[]): { sar: number[]; up: boolean[] } {
  const n = bars.length, sar = NANS(n), up = new Array<boolean>(n).fill(false);
  if (n < 3) return { sar, up };
  let long = bars[1].close >= bars[0].close, af = 0.02;
  let ep = long ? Math.max(bars[0].high, bars[1].high) : Math.min(bars[0].low, bars[1].low);
  let s = long ? Math.min(bars[0].low, bars[1].low) : Math.max(bars[0].high, bars[1].high);
  sar[1] = s; up[1] = long;
  for (let i = 2; i < n; i++) {
    s += af * (ep - s);
    if (long) {
      s = Math.min(s, bars[i - 1].low, bars[i - 2].low);
      if (bars[i].low < s) { long = false; s = ep; ep = bars[i].low; af = 0.02; } else if (bars[i].high > ep) { ep = bars[i].high; af = Math.min(0.2, af + 0.02); }
    } else {
      s = Math.max(s, bars[i - 1].high, bars[i - 2].high);
      if (bars[i].high > s) { long = true; s = ep; ep = bars[i].high; af = 0.02; } else if (bars[i].low < ep) { ep = bars[i].low; af = Math.min(0.2, af + 0.02); }
    }
    sar[i] = s; up[i] = long;
  }
  return { sar, up };
}
/** Wilder's directional movement: +DI, −DI and ADX. */
function dmi(bars: Bar[], n = 14) {
  const len = bars.length, pdi = NANS(len), mdi = NANS(len), adx = NANS(len);
  let sp = 0, sm = 0, st = 0, a = 0, seen = 0;
  for (let i = 1; i < len; i++) {
    const upMove = bars[i].high - bars[i - 1].high, dnMove = bars[i - 1].low - bars[i].low;
    const p = upMove > dnMove && upMove > 0 ? upMove : 0, m = dnMove > upMove && dnMove > 0 ? dnMove : 0;
    const tr = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close));
    if (i <= n) { sp += p; sm += m; st += tr; if (i < n) continue; } else { sp += p - sp / n; sm += m - sm / n; st += tr - st / n; }
    pdi[i] = st ? (100 * sp) / st : 0; mdi[i] = st ? (100 * sm) / st : 0;
    const dx = pdi[i] + mdi[i] ? (100 * Math.abs(pdi[i] - mdi[i])) / (pdi[i] + mdi[i]) : 0;
    seen++;
    if (seen <= n) { a += dx / n; if (seen === n) adx[i] = a; } else { a = (a * (n - 1) + dx) / n; adx[i] = a; }
  }
  return { pdi, mdi, adx };
}
/** Aroon up and down: how recently the n-day high and low were made (100 = today). */
function aroon(bars: Bar[], n = 25) {
  const up = NANS(bars.length), down = NANS(bars.length);
  for (let i = n; i < bars.length; i++) {
    let hi = i - n, lo = i - n;
    for (let j = i - n; j <= i; j++) { if (bars[j].high >= bars[hi].high) hi = j; if (bars[j].low <= bars[lo].low) lo = j; }
    up[i] = (100 * (n - (i - hi))) / n; down[i] = (100 * (n - (i - lo))) / n;
  }
  return { up, down };
}
const cloud = (bars: Bar[]) => { const t = mid(bars, 9), k = mid(bars, 26); return { a: shift(t.map((v, i) => (v + k[i]) / 2), 26), b: shift(mid(bars, 52), 26) }; };
const keltner = (bars: Bar[]) => { const e = I.ema(bars.map((b) => b.close), 20), a = atrSeries(bars, 10); return { mid: e, up: e.map((v, i) => v + 2 * a[i]) }; };
/** In above `enter`, out below `exit`, holding in between. */
const latch = (n: number, enter: (i: number) => boolean, exit: (i: number) => boolean) => { const pos: boolean[] = []; let on = false; for (let i = 0; i < n; i++) { if (!on && enter(i)) on = true; else if (on && exit(i)) on = false; pos.push(on); } return pos; };

/**
 * The chandelier exit (Charles LeBeau; research C1) on top of any in/out rule: once in, the stop is the highest high
 * of the last `n` candles minus `k` average true ranges (Wilder, `n` candles), and it only ever moves up. A close
 * under it exits, and the agent stays out until the rule itself goes out and gives a fresh entry. Closes only.
 */
export function withTrailingStop(pos: boolean[], bars: Bar[], k = 3, n = 22): boolean[] {
  const atr = atrSeries(bars, n), hh = prevHighIncl(bars, n), out: boolean[] = [];
  let on = false, stop = -Infinity, wait = false;
  for (let i = 0; i < pos.length; i++) {
    const c = bars[i].close, level = Number.isFinite(atr[i]) ? hh[i] - k * atr[i] : -Infinity;
    if (!pos[i]) { on = false; wait = false; out.push(false); continue; }
    if (wait) { out.push(false); continue; }
    if (!on) { on = true; stop = level; out.push(true); continue; }
    stop = Math.max(stop, level);
    if (c < stop) { on = false; wait = true; out.push(false); continue; }
    out.push(true);
  }
  return out;
}
/** Highest high of the n candles ending today (the chandelier's anchor). */
const prevHighIncl = (bars: Bar[], n: number) => bars.map((_, i) => { if (i < n - 1) return NaN; let v = -Infinity; for (let j = i - n + 1; j <= i; j++) v = Math.max(v, bars[j].high); return v; });

/* ----- the research set's sizing: a share of the money per day ----- */

const logRets = (c: number[]) => c.map((x, i) => (i ? Math.log(x / c[i - 1]) : NaN));
/** Annualised EWMA volatility of daily log returns with the given half-life in days (Harvey et al. 2018). */
export function ewmaVol(c: number[], halfLife = 20): number[] {
  const lam = 0.5 ** (1 / halfLife), r = logRets(c), out = NANS(c.length);
  let v = NaN;
  for (let i = 1; i < c.length; i++) {
    if (i < halfLife) continue;
    if (Number.isNaN(v)) { let s = 0; for (let j = 1; j <= i; j++) s += r[j] ** 2; v = s / i; } else v = lam * v + (1 - lam) * r[i] ** 2;
    out[i] = Math.sqrt(v * 365);
  }
  return out;
}
/** Annualised standard deviation of the last n daily returns. */
function rollVol(c: number[], n: number): number[] {
  const r = logRets(c);
  return c.map((_, i) => { if (i < n) return NaN; let m = 0; for (let j = i - n + 1; j <= i; j++) m += r[j]; m /= n; let s = 0; for (let j = i - n + 1; j <= i; j++) s += (r[j] - m) ** 2; return Math.sqrt((s / (n - 1)) * 365); });
}
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
/** Volatility-targeted holding (B1): min(1, 50% / EWMA vol, 20-day half-life). */
const volWeight = (c: number[]) => ewmaVol(c, 20).map((v) => (Number.isFinite(v) && v > 0 ? Math.min(1, 0.5 / v) : 0));
/** Multi-horizon momentum (A3): the share of the 7-, 28- and 91-day returns that are positive, updated once a week (Mondays, UTC). */
function momScore(bars: Bar[]): number[] {
  const c = bars.map((b) => b.close), out: number[] = [];
  let held = 0;
  for (let i = 0; i < c.length; i++) {
    if (i >= 91 && new Date(bars[i].time * 1000).getUTCDay() === 1) held = [7, 28, 91].filter((d) => c[i] > c[i - d]).length / 3;
    out.push(i >= 91 ? held : 0);
  }
  return out;
}
/** The basket's trend blend, read on the first daily candle of each UTC month and held until the next: 0.5 + 0.5 × the share of positive 3/6/12-month returns. */
export function basketTarget(bars: Bar[]): number[] {
  const c = bars.map((b) => b.close), out: number[] = [];
  let held = 0.5;
  for (let i = 0; i < c.length; i++) {
    const month = new Date(bars[i].time * 1000).getUTCMonth(), prev = i ? new Date(bars[i - 1].time * 1000).getUTCMonth() : -1;
    if (i >= 365 && month !== prev) held = 0.5 + (0.5 * [91, 182, 365].filter((d) => c[i] > c[i - d]).length) / 3;
    out.push(held);
  }
  return out;
}
/** Donchian ensemble (A1): per lookback, in on a close above the prior n-day high close; a stop at the n-day close range's midpoint that only rises. */
function donchianVotes(c: number[], lookbacks: number[]): number[] {
  const votes = new Array<number>(c.length).fill(0);
  for (const n of lookbacks) {
    let on = false, stop = -Infinity;
    for (let i = n; i < c.length; i++) {
      let hiPrior = -Infinity, hi = -Infinity, lo = Infinity;
      for (let j = i - n; j < i; j++) hiPrior = Math.max(hiPrior, c[j]);
      for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, c[j]); lo = Math.min(lo, c[j]); }
      const mid = (hi + lo) / 2;
      if (!on && c[i] > hiPrior) { on = true; stop = mid; } else if (on) { stop = Math.max(stop, mid); if (c[i] < stop) on = false; }
      if (on) votes[i] += 1 / lookbacks.length;
    }
  }
  return votes;
}
/** The target share of the money for a weight rule on each day, before the rebalance band. */
export function targets(rule: WeightRule, bars: Bar[]): number[] {
  const c = bars.map((b) => b.close);
  switch (rule) {
    case 'volTarget': return volWeight(c);
    case 'donchEns': { const v = donchianVotes(c, [10, 20, 30, 60, 90, 150]), sd = rollVol(c, 90); return v.map((x, i) => clamp01(Number.isFinite(sd[i]) && sd[i] > 0 ? x * (0.25 / sd[i]) : 0)); }
    case 'tsmom3': return momScore(bars);
    case 'coreTrend': { const w = volWeight(c), m = momScore(bars); return w.map((x, i) => clamp01(0.5 * x + 0.5 * m[i] * x)); }
    case 'maEns': { const ma = [20, 50, 100].map((n) => I.sma(c, n)); return c.map((x, i) => (Number.isFinite(ma[2][i]) ? ma.filter((m) => x > m[i]).length / 3 : 0)); }
    case 'basket': return basketTarget(bars);
  }
}
/** Hold the share until the target moves at least `band` away from it (research: rebalance only on a big enough move). */
export function banded(target: number[], band: number): number[] {
  let w = 0;
  return target.map((x) => { const v = clamp01(x); if (Math.abs(v - w) >= band - 1e-9) w = v; return w; });
}
/** The 20-day breakout (A4) with the chandelier stop: in on a close at the 20-day high close, out under the stop. */
function breakoutAtr(bars: Bar[]): boolean[] {
  const c = bars.map((b) => b.close), atr = atrSeries(bars, 22), hh = prevHighIncl(bars, 22), out: boolean[] = [];
  let on = false, stop = -Infinity;
  for (let i = 0; i < c.length; i++) {
    let top = -Infinity; if (i >= 21) for (let j = i - 19; j <= i; j++) top = Math.max(top, c[j]);
    const level = Number.isFinite(atr[i]) ? hh[i] - 3 * atr[i] : NaN;
    if (!on && i >= 22 && Number.isFinite(level) && c[i] >= top) { on = true; stop = level; } else if (on) { stop = Math.max(stop, level); if (c[i] < stop) on = false; }
    out.push(on);
  }
  return out;
}

/**
 * Position per day (decided at that day's close). `ref` is the other major coin's candles, used only by the
 * dual-momentum rule (which holds this coin only while it is also the stronger of the two).
 */
export function positions(rule: PositionRule, bars: Bar[], ref?: Bar[]): boolean[] {
  const same = SAME_AS[rule as ShortRule];
  if (same) return positions(same, bars, ref);
  // A weight rule is "in" on any day it holds a share (its size is in exposure()).
  if (isWeightRule(rule)) return banded(targets(rule, bars), BAND[rule]).map((w) => w > 0);
  if (rule === 'brkAtr') return breakoutAtr(bars);
  if (rule === 'breakC' || rule === 'turtle2C' || rule === 'donchianC') return withTrailingStop(positions(rule === 'breakC' ? 'break' : rule === 'turtle2C' ? 'turtle2' : 'donchian', bars), bars, 3, 22);
  const c = bars.map((b) => b.close), n = c.length;
  const ok = Number.isFinite;
  const ret = (i: number, d: number) => (i >= d ? c[i] / c[i - d] - 1 : NaN);
  switch (rule) {
    case 'tsmom': return c.map((_, i) => ret(i, 365) > 0);
    case 'cryptoMom': return c.map((_, i) => ret(i, 28) > 0);
    case 'multiTrend': return c.map((_, i) => i >= 365 && [30, 91, 365].filter((d) => ret(i, d) > 0).length >= 2);
    case 'dualMom': {
      const other = new Map((ref ?? []).map((b) => [b.time, b.close]));
      return c.map((_, i) => {
        const mine = ret(i, 365);
        if (!(mine > 0)) return false;
        const a = other.get(bars[i].time), b = i >= 365 ? other.get(bars[i - 365].time) : undefined;
        return a === undefined || b === undefined || mine >= a / b - 1;
      });
    }
    case 'trend200': { const ma = I.sma(c, 200); return c.map((x, i) => ok(ma[i]) && x > ma[i]); }
    case 'golden': { const f = I.sma(c, 50), s = I.sma(c, 200); return c.map((_, i) => ok(s[i]) && f[i] > s[i]); }
    case 'trend': { const ma = I.sma(c, 50); return c.map((x, i) => ok(ma[i]) && x > ma[i]); }
    case 'ema': { const f = I.ema(c, 20), s = I.ema(c, 50); return c.map((_, i) => ok(s[i]) && f[i] > s[i]); }
    case 'ma520': { const f = I.sma(c, 5), s = I.sma(c, 20); return c.map((_, i) => ok(s[i]) && f[i] > s[i]); }
    case 'triple': { const a = I.sma(c, 4), b = I.sma(c, 9), d = I.sma(c, 18); return c.map((_, i) => ok(d[i]) && a[i] > b[i] && b[i] > d[i]); }
    case 'macd': { const fast = I.ema(c, 12), slow = I.ema(c, 26); const macd = fast.map((v, i) => v - slow[i]); const sig = emaFrom(macd, 9); return c.map((_, i) => ok(sig[i]) && macd[i] > sig[i]); }
    case 'ichimoku': { const k = cloud(bars); return c.map((x, i) => ok(k.a[i]) && ok(k.b[i]) && x > Math.max(k.a[i], k.b[i])); }
    case 'psar': return psar(bars).up;
    case 'aroon': { const a = aroon(bars); return c.map((_, i) => ok(a.up[i]) && a.up[i] > a.down[i]); }
    case 'adx': { const d = dmi(bars); return latch(n, (i) => d.adx[i] > 25 && d.pdi[i] > d.mdi[i], (i) => d.pdi[i] < d.mdi[i]); }
    case 'keltner': { const k = keltner(bars); return latch(n, (i) => c[i] > k.up[i], (i) => c[i] < k.mid[i]); }
    case 'break': { const hi = prevHigh(bars, 20), lo = prevLow(bars, 10); return latch(n, (i) => c[i] > hi[i], (i) => c[i] < lo[i]); }
    case 'turtle2': { const hi = prevHigh(bars, 55), lo = prevLow(bars, 20); return latch(n, (i) => c[i] > hi[i], (i) => c[i] < lo[i]); }
    case 'donchian': { const hi = prevHigh(bars, 20), lo = prevLow(bars, 20); return latch(n, (i) => c[i] > hi[i], (i) => c[i] < lo[i]); }
    case 'rsi': { const r = I.rsi(c); return latch(n, (i) => r[i] < 30, (i) => r[i] > 55); }
    case 'boll': { const b = I.boll(c); return latch(n, (i) => c[i] < b.lo[i], (i) => c[i] > b.mid[i]); }
    case 'rsi2': { const r = I.rsi(c, 2), long = I.sma(c, 200), fast = I.sma(c, 5); return latch(n, (i) => c[i] > long[i] && r[i] < 5, (i) => c[i] > fast[i]); }
    // Connors' published entry level (RSI(2) under 10), on hourly or 4-hour candles: above the 200-candle average.
    case 'rsi2h': case 'rsi2q': { const r = I.rsi(c, 2), long = I.sma(c, 200), fast = I.sma(c, 5); return latch(n, (i) => c[i] > long[i] && r[i] < 10, (i) => c[i] > fast[i]); }
    case 'ema921h': { const f = I.ema(c, 9), s = I.ema(c, 21); return c.map((_, i) => i >= 21 && f[i] > s[i]); }
    case 'double7': {
      const long = I.sma(c, 200);
      const edge = (i: number, low: boolean) => { if (i < 6) return false; for (let j = i - 6; j < i; j++) if (low ? c[j] < c[i] : c[j] > c[i]) return false; return true; };
      return latch(n, (i) => c[i] > long[i] && edge(i, true), (i) => edge(i, false));
    }
    default: return new Array<boolean>(n).fill(false);
  }
}

/** A line the rule looks at, for the chart. `dots` draws points instead of a line (the parabolic stop). */
export interface Overlay { values: number[]; tone: 'main' | 'fast' | 'mid' | 'up' | 'down'; dots?: boolean }
export function overlays(rule: RuleId, bars: Bar[], made?: MadeSpec): Overlay[] {
  if (made) return specLines(made, bars);
  const same = SAME_AS[rule as ShortRule];
  if (same) return overlays(same, bars);
  const c = bars.map((b) => b.close);
  const L = (values: number[], tone: Overlay['tone']): Overlay => ({ values, tone });
  switch (rule) {
    case 'trend': case 'trendDca': return [L(I.sma(c, 50), 'main')];
    case 'trend200': case 'double7': return [L(I.sma(c, 200), 'main')];
    case 'golden': return [L(I.sma(c, 50), 'fast'), L(I.sma(c, 200), 'main')];
    case 'ema': return [L(I.ema(c, 20), 'fast'), L(I.ema(c, 50), 'main')];
    case 'ma520': return [L(I.sma(c, 5), 'fast'), L(I.sma(c, 20), 'main')];
    case 'triple': return [L(I.sma(c, 4), 'fast'), L(I.sma(c, 9), 'mid'), L(I.sma(c, 18), 'main')];
    case 'macd': return [L(I.ema(c, 12), 'fast'), L(I.ema(c, 26), 'main')];
    case 'smart': return [L(I.sma(c, 20), 'main')];
    case 'rsi2': case 'rsi2h': case 'rsi2q': return [L(I.sma(c, 5), 'fast'), L(I.sma(c, 200), 'main')];
    case 'ema921h': return [L(I.ema(c, 9), 'fast'), L(I.ema(c, 21), 'main')];
    case 'boll': { const b = I.boll(c); return [L(b.up, 'main'), L(b.mid, 'mid'), L(b.lo, 'main')]; }
    case 'break': return [L(prevHigh(bars, 20), 'up'), L(prevLow(bars, 10), 'down')];
    case 'turtle2': return [L(prevHigh(bars, 55), 'up'), L(prevLow(bars, 20), 'down')];
    case 'donchian': return [L(prevHigh(bars, 20), 'up'), L(prevLow(bars, 20), 'down')];
    case 'ichimoku': { const k = cloud(bars); return [L(k.a, 'fast'), L(k.b, 'main')]; }
    case 'keltner': { const k = keltner(bars); return [L(k.up, 'main'), L(k.mid, 'mid')]; }
    case 'psar': return [{ values: psar(bars).sar, tone: 'main', dots: true }];
    default: return [];
  }
}
/** The pane a rule needs under the price chart: a return over some days (hold above zero) or RSI with its levels. */
export type Pane = { kind: 'mom'; days: number } | { kind: 'rsi'; period: number; levels: number[] };
export function paneOf(rule: RuleId, made?: MadeSpec): Pane | null {
  if (made) return specPane(made);
  const same = SAME_AS[rule as ShortRule];
  if (same) return paneOf(same);
  switch (rule) {
    case 'tsmom': case 'multiTrend': case 'dualMom': return { kind: 'mom', days: 365 };
    case 'cryptoMom': return { kind: 'mom', days: 28 };
    case 'rsi': return { kind: 'rsi', period: 14, levels: [30, 55] };
    case 'rsiDca': return { kind: 'rsi', period: 14, levels: [35, 65] };
    case 'rsi2': return { kind: 'rsi', period: 2, levels: [5] };
    case 'rsi2h': case 'rsi2q': return { kind: 'rsi', period: 2, levels: [10] };
    default: return null;
  }
}

function stats(rets: number[], perDay = 1) {
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length || 1));
  return sd > 0 ? (mean / sd) * Math.sqrt(365 * perDay) : 0;
}

/**
 * Long-only backtest over the window (the last three years by default, any number of days, or `Infinity` for
 * all the history there is). Fees on every entry and exit. A younger coin is scored over what it has after the
 * rule's warm-up; with too little left the agent is not offered at all.
 */
/** What a rule holds each day: in or out, or for a weight rule the share of the money after its rebalance band. */
export function exposure(rule: PositionRule, bars: Bar[], ref?: Bar[]): Exposure[] {
  return isWeightRule(rule) ? banded(targets(rule, bars), BAND[rule]) : positions(rule, bars, ref);
}
export function scorePosition(rule: PositionRule, market: cex.Market, bars: Bar[], window?: number, ref?: Bar[], model = fillModel(market)): Agent | null {
  const def = POSITION_RULES.find((r) => r.id === rule)!;
  // `bars` are candles of the rule's interval (madeHistory for a short-term rule); the window is in days.
  const iv = ruleInterval(rule);
  const a = run({ id: `${rule}-${market.symbol}`, rule, style: def.style, risk: def.risk }, exposure(rule, bars, ref), NEED[rule] ?? WARMUP, market, bars, window ?? (iv === '1d' ? coinWindow(bars.length) : WINDOW_DAYS[iv]), PER_DAY[iv], model);
  if (!a) return null;
  // A weight agent's live signal: today's target share (before the band) and its band; the runner rebalances on it.
  const sized = isWeightRule(rule) && bars.length ? { target: clamp01(targets(rule, bars)[bars.length - 1]), band: BAND[rule] } : {};
  const out: Agent = { ...a, ...sized, ...(iv !== '1d' ? { interval: iv } : {}) };
  return { ...out, decision: decisionOf(out, bars, iv) };
}
/** The values a rule compared on its last candle, for the decision journal: its chart lines, its RSI or return, its sizing. */
export function decisionOf(a: Agent, bars: Bar[], iv: SpecInterval = '1d'): Decision {
  const last = bars.length - 1, c = bars.map((b) => b.close), values: Record<string, number> = {};
  const put = (k: string, v: number) => { if (Number.isFinite(v)) values[k] = v; };
  if (a.made) {
    a.made.buy.forEach((x, i) => { put(`buy${i + 1}.a`, series(x.a, bars)[last]); put(`buy${i + 1}.b`, series(x.b, bars)[last]); });
    a.made.sell.forEach((x, i) => { put(`sell${i + 1}.a`, series(x.a, bars)[last]); put(`sell${i + 1}.b`, series(x.b, bars)[last]); });
  } else {
    overlays(a.rule, bars).forEach((o, k) => put(`line${k + 1}.${o.tone}`, o.values[last]));
    const pane = paneOf(a.rule);
    if (pane?.kind === 'rsi') put(`rsi${pane.period}`, I.rsi(c, pane.period)[last]);
    if (pane?.kind === 'mom' && last >= pane.days) put(`ret${pane.days}`, c[last] / c[last - pane.days] - 1);
    if (isWeightRule(a.rule)) {
      put('target', targets(a.rule, bars)[last]);
      if (a.rule === 'volTarget' || a.rule === 'coreTrend') put('vol', ewmaVol(c, 20)[last]);
      if (a.rule === 'tsmom3' || a.rule === 'coreTrend') put('momScore', momScore(bars)[last]);
      if (a.rule === 'basket') { const k = [91, 182, 365].map((d) => (last >= d ? c[last] / c[last - d] - 1 : NaN)); put('ret91', k[0]); put('ret182', k[1]); put('ret365', k[2]); }
      if (a.rule === 'donchEns') { put('votes', donchianVotes(c, [10, 20, 30, 60, 90, 150])[last]); put('vol90', rollVol(c, 90)[last]); }
    }
  }
  return {
    agentId: a.id, rule: a.rule, market: a.market?.symbol ?? '', interval: iv, candle: bars[last].time, close: c[last], values,
    out: { live: a.live, mult: a.mult, ...(a.target !== undefined ? { target: a.target, band: a.band } : {}) },
  };
}
/**
 * A made agent, scored exactly like the built-in ones: same fees, same decision code, same numbers. `bars` are
 * candles of the agent's interval (see madeHistory); `window` is in days, by default the interval's own window.
 */
export function scoreMade(spec: MadeSpec, market: cex.Market, bars: Bar[], window?: number, model = fillModel(market)): Agent | null {
  const iv = intervalOf(spec);
  // A daily made agent starts on its coin's one start date, like the built-in ones (`coinWindow`).
  const a = run({ id: MADE_PREFIX + spec.id, rule: 'made', style: 'trend', risk: 3 }, specPositions(spec, bars), specNeed(spec), market, bars, window ?? (iv === '1d' ? coinWindow(bars.length) : WINDOW_DAYS[iv]), PER_DAY[iv], model);
  if (!a) return null;
  const out: Agent = { ...a, made: spec, ...(iv === '1d' ? {} : { interval: iv }) };
  return { ...out, decision: decisionOf(out, bars, iv) };
}
/** A made agent on its own candles: what the app's runner, the server's runner and its card all read. */
export async function scoreMadeLive(spec: MadeSpec, market: cex.Market, window?: number): Promise<Agent | null> {
  const [bars, model] = await Promise.all([madeHistory(market, intervalOf(spec)), fillModelFor(market)]);
  return scoreMade(spec, market, bars, window, model);
}
/** An intraday agent needs at least this many days of its candles after its look-back to be scored at all. */
const MIN_INTRADAY_DAYS = 30;
/**
 * The position on each candle: in or out (boolean), or a share of the money between 0 and 1 (a number, for rules that
 * size their exposure, e.g. by volatility). The fee is paid on the share that changes hands, so a boolean rule pays
 * exactly what it always did.
 */
export type Exposure = boolean | number;
const share = (x: Exposure | undefined) => (typeof x === 'number' ? Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0)) : x ? 1 : 0);
function run(who: { id: string; rule: RuleId; style: Style; risk: Risk }, pos: Exposure[], need: number, market: cex.Market, bars: Bar[], window: number, perDay = 1, model: FillModel = fillModel(market)): Agent | null {
  const { rule } = who, def = who;
  // The window is in days; on intraday candles it covers that many days' worth of candles, plus the hours of the day
  // still running, so a period that ends at the last midnight (`dayEnd`) still has its full length.
  const span = window === Infinity ? Infinity : Math.round(window * perDay) + (perDay > 1 ? perDay - 1 : 0);
  const start = Math.max(need, bars.length - 1 - span);
  if (bars.length - 1 - start < Math.min(perDay === 1 ? MIN_DAYS : MIN_INTRADAY_DAYS * perDay, span)) return null;
  const runnable = isRunnable(market.base);
  const fee = model.fee;
  // One side of a trade: the fee, the pool's moving gap (or the haircut) and the price impact of the size traded.
  const cost = (frac: number, side: 'buy' | 'sell') => sideCost(model, model.amountUsd * eq * frac, side);
  // Three fixed parts: early | the ranking year (a third of the window) | the holdout (the last twelfth), see `split`.
  const n = bars.length - 1 - start, hoLen = Math.max(1, Math.round(n / 12)), pickLen = Math.max(1, Math.round(n / 3));
  const holdAt = start + n - hoLen, pickAt = Math.max(start, holdAt - pickLen);
  let eqPick = 1, benchPick = 1, eqHold = 1, benchHold = 1, heldPick = 0, heldHo = 0, rankPeak = 1, rankDd = 0, rankTrades = 0;
  const rankRets: number[] = [];
  let eq = 1, peak = 1, maxDd = 0, trades = 0, inDays = 0, held = 0, moves = 0, entryCost = 0;
  const rets: number[] = [];
  const equity: { time: number; value: number }[] = [{ time: bars[start].time, value: 1 }];
  const bench: { time: number; value: number }[] = [{ time: bars[start].time, value: 1 }];
  const marks: Mark[] = [];
  let entry = 0;
  for (let i = start; i < bars.length - 1; i++) {
    const was = i > start ? share(pos[i - 1]) : 0, now = share(pos[i]);
    let day = 1;
    const side = now > was ? 'buy' : 'sell', c = now !== was ? cost(Math.abs(now - was), side) : 0;
    if (now > 0 && was === 0) { trades++; entry = bars[i].close; entryCost = c; marks.push({ time: bars[i].time, side: 'buy', price: entry }); }
    if (now === 0 && was > 0) marks.push({ time: bars[i].time, side: 'sell', price: bars[i].close, ret: (bars[i].close / entry) * (1 - entryCost) * (1 - c) - 1, ...(was < 1 ? { mult: 0 } : {}) });
    // A weight agent also resizes while it holds: each change is a trade, marked with the new share.
    if (now > 0 && was > 0 && now !== was) marks.push({ time: bars[i].time, side: now > was ? 'buy' : 'sell', price: bars[i].close, mult: Math.round(now * 100) / 100, resize: true });
    if (now > 0 && was === 0 && now < 1) marks[marks.length - 1].mult = Math.round(now * 100) / 100;
    if (now !== was) { day *= 1 - c * Math.abs(now - was); moves++; }
    held += now;
    if (i >= pickAt && i < holdAt) heldPick += now;
    if (i >= holdAt) heldHo += now;
    if (i < holdAt && now > 0 && was === 0) rankTrades++;
    if (now > 0) { const r = bars[i + 1].close / bars[i].close; day *= now === 1 ? r : 1 + now * (r - 1); inDays++; }
    eq *= day;
    rets.push(day - 1);
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, 1 - eq / peak);
    equity.push({ time: bars[i + 1].time, value: eq });
    bench.push({ time: bars[i + 1].time, value: bars[i + 1].close / bars[start].close });
    if (i < holdAt) { rankRets.push(day - 1); rankPeak = Math.max(rankPeak, eq); rankDd = Math.max(rankDd, 1 - eq / rankPeak); }
    if (i + 1 === pickAt) { eqPick = eq; benchPick = bars[i + 1].close / bars[start].close; }
    if (i + 1 === holdAt) { eqHold = eq; benchHold = bars[i + 1].close / bars[start].close; }
  }
  const steps = bars.length - 1 - start;
  const benchEnd = bars[bars.length - 1].close / bars[start].close;
  const split = {
    at: bars[pickAt].time, holdoutAt: bars[holdAt].time,
    early: { total: eqPick - 1, hold: benchPick - 1 },
    pick: { total: eqHold / eqPick - 1, hold: benchHold / benchPick - 1, exposure: heldPick / Math.max(1, holdAt - pickAt) },
    holdout: { total: eq / eqHold - 1, hold: benchEnd / benchHold - 1, exposure: heldHo / hoLen },
    rank: { maxDd: rankDd, sharpe: stats(rankRets, perDay), trades: rankTrades, total: eqHold - 1 },
  };
  const impactPct = model.source === 'exchange' ? 0 : impact(model.depth, model.amountUsd, 'buy');
  const fill = { source: model.source, fee: model.fee, slip: model.slip, basis: model.basis, samples: model.samples, impactPct, amountUsd: model.amountUsd, cost: model.fee + model.slip + impactPct };
  const days = perDay === 1 ? steps : Math.floor(steps / perDay);
  const size = share(pos[bars.length - 1]), live = size > 0;
  const to = bars[bars.length - 1].time, holdDays = medianHoldDays({ marks, to, kind: 'position' });
  return {
    id: who.id, kind: 'position', rule, style: def.style, risk: def.risk, tier: TIER[rule], base: market.base,
    runnable, source: 'hashkey', market, fee,
    days, from: bars[start].time, to,
    total: eq - 1, hold: bars[bars.length - 1].close / bars[start].close - 1, maxDd, sharpe: stats(rets, perDay),
    trades, inMarket: inDays / steps, exposure: held / steps, moves, fill, split, equity, bench, yearly: yearly({ equity, bench }), marks, live, mult: size, price: bars[bars.length - 1].close,
    ...(holdDays !== undefined ? { holdDays } : {}),
    seam: (seams.get(market.symbol) ?? 0) > bars[start].time ? seams.get(market.symbol) : undefined,
  };
}

/* ---------- collect agents ---------- */

/** Today's buy as a multiple of the base amount, from the indicators at index k and the price. */
function collectMult(rule: CollectRule, price: number, ma20: number, ma50: number, rsi: number): number {
  switch (rule) {
    case 'daily': return 1;
    case 'smart': return Math.min(2, Math.max(0.5, ma20 / price));
    case 'trendDca': return price > ma50 ? 1 : 0;
    case 'rsiDca': return rsi < 35 ? 2 : rsi > 65 ? 0.5 : 1;
  }
}

/** The fill model a collect agent's buys pay: its coin's pool, as read for the coin's HashKey market. */
const collectMarket = (a: Asset) => cex.MARKETS.find((m) => m.base === a && m.kind === 'perp') ?? cex.MARKETS.find((m) => m.base === a);
/**
 * A buy every day over the window; decisions use yesterday's indicators so the test never peeks. Every buy pays the
 * one side-cost function at the base buy (fills.ts `sideCost` at DCA_BUY_USD: the pool fee, its moving gap and price
 * impact), the same for every buy so that any period can be replayed from the marks (`periodResult`).
 */
export function scoreCollect(rule: CollectRule, asset: Asset, bars: Bar[], window = coinWindow(bars.length), model: FillModel = fillModel(collectMarket(asset) ?? cex.DEFAULT_MARKET)): Agent | null {
  if (bars.length < WARMUP + 90) return null;
  const def = COLLECT_RULES.find((r) => r.id === rule)!;
  const fee = model.fee, cost = sideCost(model, BASE_USD, 'buy');
  const c = bars.map((b) => b.close);
  const ma20 = I.sma(c, 20), ma50 = I.sma(c, 50), r = I.rsi(c);
  const start = Math.max(WARMUP, c.length - 1 - window);
  let qty = 0, put = 0, buys = 0, peak = 1, maxDd = 0, prev = 1;
  const rets: number[] = [];
  const equity: { time: number; value: number }[] = [];
  const bench: { time: number; value: number }[] = [];
  const marks: Mark[] = [];
  for (let i = start; i < c.length; i++) {
    const m = collectMult(rule, c[i], ma20[i - 1], ma50[i - 1], r[i - 1]);
    if (m > 0) { const mr = Math.round(m * 100) / 100, usd = BASE_USD * mr; qty += (usd * (1 - cost)) / c[i]; put += usd; buys++; marks.push({ time: bars[i].time, side: 'buy', price: c[i], mult: mr }); }
    const e = put > 0 ? (qty * c[i]) / put : 1;
    if (put > 0 && equity.length) rets.push(e / prev - 1);
    prev = e;
    peak = Math.max(peak, e);
    maxDd = Math.max(maxDd, 1 - e / peak);
    equity.push({ time: bars[i].time, value: e });
    bench.push({ time: bars[i].time, value: c[i] / c[start] });
  }
  const last = c.length - 1;
  const mult = Math.round(collectMult(rule, c[last], ma20[last], ma50[last], r[last]) * 100) / 100;
  const days = c.length - start;   // buying days, the first one included
  const impactPct = model.source === 'exchange' ? 0 : impact(model.depth, BASE_USD, 'buy');
  const fill = { source: model.source, fee: model.fee, slip: model.slip, basis: model.basis, samples: model.samples, impactPct, amountUsd: BASE_USD, cost };
  const a: Agent = {
    id: `${rule}-${asset}`, kind: 'collect', rule, style: 'collect', risk: def.risk, tier: TIER[rule], base: asset,
    runnable: true, source: 'gate', fee, fill,
    days, from: bars[start].time, to: bars[last].time,
    total: prev - 1, hold: c[last] / c[start] - 1, maxDd, sharpe: stats(rets),
    trades: buys, inMarket: buys / days, equity, bench, marks, live: mult > 0, mult, price: c[last],
  };
  const holdDays = medianHoldDays(a);
  return { ...a, yearly: yearly(a), ...(holdDays !== undefined ? { holdDays } : {}) };
}

/* ---------- loading ---------- */

/** The same agent with its trades sized at `usd` (the hire's budget, or the detail view's $1,000 and $10,000): only price impact changes. */
export async function rescoreAt(a: Agent, usd: number): Promise<Agent | null> {
  if (a.kind === 'collect' || !a.market || a.ai) return null;
  const model = { ...(await fillModelFor(a.market)), amountUsd: usd };
  if (a.made) { const x = scoreMade(a.made, a.market, await madeHistory(a.market, intervalOf(a.made)), undefined, model); return x && (a.shared ? { ...x, id: a.id, shared: a.shared } : x); }
  const iv = ruleInterval(a.rule);
  return scorePosition(a.rule as PositionRule, a.market, await madeHistory(a.market, iv), undefined, iv === '1d' ? await refBars(a.market) : undefined, model);
}
/** The same agent over another window (days, or `Infinity` for everything after its warm-up), for a closer look at one agent. */
export async function rescore(a: Agent, window: number): Promise<Agent | null> {
  if (a.ai) return null;   // Moa AI has no backtest to rescore
  // A shared agent keeps its id and its creator over another window.
  if (a.made) return a.market ? scoreMadeLive(a.made, a.market, window).then((x) => x && (a.shared ? { ...x, id: a.id, shared: a.shared } : x)) : null;
  if (a.kind === 'collect') { const m = collectMarket(a.base as Asset); return isRunnable(a.base) ? scoreCollect(a.rule as CollectRule, a.base, await gateDaily(a.base), window, m ? await fillModelFor(m) : haircutModel()) : null; }
  const iv = ruleInterval(a.rule);
  return a.market ? scorePosition(a.rule as PositionRule, a.market, await madeHistory(a.market, iv), window, iv === '1d' ? await refBars(a.market) : undefined, await fillModelFor(a.market)) : null;
}

/** An agent that never traded in the window has no worst drop to judge, so it does not outrank one that did. */
export const idle = (a: Agent) => a.trades === 0;
/** Days since the agent's last buy or sell in the backtest; undefined when it never traded. */
export function lastTradeDays(a: Pick<Agent, 'marks' | 'to'>, now = Date.now() / 1000): number | undefined {
  if (!a.marks.length) return undefined;
  const last = Math.max(...a.marks.map((m) => m.time));
  return Math.max(0, Math.floor((now - last) / 86400));
}
/** How recent a trade must be for an agent to count as working now. */
export const ACTIVE_DAYS = 30;
/**
 * Working now: holding the coin, or it bought or sold within the last ACTIVE_DAYS. An agent that has sat in cash for
 * months has a small worst drop because it did nothing; it should not lead a list of agents to hire today.
 */
export const active = (a: Agent, now = Date.now() / 1000) => a.live || (lastTradeDays(a, now) ?? Infinity) <= ACTIVE_DAYS;
/* ---------- the label rule, periods and tiers (research/strategy-selection.md §1.3 and §6) ---------- */

/**
 * One stretch of the backtest against holding over the same days. A DCA agent's stretch is a fresh DCA started at
 * its first day; `hold` is still putting all the money in on that first day and holding (a true statement), but that
 * lump sum is the wrong comparison for buying a little every day, so the period says what it should be compared with:
 *  - `vs: 'none'`: plain daily buying itself (there is nothing simpler to compare it with): no "vs holding" badge;
 *  - `vs: 'dca'`: a tilted DCA (smart, trend-filter, RSI): compared with `dca`, plain daily buying of the same days
 *    at the same cost per buy ("매일 똑같이 샀다면").
 * Missing `vs`: a position agent, compared with holding.
 */
export interface Period { from: number; to: number; total: number; hold: number; vs?: 'none' | 'dca'; dca?: number }
type Curves = Pick<Agent, 'equity' | 'bench'> & Partial<Pick<Agent, 'kind' | 'rule' | 'marks' | 'price' | 'fill' | 'interval'>>;
/**
 * The index of the curve's last point for a period: for an hourly or 4-hour agent, the last candle that closed by the
 * last UTC midnight the curve reached, which is where every daily agent's curve ends (its last closed day). Without it
 * a 1-hour agent's year ended an hour ago and the daily agents' ended at midnight, so the one "just holding" amount on
 * screen did not match its badge.
 */
function dayEnd(a: Curves): number {
  const eq = a.equity, n = eq.length - 1;
  const iv = a.interval ? INTERVAL_SECONDS[a.interval] : 86_400;
  if (iv >= 86_400 || n < 1) return n;
  const midnight = Math.floor((eq[n].time + iv) / 86_400) * 86_400;
  let j = n;
  while (j > 0 && eq[j].time + iv > midnight) j--;
  return j;
}
/** The index of the first curve point at or after `t` (the last point when none is). */
const atOrAfter = (xs: { time: number }[], t: number) => { let i = 0; while (i < xs.length - 1 && xs[i].time < t) i++; return i; };
/**
 * A fresh DCA over the curve's points i..j: the agent's own buys in those days (from its marks, at the cost per buy it
 * was scored with) valued at day j's close, and plain daily buying of every one of those days. Prices come from the
 * benchmark curve (close ÷ first close) and the last close.
 */
function dcaStretch(a: Curves, i: number, j: number): Period {
  const bn = a.bench, last = bn[bn.length - 1].value, cost = a.fill?.cost ?? 0;
  const px = (k: number) => (a.price ?? 1) * (bn[k].value / last);
  const from = bn[i].time, to = bn[j].time;
  let qty = 0, put = 0;
  for (const m of a.marks ?? []) if (m.side === 'buy' && m.time >= from && m.time <= to) { const usd = m.mult ?? 1; qty += (usd * (1 - cost)) / m.price; put += usd; }
  let plainQty = 0;
  for (let k = i; k <= j; k++) plainQty += (1 - cost) / px(k);
  const end = px(j), plain = (plainQty * end) / (j - i + 1) - 1;
  return { from, to, total: put > 0 ? (qty * end) / put - 1 : 0, hold: bn[j].value / bn[i].value - 1, ...(a.rule === 'daily' ? { vs: 'none' as const } : { vs: 'dca' as const, dca: plain }) };
}
const isDca = (a: Curves) => a.kind === 'collect' && !!a.marks && a.price !== undefined;
/**
 * The agent and holding over the last `days` days of its backtest (from its own equity and benchmark curves), or
 * undefined when the backtest is shorter than that. For the UI: "last year", "last 3 months", any period. A DCA
 * agent's period is a fresh DCA started at the period's start (see `Period`), not a ratio of two value ÷ money-in
 * readings (which mixed in the money put in before the period).
 */
export function periodResult(a: Curves, days: number): Period | undefined {
  const eq = a.equity, bn = a.bench;
  if (eq.length < 2) return undefined;
  const n = dayEnd(a), to = eq[n].time, from = to - days * 86_400;
  if (eq[0].time > from + 86_400) return undefined;
  const i = atOrAfter(eq, from);
  if (isDca(a)) return dcaStretch(a, i, n);
  return { from: eq[i].time, to, total: eq[n].value / eq[i].value - 1, hold: bn[n].value / bn[i].value - 1 };
}
/** The three twelve-month blocks of a three-year backtest, oldest first (fewer for a younger coin). DCA: fresh each block. */
export function yearly(a: Curves): Period[] {
  const out: Period[] = [];
  const eq = a.equity, bn = a.bench;
  if (eq.length < 2) return out;
  const end = eq[dayEnd(a)].time;
  for (let k = 3; k >= 1; k--) {
    const from = end - k * 365 * 86_400, to = end - (k - 1) * 365 * 86_400;
    if (eq[0].time > from + 86_400) continue;
    const i = atOrAfter(eq, from), j = atOrAfter(eq, to);
    out.push(isDca(a) ? dcaStretch(a, i, j) : { from: eq[i].time, to: eq[j].time, total: eq[j].value / eq[i].value - 1, hold: bn[j].value / bn[i].value - 1 });
  }
  return out;
}
/** Annualised Sharpe ratio of the agent's returns minus holding's, day by day (costs are already in the curve). */
export function excessSharpe(a: Pick<Agent, 'equity' | 'bench' | 'days'>): number {
  const eq = a.equity, bn = a.bench, xs: number[] = [];
  for (let i = 1; i < eq.length; i++) xs.push(eq[i].value / eq[i - 1].value - bn[i].value / bn[i - 1].value);
  if (xs.length < 2) return 0;
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length, sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length);
  const perYear = xs.length / Math.max(1, a.days / 365);
  return sd > 0 ? (mean / sd) * Math.sqrt(perYear) : 0;
}
/** How many agents per coin the luck hurdle allows for: the best of this many agents with no skill looks this good. */
export const LUCK_N = 30;
/**
 * The luck hurdle (a simplified deflated Sharpe): among N agents with no skill, the expected best Sharpe over a
 * backtest of y years is about √(2·ln N / y). With N = 30 and three years that is about 1.5.
 */
export const luckHurdle = (days: number, n = LUCK_N) => Math.sqrt((2 * Math.log(n)) / Math.max(0.25, days / 365));
/** The guard on every "ahead" label: in a falling market, sitting in cash beats holding by doing nothing. */
export const MIN_OOS_EXPOSURE = 0.25;
/** Everything the label rule reads, for the UI to show next to the label. */
export function holdTest(a: Pick<Agent, 'kind' | 'total' | 'hold' | 'equity' | 'bench' | 'days' | 'exposure' | 'inMarket'>) {
  const blocks = yearly(a), won = blocks.filter((b) => b.total > b.hold).length;
  const xs = excessSharpe(a), hurdle = luckHurdle(a.days), exposure = a.exposure ?? a.inMarket;
  const ahead = a.kind === 'position' && a.total > a.hold && xs >= hurdle && blocks.length === 3 && won >= 2 && exposure >= MIN_OOS_EXPOSURE;
  return { ahead, excessSharpe: xs, hurdle, blocks, won, exposure };
}
/**
 * THE one definition of "beats holding", used by the pick, Moa's sentence, the tiers, the market cards and the list
 * under the chart. Over the FULL window, net of costs, the agent's excess over holding clears the luck hurdle
 * (excess Sharpe ≥ √(2·ln 30 / years)), it beat holding in at least 2 of the 3 twelve-month blocks, and it held the
 * coin at least a quarter of the time on average. The whole window is read, the last three months included: the
 * label picks nothing (Moa's default is fixed in advance), so there is nothing to hold data back from.
 * Moa AI never does: it has no backtest, only a paper record that starts with its first decision.
 */
export const beatsHold = (a: Pick<Agent, 'kind' | 'total' | 'hold' | 'equity' | 'bench' | 'days' | 'exposure' | 'inMarket'> & { ai?: unknown }) => !a.ai && holdTest(a).ahead;
/** Holding's own worst drop over the same days (from the benchmark curve), for the "calmer" tier. */
export function holdDrop(a: Pick<Agent, 'bench'>): number {
  let peak = -Infinity, dd = 0;
  for (const p of a.bench) { peak = Math.max(peak, p.value); dd = Math.max(dd, 1 - p.value / peak); }
  return dd;
}

/**
 * Where an agent sits, in this order everywhere (lists, the market, Moa's picks). No rank numbers: inside a tier
 * the order is working now first, then the smaller worst drop.
 *  - default: the pre-registered default for the coin (the basket on BTC and ETH, plain daily DCA on HSK);
 *  - ahead: passes the label rule (beatsHold);
 *  - calmer: a clearly smaller worst drop than holding (at most CALM_DROP of holding's) AND a result not far behind
 *    holding (it ended with at least CALM_KEEP of what holding ended with), while holding the coin at least a quarter
 *    of the time, not ahead;
 *  - classic: the folded classics (DEMOTED) and everything else that is not experimental;
 *  - lab: every agent on hourly or 4-hour candles and the 7/28/91-day momentum agent: too fast for 1–2% round
 *    trips. Never recommended, always last, hireable only after an explicit confirmation (`needsLabConfirm`).
 */
export type ListTier = 'default' | 'ahead' | 'calmer' | 'classic' | 'lab';
export const LIST_TIERS: ListTier[] = ['default', 'ahead', 'calmer', 'classic', 'lab'];
/** The default agent's rule for a coin: the basket where there is a long history and evidence, plain DCA on HSK. */
export const defaultRuleFor = (base: string): RuleId | undefined => (base === 'BTC' || base === 'ETH' ? 'basket' : base === 'HSK' ? 'daily' : undefined);
export const isDefault = (a: Pick<Agent, 'rule' | 'base'>) => defaultRuleFor(a.base) === a.rule;
export const isLab = (a: Pick<Agent, 'rule' | 'interval'>) => ruleInterval(a.rule) !== '1d' || (a.interval !== undefined && a.interval !== '1d') || a.rule === 'tsmom3';
/** "덜 출렁인": the worst drop at most three quarters of holding's (a quarter less is a difference a person feels). */
export const CALM_DROP = 0.75;
/** ...and it ended with at least 80% of what holding ended with: calmer at the price of a fifth of the result at most. */
export const CALM_KEEP = 0.8;
/** The calmer test on its own (for the tier and for the text that explains it). */
export const isCalmer = (a: Pick<Agent, 'kind' | 'trades' | 'exposure' | 'inMarket' | 'maxDd' | 'total' | 'hold' | 'bench'>) =>
  a.kind === 'position' && a.trades > 0 && (a.exposure ?? a.inMarket) >= MIN_OOS_EXPOSURE && a.maxDd <= CALM_DROP * holdDrop(a) && 1 + a.total >= CALM_KEEP * (1 + a.hold);
export function tierOf(a: Agent): ListTier {
  if (isDefault(a)) return 'default';
  if (isLab(a)) return 'lab';
  if (beatsHold(a)) return 'ahead';
  // The folded classics stay classics unless they earn the label; the rest is calmer only when it held the coin
  // (the same 25% exposure guard: sitting in cash is not calm, it is absent), fell clearly less and did not give up
  // much of holding's result for it.
  if (DEMOTED.has(a.rule)) return 'classic';
  if (isCalmer(a)) return 'calmer';
  return 'classic';
}
/**
 * A lab agent can be hired only after the user says so in the hire sheet ("실험용이에요, 그래도 맡길게요"). The same
 * tick is asked for the spread hunter while its record holds no buy: it has no past result to be judged by yet.
 */
export const needsLabConfirm = (a: Agent) => !a.ai && (tierOf(a) === 'lab' || unproven(a));   // Moa AI has its own notice in the hire sheet
/** The spread hunter before its first recorded buy: hireable, with nothing yet to show for itself. */
export const unproven = (a: Pick<Agent, 'rule' | 'trades'>) => a.rule === 'spread' && a.trades === 0;

/** Under this many buys in its whole record, an in/out agent's result rests on very few trades (round 10, team S). */
export const FEW_TRADES = 10;
/**
 * How many buys an in/out agent's result rests on, when that is under FEW_TRADES: its money figures can be luck (롱뷰 on
 * BTC: two buys in three years, and a big "ahead of holding"). Undefined for an agent with enough trades, and for the
 * ones whose result is not a string of round trips: weight agents and Moa AI hold a share, collect agents buy on a
 * schedule, and the spread hunter says its own count.
 */
export const fewTrades = (a: Pick<Agent, 'kind' | 'rule' | 'trades'>): number | undefined =>
  a.kind === 'position' && !isWeightRule(a.rule) && a.rule !== 'aiPilot' && a.rule !== 'spread' && a.trades < FEW_TRADES ? a.trades : undefined;

/* ---------- where an agent trades (DEX or CEX), and what it reads to decide ---------- */

/**
 * Where an agent's orders go. 'dex': HSKSwap, from the user's own vault, which is every agent Moa has today.
 * 'cex': the HashKey Global exchange, with the user's own exchange account. Nothing trades there yet.
 */
export type Venue = 'dex' | 'cex';
export const VENUES: readonly Venue[] = ['dex', 'cex'];
/**
 * What a rule's decision is computed from, read off where the rule is implemented:
 *  - candles: `positions()`/`targets()` (POSITION_RULES), `collectMult` (COLLECT_RULES) and a made agent's conditions
 *    (spec.ts) all run on exchange candles (HashKey Global, with Gate where its history is shorter);
 *  - gaps: the spread hunter walks the recorded gap between the pool's price and the exchange's (spread.ts);
 *  - snapshot: Moa AI is shown a snapshot of numbers (aiPilot.ts SIGNAL_KEYS).
 * A rule that is in none of those places is one this file does not know (undefined): agents.test.ts fails until
 * it is given an answer here.
 */
export type RuleInput = 'candles' | 'gaps' | 'snapshot';
export function ruleInput(rule: RuleId): RuleInput | undefined {
  if (rule === 'spread') return 'gaps';
  if (rule === 'aiPilot') return 'snapshot';
  if (rule === 'made' || COLLECT_IDS.has(rule) || POSITION_RULES.some((r) => r.id === rule)) return 'candles';
  return undefined;
}
/** Rules whose orders go to the exchange with the user's own exchange account. None today: no code sends an order there. */
export const CEX_RULES: ReadonlySet<RuleId> = new Set<RuleId>();
/**
 * Where a rule trades, or undefined for a rule nobody has answered for. Every rule the app can run is run by the
 * runner through the vault's `trade` on HSKSwap (runner.ts, server/executor.ts), so a known rule is 'dex' unless it
 * is listed in CEX_RULES.
 */
export function ruleVenue(rule: RuleId): Venue | undefined {
  if (CEX_RULES.has(rule)) return 'cex';
  return ruleInput(rule) ? 'dex' : undefined;
}
/** Where an agent trades. Derived from its rule, never typed per card. */
export function tradesOn(a: Pick<Agent, 'rule'>): Venue {
  const v = ruleVenue(a.rule);
  if (!v) throw new Error(`no answer for where the rule "${a.rule}" trades: add it to ruleInput (agents.ts)`);
  return v;
}
/**
 * Whether an agent can exist on an exchange account: false for the spread hunter, which buys from the HSKSwap pool
 * (and for anything that only supplies liquidity), true otherwise. It says what the "CEX strategies" side may list;
 * it is NOT where anything trades: `tradesOn` stays 'dex' for every agent.
 */
export const onCex = (a: Pick<Agent, 'rule'>): boolean => a.rule !== 'spread';
/** The two strategies that exist only on an exchange account. They are not agents: the arbitrage tab owns them. */
export const CEX_ONLY = ['arb2', 'carry'] as const;
export type CexOnly = typeof CEX_ONLY[number];
/** A list cut in two by where its agents trade; every agent lands in exactly one part. */
export function byVenue<T extends Pick<Agent, 'rule'>>(list: T[]): Record<Venue, T[]> {
  const out: Record<Venue, T[]> = { dex: [], cex: [] };
  for (const a of list) out[tradesOn(a)].push(a);
  return out;
}

/**
 * What an agent LOOKS AT to decide, said in one line on the hire sheet: the exchange's price history ('exchange'),
 * or the HSKSwap pool itself ('pool'). It is not where it trades: that is `tradesOn`.
 */
export type Reads = 'exchange' | 'pool';
/** A snapshot number that comes from the chain (the pool's price, gap and depth, and the pool's swaps) rather than from exchange candles. */
export const isPoolSignal = (key: string) => key.startsWith('pool') || key.startsWith('flow');
/** Where an input comes from. The snapshot goes by what most of its numbers are: exchange candles, unless pool numbers ever outnumber them. */
function inputReads(input: RuleInput): Reads {
  if (input === 'candles') return 'exchange';
  if (input === 'gaps') return 'pool';
  const pool = SIGNAL_KEYS.filter(isPoolSignal).length, candles = SIGNAL_KEYS.filter((k) => !isPoolSignal(k) && k !== 'prevTarget').length;
  return pool > candles ? 'pool' : 'exchange';
}
/** What a rule reads, or undefined for a rule nobody has answered for. */
export function ruleReads(rule: RuleId): Reads | undefined {
  const input = ruleInput(rule);
  return input && inputReads(input);
}
/**
 * What a hired agent or a plan reads: its rule's answer, or for a plan made in the chat the pool, since its stop,
 * take-profit and price cap are all checked against the pool's price (runner.ts `decide`, signal kind 'custom').
 * Undefined for a rule this build does not know (an old hire): the line is then left out instead of guessed.
 */
export const sourceReads = (source: { type: 'market'; rule: RuleId } | { type: 'custom' }): Reads | undefined =>
  (source.type === 'custom' ? 'pool' : ruleReads(source.rule));

/** The number rankings sort by and every list shows beside "beats holding": return against holding over the ranking year. */
export const oosEdge = (a: Pick<Agent, 'total' | 'hold' | 'split'>) => (a.split ? a.split.pick.total - a.split.pick.hold : a.total - a.hold);
export const pickEdge = oosEdge;
/** What every list shows beside "beats holding": the ranking-year edge and its period, and the whole window's edge. */
export const holdNumbers = (a: Agent) => {
  const full = a.total - a.hold, edge = oosEdge(a);
  return {
    /** The headline: the whole window against holding. */
    full, fullDays: a.days,
    /** The ranking year (what "beats holding" is judged on) and the holdout after it, shown under the headline. */
    edge, days: pickDays(a), ago: holdoutDays(a),
    holdout: a.split ? a.split.holdout.total - a.split.holdout.hold : undefined,
    /** Ahead over the ranking year but behind over the whole window: every card and sentence then says so. */
    mixed: edge > 0 && full < 0,
  };
};
/** Days of the ranking year and of the holdout, for the labels that name them. */
export const pickDays = (a: Pick<Agent, 'split' | 'days'>) => (a.split ? Math.round((a.split.holdoutAt - a.split.at) / 86_400) : a.days);
export const holdoutDays = (a: Pick<Agent, 'split' | 'to'>) => (a.split ? Math.round((a.to - a.split.holdoutAt) / 86_400) : 0);
/**
 * The default order everywhere: agents working now first; among them, the ones that beat just holding; then
 * published classics, then the smaller worst drop, then the better return. Agents that never traded come last.
 */
// The tie-breaks: working now (a state, not a result), then the smaller worst drop over the whole window.
const rankOf = (a: Agent) => ({ maxDd: a.maxDd, sharpe: a.sharpe, trades: a.trades, total: a.total });
export const rankSharpe = (a: Agent) => rankOf(a).sharpe;
const tierRank = (a: Agent) => LIST_TIERS.indexOf(tierOf(a));
export const byMerit = (a: Agent, b: Agent) => tierRank(a) - tierRank(b) || Number(!active(a)) - Number(!active(b)) || Number(a.trades === 0) - Number(b.trades === 0) || a.maxDd - b.maxDd || a.id.localeCompare(b.id);

/** The position agents for any HashKey market (the chart's market may not be in the listing). */
/**
 * The position agents for any HashKey market (the chart's market may not be in the listing), every daily one from the
 * coin's one start date (`coinWindow`). Agents that never traded in the window are left out of the lists (there is
 * nothing to judge them by); `withRetired` (finding an agent someone hired) keeps them, and the retired ones. `model`:
 * the fill model to score with (the server's cache passes the settled one); by default the one read now.
 */
export async function positionAgents(m: cex.Market, withRetired = false, model?: FillModel): Promise<Agent[]> {
  const [bars, ref, read] = await Promise.all([hashkeyDaily(m), refBars(m), model ? Promise.resolve(model) : fillModelFor(m)]);
  const daily = POSITION_RULES.filter((r) => ruleInterval(r.id) === '1d' && (withRetired || !isRetired({ rule: r.id, base: m.base }))).map((r) => scorePosition(r.id, m, bars, coinWindow(bars.length), ref, read));
  return [...daily, ...await shortAgents(m, read)].filter((a): a is Agent => a !== null && (withRetired || !idle(a)));
}
/**
 * The short-term agents of a coin the vault can trade (BTC, ETH and HSK): each on its own hourly or 4-hour closed
 * candles. A coin whose shorter candles do not load still gets its daily agents.
 */
export async function shortAgents(m: cex.Market, model?: FillModel): Promise<Agent[]> {
  if (!isRunnable(m.base)) return [];
  const rules = POSITION_RULES.filter((r) => ruleInterval(r.id) !== '1d');
  const sets = await Promise.all((['1h', '4h'] as const).map(async (iv) => {
    const bars = await madeHistory(m, iv).catch(() => [] as Bar[]);
    return bars.length ? rules.filter((r) => ruleInterval(r.id) === iv).map((r) => scorePosition(r.id, m, bars, undefined, undefined, model)) : [];
  }));
  return sets.flat().filter((a): a is Agent => a !== null);
}
/** The agents someone made for this market, scored on the same candles. */
export async function madeAgents(m: cex.Market): Promise<Agent[]> {
  const mine = madeList().filter((s) => s.market === m.symbol);
  if (!mine.length) return [];
  return (await Promise.all(mine.map((s) => scoreMadeLive(s, m).catch(() => null)))).filter((a): a is Agent => a !== null);
}
/** The other major coin, for dual momentum: ETH when the market is BTC, BTC for everything else. Missing is not fatal. */
function refBars(m: cex.Market): Promise<Bar[]> {
  const other = cex.MARKETS.find((x) => x.symbol === (m.base === 'BTC' ? 'ETHUSDT-PERPETUAL' : 'BTCUSDT-PERPETUAL'));
  return other ? hashkeyDaily(other).catch(() => []) : Promise.resolve([]);
}

/** The four collect agents for a coin with an HSKSwap pool, their buys costed on the coin's pool (`model`, or read now). */
export async function collectAgents(a: Asset, model?: FillModel): Promise<Agent[]> {
  const m = collectMarket(a);
  const [bars, fill] = await Promise.all([gateDaily(a), model ? Promise.resolve(model) : m ? fillModelFor(m) : Promise.resolve(haircutModel())]);
  return COLLECT_RULES.map((r) => scoreCollect(r.id, a, bars, undefined, fill)).filter((x): x is Agent => x !== null);
}

/** Every agent in the market. A market that fails to load is left out rather than filled in. */
export async function loadAgents(): Promise<Agent[]> {
  const sets = await Promise.all([
    ...SIGNAL_MARKETS.map((m) => positionAgents(m).catch(() => [] as Agent[])),
    ...RUNNABLE.map((a) => collectAgents(a).catch(() => [] as Agent[])),
  ]);
  const all = sets.flat();
  if (!all.length) throw new Error('No candles loaded from HashKey Global or Gate.');
  return all;
}

/** Any agent by id: `${rule}-${HashKey symbol}` for position agents, `${rule}-${coin}` for collect agents. */
export async function agentById(id: string): Promise<Agent | null> {
  if (id.startsWith(MADE_PREFIX)) {
    const spec = madeById(id), m = spec && cex.MARKETS.find((x) => x.symbol === spec.market);
    return spec && m ? scoreMadeLive(spec, m) : null;
  }
  const cut = id.indexOf('-');
  if (cut < 0) return null;
  const rule = id.slice(0, cut), rest = id.slice(cut + 1);
  // The spread hunter reads recorded gaps, not candles (src/spread.ts).
  if (rule === 'spread') return isRunnable(rest) ? spreadAgent(rest) : null;
  // Moa AI reads the decisions the server's AI recorded (src/aiPilot.ts).
  if (rule === 'aiPilot') return isRunnable(rest) ? aiAgentOf(rest) : null;
  if (COLLECT_IDS.has(rule)) {
    if (!isRunnable(rest)) return null;
    return (await collectAgents(rest)).find((a) => a.id === id) ?? null;
  }
  const m = cex.MARKETS.find((x) => x.symbol === rest);
  if (!m) return null;
  // Retired agents are still found here, so anyone who hired one keeps it working.
  return (await positionAgents(m, true)).find((a) => a.id === id) ?? null;
}

/** The backtest engine itself, for rules that size their exposure (0..1 per candle) or add a stop of their own. */
export const backtest = (id: string, rule: RuleId, pos: Exposure[], need: number, market: cex.Market, bars: Bar[], window: number, perDay = 1) =>
  run({ id, rule, style: 'trend', risk: 3 }, pos, need, market, bars, window, perDay);
