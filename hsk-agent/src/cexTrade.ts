// Orders on HashKey Global with the user's own exchange key: the shared types and the calls to the server.
// No screen here: the screens import these. The server side is server/cexTrade.ts (switches, limits, the record)
// and server/cexOrders.ts (what is sent to the exchange).
//
// What a screen has to know:
//  - Nothing here works unless the server has MOA_CEX_TRADING=on AND this wallet turned trading on (setTrading).
//    The perpetual (funding carry) also needs MOA_CEX_FUTURES=on. `status()` says which of these hold.
//  - `tradingVerified` is always false today: no order has ever been sent to the real exchange. Show it.
//  - Every order that moves money needs a ticket: ask `propose`, show what it says, send its token back when the
//    user confirms. A ticket is for one wallet and one order, works once, and expires in five minutes.
//  - An order can end as 'unknown': the exchange did not say what happened. It is not failed and not filled; the
//    user has to look at the exchange. Never show it as either.
import { useEffect, useState } from 'react';
import { authHeaders } from './account.ts';

export type CexAsset = 'BTC' | 'ETH' | 'HSK';
export type CexSide = 'buy' | 'sell';

/**
 * Why something was refused, one kind per reason, for a plain sentence on screen.
 *  Who is asking:   login (not logged in) · rate (too many requests) · inFlight (this wallet has an order under way)
 *  Switches:        serverOff (the server's owner has not turned exchange orders on) · futuresOff (the perpetual is
 *                   not turned on) · walletOff (this wallet has not turned trading on) · noKey (no exchange key
 *                   connected, or it cannot be read) · noStore (the server cannot keep keys)
 *  The ticket:      ticketInvalid · ticketOther (made for another wallet) · ticketExpired · ticketUsed
 *  The request:     asset (not a coin traded here) · amount (not one positive amount) · caps (limits out of range)
 *  Limits:          overOrderCap · overDayCap (this wallet's own limits) · dayFull (too many attempts today)
 *  The market:      rules (the symbol's steps could not be read) · halted (not trading) · noPrice (the public price
 *                   could not be read) · tooSmall (under the exchange's minimum) · roundsToZero · tooLarge
 *  The exchange:    key · expired · secret · ip · clock · permission (the key may not trade) · busy · unreachable ·
 *                   insufficient (not enough balance or margin) · price (it refused the price) · rejected · other
 *  Arbitrage:       noSpread (prices or pool depth not read) · wrongSide (the pool is not the cheaper side) ·
 *                   noEdge (nothing left after costs) · noInventory (the account does not hold the coin) ·
 *                   noVault · vaultFunds (the vault is locked, holds too little USDT, or its own limits are lower) ·
 *                   vaultRefused (the vault's trade, sent first, did not go through; nothing went to the exchange)
 *  Carry:           noPerp (this coin has no perpetual) · leverage (1x isolated could not be confirmed) ·
 *                   noMargin (too little in the futures account) · noPosition (nothing Moa opened is left to close)
 */
export const CEX_WHYS = [
  'login', 'rate', 'inFlight',
  'serverOff', 'futuresOff', 'walletOff', 'noKey', 'noStore',
  'ticketInvalid', 'ticketOther', 'ticketExpired', 'ticketUsed',
  'asset', 'amount', 'caps',
  'overOrderCap', 'overDayCap', 'dayFull',
  'rules', 'halted', 'noPrice', 'tooSmall', 'roundsToZero', 'tooLarge',
  'key', 'expired', 'secret', 'ip', 'clock', 'permission', 'busy', 'unreachable', 'insufficient', 'price', 'rejected', 'other',
  'noSpread', 'wrongSide', 'noEdge', 'noInventory', 'noVault', 'vaultFunds', 'vaultRefused',
  'noPerp', 'leverage', 'noMargin', 'noPosition',
] as const;
export type CexTradeWhy = (typeof CEX_WHYS)[number];

/**
 * One attempt, as the server recorded it. `state`:
 *  sending  : written just before the request left (seen only if the server stopped mid-order; it then reads 'unknown')
 *  filled   : the exchange filled some or all of it (`filledQty`, `avgPrice`, `filledUsd`)
 *  unfilled : sent, nothing filled, the exchange cancelled it (the price moved past the bound)
 *  refused  : nothing was placed: refused by Moa before sending (`sent` false) or by the exchange (`sent` true)
 *  unknown  : sent, and what happened could not be established. Not failed, not filled: look at the exchange.
 */
export interface CexOrder {
  /** The client order id, made by the server before anything was sent. */
  id: string;
  at: number;
  via: 'order' | 'agent' | 'arb' | 'carryOpen' | 'carryClose';
  market: 'spot' | 'perp';
  symbol: string;
  side: 'BUY' | 'SELL' | 'SELL_OPEN' | 'BUY_CLOSE';
  /** Coins on spot, contracts on the perpetual, as sent. Absent when the order was refused before it had a size. */
  qty?: string;
  /** The limit price sent, and the public last price it was bounded on. */
  price?: string;
  last?: string;
  /** What the order could cost or sell for at most, in USD: what it counts against the limits while not settled. */
  usd?: number;
  state: 'sending' | 'filled' | 'unfilled' | 'refused' | 'unknown';
  /** Whether a request left for the exchange. */
  sent: boolean;
  why?: CexTradeWhy;
  /** The exchange's own error code (digits only), when it gave one. */
  code?: string;
  orderId?: string;
  status?: string;
  filledQty?: string;
  avgPrice?: string;
  /** What filled, in USD: at the average price; when `avgPrice` is absent (not read), at the limit price, which is the most a buy cost and the least a sale brought. */
  filledUsd?: number;
  /** Only when the exchange's answer carried one (its order answer has stopped reporting fees). */
  fee?: { asset: string; amount: string };
  /** For 'unknown': what the look-ups by client id saw. */
  seen?: 'open' | 'notFound' | 'noAnswer';
  /** The hired agent that asked, and the two-legged action this order was one leg of. */
  agent?: string;
  group?: string;
  /** For a leg of a two-legged action: what the vault's leg did. */
  vault?: VaultLeg;
}

/** The server's own switches, readable without a login (`GET /api/cex/switch`): what every screen's wording follows. */
export interface CexSwitch { trading: 'off' | 'on'; futures: 'off' | 'on'; tradingVerified: false; tradingVerifiedWhy: string }

/** What /api/cex/status adds about trading (beside the key card's own fields). */
export interface CexTradingStatus {
  /** The server's switch (MOA_CEX_TRADING). Off is the default. */
  trading: 'off' | 'on';
  /** Always false today, with the reason: show a beta notice. */
  tradingVerified: false;
  tradingVerifiedWhy: string;
  /** The perpetual's own switch (MOA_CEX_FUTURES); needs `trading` on as well. Absent on a server without the trade side. */
  futures?: 'off' | 'on';
  /** This wallet's switch and limits. `usedTodayUsd` is what today's orders count for so far (UTC day). */
  mine?: { on: boolean; onAt?: number; maxOrderUsd: number; maxDayUsd: number; usedTodayUsd: number };
  /** The most a wallet may set its limits to on this server. */
  hardMax?: { orderUsd: number; dayUsd: number };
  /** How far from the public last price a limit may be (0.005 = 0.5%). */
  bound?: number;
}

export type CexProposal =
  | { kind: 'spot'; asset: CexAsset; side: CexSide; usd?: number; qty?: number }
  | { kind: 'arb'; asset: CexAsset; usd: number }
  | { kind: 'carryOpen'; asset: CexAsset; usd: number }
  | { kind: 'carryClose'; asset: CexAsset };
/** `preview`: what the order would be at the price read just now; the order itself is priced again when confirmed. */
/**
 * What the exchange order would be at the price read just now: the symbol, the public last price, the limit price, the
 * quantity (coins on spot, whole contracts on the perpetual) and what it comes to in USD. An arbitrage also carries
 * the edge it was decided on and what the vault's buy would cost. The order itself is priced again when confirmed.
 */
export interface CexPreview { symbol: string; last: string; limit: string; qty: string; usd: number; edge?: ArbEdge; vaultUsd?: number }
export interface CexTicket { token: string; expiresAt: number; order: CexProposal; preview?: CexPreview }

export interface Refused { ok: false; state: 'refused'; why: CexTradeWhy; code?: string; order?: CexOrder }
export type SpotResult =
  | { ok: true; state: 'filled'; order: CexOrder }
  | { ok: false; state: 'unfilled' | 'unknown'; order: CexOrder }
  | Refused;

/** The vault's side of a two-legged action: the trade the vault made, or why it made none. */
export type VaultLeg = { ok: true; txHash: string; explorerUrl: string; amountIn: string; amountOut: string; tokenIn: string; tokenOut: string } | { ok: false; reason: string };
/** What an arbitrage was decided on: prices, costs and what is left (fractions: 0.01 = 1%). */
export interface ArbEdge { pool: number; exchange: number; gross: number; fees: number; slip: number; bound: number; net: number; margin: number }
/**
 * One arbitrage try. The exchange leg (sell the coin the account already holds) goes first; the vault buys the same
 * amount on HSKSwap only after the exchange says how much it filled.
 *  both         : sold on the exchange and bought in the vault
 *  exchangeOnly : sold on the exchange, the vault did not buy (`vault.reason`). The sale stands; nothing is undone.
 *  unfilled     : the exchange filled nothing; the vault did nothing
 *  unknown      : the exchange leg's outcome is not established; the vault did nothing. Look at the exchange.
 */
export type ArbResult =
  | { ok: true; state: 'both'; edge: ArbEdge; sell: CexOrder; vault: Extract<VaultLeg, { ok: true }> }
  | { ok: false; state: 'exchangeOnly'; edge: ArbEdge; sell: CexOrder; vault: Extract<VaultLeg, { ok: false }> }
  | { ok: false; state: 'unfilled' | 'unknown'; edge: ArbEdge; sell: CexOrder }
  | (Refused & { edge?: ArbEdge });
/**
 * Opening a funding carry. The vault buys first; the perpetual is shorted (1x, isolated) only for what the vault
 * bought, in whole contracts.
 *  both      : bought and shorted (`unhedgedQty` is the part of the coin too small for a contract, or not filled)
 *  vaultOnly : bought, the short was not opened (`short` says why). The coin stays in the vault, unhedged.
 *  unknown   : bought; the short's outcome is not established. Look at the exchange.
 */
export type CarryOpenResult =
  | { ok: true; state: 'both'; vault: Extract<VaultLeg, { ok: true }>; short: CexOrder; contracts: number; unhedgedQty: number }
  | { ok: false; state: 'vaultOnly' | 'unknown'; vault: Extract<VaultLeg, { ok: true }>; short: CexOrder }
  | (Refused & { vault?: Extract<VaultLeg, { ok: false }> });
/**
 * Closing it. The short is closed first (it can only reduce the short), then the vault sells the same amount.
 *  both     : short closed and coin sold
 *  perpOnly : short closed (wholly or partly), the vault did not sell (`vault.reason`). The coin stays in the vault.
 *  unfilled : nothing was closed; the vault did nothing
 *  unknown  : the close's outcome is not established; the vault did nothing. Look at the exchange.
 */
export type CarryCloseResult =
  | { ok: true; state: 'both'; close: CexOrder; contracts: number; vault: Extract<VaultLeg, { ok: true }> }
  | { ok: false; state: 'perpOnly'; close: CexOrder; contracts: number; vault: Extract<VaultLeg, { ok: false }> }
  | { ok: false; state: 'unfilled' | 'unknown'; close: CexOrder }
  | Refused;

export interface CexOrders { orders: CexOrder[]; usedTodayUsd: number; carry: Partial<Record<CexAsset, number>> }
export type TradingSet = ({ ok: true } & CexTradingStatus) | Refused;

/* ---------- the calls ---------- */

/**
 * One call. Every answer of these routes is JSON, refusals included (the status code only repeats what `why` says).
 * When no such answer comes back (the server is not reachable, or something in front of it answered instead), the
 * result is a refusal of kind 'unreachable' ('login' for HTTP 401, 'rate' for 429): never a thrown error, and never
 * a guess about an order. An action that was cut off mid-way may still have run: read `orders()` to see.
 */
async function ask<T>(path: string, body?: unknown): Promise<T | Refused> {
  let status = 0;
  try {
    const r = await fetch(`/api/cex/${path}`, {
      method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...authHeaders() },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(90_000),
    });
    status = r.status;
    const j = (await r.json()) as Record<string, unknown> | null;
    if (j && typeof j === 'object' && ('ok' in j || 'orders' in j || 'trading' in j)) return j as T;
  } catch { /* no answer, or not JSON: said below */ }
  return { ok: false, state: 'refused', why: status === 401 ? 'login' : status === 429 ? 'rate' : 'unreachable' };
}

/** Turn this wallet's exchange trading on or off, and set its own limits (USD per order, per UTC day). */
export const setTrading = (on: boolean, limits: { maxOrderUsd?: number; maxDayUsd?: number } = {}) => ask<TradingSet>('trading', { on, ...limits });
/** A ticket for one order, to show and confirm. Nothing is sent to the exchange by asking. */
export const propose = (order: CexProposal) => ask<{ ok: true; ticket: CexTicket } | (Refused & { edge?: ArbEdge })>('propose', order);
/** The server's switches, without a login. */
export const readSwitch = () => ask<CexSwitch>('switch');
/** The four actions; each takes the token of a ticket made for it. */
export const placeOrder = (token: string) => ask<SpotResult>('order', { token });
export const arb = (token: string) => ask<ArbResult>('arb', { token });
export const carryOpen = (token: string) => ask<CarryOpenResult>('carry/open', { token });
export const carryClose = (token: string) => ask<CarryCloseResult>('carry/close', { token });
/** This wallet's attempts, newest first. */
export const orders = () => ask<CexOrders>('orders');

/* ---------- the server's switches: one read for the whole page ---------- */

let switchRead: { at: number; p: Promise<CexSwitch | null> } | null = null;
/**
 * Whether this server sends exchange orders at all (and the perpetual's). Read once and kept for the page; a read
 * that failed is tried again after half a minute. Null: not read. A server without the route answers something
 * else, which is read as not read too, and every screen then keeps its "no orders are sent" wording.
 */
export function cexSwitch(): Promise<CexSwitch | null> {
  if (switchRead && Date.now() - switchRead.at < 30_000) return switchRead.p;
  const p = readSwitch().then((r): CexSwitch | null => ('trading' in r && (r.trading === 'on' || r.trading === 'off') ? { ...r, futures: r.futures === 'on' ? 'on' : 'off' } : null), () => null)
    .then((v) => { if (v) switchRead = { at: Infinity, p: Promise.resolve(v) }; return v; });
  switchRead = { at: Date.now(), p };
  return p;
}
/** For tests only: forget the page's read. */
export const forgetCexSwitch = () => { switchRead = null; };
/** The switches for a component: undefined while the first read is under way, null when it could not be read. */
export function useCexSwitch(): CexSwitch | null | undefined {
  const [v, setV] = useState<CexSwitch | null | undefined>(undefined);
  useEffect(() => { let alive = true; void cexSwitch().then((x) => alive && setV(x)); return () => { alive = false; }; }, []);
  return v;
}
/** Exchange orders are switched on at this server. False while unknown: nothing is said to work before it is read. */
export const useCexOn = () => useCexSwitch()?.trading === 'on';
