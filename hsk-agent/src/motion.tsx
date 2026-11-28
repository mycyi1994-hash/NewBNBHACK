// The motion kit. Small and named, so every screen moves the same way:
//  - RollNum     digits that roll to a new value (and tint when it went up or down)
//  - SlidePill   the pill behind the selected option of a segmented control
//  - Reveal      a card or row that plays its entrance once, when it first scrolls into view (one shared
//                IntersectionObserver); children read its phase: CountTo counts, CSS under [data-m] draws curves,
//                grows bars and lands badges. `dep` (the period) carries the same things to new values.
//  - CountTo     an amount that counts to its value; the real figure is in the page the whole time
//  - MorphPaths  the curves of a chart, whose shapes travel to their new values
//  - Gauge       a share from 0 to 100% as a bar that fills
//  - Words       a text that appears word by word, out within 1.2 s
//  - Tick        a tick that draws itself; WaitDots, three calm dots for "waiting on your wallet"
//  - go()        a person's move between screens or tabs as a view transition (a short fade through, and one
//                element travelling into another)
//  - flyTo()     a mark that travels to where it now lives, and that place acknowledging it
// Everything shows its final state at once under prefers-reduced-motion. The arithmetic is in tween.ts.
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode, type SVGProps } from 'react';
import { flushSync } from 'react-dom';
import { countAt, easeOut, lerp, linePath, mixAt, sampleAt, staggerDelay, wordStep, type Pt } from './tween.ts';

/** The user asked the system for less motion: every piece of the kit then shows its final state at once. */
let lessMotion: MediaQueryList | undefined;
export const reduced = () => typeof matchMedia === 'function' && (lessMotion ??= matchMedia('(prefers-reduced-motion: reduce)')).matches;

/* ---------- one clock for every tween on the page ---------- */

interface Job { t0: number; dur: number; step: (p: number) => void; done?: () => void }
const jobs = new Set<Job>();
let raf = 0;
function tick(now: number) {
  raf = 0;
  for (const j of jobs) {
    const p = (now - j.t0) / j.dur;
    if (p < 0) continue;   // still waiting for its turn
    j.step(p >= 1 ? 1 : p);
    if (p >= 1) { jobs.delete(j); j.done?.(); }
  }
  if (jobs.size) raf = requestAnimationFrame(tick);
}
/** Run `step(p)` each frame for `dur` ms (after `delay`), then `done`. Returns a cancel. All tweens share one frame callback. */
export function tween(dur: number, step: (p: number) => void, opt: { delay?: number; done?: () => void } = {}): () => void {
  const j: Job = { t0: performance.now() + (opt.delay ?? 0), dur, step, done: opt.done };
  jobs.add(j);
  raf ||= requestAnimationFrame(tick);
  return () => { jobs.delete(j); };
}

/* ---------- Reveal: once, when it first comes into view ---------- */

/**
 * off: not on screen yet, final state, waiting (for its first moments the stylesheet keeps the parts that will
 * move out of sight, so a card that is on screen never shows a frame of its final state before it plays);
 * run: in view, the entrance is playing; carry: its values changed in view, they are travelling; done: final state.
 */
export type Phase = 'off' | 'run' | 'carry' | 'done';
/** How long the entrance (count, curve, then the badge) and a carry take, in ms. The CSS under [data-m] fits inside. */
export const RUN_MS = 1250, CARRY_MS = 850, COUNT_MS = 800, CARRY_COUNT_MS = 500;

/**
 * What a Reveal tells the pieces inside it. The phase lives on the element (data-m) and here, not in React state:
 * forty cards changing phase re-render nothing.
 */
interface RevealState { phase: Phase; delay: number; inView: boolean; subs: Set<(p: Phase) => void> }
const STILL: RevealState = { phase: 'done', delay: 0, inView: true, subs: new Set() };
const RevealCtx = createContext<RevealState>(STILL);
/** What has already played in this page view: coming back to a list does not replay it. */
const played = new Set<string>();

let io: IntersectionObserver | undefined;
const watched = new Map<Element, (inView: boolean, order: number) => void>();
function watch(el: Element, cb: (inView: boolean, order: number) => void): () => void {
  io ??= new IntersectionObserver((entries) => {
    let k = 0;   // the things that come into view together start a step apart, top to bottom
    for (const e of entries) watched.get(e.target)?.(e.isIntersecting, e.isIntersecting ? k++ : 0);
  }, { threshold: 0.01 });
  watched.set(el, cb);
  io.observe(el);
  return () => { watched.delete(el); io?.unobserve(el); };
}

type Tag = 'div' | 'li' | 'article' | 'section' | 'span' | 'p';
/**
 * An element that plays its entrance once per page view (`k` names it across remounts), when it first comes into
 * view; a change of `dep` (the period) while it is on screen is a carry. It carries `data-m` (the phase) for the
 * stylesheet and `--m-delay` (its turn among those that arrived together); CountTo and MorphPaths inside follow it.
 */
export function Reveal({ as = 'div', k, dep, children, ...rest }: { as?: Tag; k?: string; dep?: unknown; children?: ReactNode } & HTMLAttributes<HTMLElement>) {
  const ref = useRef<HTMLElement>(null);
  const [st] = useState<RevealState>(() => ({ phase: reduced() || (k !== undefined && played.has(k)) ? 'done' : 'off', delay: 0, inView: false, subs: new Set() }));
  const [first] = useState(st.phase);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const set = (p: Phase, delay = 0) => {
    st.phase = p; st.delay = delay;
    const el = ref.current;
    if (el) { el.dataset.m = p; if (delay) el.style.setProperty('--m-delay', `${delay}ms`); else el.style.removeProperty('--m-delay'); }
    for (const f of st.subs) f(p);
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = watch(el, (inView, order) => {
      st.inView = inView;
      if (st.phase === 'off' && inView) {
        const delay = staggerDelay(order);
        if (k !== undefined) played.add(k);
        set('run', delay);
        timer.current = setTimeout(() => set('done'), delay + RUN_MS);
      }
    });
    return () => { stop(); clearTimeout(timer.current); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    if ((st.phase !== 'done' && st.phase !== 'carry') || !st.inView || reduced()) return;
    clearTimeout(timer.current);
    set('carry');
    timer.current = setTimeout(() => set('done'), CARRY_MS);
  }, [dep]); // eslint-disable-line react-hooks/exhaustive-deps
  // `data-m` is given once (the phase at mount) and moved on the element from then on.
  return createElement(as, { ...rest, ref, 'data-m': first }, <RevealCtx.Provider value={st}>{children}</RevealCtx.Provider>);
}

/* ---------- CountTo ---------- */

/**
 * An amount that counts from `from` to `value` when its Reveal comes into view, and from the old value to the new
 * one when `value` changes on screen. The real figure is the element's text the whole time (for a reader, a test or
 * a copy); the counting figure is drawn over it (data-show, while data-counting is set) and the count ends on
 * exactly `format(value)`. Outside a Reveal it only carries changes. `still` pins it (a replay that moves it every
 * tick). Counting writes two attributes per frame and re-renders nothing.
 */
export function CountTo({ value, from, format, className, still }: { value: number; from?: number; format: (v: number) => string; className?: string; still?: boolean }) {
  const rv = useContext(RevealCtx);
  const start = from ?? value;
  const box = useRef<HTMLSpanElement>(null), over = useRef<HTMLSpanElement | null>(null);
  /** The number on screen right now, and what the element looked like at mount (React never changes those attributes). */
  const [init] = useState(() => { const busy = rv.phase === 'run' && start !== value; return { busy, at: busy ? start : value }; });
  const at = useRef(init.at);
  const live = useRef({ value, start, format, still });
  live.current = { value, start, format, still };
  const cancel = useRef<(() => void) | undefined>(undefined);

  const stop = () => { cancel.current?.(); cancel.current = undefined; };
  /** Show the real figure. */
  const rest = (v: number) => { stop(); at.current = v; box.current?.removeAttribute('data-counting'); };
  /** Draw `v` over the real figure and stay there (the start state, before the entrance). */
  const hold = (v: number) => {
    stop(); at.current = v;
    const el = box.current;
    if (!el) return;
    // The span the counting figure is drawn in is made the first time it is needed: most amounts on a page never count.
    if (!over.current) {
      let span = el.querySelector<HTMLSpanElement>(':scope > .ct-run');
      if (!span) { span = document.createElement('span'); span.className = 'ct-run'; span.setAttribute('aria-hidden', 'true'); el.appendChild(span); }
      over.current = span;
    }
    over.current.dataset.show = live.current.format(v);
    el.setAttribute('data-counting', '');
  };
  const run = (to: number, dur: number, wait: number) => {
    const a = at.current;
    if (a === to || live.current.still || reduced()) { rest(to); return; }
    hold(a);
    let text = live.current.format(a);
    cancel.current = tween(dur, (p) => {
      at.current = p >= 1 ? to : lerp(a, to, easeOut(p));
      const s = countAt(a, to, p, live.current.format);
      if (s !== text && over.current) { over.current.dataset.show = s; text = s; }
    }, { delay: wait, done: () => rest(to) });
  };

  // The Reveal's entrance: the amount counts up from the start. (Subscribed in the layout phase, so it is not missed.)
  useLayoutEffect(() => {
    const on = (p: Phase) => { if (p === 'run') { at.current = live.current.start; run(live.current.value, COUNT_MS, rv.delay); } };
    if (rv.phase === 'run') on('run');   // mounted into a card whose entrance is already playing
    rv.subs.add(on);
    return () => { rv.subs.delete(on); stop(); };
  }, [rv]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new value: travel to it when on screen, else just show it.
  const shown = useRef(value);
  useEffect(() => {
    if (shown.current === value && !still) return;
    shown.current = value;
    if (!still && (rv.phase === 'run' || ((rv.phase === 'done' || rv.phase === 'carry') && rv.inView))) run(value, CARRY_COUNT_MS, 0);
    else rest(value);
  }, [value, still]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <span ref={box} className={`ct${className ? ` ${className}` : ''}`} data-counting={init.busy ? '' : undefined}>
      <span className="ct-v">{format(value)}</span>
      {init.busy && <span className="ct-run" aria-hidden data-show={format(init.at)} />}
    </span>
  );
}

/* ---------- MorphPaths ---------- */

const STEPS = 48;
/** One curve of a chart: its path, its points when asked (x from 0 to the chart's width), and the height it closes down to when it is an area. */
export interface Curve extends Omit<SVGProps<SVGPathElement>, 'd'> { d: string; pts: () => readonly Pt[]; floor?: number }
/**
 * The curves of one chart (`<path>`s in a `<g>`, inside the caller's `<svg>`). When they change while their Reveal
 * is on screen each shape travels to its new values instead of swapping. The points are only asked for when a change is carried,
 * so a page of cards pays nothing for it. The first draw, left to right, is the stylesheet's (under [data-m]).
 */
export function MorphPaths({ w, curves }: { w: number; curves: Curve[] }) {
  const rv = useContext(RevealCtx);
  const group = useRef<SVGGElement>(null);
  const prev = useRef(curves);
  const key = `${curves[0]?.d}|${curves[curves.length - 1]?.d}`;   // the first and the last curve change together with the rest
  useEffect(() => {
    const was = prev.current;
    prev.current = curves;
    if (was === curves || reduced() || !rv.inView || (rv.phase !== 'done' && rv.phase !== 'carry')) return;
    const moves = curves.flatMap((c, i) => {
      const a = was[i]?.pts() ?? [], b = c.pts();
      if (!was[i] || was[i].d === c.d || a.length < 2 || b.length < 2) return [];
      return [{ i, d: c.d, from: sampleAt(a, STEPS, w), to: sampleAt(b, STEPS, w), close: c.floor === undefined ? '' : `L${w},${c.floor}L0,${c.floor}Z` }];
    });
    if (!moves.length) return;
    return tween(CARRY_COUNT_MS, (p) => { for (const m of moves) group.current?.children[m.i]?.setAttribute('d', p >= 1 ? m.d : `${linePath(mixAt(m.from, m.to, easeOut(p), w))}${m.close}`); });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return <g ref={group}>{curves.map(({ pts: _pts, floor: _floor, ...path }, i) => <path key={i} {...path} />)}</g>;
}

/* ---------- Gauge, Words, Tick, WaitDots ---------- */

/**
 * A share from 0 to 100% as a bar that fills. `ghost` is a second, lighter fill behind it (what was asked for,
 * before a limit). It grows from empty when its Reveal comes into view and moves when the value changes.
 */
export function Gauge({ value, ghost, label, className }: { value: number; ghost?: number; label: string; className?: string }) {
  const at = (v: number) => ({ transform: `translateX(${(Math.max(0, Math.min(1, v)) - 1) * 100}%)` });
  return (
    <span className={`sg${className ? ` ${className}` : ''}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label={label}>
      {ghost !== undefined && <i className="sg-ghost" style={at(ghost)} />}
      <i className="sg-fill" style={at(value)} />
    </span>
  );
}

/** A text that appears word by word when its Reveal comes into view: the whole of it is out within 1.2 s. */
export function Words({ text, after = 0 }: { text: string; after?: number }) {
  const parts = useMemo(() => text.split(/(\s+)/), [text]);
  const step = wordStep(Math.ceil(parts.length / 2));
  let i = 0;
  return <span className="words">{parts.map((w, k) => (!w || /^\s+$/.test(w) ? w : <span key={k} style={{ animationDelay: `${Math.round(after + i++ * step)}ms` }}>{w}</span>))}</span>;
}

/** A tick that draws itself once, where something was confirmed. */
export function Tick({ size = 14 }: { size?: number }) {
  return <svg className="tick" width={size} height={size} viewBox="0 0 16 16" aria-hidden><path className="draw" pathLength={1} d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** Three calm dots: something is waiting on the wallet (or the chain). Only while it really is. */
export function WaitDots() {
  return <span className="dots wait" aria-hidden><i /><i /><i /></span>;
}

/* ---------- go(): a state change as a view transition ---------- */

interface Transition { finished: Promise<void>; ready: Promise<void>; updateCallbackDone: Promise<void> }
const SHARED = 'm-shared';
const name = (el: Element | null | undefined, v: string) => { (el as HTMLElement | null | undefined)?.style.setProperty('view-transition-name', v); };
let turn = 0;
/**
 * Apply a state change as a view transition where the browser has them, and plainly where it does not or when less
 * motion is asked for. `scope` says what changes, and the stylesheet names that part (html[data-vt]): 'screen' (the
 * screen under the top bar) or 'dock' (the panel under the chart); that part fades through briefly and the rest of
 * the page stays live. A transition holds the screen for a frame or two while the browser takes its picture, so it
 * is for a person's own move between things, not for a heavy list arriving.
 * With `from` and `to`, the element `from` (in the old screen) travels and grows into the one `to()` finds in the
 * new screen: an agent's mark going from its row to its detail view, and back.
 */
export function go(update: () => void, opt: { scope?: 'screen' | 'dock'; from?: Element | null; to?: () => Element | null } = {}): void {
  const start = (document as Document & { startViewTransition?: (cb: () => void) => Transition }).startViewTransition;
  // No transition: the change is applied at once, and `to` still runs (callers put the new screen in place there).
  if (typeof start !== 'function' || reduced()) { if (opt.to) { flushSync(update); opt.to(); } else update(); return; }
  const root = document.documentElement, mine = ++turn;
  const from = opt.from ?? null;
  let to: Element | null = null;
  root.dataset.vt = opt.scope ?? 'screen';
  if (from) name(from, SHARED);
  const vt = start.call(document, () => {
    flushSync(update);
    if (from) name(from, '');
    to = opt.to?.() ?? null;
    if (to) name(to, SHARED);
  });
  const clean = () => { name(from, ''); name(to, ''); if (turn === mine) delete root.dataset.vt; };
  vt.finished.then(clean, clean);
  // A newer transition skips this one: that is not an error. An error thrown by the update itself still is.
  vt.ready.catch(() => undefined);
  vt.updateCallbackDone.catch((e: unknown) => { if ((e as { name?: string } | null)?.name !== 'AbortError') setTimeout(() => { throw e; }); });
}

/* ---------- flyTo(): a mark travels to where it now lives ---------- */

/**
 * A copy of `src` (an agent's mark) travels to `target` (where "My agents" lives) and shrinks into it; the target
 * then acknowledges it (the stylesheet's .m-ack). `src` may leave the page right after the call.
 */
export function flyTo(src: Element | null, target: Element | null): void {
  if (!target) return;
  const ack = () => { target.classList.add('m-ack'); setTimeout(() => target.classList.remove('m-ack'), 700); };
  if (!src || reduced() || typeof src.animate !== 'function') { ack(); return; }
  // It lands on the place's icon when it has one.
  const a = src.getBoundingClientRect(), b = (target.querySelector('.nav-icon, .tab-icon') ?? target).getBoundingClientRect();
  if (!a.width || !b.width) { ack(); return; }
  const box = document.createElement('span'), copy = src.cloneNode(true) as HTMLElement;
  box.className = 'm-fly';
  box.setAttribute('aria-hidden', 'true');
  Object.assign(box.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px` });
  box.appendChild(copy);
  document.body.appendChild(box);
  const dx = b.left + b.width / 2 - (a.left + a.width / 2), dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const dur = 560;
  // Across at an even pace, down (or up) late: the path bends instead of running straight.
  box.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${dx}px)` }], { duration: dur, easing: 'cubic-bezier(.3, 0, .3, 1)', fill: 'forwards' });
  const fly = copy.animate([
    { transform: 'translateY(0) scale(1)', opacity: 1 },
    { transform: `translateY(${dy}px) scale(.5)`, opacity: 1, offset: 0.85 },
    { transform: `translateY(${dy}px) scale(.3)`, opacity: 0 },
  ], { duration: dur, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'forwards' });
  const end = () => { box.remove(); ack(); };
  fly.finished.then(end, end);
}

const DIGITS = '0123456789';
const num = (s: string) => { const v = Number(s.replace(/[^0-9.-]/g, '')); return Number.isFinite(v) && /\d/.test(s) ? v : null; };

/**
 * A number whose digits roll to their new value. On first show it rolls up from zeros.
 * When the value goes up or down it briefly tints green or red. Text that is not a number
 * ("—", "…") renders as is.
 */
export function RollNum({ text, className, flash = true }: { text: string; className?: string; flash?: boolean }) {
  const [shown, setShown] = useState(() => text.replace(/\d/g, '0'));
  const [tick, setTick] = useState<'' | 'up' | 'down'>('');
  const prev = useRef<string | null>(null);

  const shownRef = useRef(shown); shownRef.current = shown;
  useEffect(() => {
    // Coming from "—" or a different shape: lay the digits down as zeros first, then roll on the next frames.
    const zeros = text.replace(/\d/g, '0');
    const shape = (x: string) => x.replace(/\d/g, '0');
    let raf = 0, raf2 = 0;
    if (shape(shownRef.current) !== zeros) setShown(zeros);
    raf = requestAnimationFrame(() => { raf2 = requestAnimationFrame(() => setShown(text)); });
    const a = prev.current !== null ? num(prev.current) : null, b = num(text);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (flash && a !== null && b !== null && a !== b) {
      setTick(b > a ? 'up' : 'down');
      timer = setTimeout(() => setTick(''), 900);
    }
    prev.current = text;
    return () => { cancelAnimationFrame(raf); cancelAnimationFrame(raf2); if (timer) clearTimeout(timer); };
  }, [text, flash]);

  if (!/\d/.test(text)) return <span className={className}>{text}</span>;
  // Align digits from the right so 99 → 100 rolls each place, not every character.
  const chars = [...shown];
  return (
    <span className={`rn${tick ? ` rn-${tick}` : ''}${className ? ` ${className}` : ''}`} aria-label={text} role="text">
      {chars.map((c, i) => {
        const key = chars.length - i;
        return DIGITS.includes(c)
          ? <span key={key} className="rn-d" aria-hidden><span className="rn-col" style={{ transform: `translateY(${-Number(c) * 10}%)` }}>{[...DIGITS].map((d) => <span key={d}>{d}</span>)}</span></span>
          : <span key={key} className="rn-c" aria-hidden>{c}</span>;
      })}
    </span>
  );
}

/**
 * Put inside a segmented control (position: relative). It finds the child marked `.on`
 * and glides a pill behind it. `dep` is the selected value, so it moves when that changes.
 */
export function SlidePill({ dep }: { dep: unknown }) {
  const ref = useRef<HTMLSpanElement>(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    const pill = ref.current, box = pill?.parentElement;
    if (!pill || !box) return;
    const place = () => {
      const on = box.querySelector<HTMLElement>(':scope > .on');
      if (!on) { pill.style.opacity = '0'; return; }
      pill.style.opacity = '1';
      pill.style.width = `${on.offsetWidth}px`;
      pill.style.height = `${on.offsetHeight}px`;
      pill.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    };
    // Measured when the browser has laid the page out for the frame (a ResizeObserver's first call comes right
    // after layout and before paint), not in the middle of React's commit: reading a size there forces the whole
    // new screen to be laid out inside the task, which on a page of cards was the longest part of it.
    const settle = () => {
      if (first.current) { pill.style.transition = 'none'; place(); pill.getBoundingClientRect(); pill.style.transition = ''; first.current = false; } else place();
    };
    const ro = new ResizeObserver(settle);
    ro.observe(box);
    return () => ro.disconnect();
  }, [dep]);
  return <span ref={ref} className="slide-pill" aria-hidden />;
}
