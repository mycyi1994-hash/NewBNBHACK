// Opening the agent market from somewhere else, on a tab, with a filter: "더 보러가기" under the chart opens the
// marketplace on short-term ETH agents, a link elsewhere opens the ranking of what people made.
//  - A screen that has the app's callbacks passes `startTab` / `startFilter` (and `startKey`) to <Agents>.
//  - Anything else calls `openMarket({ tab, filter })`: the app shell hears it (`useMarketStart`), switches to the
//    market and hands the same three props down. It works whether or not the market is on screen already.
import { useEffect, useRef, useState } from 'react';
import type { Horizon } from './agents.ts';

export type MarketTab = 'start' | 'market' | 'people';
export const MARKET_TABS: MarketTab[] = ['start', 'market', 'people'];
/**
 * What the marketplace can be opened on: how long the agents hold, the coin, and the side (DEX or CEX strategies).
 * Any may be left out; a side left out keeps the one on screen.
 */
export interface MarketFilter { horizon?: Horizon; coin?: string; venue?: 'dex' | 'cex' }
export interface MarketStart { tab?: MarketTab; filter?: MarketFilter }

const EVENT = 'moa:market';
/** Open the agent market on a tab, with a filter. Safe to call from anywhere in the app. */
export const openMarket = (start: MarketStart): void => { window.dispatchEvent(new CustomEvent<MarketStart>(EVENT, { detail: start })); };

/**
 * The shell's side: hears `openMarket`, calls `show` (go to the market screen) and returns the props for <Agents>.
 * `startKey` changes on every request, so asking for the same tab and filter twice works the second time too.
 */
export function useMarketStart(show: () => void): { startTab?: MarketTab; startFilter?: MarketFilter; startKey: number } {
  const [at, setAt] = useState<{ start: MarketStart; key: number }>({ start: {}, key: 0 });
  const go = useRef(show); go.current = show;
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<MarketStart | undefined>).detail ?? {};
      setAt((cur) => ({ start: { tab: MARKET_TABS.find((x) => x === d.tab), filter: d.filter }, key: cur.key + 1 }));
      go.current();
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return { startTab: at.start.tab, startFilter: at.start.filter, startKey: at.key };
}
