import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createChart, ColorType, LineType, type SeriesType, type IChartApi, type ISeriesApi, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';
import * as cex from './cex.ts';
import * as I from './indicators.ts';
import { gateCandles, GATE_SECONDS, type GateInterval } from './gate.ts';
import { EXPLORER, POOLS, poolDetail, type PoolDetail } from './dex.ts';
import RecentSwaps from './RecentSwaps.tsx';
import { ASSETS, type Asset } from './intent.ts';
import { fmtPrice, type Quote } from './market.ts';
import { FillSwitch, HeatOverlay, HeatSwitch, PoolRange, PoolSwitch, useNanoChart } from './ChartExtras.tsx';
import LpStudio from './LpStudio.tsx';
import { defaultPlan, type LpPlan } from './lp.ts';
import { strategyPlan } from './lpStrategies.ts';
import type { VaultInfo } from './parts.tsx';
import { useT } from './i18n.ts';
import { reduced, RollNum, SlidePill } from './motion.tsx';
import { StateBox } from './ui.tsx';
import { INTERVAL_SECONDS, type MadeSpec } from './spec.ts';
import { LEAD_DAYS, SPEEDS, useReplay, type Replay } from './replay.ts';
import Dock, { px, useBacktest, useMarketAgents } from './Dock.tsx';
import { collectHistory, dailyHistory, madeHistory, overlays, paneOf, type Agent, type Pane, type RuleId } from './agents.ts';
import { pct } from './AgentCard.tsx';
import { Icon } from './Icons.tsx';
import type { MoaContext } from './MoaFeed.tsx';
import { CoinMark } from './CoinMark.tsx';
import { centreOf, groupNear } from './chartMarks.ts';
import { marksFor, pinMarks, type FillMark } from './realFills.ts';
import { agentColors, OTHER_COLOR } from './portfolio.ts';
import { hiredName, money, qtyText } from './hiredText.ts';
import type { HiredAgent } from './runner.ts';
import { wheelIsChart, wheelPixels, wheelRange } from './chartWheel.ts';
import { axisDecimals, axisFixed, axisText, axisWhole, wholeDollars } from './chartAxis.ts';
import { sameRuleIn, sideOf } from './tradeSel.ts';
import { tradeUrl } from './routes.ts';

type Venue = 'cex' | 'dex';
const compact = (v: number) => v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const arrow = (up: boolean) => (up ? '▲' : '▼');
const WHEEL_HINT = 'moa.wheelHint';

/* ---------- chart ---------- */

export type Ind = 'ma' | 'ema' | 'boll' | 'vol' | 'rsi';
const IND_ALL: Ind[] = ['ma', 'ema', 'boll', 'vol', 'rsi'];
const MA_COLORS = ['#f59e0b', '#7c5cf0', '#0ea5e9'];
const RIGHT_BARS = 20;      // empty space to the right of the last candle
const TAG_GAP_PX = 22;      // a grid label closer than this to a price tag on the axis is left out
const FIRST_VIEW = 160;     // bars in view on first load; the rest is a scroll/zoom away
/** How wide the liquidity ladder's largest step is drawn, for a plot this wide. */
const ladderWidth = (plotW: number) => Math.max(40, Math.min(plotW * 0.24, 200));

/** Korean axis labels (2026 · 11월 · 21일 · 14:00); English keeps the library's own labels. */
/** The exchange market whose candles each coin's agents are scored on, for the HSKSwap side (as Moa AI reads them). */
const DEX_MARKET: Record<Asset, string> = { BTC: 'BTCUSDT-PERPETUAL', ETH: 'ETHUSDT-PERPETUAL', HSK: 'HSKUSDT' };

function koTicks(time: Time, type: number): string | null {
  if (document.documentElement.lang === 'en' || typeof time !== 'number') return null;
  const d = new Date(time * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  switch (type) {
    case 0: return String(d.getFullYear());
    case 1: return `${d.getMonth() + 1}월`;
    case 2: return `${d.getDate()}일`;
    default: return `${p(d.getHours())}:${p(d.getMinutes())}`;
  }
}

const line = (times: number[], xs: number[]) => times.map((t, i) => ({ time: t as UTCTimestamp, value: xs[i] })).filter((p) => Number.isFinite(p.value));

function useStoredInds(): [Set<Ind>, (i: Ind) => void] {
  const [on, setOn] = useState<Set<Ind>>(() => {
    try { const v = JSON.parse(localStorage.getItem('moa.ind') ?? 'null'); if (Array.isArray(v)) return new Set(v.filter((x) => IND_ALL.includes(x))); } catch { /* storage unavailable */ }
    return new Set<Ind>(['ma', 'vol']);
  });
  const toggle = (i: Ind) => setOn((cur) => {
    const next = new Set(cur); if (next.has(i)) next.delete(i); else next.add(i);
    try { localStorage.setItem('moa.ind', JSON.stringify([...next])); } catch { /* storage unavailable */ }
    return next;
  });
  return [on, toggle];
}

/** One look for the price chart and the pane under it; the same axis width keeps their bars lined up. */
function chartOptions() {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
  const en = document.documentElement.lang === 'en';
  return {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: '#ffffff' }, textColor: '#444746', fontFamily: "'Google Sans Flex', 'Pretendard Variable', system-ui, sans-serif", fontSize: Math.round(rem * 0.86) },
    grid: { vertLines: { color: '#f3f1ee' }, horzLines: { color: '#f3f1ee' } },
    rightPriceScale: { borderColor: '#e8e6e3', minimumWidth: Math.round(rem * 6.4) },
    timeScale: { borderColor: '#e8e6e3', timeVisible: true, secondsVisible: false, rightOffset: RIGHT_BARS, minBarSpacing: 0.5, barSpacing: 7, tickMarkFormatter: koTicks },
    crosshair: { mode: 0 },
    localization: { locale: en ? 'en-US' : 'ko-KR', dateFormat: en ? 'dd MMM \'yy' : 'yyyy-MM-dd' },
    // The wheel is the page's: CandleChart zooms on Ctrl/⌘ + wheel or after a click into the chart (src/chartWheel.ts).
    handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: false, pinch: true },
    handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
  };
}

/** Candles with indicator overlays. Scroll left to load older candles (onOlder), 20 bars of room on the right. */
/** A label drawn over the chart at one candle: a buy (under its low), a sell (over its high) or a grey note. */
export interface Badge { time: number; side: 'buy' | 'sell' | 'note'; text: string }
/** What a backtest adds to the chart: the rule's own lines, its buys and sells, and the days it was holding. */
export interface Study { rule: RuleId; made?: MadeSpec; badges: Badge[]; bands: { from: number; to: number }[] }

/** A band of prices drawn across the chart (the liquidity studio's buy and sell zones). */
export interface Zone { from: number; to: number; tone: 'buy' | 'sell'; label: string }
/** One step of a liquidity plan, drawn at its prices on the right of the chart: `size` 0–1 of the largest step. */
export interface LadderStep { from: number; to: number; size: number; tone: 'buy' | 'sell'; ghost?: boolean }
/** A line on the chart the user drags up or down: it reports the price under the pointer while dragged. */
export interface DragLine { price: number; tone: 'buy' | 'sell'; label: string; /** a first-time hint under the label */ hint?: string; onMove: (price: number) => void; onDone: () => void }

/**
 * One trade of a hired agent from the user's own record (src/realFills.ts), on the candle it fell in: under the bar
 * for a buy, over it for a sell, in the agent's colour. `demo`: nothing was sent, so it is drawn hollow and has no link.
 */
export interface ChartFill { id: string; time: number; side: 'buy' | 'sell'; color: string; demo: boolean; tip: string; detail?: string; link?: string }
/** Bring one moment into view (a fill opened from My agents). `key` says when to apply it again; `id` is the mark to open. */
export interface ChartFocus { time: number; key: string; id?: string }

export function CandleChart({ candles, inds, onOlder, priceLine, markers, markerTips, resetKey, range, study, until, zones, ladder, handles, fit, room, fills, focus }: {
  /** A hired agent's real trades, drawn over the candles (not while a backtest is on them). */
  fills?: ChartFill[];
  focus?: ChartFocus;
  /** Words shown under the pointer on a bar that carries markers, by the bar's time (seconds). */
  markerTips?: Map<number, string>;
  zones?: Zone[];
  ladder?: LadderStep[];
  handles?: DragLine[];
  /** Prices the price axis must keep in view along with the candles. */
  fit?: number[];
  /** First view for the liquidity studio: bars at a readable width, and room on the right for the ladder. */
  room?: boolean;
  candles: cex.Candle[]; inds: Set<Ind>; onOlder?: () => void; priceLine?: { price: number; title: string }; markers?: SeriesMarker<Time>[]; resetKey: string;
  /** Show everything from this time to now (a backtest's window). `key` says when to apply it again. */
  range?: { from: number; key: string };
  /** Daily candles only: the rule is decided on daily closes. */
  study?: Study;
  /** Replay: draw nothing after this day (seconds). Undefined shows everything. */
  until?: number;
}) {
  const { t } = useT();
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const main = useRef<ISeriesApi<'Candlestick'> | null>(null);
  // The pane under the price chart (RSI, or the 12-month return of the momentum rule) is a chart of its own with
  // its own price axis, kept on the same bars as the main one. Drawn inside the main chart it shared the price
  // axis, which then showed prices next to a line that is not a price.
  const subBox = useRef<HTMLDivElement>(null);
  const sub = useRef<{ chart: IChartApi; series: ISeriesApi<'Line'>; lines: ReturnType<ISeriesApi<'Line'>['createPriceLine']>[] } | null>(null);
  // What goes in it comes from the rule on screen; without one, the user's own RSI indicator.
  const paneSpec: Pane | null = (study ? paneOf(study.rule, study.made) : null) ?? (inds.has('rsi') ? { kind: 'rsi', period: 14, levels: [30, 70] } : null);
  const paneKind = paneSpec?.kind ?? null;
  const extra = useRef<ISeriesApi<'Line' | 'Histogram' | 'Area'>[]>([]);
  // Every series with all its points. A replay shows a prefix of each; without one, all of them.
  const layers = useRef<{ s: ISeriesApi<SeriesType>; data: { time: UTCTimestamp }[] }[]>([]);
  const untilRef = useRef(until); untilRef.current = until;
  const held = useRef<{ from: number; to: number } | null>(null);
  const drawn = useRef(false);
  // What the price axis writes (ticks, tags and the crosshair alike: the chart's one price formatter, src/chartAxis.ts):
  // the format the last close calls for, nothing below zero, and no grid label under a price tag.
  const axisFmt = useRef<{ text: (v: number) => string; decimals: number }>({ text: axisFixed(2), decimals: 2 });
  const tagPrices = useRef<number[]>([]);
  const inAxis = useRef(false);
  const priceText = (v: number): string => {
    const m = main.current, f = axisFmt.current;
    if (!m || inAxis.current) return v >= 0 ? f.text(v) : '';
    inAxis.current = true;
    try { return axisText(v, f.text, f.decimals, tagPrices.current, (p) => m.priceToCoordinate(p), TAG_GAP_PX); } finally { inAxis.current = false; }
  };
  const priceTextRef = useRef(priceText); priceTextRef.current = priceText;
  /** The prices that carry a tag on the axis now: the last close shown (the replay's day while one plays) and the price line. */
  const priceLineAt = useRef<number | undefined>(undefined);
  const setTags = () => {
    const data = layers.current[0]?.data as { time: number; close?: number }[] | undefined, u = untilRef.current;
    let last: number | undefined;
    if (data) for (let i = data.length - 1; i >= 0; i--) if (u === undefined || data[i].time <= u) { last = data[i].close; break; }
    tagPrices.current = [last, priceLineAt.current].filter((x): x is number => x !== undefined && Number.isFinite(x));
  };
  const draw = () => {
    const u = untilRef.current;
    setTags();
    // Days after the cursor stay on the time axis as empty slots, so every bar keeps its place.
    for (const L of layers.current) (L.s as ISeriesApi<'Line'>).setData((u === undefined ? L.data : L.data.map((d) => (d.time <= u ? d : { time: d.time }))) as never);
    // The library keeps the last real bar at the same distance from the right edge, which would slide the
    // view along with the cursor. A replay stays on the backtest's whole window, so the candles fill it from the left.
    if (u !== undefined && held.current && chart.current) chart.current.timeScale().setVisibleLogicalRange(held.current);
  };
  const layer = useRef<HTMLDivElement>(null);
  const pl = useRef<ReturnType<ISeriesApi<'Candlestick'>['createPriceLine']> | null>(null);
  const shownKey = useRef<string | null>(null);
  const rangeKey = useRef<string | null>(null);
  const prevFirst = useRef<number | null>(null);
  const older = useRef(onOlder); older.current = onOlder;
  const tips = useRef(markerTips); tips.current = markerTips;
  const tipEl = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  // The wheel scrolls the page; the chart takes it with Ctrl/⌘, or after a click into it until the pointer leaves.
  const [engaged, setEngaged] = useState(false);
  const [wheelHint, setWheelHint] = useState(false);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let on = false, hintTimer = 0;
    const wheel = (e: WheelEvent) => {
      const c = chart.current, b = box.current;
      if (!c || !b) return;
      if (!wheelIsChart(e, on)) {
        // The first plain wheel over a chart: say once how to zoom. The page scrolls as usual.
        let seen = true;
        try { seen = localStorage.getItem(WHEEL_HINT) === '1'; if (!seen) localStorage.setItem(WHEEL_HINT, '1'); } catch { /* storage unavailable: no hint */ }
        if (!seen) { setWheelHint(true); window.clearTimeout(hintTimer); hintTimer = window.setTimeout(() => setWheelHint(false), 4000); }
        return;
      }
      e.preventDefault();
      const ts = c.timeScale(), r = ts.getVisibleLogicalRange();
      if (!r) return;
      const x = e.clientX - b.getBoundingClientRect().left;
      const anchor = ts.coordinateToLogical(x) ?? r.to;
      ts.setVisibleLogicalRange(wheelRange({ from: r.from, to: r.to }, anchor, wheelPixels(e.deltaY, e.deltaMode), wheelPixels(e.deltaX, e.deltaMode), ts.width()));
    };
    const down = () => { if (!on) { on = true; setEngaged(true); setWheelHint(false); } };
    const leave = () => { if (on) { on = false; setEngaged(false); } };
    el.addEventListener('wheel', wheel, { passive: false, capture: true });
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerleave', leave);
    return () => { el.removeEventListener('wheel', wheel, { capture: true }); el.removeEventListener('pointerdown', down); el.removeEventListener('pointerleave', leave); window.clearTimeout(hintTimer); };
  }, []);

  useEffect(() => {
    if (!box.current) return;
    const opts = chartOptions();
    const c = createChart(box.current, { ...opts, localization: { ...opts.localization, priceFormatter: (v: number) => priceTextRef.current(v) } });
    chart.current = c;
    main.current = c.addCandlestickSeries({ upColor: '#16a34a', downColor: '#dc2626', borderVisible: false, wickUpColor: '#16a34a', wickDownColor: '#dc2626' });
    box.current.querySelector('a')?.setAttribute('aria-label', 'TradingView Lightweight Charts');
    // Near the left edge: ask for older candles. (How many bars are in view is on the frame, for the screen tests.)
    c.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r && wrap.current) wrap.current.dataset.bars = (r.to - r.from).toFixed(1); if (r && r.from < 30) older.current?.(); });
    // Over a bar with markers: what they stand for (e.g. how many swaps and how much), next to the pointer.
    c.subscribeCrosshairMove((ev) => {
      const el = tipEl.current;
      if (!el) return;
      const text = ev.point && ev.time !== undefined ? tips.current?.get(ev.time as number) : undefined;
      if (!text || !ev.point) { el.hidden = true; return; }
      el.textContent = text;
      el.hidden = false;
      const w = box.current?.clientWidth ?? 0;
      el.style.left = `${Math.min(ev.point.x + 14, Math.max(0, w - el.offsetWidth - 8))}px`;
      el.style.top = `${Math.max(4, ev.point.y - el.offsetHeight - 10)}px`;
    });
    return () => {
      c.remove(); chart.current = null; main.current = null; extra.current = []; pl.current = null;
      // What was applied belonged to that chart. The next one (a remount, or React's second pass over effects
      // in development) starts clean, or it would be left on the library's default view.
      layers.current = []; shownKey.current = null; rangeKey.current = null; prevFirst.current = null; held.current = null; drawn.current = false;
    };
  }, []);

  useEffect(() => {
    const c = chart.current, el = subBox.current;
    if (!c || !el || !paneKind) return;
    // (The library's logo stays on the price chart; one is enough.)
    const base = chartOptions();
    const s = createChart(el, { ...base, layout: { ...base.layout, attributionLogo: false } });
    const series = paneKind === 'mom'
      ? s.addLineSeries({ color: '#1a73e8', lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, priceFormat: { type: 'custom', minMove: 0.1, formatter: (v: number) => `${v.toFixed(0)}%` } })
      : s.addLineSeries({ color: '#7c5cf0', lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false });
    series.priceScale().applyOptions({ scaleMargins: { top: 0.14, bottom: 0.1 } });
    sub.current = { chart: s, series, lines: [] };
    // One time axis for both: the pane shows it, and scrolling or zooming either one moves the other.
    const a = c.timeScale(), b = s.timeScale();
    a.applyOptions({ visible: false });
    let lock = false;
    type R = Parameters<Parameters<typeof a.subscribeVisibleLogicalRangeChange>[0]>[0];
    const toB = (r: R) => { if (lock || !r) return; lock = true; b.setVisibleLogicalRange(r); lock = false; };
    const toA = (r: R) => { if (lock || !r) return; lock = true; a.setVisibleLogicalRange(r); lock = false; };
    a.subscribeVisibleLogicalRangeChange(toB); b.subscribeVisibleLogicalRangeChange(toA);
    return () => {
      a.unsubscribeVisibleLogicalRangeChange(toB); b.unsubscribeVisibleLogicalRangeChange(toA);
      if (chart.current === c) a.applyOptions({ visible: true });
      s.remove(); sub.current = null;
    };
  }, [paneKind]);

  useEffect(() => {
    const c = chart.current, m = main.current;
    if (!c || !m || !candles.length) return;
    const ts = c.timeScale();
    const before = ts.getVisibleLogicalRange();
    const added = prevFirst.current !== null && candles[0].time < prevFirst.current && shownKey.current === resetKey
      ? candles.findIndex((x) => x.time === prevFirst.current) : 0;
    layers.current = [{ s: m, data: candles.map((d) => ({ ...d, time: d.time as UTCTimestamp })) }];

    for (const x of extra.current) c.removeSeries(x);
    extra.current = [];
    const times = candles.map((d) => d.time), close = candles.map((d) => d.close);
    const showVol = inds.has('vol');
    m.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: showVol ? 0.2 : 0.06 } });
    const addLine = (xs: number[], color: string, width: 1 | 2 = 1, scale?: string) => {
      // In the studio the price axis is for the candles and the plan; a slow average far away does not stretch it.
      const s = c.addLineSeries({ color, lineWidth: width, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...(scale ? { priceScaleId: scale } : {}), ...(room ? { autoscaleInfoProvider: () => null } : {}) });
      layers.current.push({ s, data: line(times, xs) }); extra.current.push(s); return s;
    };
    if (study) {
      // The days the agent was holding, as a soft green band behind the candles.
      if (study.bands.length) {
        const holding = (time: number) => study.bands.some((b) => time > b.from && time <= b.to);
        const a = c.addAreaSeries({ priceScaleId: 'band', lineType: LineType.WithSteps, lineVisible: false, topColor: 'rgba(22,163,74,.13)', bottomColor: 'rgba(22,163,74,.13)', priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        a.priceScale().applyOptions({ scaleMargins: { top: 0, bottom: 0 } });
        layers.current.push({ s: a, data: candles.map((d) => ({ time: d.time as UTCTimestamp, value: holding(d.time) ? 1 : 0 })) });
        extra.current.push(a);
      }
      // The lines the rule itself looks at, so each buy and sell can be read off the chart.
      const TONE = { main: '#1a73e8', fast: '#f59e0b', mid: '#64748b', up: '#16a34a', down: '#dc2626' } as const;
      for (const o of overlays(study.rule, candles, study.made)) {
        if (!o.dots) { addLine(o.values, TONE[o.tone], o.tone === 'main' || o.tone === 'fast' ? 2 : 1); continue; }
        // The parabolic stop is a row of points, one per day.
        const d = c.addLineSeries({ color: TONE[o.tone], lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        layers.current.push({ s: d, data: line(times, o.values) }); extra.current.push(d);
      }
    } else {
      if (inds.has('ma')) [7, 25, 99].forEach((n, i) => addLine(I.sma(close, n), MA_COLORS[i]));
      if (inds.has('ema')) addLine(I.ema(close, 20), '#db2777');
      if (inds.has('boll')) { const b = I.boll(close); addLine(b.up, '#94a3b8'); addLine(b.mid, '#64748b'); addLine(b.lo, '#94a3b8'); }
    }
    if (showVol) {
      const v = c.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
      v.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      layers.current.push({ s: v, data: candles.map((d) => ({ time: d.time as UTCTimestamp, value: d.volume, color: d.close >= d.open ? 'rgba(22,163,74,.35)' : 'rgba(220,38,38,.35)' })) });
      extra.current.push(v);
    }
    const pane = sub.current;
    if (pane && paneKind) {
      // Every bar gets a point (an empty one where there is no value yet) so both charts count bars alike.
      const spec = paneSpec!;
      const vals = spec.kind === 'mom' ? close.map((x, i) => (i >= spec.days ? (x / close[i - spec.days] - 1) * 100 : NaN)) : I.rsi(close, spec.period);
      layers.current.push({ s: pane.series, data: times.map((time, i) => (Number.isFinite(vals[i]) ? { time: time as UTCTimestamp, value: vals[i] } : { time: time as UTCTimestamp })) });
      for (const l of pane.lines) pane.series.removePriceLine(l);
      // The levels are the ones the rule on screen acts on: zero for a return, the rule's own RSI levels otherwise.
      const levels: [number, string][] = spec.kind === 'mom' ? [[0, '#5f6368']] : spec.levels.map((v, i) => [v, i ? '#e8a0a0' : '#9fd3b0'] as [number, string]);
      pane.lines = levels.map(([price, color]) => pane.series.createPriceLine({ price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '' }));
    }

    // The studio's axis in dollars as people write them ($61,700 rather than 61700.00).
    const lastClose = candles[candles.length - 1].close;
    if (room) {
      const d = lastClose >= 1000 ? 0 : lastClose >= 1 ? 2 : 4;
      axisFmt.current = { decimals: d, text: (v: number) => '$' + v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) };
    }
    // Above $1,000 the cents say nothing on the axis (59,424 rather than 59424.20): whole dollars, grouped.
    else if (wholeDollars(lastClose)) axisFmt.current = { decimals: 0, text: axisWhole };
    // Below it about four significant digits: 2.500 for HSK at $2.50 (not 2.50000), 0.08123 at 8 cents, 150.00.
    else { const d = axisDecimals(lastClose); axisFmt.current = { decimals: d, text: axisFixed(d) }; }
    // The series formats its own last-price tag the same way (set again, as the chart may have shown another market).
    m.applyOptions({ priceFormat: { type: 'custom', minMove: 10 ** -axisFmt.current.decimals, formatter: (v: number) => priceTextRef.current(v) } });
    priceLineAt.current = priceLine?.price;
    draw();
    m.setMarkers(markers ?? []);
    if (pl.current) { m.removePriceLine(pl.current); pl.current = null; }
    if (priceLine) pl.current = m.createPriceLine({ price: priceLine.price, color: '#7c5cf0', lineWidth: 2, lineStyle: 0, axisLabelVisible: true, title: priceLine.title });

    if (shownKey.current !== resetKey) {
      // New market or interval: show the latest FIRST_VIEW bars with room on the right.
      if (room && box.current) {
        // About 60 bars (ten days of 4-hour candles) at 5–10px each, then the ladder's room.
        const plotW = Math.max(200, box.current.clientWidth - 90), side = ladderWidth(plotW) + 28, gap = Math.max(5, Math.min(10, (plotW - side) / 60));
        ts.setVisibleLogicalRange({ from: candles.length - (plotW - side) / gap, to: candles.length + side / gap });
      } else ts.setVisibleLogicalRange({ from: candles.length - FIRST_VIEW, to: candles.length + RIGHT_BARS });
      shownKey.current = resetKey;
    } else if (added > 0 && before) {
      // Older candles were prepended: keep the same bars in view.
      ts.setVisibleLogicalRange({ from: before.from + added, to: before.to + added });
    }
    if (range && rangeKey.current !== `${range.key}|${resetKey}`) {
      // A backtest was opened: bring its whole window into view, so every buy and sell is on screen.
      // (Once the chart has a width: a range set before the first layout is dropped.)
      const at = candles.findIndex((x) => x.time >= range.from);
      const want = { from: Math.max(0, at < 0 ? 0 : at) - 4, to: candles.length + 6 };
      held.current = want;
      // A chart that has just been created puts itself on its default view at its first paint, after anything set
      // here, so the window is set now and again over the next frames (setting the same range twice changes nothing).
      const apply = (tries: number) => {
        if (chart.current !== c || held.current !== want) return;
        if (ts.width() > 0) ts.setVisibleLogicalRange(want);
        if (tries > 0) requestAnimationFrame(() => apply(tries - 1));
      };
      apply(4);
      rangeKey.current = `${range.key}|${resetKey}`;
    }
    // After any change above, put the pane on the bars the price chart shows.
    requestAnimationFrame(() => { const r = chart.current === c ? ts.getVisibleLogicalRange() : null; if (r && sub.current) sub.current.chart.timeScale().setVisibleLogicalRange(r); });
    if (!range) { rangeKey.current = null; held.current = null; }
    prevFirst.current = candles[0].time;
  }, [candles, inds, priceLine?.price, priceLine?.title, markers, resetKey, range?.key, study, paneKind, room, paneSpec?.kind === 'rsi' ? paneSpec.period : paneSpec?.days]); // eslint-disable-line react-hooks/exhaustive-deps

  // The replay moved a day: show that much of every series. (Not on mount: the data was just drawn.)
  useEffect(() => { if (!drawn.current) { drawn.current = true; return; } if (chart.current && layers.current.length) draw(); }, [until]); // eslint-disable-line react-hooks/exhaustive-deps

  // The price axis keeps `fit` in view; while a line is dragged it holds still, or it would run from the pointer.
  const fitNow = useRef(fit); fitNow.current = fit;
  const fitHeld = useRef<number[] | undefined | null>(null);
  const fitKey = JSON.stringify(fit ?? []);
  const refit = () => {
    const m = main.current;
    if (!m) return;
    m.applyOptions({ autoscaleInfoProvider: (orig: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
      const r = orig(), f = fitHeld.current !== null ? fitHeld.current : fitNow.current;
      if (!r) return r;
      // A price is never below zero: the axis does not reach under it.
      if (!f?.length) return r.priceRange.minValue < 0 ? { ...r, priceRange: { ...r.priceRange, minValue: 0 } } : r;
      return { ...r, priceRange: { minValue: Math.max(0, Math.min(r.priceRange.minValue, ...f)), maxValue: Math.max(r.priceRange.maxValue, ...f) } };
    } });
  };
  useEffect(() => { if (fitHeld.current === null) refit(); }, [fitKey, candles.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Price bands across the whole chart, kept on their prices as the chart moves or rescales.
  const zoneLayer = useRef<HTMLDivElement>(null);
  const zoneKey = JSON.stringify(zones ?? []);
  useEffect(() => {
    const el = zoneLayer.current, m = main.current;
    if (!el) return;
    el.replaceChildren();
    if (!zones?.length || !m) return;
    const nodes = zones.map((z) => {
      const n = document.createElement('div');
      n.className = `chart-zone ${z.tone}`;
      const tag = document.createElement('span');
      tag.textContent = z.label;
      n.appendChild(tag);
      el.appendChild(n);
      return n;
    });
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const bottom = el.clientHeight - (chart.current?.timeScale().height() ?? 0);
      zones.forEach((z, i) => {
        const a = m.priceToCoordinate(z.to), b = m.priceToCoordinate(z.from), n = nodes[i];
        if (a === null || b === null) { n.style.display = 'none'; return; }
        const top = Math.max(0, Math.min(a, b)), end = Math.min(bottom, Math.max(a, b)), h = Math.max(2, end - top);
        n.style.display = ''; n.style.top = `${top}px`; n.style.height = `${h}px`;
        n.style.right = `${m.priceScale().width()}px`;
      });
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [zoneKey, candles.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // The plan's steps at their prices on the right, and the lines that set how far it reaches. Their places are read
  // every frame from the latest props; the elements are made again only when their number or kind changes, so a
  // line being dragged keeps the pointer.
  const stepLayer = useRef<HTMLDivElement>(null);
  const dragLayer = useRef<HTMLDivElement>(null);
  const plan = useRef({ ladder, handles }); plan.current = { ladder, handles };
  const ladderKey = (ladder ?? []).map((b) => `${b.tone}${b.ghost ? 'g' : ''}`).join();
  const handleKey = (handles ?? []).map((h) => h.tone).join();
  const geo = () => {
    const m = main.current!, c = chart.current!, el = stepLayer.current!;
    const axis = m.priceScale().width(), plotW = el.clientWidth - axis;
    return { m, axis, bottom: el.clientHeight - c.timeScale().height(), maxW: ladderWidth(plotW) };
  };
  useEffect(() => {
    const el = stepLayer.current;
    if (!el || !main.current || !chart.current) return;
    el.replaceChildren();
    const steps = (ladder ?? []).map((b) => {
      const n = document.createElement('i');
      n.className = `chart-step ${b.tone}${b.ghost ? ' ghost' : ''}`;
      el.appendChild(n);
      return n;
    });
    if (!steps.length) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const { m, axis, bottom, maxW } = geo(), L = plan.current.ladder ?? [];
      steps.forEach((n, i) => {
        const b = L[i], a = b ? m.priceToCoordinate(b.to) : null, z = b ? m.priceToCoordinate(b.from) : null;
        if (!b || a === null || z === null) { n.style.display = 'none'; return; }
        const top = Math.min(a, z), h = Math.abs(z - a);
        if (top + h < 0 || top > bottom) { n.style.display = 'none'; return; }
        n.style.display = ''; n.style.top = `${top + (h > 4 ? 0.5 : 0)}px`; n.style.height = `${Math.max(1, h - (h > 4 ? 1 : 0))}px`;
        n.style.right = `${axis + 2}px`; n.style.width = `${Math.max(3, b.size * maxW)}px`;
      });
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [ladderKey, candles.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = dragLayer.current;
    if (!el || !main.current || !chart.current) return;
    el.replaceChildren();
    const lines = (handles ?? []).map((h, i) => {
      const n = document.createElement('div');
      n.className = `chart-drag ${h.tone}`;
      const pill = document.createElement('span');
      const hint = document.createElement('em');
      n.append(pill, hint);
      el.appendChild(n);
      let on = false;
      const at = (e: PointerEvent) => main.current?.coordinateToPrice(e.clientY - el.getBoundingClientRect().top) ?? null;
      n.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        n.setPointerCapture(e.pointerId); on = true; n.classList.add('on');
        fitHeld.current = fitNow.current ?? undefined;
      });
      n.addEventListener('pointermove', (e) => { if (!on) return; const p = at(e); if (p !== null && p > 0) plan.current.handles?.[i]?.onMove(p); });
      const end = () => { if (!on) return; on = false; n.classList.remove('on'); fitHeld.current = null; plan.current.handles?.[i]?.onDone(); requestAnimationFrame(refit); };
      n.addEventListener('pointerup', end); n.addEventListener('pointercancel', end);
      return { n, pill, hint };
    });
    if (!lines.length) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const { m, axis, bottom, maxW } = geo(), H = plan.current.handles ?? [];
      lines.forEach(({ n, pill, hint }, i) => {
        const h = H[i], y = h ? m.priceToCoordinate(h.price) : null;
        if (!h || y === null || y < 0 || y > bottom) { n.style.display = 'none'; return; }
        n.style.display = ''; n.style.top = `${y}px`; n.style.right = `${axis}px`;
        if (pill.textContent !== h.label) pill.textContent = h.label;
        // Left of the ladder when there is room; on a narrow chart, kept inside its left edge.
        const r = Math.max(0, Math.min(maxW + 12, n.clientWidth - pill.offsetWidth - 4));
        pill.style.right = `${r}px`;
        hint.style.right = `${r}px`; hint.style.display = h.hint ? '' : 'none';
        if (h.hint && hint.textContent !== h.hint) hint.textContent = h.hint;
      });
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [handleKey, candles.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // Buys and sells as small unlabelled ▲ (under the candle) and ▼ (over it), kept on their candles as the chart moves.
  // Marks closer than 24px join one neutral dot with a count (its tooltip says how many buys and sells); zooming in
  // splits it. At most three marks carry words: the notes (where the record joins another source, pauses) and the
  // most recent trade. The details are in the trade list under the chart.
  useEffect(() => {
    const el = layer.current, c = chart.current, m = main.current;
    if (!el) return;
    el.replaceChildren();
    const badges = study?.badges ?? [];
    if (!c || !m || !badges.length || !candles.length) return;
    const byTime = new Map(candles.map((x) => [x.time, x]));
    const CLUSTER_PX = 24, LABELS = 3;
    let raf = 0, sig = '';
    // A mark drops onto its candle the first time it is shown: all of them, left to right, when the study opens, and
    // each new one as a replay reaches it. `born` is when each mark's drop starts, so a rebuild of the layer in the
    // middle (the chart still settling) continues the drop instead of restarting or cutting it. Panning and zooming
    // show marks that were already there: those do not move.
    const DROP_MS = 320, still = reduced();
    const born = new Map<string, number>();
    const idOf = (b: Badge) => `${b.time}-${b.side}`;
    const node = (cls: string, mark: string, text?: string, tip?: string) => {
      const n = document.createElement('span');
      n.className = cls;
      const i = document.createElement('i'); i.textContent = mark; n.append(i);
      if (text) { const b = document.createElement('b'); b.textContent = text; n.append(b); }
      if (tip) n.dataset.tip = tip;
      return n;
    };
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const ts = c.timeScale();
      const r = ts.getVisibleLogicalRange();
      const w = el.clientWidth - m.priceScale().width(), h = el.clientHeight - ts.height();
      const u = untilRef.current;
      const key = `${r?.from.toFixed(2)}|${r?.to.toFixed(2)}|${w}|${h}|${u}|${m.priceToCoordinate(candles[candles.length - 1].close)?.toFixed(1)}`;
      if (key === sig) return;
      sig = key;
      const seen: { b: Badge; x: number; y: number }[] = [];
      for (const b of badges) {
        const cd = byTime.get(b.time), x = ts.timeToCoordinate(b.time as UTCTimestamp);
        const y = cd ? m.priceToCoordinate(b.side === 'buy' ? cd.low : cd.high) : null;
        if (x === null || y === null || x < 0 || x > w || y < 0 || y > h || (u !== undefined && b.time > u)) continue;
        seen.push({ b, x, y });
      }
      const groups = groupNear(seen, CLUSTER_PX, (s) => s.b.side === 'note');
      // Words go to the notes first, then to the most recent single trade, up to LABELS.
      let left = LABELS - groups.filter((g) => g[0].b.side === 'note').length;
      const lastTrade = [...groups].reverse().find((g) => g.length === 1 && g[0].b.side !== 'note');
      const out: HTMLElement[] = [];
      const at = performance.now(), opening = born.size === 0;
      let fresh = 0;
      for (const g of groups) {
        let n: HTMLElement;
        if (g.length > 1) {
          const buys = g.filter((x) => x.b.side === 'buy').length, sells = g.length - buys;
          n = node('cb cb-cluster', String(g.length), undefined, t.mkCluster(buys, sells));
          const mid = centreOf(g);
          n.style.left = `${mid.x}px`; n.style.top = `${mid.y}px`;
        } else {
          const { b, x, y } = g[0];
          const words = b.side === 'note' || (g === lastTrade && left-- > 0);
          n = node(`cb cb-${b.side}${words ? '' : ' mini'}`, b.side === 'buy' ? '▲' : b.side === 'sell' ? '▼' : '•', words ? b.text : undefined, words ? undefined : b.text);
          n.style.left = `${x}px`; n.style.top = `${y}px`;
        }
        if (!still) {
          const isNew = g.some((x) => !born.has(idOf(x.b)));
          const t0 = isNew ? at + (opening ? 150 : 0) + Math.min(fresh++ * 25, 300) : Math.max(...g.map((x) => born.get(idOf(x.b))!));
          for (const x of g) if (!born.has(idOf(x.b))) born.set(idOf(x.b), t0);
          if (at < t0 + DROP_MS) { n.classList.add('drop'); n.style.animationDelay = `${Math.round(t0 - at)}ms`; }
        }
        out.push(n);
      }
      el.replaceChildren(...out);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [study, candles, t]);

  // A hired agent's real trades: a small ▲ under the bar (bought) or ▼ over it (sold) in the agent's colour, hollow for
  // a demo order. They crowd into one dot with a count exactly as the backtest's marks do (groupNear), drop onto their
  // candles the first time they are shown (not under reduced motion), and open a small card on a press: what was
  // traded, when, and the transaction on the explorer when the record holds one.
  const fillLayer = useRef<HTMLDivElement>(null);
  const popEl = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState<{ x: number; y: number; items: ChartFill[] } | null>(null);
  const popNow = useRef(pop); popNow.current = pop;
  const focusNow = useRef(focus); focusNow.current = focus;
  const opened = useRef<string | null>(null);
  const swapMarks = !!markers?.length;
  // When each mark's drop started, kept for as long as the chart shows the same market and interval: the candles are
  // read again every few seconds, and a mark that has already landed must not drop again each time.
  const fillBorn = useRef<{ key: string; at: Map<string, number> }>({ key: '', at: new Map() });
  useEffect(() => {
    const el = fillLayer.current, c = chart.current, m = main.current;
    if (!el) return;
    el.replaceChildren();
    // An open card stays while its trades are still drawn (new candles arriving do not close it).
    setPop((p) => (p && p.items.every((it) => fills?.some((f) => f.id === it.id)) ? p : null));
    if (!c || !m || !fills?.length || !candles.length) return;
    const byTime = new Map(candles.map((x) => [x.time, x]));
    const CLUSTER_PX = 24, DROP_MS = 320, still = reduced();
    if (fillBorn.current.key !== resetKey) fillBorn.current = { key: resetKey, at: new Map() };
    const born = fillBorn.current.at;
    let raf = 0, sig = '';
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const ts = c.timeScale();
      const r = ts.getVisibleLogicalRange();
      const w = el.clientWidth - m.priceScale().width(), h = el.clientHeight - ts.height();
      const key = `${r?.from.toFixed(2)}|${r?.to.toFixed(2)}|${w}|${h}|${m.priceToCoordinate(candles[candles.length - 1].close)?.toFixed(1)}`;
      if (key === sig) return;
      sig = key;
      const seen: { f: ChartFill; x: number; y: number }[] = [];
      for (const f of fills) {
        const cd = byTime.get(f.time), x = ts.timeToCoordinate(f.time as UTCTimestamp);
        // Under the bar's low for a buy, over its high for a sell. The fill's own price is in its card: the candles may
        // come from another venue than the trade, and a mark hung on its price could leave the bar it belongs to.
        const y = cd ? m.priceToCoordinate(f.side === 'buy' ? cd.low : cd.high) : null;
        if (x === null || y === null || x < 0 || x > w || y < 0 || y > h) continue;
        seen.push({ f, x, y });
      }
      const out: HTMLElement[] = [];
      const at = performance.now(), opening = born.size === 0;
      let fresh = 0;
      let want = null as (() => void) | null;
      const groups = groupNear(seen, CLUSTER_PX);
      // An open card follows its mark as the chart moves or zooms, and closes when the mark leaves the screen.
      const card = popNow.current;
      if (card) {
        const g = groups.find((x) => x.some((y) => y.f.id === card.items[0]?.id));
        const mid = g && centreOf(g);
        if (!g || !mid) setPop(null);
        else if (Math.abs(mid.x - card.x) > 0.5 || Math.abs(mid.y - card.y) > 0.5 || g.length !== card.items.length) setPop({ x: mid.x, y: mid.y, items: g.map((x) => x.f) });
      }
      for (const g of groups) {
        const n = document.createElement('button');
        n.type = 'button';
        const one = g.length === 1 ? g[0].f : null, mid = centreOf(g);
        const tip = one ? one.tip : t.fmCluster(g.length, g.filter((x) => x.f.side === 'buy').length, g.filter((x) => x.f.side === 'sell').length);
        if (one) { n.className = `cf cf-${one.side}${one.demo ? ' demo' : ''}${swapMarks ? ' far' : ''}`; n.textContent = one.side === 'buy' ? '▲' : '▼'; n.dataset.fill = one.id; }
        else { n.className = 'cf cf-many'; n.textContent = String(g.length); }
        // One agent's colour, or grey when the dot stands for several agents.
        n.style.setProperty('--agent', g.every((x) => x.f.color === g[0].f.color) ? g[0].f.color : OTHER_COLOR);
        n.style.left = `${mid.x}px`; n.style.top = `${mid.y}px`;
        n.dataset.tip = tip; n.setAttribute('aria-label', tip);
        const open = () => setPop({ x: mid.x, y: mid.y, items: g.map((x) => x.f) });
        n.addEventListener('click', (e) => { e.stopPropagation(); open(); });
        if (!still) {
          const isNew = g.some((x) => !born.has(x.f.id));
          const t0 = isNew ? at + (opening ? 150 : 0) + Math.min(fresh++ * 25, 300) : Math.max(...g.map((x) => born.get(x.f.id)!));
          for (const x of g) if (!born.has(x.f.id)) born.set(x.f.id, t0);
          if (at < t0 + DROP_MS) { n.classList.add('drop'); n.style.animationDelay = `${Math.round(t0 - at)}ms`; }
        }
        // The fill someone asked to see (My agents): its card opens once, when its mark is first on screen.
        const fx = focusNow.current;
        if (fx?.id && opened.current !== fx.key && g.some((x) => x.f.id === fx.id)) { n.classList.add('hit'); want = () => { opened.current = fx.key; open(); }; }
        out.push(n);
      }
      el.replaceChildren(...out);
      want?.();
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [fills, candles, t, swapMarks, resetKey]);

  // Bring the candle of a fill into view, with room on both sides. Set again over the next frames, as a backtest's
  // window is: a chart that was just created puts itself on its default view at its first paint.
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    const c = chart.current;
    if (!c || !focus || focusKey.current === focus.key || !candles.length) return;
    const at = candles.findIndex((x) => x.time === focus.time);
    if (at < 0) return;   // not among the candles loaded: the panel changes the interval, and this runs again
    // Once per request: changing the interval afterwards is the user's own move and is left alone.
    focusKey.current = focus.key;
    const ts = c.timeScale(), want = { from: at - 70, to: at + 40 };
    const apply = (tries: number) => {
      if (chart.current !== c || focusKey.current !== focus.key) return;
      if (ts.width() > 0) ts.setVisibleLogicalRange(want);
      if (tries > 0) requestAnimationFrame(() => apply(tries - 1));
    };
    apply(4);
  }, [focus?.key, focus?.time, candles]); // eslint-disable-line react-hooks/exhaustive-deps

  // The card stays inside the chart: centred on its mark, over it when there is room, else under it.
  useLayoutEffect(() => {
    const el = popEl.current, host = el?.parentElement;
    if (!el || !host || !pop) return;
    const w = el.offsetWidth, hgt = el.offsetHeight;
    el.style.left = `${Math.max(6, Math.min(pop.x - w / 2, host.clientWidth - w - 6))}px`;
    el.style.top = `${pop.y - hgt - 22 >= 4 ? pop.y - hgt - 22 : Math.min(pop.y + 22, Math.max(4, host.clientHeight - hgt - 4))}px`;
    el.style.visibility = 'visible';
  }, [pop]);
  useEffect(() => {
    if (!pop) return;
    const out = (e: MouseEvent) => { const x = e.target as Node; if (!popEl.current?.contains(x) && !fillLayer.current?.contains(x)) setPop(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPop(null); };
    document.addEventListener('mousedown', out); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc); };
  }, [pop]);

  return (
    <div ref={wrap} className={`chart-wrap${engaged ? ' engaged' : ''}`} data-wheel={engaged ? 'chart' : 'page'}>
      {wheelHint && <div className="chart-wheel-hint" role="status">{t.wheelHint}</div>}
      <div className="chart-main"><div ref={box} className="chart" /><div ref={zoneLayer} className="chart-zones" aria-hidden /><div ref={stepLayer} className="chart-steps" aria-hidden /><div ref={dragLayer} className="chart-drags" /><div ref={layer} className="chart-badges" aria-hidden /><div ref={fillLayer} className="chart-fills" /><div ref={tipEl} className="chart-tip" hidden />
        {pop && (
          <div ref={popEl} className="cf-pop" role="dialog" aria-label={t.fmToggle} style={{ visibility: 'hidden' }}>
            <ul>
              {pop.items.map((f) => (
                <li key={f.id}>
                  <i className={`cf-dot${f.demo ? ' demo' : ''}`} style={{ '--agent': f.color } as React.CSSProperties} aria-hidden />
                  <span><b>{f.tip}</b>{f.detail && <small>{f.detail}</small>}</span>
                  {f.link ? <a href={f.link} target="_blank" rel="noreferrer">{t.viewTx} ↗</a> : f.demo ? <em>{t.fmDemoNote}</em> : null}
                </li>
              ))}
            </ul>
            <button type="button" className="icon-btn sm" onClick={() => setPop(null)} aria-label={t.close}><Icon name="close" size={14} /></button>
          </div>
        )}
      </div>
      {paneKind && <div className="chart-sub"><span className="chart-sub-tag">{paneSpec?.kind === 'mom' && study ? (study.made ? t.term('ret', paneSpec.days) : t.ovLabel[study.rule]) : `RSI(${paneSpec?.kind === 'rsi' ? paneSpec.period : 14})`}</span><div ref={subBox} className="chart" /></div>}
    </div>
  );
}

function IndMenu({ on, toggle }: { on: Set<Ind>; toggle: (i: Ind) => void }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="ind-menu" ref={ref}>
      <button className={`ind-btn${open ? ' on' : ''}`} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M2 12l4-5 3 3 5-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {t.indicators}{on.size > 0 && <span className="ind-count">{on.size}</span>}
      </button>
      {open && (
        <div className="ind-pop" role="menu">
          {IND_ALL.map((i) => (
            <label key={i} className="ind-item" role="menuitemcheckbox" aria-checked={on.has(i)}>
              <input type="checkbox" checked={on.has(i)} onChange={() => toggle(i)} />
              <span><b>{t.ind[i][0]}</b><small>{t.ind[i][1]}</small></span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function IntervalBar<T extends string>({ list, value, set, label }: { list: readonly T[]; value: T; set: (v: T) => void; label: (v: T) => string }) {
  return (
    <div className="iv-group has-pill" role="group" aria-label="Interval">
      <SlidePill dep={value} />
      {list.map((iv) => <button key={iv} className={iv === value ? 'on' : ''} aria-pressed={iv === value} onClick={() => set(iv)}>{label(iv)}</button>)}
    </div>
  );
}

/** Keeps the newest candles fresh and pages older ones in on demand. */
const NONE: cex.Candle[] = [];
function useCandles(key: string, latest: (limit: number) => Promise<cex.Candle[]>, olderThan: (first: cex.Candle) => Promise<cex.Candle[]>, refreshMs: number) {
  // The candles are kept with the key they were loaded for. For one render after the market or the interval
  // changes the old ones are still in state; handing those to the chart under the new key made it frame the
  // wrong days (it then treated the right candles as "older ones arrived" and slid the view).
  const [got, setGot] = useState<{ key: string; list: cex.Candle[] }>({ key, list: [] });
  const candles = got.key === key ? got.list : NONE;
  const setCandles = (list: cex.Candle[]) => setGot({ key: keyNow.current, list });
  const [err, setErr] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const busy = useRef(false), done = useRef(false), cur = useRef<cex.Candle[]>([]), fns = useRef({ latest, olderThan }), keyNow = useRef(key);
  fns.current = { latest, olderThan }; keyNow.current = key;
  useEffect(() => {
    let alive = true;
    cur.current = []; setCandles([]); setErr(null); done.current = false;
    const load = () => fns.current.latest(cur.current.length ? 100 : 1000).then((k) => {
      if (!alive || !k.length) return;
      const keep = cur.current.filter((c) => c.time < k[0].time);
      cur.current = [...keep, ...k]; setCandles(cur.current); setErr(null);
    }).catch((e: unknown) => alive && setErr(e instanceof Error ? e.message : String(e)));
    load();
    const x = setInterval(load, refreshMs);
    return () => { alive = false; clearInterval(x); };
  }, [key, again]); // eslint-disable-line react-hooks/exhaustive-deps
  const more = () => {
    const first = cur.current[0];
    if (!first || busy.current || done.current) return;
    busy.current = true;
    const k0 = key;
    fns.current.olderThan(first).then((k) => {
      if (k0 !== keyNow.current) return;
      const add = k.filter((c) => c.time < first.time);
      if (!add.length) { done.current = true; return; }
      cur.current = [...add, ...cur.current]; setCandles(cur.current);
    }).catch(() => undefined).finally(() => { busy.current = false; });
  };
  return { candles, err, more, retry: () => setAgain((n) => n + 1) };
}

function Stat({ label, value, cls, k }: { label: string; value: string; cls?: string; /** names the figure for the layout (shell.css) */ k?: string }) {
  return <div className="stat" data-k={k}><span className="muted">{label}</span><RollNum className={cls} text={value} /></div>;
}

/* ---------- a hired agent's real trades on the chart ---------- */

/** A request (from My agents) to open the chart at one of an agent's trades. `n` counts requests, so each is applied once. */
export interface FillFocus { asset: Asset; at: number; id: string; n: number }
/** What the panels need to draw the user's own trades: the hired agents, the switch, and a trade to bring into view. */
export interface FillLink { hired: HiredAgent[]; on: boolean; toggle: () => void; focus?: FillFocus | null }

const fillWhen = (at: number, lang: string) => new Date(at).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/**
 * One coin's trades from the user's own record, as the chart draws them: on the candles now loaded, in each agent's
 * colour (the same one it has on My agents), with their words: "BTC … · $12 삼 · 11월 29일 14:05".
 * `count` is how many the record holds for this coin (the switch shows it), whether or not they are drawn.
 */
function useChartFills(link: FillLink | undefined, coin: string, candles: cex.Candle[]): { fills: ChartFill[]; count: number } {
  const { t, lang } = useT();
  const hired = link?.hired, on = !!link?.on;
  const marks = useMemo(() => marksFor(hired ?? [], coin), [hired, coin]);
  const fills = useMemo(() => {
    if (!on || !marks.length || !hired) return [];
    const colors = agentColors(hired), byId = new Map(hired.map((h) => [h.id, h]));
    const words = (m: FillMark) => (m.demo ? (m.side === 'buy' && m.usd !== undefined ? t.fmDemoBuy(money(m.usd)) : m.side === 'buy' ? t.fmDemoBuy('') : t.fmDemoSell)
      : m.usd === undefined ? (m.side === 'buy' ? t.buy : t.sell) : m.side === 'buy' ? t.fmBuy(money(m.usd)) : t.fmSell(money(m.usd)));
    return pinMarks(marks, candles).map((m): ChartFill => {
      const h = byId.get(m.hiredId);
      return {
        id: m.id, time: m.time, side: m.side, color: colors.get(m.hiredId) ?? OTHER_COLOR, demo: m.demo, link: m.link,
        tip: `${h ? hiredName(t, h) : m.asset} · ${words(m)} · ${fillWhen(m.at, lang)}`,
        detail: !m.demo && m.qty !== undefined && m.price !== undefined ? t.fmAt(qtyText(m.qty), m.asset, fmtPrice(m.price)) : undefined,
      };
    });
  }, [on, marks, hired, candles, t, lang]);
  return { fills, count: marks.length };
}
/** The chart's focus for a requested trade, once that trade is on the candles loaded. */
function focusOf(fx: FillFocus | null | undefined, coin: string, fills: ChartFill[]): ChartFocus | undefined {
  const m = fx && fx.asset === coin ? fills.find((f) => f.id === fx.id) : undefined;
  return m && fx ? { time: m.time, key: String(fx.n), id: m.id } : undefined;
}

/* ---------- CEX: HashKey Global BTC/USDT perpetual ---------- */

/** Live market data for one HashKey Global market. A failed poll keeps the last numbers; the next poll catches up. */
function useCex(m: cex.Market) {
  const [t, setT] = useState<cex.Ticker | null>(null);
  const [mi, setMi] = useState<{ mark: number; index: number } | null>(null);

  useEffect(() => {
    let alive = true;
    setT(null); setMi(null);
    const fast = () => { cex.ticker(m).then((x) => alive && setT(x)).catch(() => undefined); };
    const slow = () => { if (m.kind === 'perp') cex.markAndIndex(m).then((x) => alive && setMi(x)).catch(() => undefined); };
    fast(); slow();
    const a = setInterval(fast, 4000), b = setInterval(slow, 10000);
    return () => { alive = false; clearInterval(a); clearInterval(b); };
  }, [m.symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  return { t, mi };
}

/** A backtest for the chart: the rule's lines, the buys and sells pinned to the candle that holds that day's close, the holding days. */
function studyOf(a: Agent, candles: cex.Candle[], t: { buy: string; sell: string; btRest: string; btSeamTag: string }): Study {
  // One step of the agent's own candles: a day, or an hour or four for a short-term agent.
  const DAY = a.interval ? INTERVAL_SECONDS[a.interval] : 86_400;
  const at = (dayOpen: number) => {
    const close = dayOpen + DAY - 1;
    if (!candles.length || close < candles[0].time) return null;
    let lo = 0, hi = candles.length - 1;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (candles[mid].time <= close) lo = mid; else hi = mid - 1; }
    return candles[lo].time;
  };
  const badges: Badge[] = [];
  const bands: { from: number; to: number }[] = [];
  // Where the exchange's own candles begin, when the window reaches back into the joined Gate days.
  const seam = a.seam ? at(a.seam) : null;
  if (seam !== null) badges.push({ time: seam, side: 'note', text: t.btSeamTag });
  if (a.kind === 'position') {
    let open: number | null = null;
    for (const m of a.marks) {
      if (m.resize) continue;   // a weight agent's resizes: the shaded bands show when it holds, the trades list every change
      const time = at(m.time);
      if (m.side === 'buy') open = m.time; else if (open !== null) { bands.push({ from: open, to: m.time }); open = null; }
      if (time === null) continue;
      badges.push(m.side === 'buy' ? { time, side: 'buy', text: t.buy } : { time, side: 'sell', text: `${t.sell} ${pct(m.ret ?? 0)}` });
    }
    if (open !== null) bands.push({ from: open, to: Infinity });
    return { rule: a.rule, made: a.made, badges, bands };
  }
  // Collect agents buy almost every day, so only the changes are marked: buying more, less, the usual amount, or a pause.
  const bucket = (x: number) => (x > 1.25 ? 'more' : x < 0.75 ? 'less' : 'same');
  let prev = '', last = 0;
  for (const m of a.marks) {
    if (last && m.time - last > DAY * 1.5) {
      const time = at(last + DAY);
      if (time !== null) badges.push({ time, side: 'note', text: t.btRest });
      prev = '';
    }
    const b = bucket(m.mult ?? 1);
    if (b !== prev) {
      const time = at(m.time);
      if (time !== null) badges.push({ time, side: 'buy', text: `×${m.mult ?? 1}` });
      prev = b;
    }
    last = m.time;
  }
  return { rule: a.rule, made: a.made, badges, bands };
}

/** The line in the chart toolbar that says whose buys and sells are on the candles. */
function BacktestChip({ a, replay, onClose }: { a: Agent; replay: Replay; onClose: () => void }) {
  const { t, lang } = useT();
  if (replay.on) {
    const day = new Date((replay.cursor ?? 0) * 1000).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' });
    return (
      <span className="bt-chip player">
        <button className="rp-play" onClick={replay.toggle} aria-label={replay.playing ? t.rpPause : t.rpResume}><Icon name={replay.playing ? 'pause' : 'play'} size={16} /></button>
        <input className="rp-bar" type="range" min={0} max={1000} value={Math.round(replay.frac * 1000)} aria-label={t.rpPlay}
          style={{ '--f': `${(replay.frac * 100).toFixed(1)}%` } as React.CSSProperties} onChange={(e) => replay.seek(Number(e.target.value) / 1000)} />
        <span className="rp-day">{day}</span>
        <span className="seg" role="group" aria-label={t.rpSpeed}>
          {SPEEDS.map((v) => <button key={v} className={replay.speed === v ? 'on' : ''} aria-pressed={replay.speed === v} onClick={() => replay.setSpeed(v)}>{v}×</button>)}
        </span>
        <button className="icon-btn sm" onClick={replay.stop} aria-label={t.rpStop} data-tip={t.rpStop}><Icon name="close" size={14} /></button>
      </span>
    );
  }
  return (
    <span className="bt-chip">
      <button className="rp-start" onClick={replay.start} data-tip={t.rpFrom(LEAD_DAYS)}><Icon name="play" size={14} />{t.rpPlay}</button>
      <b>{t.btOn(a.made?.name ?? t.agNick[a.rule])}</b>
      {t.ovLabel[a.rule] && <span className="bt-key"><i className="k-line" />{t.ovLabel[a.rule]}</span>}
      <span className="bt-key"><i className="k-buy">▲</i>{t.buy}</span>
      {a.kind === 'position' && <span className="bt-key"><i className="k-sell">▼</i>{t.sell}</span>}
      {a.kind === 'position' && <span className="bt-key"><i className="k-band" />{t.btHeld}</span>}
      <button className="icon-btn sm" onClick={onClose} aria-label={t.btBack} data-tip={t.btBack}><Icon name="close" size={14} /></button>
    </span>
  );
}

/** Market picker (Binance/Upbit style): search, perpetuals first, then spot, each with live price and 24h change. */
function MarketPicker({ value, onChange }: { value: cex.Market; onChange: (m: cex.Market) => void }) {
  const { t: s } = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [tick, setTick] = useState<Record<string, cex.Ticker>>({});
  const ref = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () => cex.allTickers().then((x) => alive && setTick(x)).catch(() => undefined);
    load();
    const id = setInterval(load, 8000);
    setTimeout(() => search.current?.focus(), 30);
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc);
    return () => { alive = false; clearInterval(id); document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);

  const list = cex.MARKETS.filter((m) => !q || m.base.toLowerCase().includes(q.trim().toLowerCase()));
  const row = (m: cex.Market) => {
    const x = tick[m.symbol];
    const chg = x ? (x.last / x.open - 1) * 100 : undefined;
    return (
      <button key={m.symbol} role="option" aria-selected={m.symbol === value.symbol} className={`mk-row${m.symbol === value.symbol ? ' on' : ''}`}
        onClick={() => { onChange(m); setOpen(false); setQ(''); }}>
        <CoinMark base={m.base} />
        <span className="mk-name"><b>{m.base}</b><small>{m.kind === 'perp' ? s.perpetual : s.spotTag}</small></span>
        <span className="mk-px">{x ? px(x.last) : '—'}</span>
        <span className={`mk-chg ${chg === undefined ? '' : chg >= 0 ? 'pos' : 'neg'}`}>{chg === undefined ? '' : `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`}</span>
      </button>
    );
  };
  const perps = list.filter((m) => m.kind === 'perp'), spots = list.filter((m) => m.kind === 'spot');

  return (
    <div className="mk-picker" ref={ref}>
      <button className="pair mk-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <CoinMark base={value.base} big />
        <div>
          <div className="pair-name">{value.base}/USDT <span className="tag">{value.kind === 'perp' ? s.perpetual : s.spotTag}</span>
            <svg className="mk-caret" width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 4.5 6 7.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </div>
          <div className="muted">{value.kind === 'perp' ? s.usdtMargined : s.spotSub}</div>
        </div>
      </button>
      {open && (
        <div className="mk-pop" role="listbox" aria-label={s.marketSearch}>
          <input ref={search} className="mk-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={s.marketSearch} aria-label={s.marketSearch} />
          <div className="mk-list">
            {perps.length > 0 && <div className="mk-group">{s.perpsLabel}</div>}
            {perps.map(row)}
            {spots.length > 0 && <div className="mk-group">{s.spotsLabel}</div>}
            {spots.map(row)}
          </div>
        </div>
      )}
    </div>
  );
}

const CEX_IV = ['1m', '15m', '1h', '4h', '1d', '1w'] as const;
const DEX_IV = ['15m', '1h', '4h', '1d', '7d'] as const;
function stored<T extends string>(key: string, list: readonly T[], dflt: T): T {
  try { const v = localStorage.getItem(key) as T | null; if (v && list.includes(v)) return v; } catch { /* storage unavailable */ }
  return dflt;
}
const save = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* storage unavailable */ } };
/** The pool strip's switch, and the side last picked (HSKSwap unless the exchange side was picked: Moa trades on HSKSwap). */
const POOL_KEY = 'moa.pool', VENUE_KEY = 'moa.venue';

export interface MineTab { node: React.ReactNode; count: number; asks: number }
interface PanelProps { venueTabs: React.ReactNode; selId: string | null; setSel: (a: Agent | null) => void; /** the coin changed under an open agent: the same rule on the new coin, or none */ retarget: (id: string | null) => void; onHire: (a: Agent) => void; onAsk: (a: Agent) => void; onBuild: (coin: string) => void; mine?: MineTab; lp?: LpLink; trades?: FillLink }
/** The liquidity studio's plan, held by the app so Moa can change it too. */
export interface LpLink { plan: LpPlan | null; setPlan: (p: LpPlan | null) => void; vault: VaultInfo | null; say?: (text: string) => void }

/**
 * The person switches the coin while an agent is open: the detail never stays over another coin's chart. It closes at
 * once, and when the new coin's list is in, the same rule on that coin opens in its place (src/tradeSel.ts), if it
 * has one. Returns the wrapper for the switch. Anything opened in between (a request from the market) is left alone.
 */
function useRetarget(sel: Agent | null, selId: string | null, list: Agent[] | null, retarget: (id: string | null) => void) {
  const pending = useRef<{ agent: Agent; old: Agent[] | null } | null>(null);
  useEffect(() => {
    const p = pending.current;
    if (!p || !list || list === p.old) return;
    pending.current = null;
    if (selId === null) retarget(sameRuleIn(p.agent, list)?.id ?? null);
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
  return (change: () => void) => {
    if (sel) { pending.current = { agent: sel, old: list }; retarget(null); }
    change();
  };
}

function CexPanel({ market, setMarket, asset, dexPrice, venueTabs, selId, setSel, retarget, onHire, onAsk, onBuild, mine, trades, lp }: PanelProps & { market: cex.Market; setMarket: (m: cex.Market) => void; asset: Asset; dexPrice?: number }) {
  const { t: s } = useT();
  const [interval, setIv] = useState<cex.Interval>(() => stored('moa.iv', CEX_IV, '4h'));
  const pickIv = (v: cex.Interval) => { setIv(v); save('moa.iv', v); };
  const { t, mi } = useCex(market);
  const [inds, toggleInd] = useStoredInds();
  const { list, failed, at: listAt, retry: reloadAgents } = useMarketAgents('cex', market, asset);
  const sel = list?.find((a) => a.id === selId) ?? null;
  const switchCoin = useRetarget(sel, selId, list, retarget);
  // A picked short-term agent decides on hourly or 4-hour candles: the chart loads the same history it was scored on.
  const deep = !!sel?.interval && sel.interval === interval;
  const key = `cex-${market.symbol}-${interval}${deep ? '-deep' : ''}`;
  // Daily candles come with the days before the exchange listed the market (Gate spot, joined in front), the
  // same history the agents are scored on, so a backtest's whole window is on the chart.
  const { candles, more, err, retry } = useCandles(key, (n) => (n > 100 && interval === '1d' ? dailyHistory(market) : n > 100 && deep && sel?.interval ? madeHistory(market, sel.interval) : cex.klines(market, interval, n)), (first) => cex.klines(market, interval, 1000, first.time * 1000 - 1), 15000);
  // A backtest is drawn on the candles it decided on: picking an agent switches the chart to its interval (daily,
  // or hourly / 4-hour for a short-term agent). On any other interval the marks are not drawn, never misplaced.
  useEffect(() => { if (sel) setIv(sel.interval ?? '1d'); }, [sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { period, setPeriod, shown, busy } = useBacktest(sel);
  const study = useMemo(() => (shown && interval === (shown.interval ?? '1d') ? studyOf(shown, candles, s) : undefined), [shown, candles, s, interval]);
  const replay = useReplay(study ? shown : null);
  const chg = t ? (t.last / t.open - 1) * 100 : 0;
  const up = chg >= 0;
  const perp = market.kind === 'perp';
  const gap = dexPrice !== undefined && t ? dexPrice / t.last - 1 : undefined;
  // The heatmap is nanotradingclub's own chart; it starts off every time and nothing of it loads until switched on.
  const [heatOn, setHeatOn] = useState(false);
  const nano = useNanoChart(heatOn, market.base);
  // The user's own agents' trades on this coin, drawn on the candles unless a backtest is on them.
  const own = useChartFills(trades, market.base, candles);

  return (
    <>
      <div className="market-head">
        <div className="mh-top">
          <div className="mh-main">
            <MarketPicker value={market} onChange={(m) => { if (m.symbol !== market.symbol) switchCoin(() => setMarket(m)); }} />
            <div className={`last ${up ? 'pos' : 'neg'}`}><RollNum text={t ? px(t.last) : '—'} /></div>
            {t && <span className={`mh-chg ${up ? 'pos' : 'neg'}`} data-tip={s.change24h}>{arrow(up)} {up ? '+' : ''}{chg.toFixed(2)}%</span>}
            {gap !== undefined && dexPrice !== undefined && (
              <span className="mh-dex" data-tip={s.mhDexTip}>HSKSwap<b>${px(dexPrice)}</b><em className={gap < 0 ? 'pos' : 'neg'}>{gap < 0 ? s.mhLow(`${Math.abs(gap * 100).toFixed(2)}%`) : s.mhHigh(`${(gap * 100).toFixed(2)}%`)}</em></span>
            )}
          </div>
          {venueTabs}
        </div>
        <div className="mh-stats">
          {perp && <Stat label={s.mark} value={mi ? px(mi.mark) : '—'} />}
          {perp && <Stat label={s.index} value={mi ? px(mi.index) : '—'} />}
          <Stat label={s.high24h} value={t ? px(t.high) : '—'} />
          <Stat label={s.low24h} value={t ? px(t.low) : '—'} />
          <Stat label={s.vol24h} value={t ? `${compact(t.volBase)} ${market.base}` : '—'} />
        </div>
      </div>

      <section className="chart-card">
        <div className="chart-toolbar">
          <IntervalBar list={CEX_IV} value={interval} set={pickIv} label={(v) => s.ivLabel[v]} />
          <IndMenu on={inds} toggle={toggleInd} />
          <HeatSwitch on={heatOn} state={nano} toggle={() => setHeatOn((v) => !v)} />
          {trades && own.count > 0 && !sel && <FillSwitch on={trades.on} count={own.count} toggle={trades.toggle} />}
          {sel ? <BacktestChip a={sel} replay={replay} onClose={() => setSel(null)} /> : <span className="live"><span className="live-dot" /> {s.live} · HashKey Global</span>}
        </div>
        {heatOn && <HeatOverlay base={market.base} interval={interval} state={nano} onClose={() => setHeatOn(false)} />}
        {candles.length ? <CandleChart candles={candles} inds={inds} onOlder={more} study={study} fills={sel ? undefined : own.fills} until={replay.cursor ?? undefined} range={shown ? { from: shown.from - LEAD_DAYS * 86_400, key: `${shown.id}-${period}-${shown.days}` } : undefined} resetKey={key} /> : err ? <div className="chart-empty"><StateBox title={s.errChart} text={s.errChartText} retry={s.retry} onRetry={retry} /></div> : <div className="chart-empty loading" role="status"><span className="spin" aria-hidden />{s.loadingCandles}</div>}
      </section>

      <Dock venue="cex" coin={market.base} onLp={lp && market.base === asset ? (x) => lp.setPlan(x ? { ...defaultPlan(asset), ...strategyPlan(x) } : defaultPlan(asset)) : undefined} mine={mine?.node} mineCount={mine?.count} mineAsks={mine?.asks} onBuild={() => onBuild(market.base)} list={list} at={listAt} failed={failed} sel={sel} shown={shown} period={period} setPeriod={setPeriod} busy={busy} cursor={replay.cursor} onRetry={reloadAgents} onSelect={setSel} onHire={onHire} onAsk={onAsk} />
    </>
  );
}

/* ---------- DEX: HSKSwap on HSK Chain ---------- */

/** Swaps smaller than this (USDT) are not marked on the chart. */
const MIN_SWAP_USD = 5;

function DexPanel({ asset, setAsset, market, detail, quotes, venueTabs, selId, setSel, retarget, onHire, onAsk, mine, lp, trades }: PanelProps & { asset: Asset; setAsset: (a: Asset) => void; market: cex.Market; detail: PoolDetail | null; quotes: Quote[] }) {
  const { t: s } = useT();
  const [iv, setIv] = useState<GateInterval>(() => stored('moa.dexiv', DEX_IV, '1h'));
  const pickIv = (v: GateInterval) => { setIv(v); save('moa.dexiv', v); };
  const [inds, toggleInd] = useStoredInds();
  // The liquidity studio has its own interval (4-hour by default: about ten days in view, the last week's low with it), and
  // only candles: the zones need the chart's whole height, and an average line far away would only crowd it.
  const [lpIv, setLpIv] = useState<GateInterval>('4h');
  // The pool's liquidity strip above the chart folds away (it pushed the agents below the first screen); remembered.
  const [poolOn, setPoolOn] = useState(() => { try { return localStorage.getItem(POOL_KEY) === 'on'; } catch { return false; } });
  const togglePool = () => setPoolOn((v) => { save(POOL_KEY, v ? 'off' : 'on'); return !v; });
  const studio = !!lp?.plan;
  const shownIv = studio ? lpIv : iv;
  const studioInds = useMemo(() => new Set<Ind>(), []);
  const key = `dex-${asset}-${shownIv}${studio ? '-lp' : ''}`;
  const { candles, more, err, retry } = useCandles(key, (n) => (shownIv === '1d' && n > 100 ? collectHistory(asset) : gateCandles(asset, shownIv, n)), (first) => gateCandles(asset, shownIv, 1000, first.time - 1), 20000);
  const vol = detail ? detail.swaps.reduce((acc, x) => acc + x.usdt, 0) : 0;
  const p = POOLS[asset];
  const gate = quotes.find((q) => q.asset === asset);
  const gap = gate?.gap;
  // The list is the coin on screen's: the exchange side's market only when it is this coin, else this coin's own market
  // (its perpetual, or HSK's spot pair), so switching the coin here never lists another coin's agents.
  const coinMarket = market.base === asset ? market : cex.marketBySymbol(DEX_MARKET[asset]);
  const { list, failed, at: listAt, retry: reloadAgents } = useMarketAgents('dex', coinMarket, asset);
  const sel = list?.find((a) => a.id === selId) ?? null;
  const switchCoin = useRetarget(sel, selId, list, retarget);
  useEffect(() => { if (sel) setIv(sel.interval ?? '1d'); }, [sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { period, setPeriod, shown, busy } = useBacktest(sel);
  const study = useMemo(() => (shown && iv === (shown.interval ?? '1d') ? studyOf(shown, candles, s) : undefined), [shown, candles, s, iv]);
  const replay = useReplay(study ? shown : null);

  // Real HSKSwap swaps, pinned to the Gate candle they fall in: at most one buy and one sell marker per candle, a bigger
  // and stronger arrow for more volume, and the count and volume under the pointer. Swaps under MIN_SWAP_USD are left
  // out (dust and bots would otherwise mark every candle).
  const swapMarks = useMemo(() => {
    const tips = new Map<number, string>();
    if (!detail || !candles.length) return { markers: [] as SeriesMarker<Time>[], tips };
    const sec = GATE_SECONDS[shownIv], first = candles[0].time, last = candles[candles.length - 1].time;
    const bins = new Map<number, { buy: { n: number; usd: number }; sell: { n: number; usd: number } }>();
    for (const x of detail.swaps) {
      if (x.usdt < MIN_SWAP_USD) continue;
      const t0 = Math.floor(x.time / 1000);
      if (t0 < first || t0 > last + sec) continue;
      let lo = 0, hi = candles.length - 1;
      while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (candles[mid].time <= t0) lo = mid; else hi = mid - 1; }
      const t = candles[lo].time;
      const bin = bins.get(t) ?? { buy: { n: 0, usd: 0 }, sell: { n: 0, usd: 0 } };
      const side = bin[x.side === 'buy' ? 'buy' : 'sell'];
      side.n++; side.usd += x.usdt;
      bins.set(t, bin);
    }
    const top = Math.max(1, ...[...bins.values()].flatMap((b) => [b.buy.usd, b.sell.usd]));
    const weight = (usd: number) => Math.min(1, Math.log10(1 + usd) / Math.log10(1 + top));
    const out: SeriesMarker<Time>[] = [];
    const money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;
    for (const [t, b] of [...bins.entries()].sort((p, q) => p[0] - q[0])) {
      const parts: string[] = [];
      if (b.buy.n) {
        const w = weight(b.buy.usd);
        out.push({ time: t as UTCTimestamp, position: 'belowBar', color: `rgba(22, 163, 74, ${(0.45 + 0.55 * w).toFixed(2)})`, shape: 'arrowUp', size: +(0.5 + 1.1 * w).toFixed(2) });
        parts.push(s.swapTipBuy(b.buy.n, money(b.buy.usd)));
      }
      if (b.sell.n) {
        const w = weight(b.sell.usd);
        out.push({ time: t as UTCTimestamp, position: 'aboveBar', color: `rgba(220, 38, 38, ${(0.45 + 0.55 * w).toFixed(2)})`, shape: 'arrowDown', size: +(0.5 + 1.1 * w).toFixed(2) });
        parts.push(s.swapTipSell(b.sell.n, money(b.sell.usd)));
      }
      tips.set(t, `HSKSwap · ${parts.join(' · ')}`);
    }
    return { markers: out, tips };
  }, [detail, candles, shownIv, s]);
  const markers = swapMarks.markers;
  // The user's own agents' trades on this coin (they are HSKSwap trades, so this is the chart they belong to).
  const own = useChartFills(trades, asset, candles);
  const fx = trades?.focus && trades.focus.asset === asset ? trades.focus : null;
  const chartFocus = focusOf(fx, asset, own.fills);
  // A trade asked for from My agents that is older than the candles loaded: daily candles reach years back.
  useEffect(() => {
    if (!fx || studio || !candles.length || chartFocus) return;
    if (Math.floor(fx.at / 1000) < candles[0].time && iv !== '1d') setIv('1d');
  }, [fx?.n, candles, chartFocus?.key, studio]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (fx) document.querySelector('.chart-card')?.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); }, [fx?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const priceLine = useMemo(() => (detail ? { price: detail.price, title: 'HSKSwap' } : undefined), [detail?.price]); // eslint-disable-line react-hooks/exhaustive-deps
  const gateChip = (cls: string) => (gap !== undefined && gate?.exchange !== undefined ? (
    <span className={cls} data-tip={s.vsGateLabel}>{s.gateSpot}<b>${fmtPrice(gate.exchange)}</b><em className={gap < 0 ? 'pos' : 'neg'}>{gap < 0 ? s.mhLow(`${Math.abs(gap * 100).toFixed(2)}%`) : s.mhHigh(`${(gap * 100).toFixed(2)}%`)}</em></span>
  ) : null);

  return (
    <>
      <div className="market-head">
        <div className="mh-top">
          <div className="mh-main">
            <div className="pair">
              <span className={`coin coin-${asset.toLowerCase()} big`} />
              <div className="pair-name">{p.symbol}/USDT <span className="tag">HSKSwap · {s.spot}</span></div>
            </div>
            <div className="coin-switch has-pill" role="tablist" aria-label={s.stratAsset}>
              <SlidePill dep={asset} />
              {ASSETS.map((a) => <button key={a} role="tab" aria-selected={a === asset} className={a === asset ? 'on' : ''} onClick={() => { if (a !== asset) switchCoin(() => setAsset(a)); }}>{a}</button>)}
            </div>
            <div className="last"><RollNum text={detail ? `$${fmtPrice(detail.price)}` : '—'} /></div>
            {gateChip('mh-dex')}
          </div>
          {venueTabs}
        </div>
        {/* In a narrow middle column on a short window the Gate chip moves into this row (shell.css), one row fewer. */}
        <div className="mh-stats">
          {gateChip('mh-dex mh-dex-row')}
          <Stat label={s.poolUsdt} value={detail ? `$${compact(detail.reserveUsdt)}` : '—'} />
          <Stat label={s.swaps24h} value={detail ? String(detail.swaps.length) : '—'} k="swaps" />
          <Stat label={s.vol24h} value={detail ? `$${compact(vol)}` : '—'} />
          <span className="mh-pool"><span className="mh-pool-kind">Uniswap V3 · 0.3% · </span><a href={`${EXPLORER}/address/${p.pool}`} target="_blank" rel="noreferrer" data-tip={p.pool}>{p.pool.slice(0, 6)}…{p.pool.slice(-4)} ↗</a></span>
        </div>
      </div>
      {lp?.plan ? <LpStudio plan={lp.plan} setPlan={lp.setPlan} vault={lp.vault} onSay={lp.say} interval={lpIv} setInterval={setLpIv}
        chart={(x) => (candles.length ? <CandleChart candles={candles} inds={studioInds} onOlder={more} priceLine={priceLine} zones={x.zones} ladder={x.ladder} handles={x.handles} fit={x.fit} room resetKey={key} /> : err ? <div className="chart-empty"><StateBox title={s.errChart} text={s.errChartText} retry={s.retry} onRetry={retry} /></div> : <div className="chart-empty loading" role="status"><span className="spin" aria-hidden />{s.loadingCandles}</div>)}
        onClose={() => lp.setPlan(null)} onAsset={(a) => { setAsset(a); lp.setPlan({ ...lp.plan!, asset: a, coin: 0, weights: undefined, shape: lp.plan!.shape === 'custom' ? 'curve' : lp.plan!.shape }); }} /> : <>
      <section className="chart-card">
        <div className="chart-toolbar">
          <IntervalBar list={DEX_IV} value={iv} set={pickIv} label={(v) => s.ivLabel[v === '7d' ? '1w' : v]} />
          <IndMenu on={inds} toggle={toggleInd} />
          <PoolSwitch on={poolOn} toggle={togglePool} />
          {trades && own.count > 0 && !sel && <FillSwitch on={trades.on} count={own.count} toggle={trades.toggle} />}
          {sel ? <BacktestChip a={sel} replay={replay} onClose={() => setSel(null)} />
            : <span className="live chart-legend"><i className="lg-candle" />{s.dexCandles}<i className="lg-pool" />{s.dexPoolLine}<i className="lg-swap" />{s.dexSwapMarks}</span>}
        </div>
        {poolOn && <PoolRange asset={asset} symbol={p.symbol} price={detail?.price} onLp={lp ? () => lp.setPlan(defaultPlan(asset)) : undefined} />}
        {candles.length ? <CandleChart candles={candles} inds={inds} onOlder={more} priceLine={priceLine} markers={study ? undefined : markers} markerTips={study ? undefined : swapMarks.tips} study={study} fills={sel ? undefined : own.fills} focus={sel ? undefined : chartFocus} until={replay.cursor ?? undefined} range={shown ? { from: shown.from - LEAD_DAYS * 86_400, key: `${shown.id}-${period}-${shown.days}` } : undefined} resetKey={key} /> : err ? <div className="chart-empty"><StateBox title={s.errChart} text={s.errChartText} retry={s.retry} onRetry={retry} /></div> : <div className="chart-empty loading" role="status"><span className="spin" aria-hidden />{s.loadingCandles}</div>}
      </section>
      <Dock venue="dex" coin={asset} onLp={lp ? (x) => lp.setPlan(x ? { ...defaultPlan(asset), ...strategyPlan(x) } : defaultPlan(asset)) : undefined} mine={mine?.node} mineCount={mine?.count} mineAsks={mine?.asks} list={list} at={listAt} failed={failed} sel={sel} shown={shown} period={period} setPeriod={setPeriod} busy={busy} cursor={replay.cursor} onRetry={reloadAgents} onSelect={setSel} onHire={onHire} onAsk={onAsk} swaps={<RecentSwaps detail={detail} />} />
      </>}
    </>
  );
}

/* ---------- page ---------- */

/**
 * A request from elsewhere (Moa's card, the agent market, an address) to open one agent's backtest here. `venue`: the
 * side it was asked from (the market's DEX or CEX strategies, or the address); without it, the agent's own side.
 */
export interface ShowAgent { agent: Agent; n: number; venue?: Venue }
let shown = 0;   // the last request applied, so coming back to this screen does not replay an old one
let focused = 0; // the same for a request to open the chart at a trade
/** The "My trades" switch is remembered; on unless it was switched off. */
const FILLS_KEY = 'moa.fills';

export default function Trade({ quotes, show, onContext, onAsk, onHire, onBuild, mine, lp, hired, focus, back }: {
  mine?: MineTab; lp?: LpLink;
  /** Opened from another screen on one agent (the market's "자세히"): closing that agent goes back there. */
  back?: { id: string; go: () => void };
  /** The user's hired agents, whose real trades are drawn on the coin's chart; and one of them to open the chart at. */
  hired?: HiredAgent[]; focus?: FillFocus | null;
  quotes: Quote[]; show?: ShowAgent | null; onContext: (c: MoaContext) => void; onAsk: (a: Agent) => void; onHire: (a: Agent) => void; onBuild: (coin: string) => void;
}) {
  const { t } = useT();
  const fresh = show && show.n > shown ? show.agent : null;
  // A trade to open the chart at wins over an older request to show a backtest.
  const at = focus && focus.n > focused ? focus : null;
  const freshSide = fresh ? sideOf(fresh, show?.venue) : null;
  const [venue, setVenue] = useState<Venue>(() => (at ? 'dex' : freshSide ?? stored(VENUE_KEY, ['dex', 'cex'] as const, 'dex')));
  const pickVenue = (v: Venue) => { setVenue(v); save(VENUE_KEY, v); };
  const [asset, setAsset] = useState<Asset>(at ? at.asset : fresh && (ASSETS as readonly string[]).includes(fresh.base) ? fresh.base as Asset : 'BTC');
  const [fillsOn, setFillsOn] = useState(() => { try { return localStorage.getItem(FILLS_KEY) !== 'off'; } catch { return true; } });
  const toggleFills = () => setFillsOn((v) => { save(FILLS_KEY, v ? 'off' : 'on'); return !v; });
  const [market, setMarketState] = useState<cex.Market>(() => { try { return (freshSide === 'cex' ? fresh?.market : undefined) ?? cex.marketBySymbol(localStorage.getItem('moa.market') ?? ''); } catch { return cex.DEFAULT_MARKET; } });
  const setMarket = (m: cex.Market) => { setMarketState(m); save('moa.market', m.symbol); };
  const [selId, setSelId] = useState<string | null>(at ? null : fresh?.id ?? null);
  const [detail, setDetail] = useState<PoolDetail | null>(null);
  const ctx: MoaContext = venue === 'cex' ? { venue, label: t.ctxCex(market.base, market.kind === 'perp'), asset: market.base, perp: market.kind === 'perp' } : { venue, label: t.ctxDex(POOLS[asset].symbol), asset, perp: false };
  // Moa sits outside this page; tell it what the user is looking at.
  useEffect(() => { onContext(ctx); }, [ctx.label]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if ((ASSETS as readonly string[]).includes(market.base)) setAsset(market.base as Asset); }, [market.base]);

  // Open the agent someone asked for: its market on the chart, its backtest in the panel below.
  useEffect(() => {
    if (!show || show.n <= shown) return;
    shown = show.n;
    const a = show.agent;
    // The side it was asked from: from the market's DEX strategies an agent opens on its HSKSwap chart, never on the
    // exchange's (which is off for trading).
    if (sideOf(a, show.venue) === 'dex') { setVenue('dex'); if ((ASSETS as readonly string[]).includes(a.base)) setAsset(a.base as Asset); }
    else if (a.market) { setVenue('cex'); setMarketState(a.market); }
    setSelId(a.id);
  }, [show?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // The agent open here is in the address (#trade?agent=<id>, src/routes.ts), so a reload, a link or Forward opens it
  // again. Replaced in place: opening and closing an agent are not steps of their own on the history.
  const addrOnce = useRef(false);
  useEffect(() => {
    if (!addrOnce.current) { addrOnce.current = true; if (!selId) return; }
    const url = tradeUrl(window.location, selId ? { id: selId, side: venue } : null);
    if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      try { window.history.replaceState(window.history.state, '', url); } catch { /* the address stays */ }
    }
  }, [selId, venue]);

  // Open the chart at a trade someone asked to see: the HSKSwap side (where it was made), that coin, no backtest on
  // the candles, and the trades switched on for now (the saved choice is not changed).
  useEffect(() => {
    if (!focus || focus.n <= focused) return;
    focused = focus.n;
    if (show) shown = Math.max(shown, show.n);
    setVenue('dex'); setAsset(focus.asset); setSelId(null); setFillsOn(true);
    if (lp?.plan) lp.setPlan(null);
  }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    setDetail(null);
    const load = () => poolDetail(asset).then((d) => { if (alive) setDetail(d); }).catch(() => undefined);
    load();
    const x = setInterval(load, 30000);
    return () => { alive = false; clearInterval(x); };
  }, [asset]);

  const venueTabs = (
    <div className="segmented has-pill venue" role="tablist" aria-label="Venue">
      <SlidePill dep={venue} />
      <button role="tab" aria-selected={venue === 'cex'} className={venue === 'cex' ? 'on' : ''} onClick={() => pickVenue('cex')}>{t.cex} <span>{t.cexSub}</span></button>
      <button role="tab" aria-selected={venue === 'dex'} className={venue === 'dex' ? 'on' : ''} onClick={() => pickVenue('dex')}>{t.dex} <span>{t.dexSub}</span></button>
    </div>
  );
  const trades: FillLink | undefined = hired ? { hired, on: fillsOn, toggle: toggleFills, focus } : undefined;
  // Closing the agent another screen opened goes back to that screen (with its tab, filters and scroll: App.tsx).
  const setSel = (a: Agent | null) => { if (!a && back && selId === back.id) { back.go(); return; } setSelId(a?.id ?? null); };
  const panel = { venueTabs, selId, setSel, retarget: setSelId, onHire, onAsk, onBuild, mine, lp, trades };
  // The studio lives on the HSKSwap side: opening it (from here or from Moa) brings that side and its coin up.
  const lpAsset = lp?.plan?.asset;
  useEffect(() => { if (lpAsset) { setVenue('dex'); setAsset(lpAsset); } }, [lpAsset]);

  return (
    <div className="trade-page">
      <div className="trade-main">
        {venue === 'cex'
          ? <CexPanel market={market} setMarket={setMarket} asset={asset} dexPrice={market.base === asset ? detail?.price : undefined} {...panel} />
          : <DexPanel asset={asset} setAsset={setAsset} market={market} detail={detail} quotes={quotes} {...panel} />}
      </div>
    </div>
  );
}
