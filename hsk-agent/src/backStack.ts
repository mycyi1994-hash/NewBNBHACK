// The browser's Back closes what is open on top first (a sheet, the chat sheet on a phone), and only then moves
// between screens. Each open sheet puts one step on the history with the same address; Back takes that step and the
// sheet closes. A sheet closed by its own button takes its step back off, and that Back is not a move.
//  - `useBackCloses(open, close)`: a sheet (src/ui.tsx Modal, the chat sheet) says it is open.
//  - `onBackForward(fn)`: the shell's handler for a Back or Forward that is a move between screens.
import { useEffect, useRef } from 'react';

const KEY = 'moaSheet';
interface Open { id: number; close: () => void }
const open: Open[] = [];
let seq = 0;
/** Back steps this module took itself (a sheet closed by its button): not a move. */
let skip = 0;
let nav: (() => void) | null = null;

/** Whether this Back belongs to a sheet: it closed the sheet on top, or it was a sheet taking its own step back. */
export function claimBack(): boolean {
  if (skip > 0) { skip--; return true; }
  const top = open.pop();
  if (!top) return false;
  top.close();
  return true;
}

/** How many sheets hold a step on the history now (for tests). */
export const openSheets = () => open.length;

/** The shell's Back and Forward between screens, called for every history move that no sheet claims. */
export function onBackForward(fn: () => void): () => void {
  nav = fn;
  return () => { if (nav === fn) nav = null; };
}

if (typeof window !== 'undefined') window.addEventListener('popstate', () => { if (!claimBack()) nav?.(); });

/** While `on`, Back calls `close` instead of leaving the screen. */
export function useBackCloses(on: boolean, close: () => void): void {
  const fn = useRef(close); fn.current = close;
  useEffect(() => {
    if (!on) return;
    const id = ++seq;
    const entry: Open = { id, close: () => fn.current() };
    try { window.history.pushState({ ...(window.history.state ?? {}), [KEY]: id }, '', window.location.href); } catch { return; }
    open.push(entry);
    return () => {
      const i = open.indexOf(entry);
      if (i < 0) return;   // Back closed it: its step is already off the history
      open.splice(i, 1);
      // Closed by its own button: take its step back off, unless something has moved on since (a screen change pushed
      // its own step; the extra one then only repeats an address and does no harm).
      setTimeout(() => { if ((window.history.state as Record<string, unknown> | null)?.[KEY] === id) { skip++; window.history.back(); } }, 0);
    };
  }, [on]);
}
