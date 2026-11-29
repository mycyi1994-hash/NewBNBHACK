// A user's HashKey Global API key: connect (check it with the exchange, then keep it), status, check again,
// disconnect. The routes are /api/cex/…; server/api.ts hands them here with one line. Every one needs the wallet
// session, and the key belongs to that wallet: no request can name another wallet.
//
// What the key is used for: reading the account's balances (server/cexExchange.ts, GET only), and, only on a
// server whose owner turned it on and for a wallet that turned it on, trading (server/cexTrade.ts, which gets the
// key from `creds` below and keeps its own switches, limits and record). Nothing in Moa sends a transfer or a
// withdrawal to the exchange, and nothing in this file sends anything but that one read.
//
// How it is kept: one JSON file in MOA_DATA_DIR (written to a temporary file, then renamed, like the other stores),
// one record per wallet, each sealed with AES-256-GCM. The sealing key is derived (HKDF-SHA256, label
// "moa-cex-keys-v1") from the server's session secret; each record has its own random IV and is bound to its wallet
// (the address is authenticated with it), so a record moved under another wallet does not open. Everything about the
// record is inside the seal (the key, the secret, the last check, the balances): the file holds no readable text.
// A server whose session secret is the random one made at start (neither MOA_SESSION_SECRET nor
// MOA_AGENT_PRIVATE_KEY set) could not open its own records after a restart, so it refuses to keep a key at all.
// The secret never goes back to the browser, into a log line or into an error; the browser gets the key masked
// (first 4 and last 4 characters).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { rateLimiter } from './guard.ts';
import { sessionSecret } from './session.ts';
import { readAccount, type Balance, type ExchangeDeps, type ExchangeWhy } from './cexExchange.ts';

type Env = Record<string, string | undefined>;

export const cexFile = (env: Env) => join(env.MOA_DATA_DIR || './data', 'cex-keys.json');
/** The server's session secret when it is the same after a restart; null when it is the random one of this run. */
export const stableSecret = (env: Env): string | null => (env.MOA_SESSION_SECRET || env.MOA_AGENT_PRIVATE_KEY ? sessionSecret(env) : null);

/* ---------- the sealed store ---------- */

/** What is kept for a wallet. Only ever in memory in the clear, and only while a request needs it. */
export interface KeyRecord { key: string; secret: string; connectedAt: number; checkedAt: number; balances: Balance[] }
interface Sealed { iv: string; tag: string; data: string }
export type Stored = { state: 'none' } | { state: 'unreadable' } | { state: 'ok'; record: KeyRecord };

export interface CexStore {
  get(wallet: string): Stored;
  put(wallet: string, record: KeyRecord): void;
  /** Delete the wallet's record from memory and from the file. True when there was one. */
  remove(wallet: string): boolean;
}

const LABEL = 'moa-cex-keys-v1';
const sealKey = (secret: string) => Buffer.from(hkdfSync('sha256', secret, 'moa', LABEL, 32));

export function openCexStore(file: string | undefined, secret: string): CexStore {
  const key = sealKey(secret);
  let data: Record<string, Sealed> = {};
  if (file && existsSync(file)) {
    try { const v = JSON.parse(readFileSync(file, 'utf8')) as { keys?: typeof data }; if (v?.keys && typeof v.keys === 'object') data = v.keys; } catch { console.error(`[moa] could not read ${file}; no exchange key is connected`); }
  }
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, keys: data }), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  const id = (wallet: string) => wallet.toLowerCase();
  return {
    get(wallet) {
      const s = data[id(wallet)];
      if (!s) return { state: 'none' };
      try {
        const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
        d.setAAD(Buffer.from(id(wallet)));
        d.setAuthTag(Buffer.from(s.tag, 'base64'));
        const r = JSON.parse(Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8')) as KeyRecord;
        if (typeof r.key !== 'string' || typeof r.secret !== 'string') return { state: 'unreadable' };
        return { state: 'ok', record: { key: r.key, secret: r.secret, connectedAt: Number(r.connectedAt) || 0, checkedAt: Number(r.checkedAt) || 0, balances: Array.isArray(r.balances) ? r.balances : [] } };
      } catch {
        // Sealed with another secret, moved from another wallet, or damaged: it stays closed.
        return { state: 'unreadable' };
      }
    },
    put(wallet, record) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      c.setAAD(Buffer.from(id(wallet)));
      const sealed = Buffer.concat([c.update(JSON.stringify(record), 'utf8'), c.final()]);
      data[id(wallet)] = { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: sealed.toString('base64') };
      save();
    },
    remove(wallet) {
      if (!data[id(wallet)]) return false;
      delete data[id(wallet)];
      save();
      return true;
    },
  };
}

/* ---------- what the browser is told ---------- */

/** First 4 and last 4 characters; the rest is never sent back. */
export const maskKey = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;

export type CexWhy = ExchangeWhy | 'login' | 'format' | 'noStore' | 'rate' | 'none' | 'unreadable';
export type CexView =
  | { connected: false; canStore: boolean }
  | { connected: true; canStore: boolean; unreadable: true }
  | { connected: true; canStore: boolean; key: string; connectedAt: number; checkedAt: number; balances: Balance[] };

/** A pasted key or secret: no spaces or line breaks, a sane length. The key goes into a request header as it is. */
const KEY = /^[A-Za-z0-9_-]{16,128}$/, SECRET = /^[\x21-\x7e]{16,256}$/;
const pasted = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/* ---------- the trading side ---------- */

/**
 * What server/cexTrade.ts adds to this file's answers: its part of the status (the switches, this wallet's limits,
 * that trading is not verified), and what it forgets when a key is disconnected. Registered per server; without it
 * the status says what is true of a server with no trading side: off, and never verified.
 */
export interface TradingSide { status(who: string): Record<string, unknown>; forget(who: string): void }
export const TRADING_NOT_VERIFIED = 'never run against the real exchange';
const sides = new WeakMap<Env, TradingSide>();
export const setTradingSide = (env: Env, side: TradingSide) => { sides.set(env, side); };

/* ---------- the routes ---------- */

export interface CexCtx {
  /** The wallet of the session on this request, or null. */
  who: string | null;
  send: (status: number, json: unknown) => void;
  /** The JSON body of a POST from this site's own page (api.ts refuses other origins and other content types). */
  posted: () => Promise<Record<string, unknown> | null>;
}
export interface CexDeps extends ExchangeDeps { file?: string; connectsPerMinute?: number; connectsPerDay?: number }

/** HTTP status for a refusal: the caller's fault, the exchange's answer, or no answer. */
const STATUS: Record<CexWhy, number> = { login: 401, format: 400, noStore: 503, rate: 429, none: 404, unreadable: 409, key: 409, expired: 409, secret: 409, ip: 409, clock: 409, permission: 409, other: 409, busy: 502, unreachable: 502 };

export function createCex(env: Env, deps: CexDeps = {}) {
  const secret = stableSecret(env);
  const store = secret ? openCexStore(deps.file ?? cexFile(env), secret) : null;
  const now = deps.now ?? Date.now;
  // Each try asks the exchange with a key someone typed: a few a minute and a few dozen a day per wallet.
  const connectLimit = rateLimiter({ perMinute: deps.connectsPerMinute ?? 3, perDayKnown: deps.connectsPerDay ?? 30, perDayAnon: 0, perDayAll: 2_000 });
  const refreshLimit = rateLimiter({ perMinute: 6, perDayKnown: 300, perDayAnon: 0, perDayAll: 20_000 });

  const view = (who: string): CexView => {
    const s = store?.get(who) ?? { state: 'none' as const };
    if (s.state === 'none') return { connected: false, canStore: !!store };
    if (s.state === 'unreadable') return { connected: true, canStore: !!store, unreadable: true };
    return { connected: true, canStore: !!store, key: maskKey(s.record.key), connectedAt: s.record.connectedAt, checkedAt: s.record.checkedAt, balances: s.record.balances };
  };

  /** Answer one /api/cex/… request. */
  async function handle(req: IncomingMessage, { who, send, posted: body }: CexCtx): Promise<void> {
    const path = (req.url ?? '').split('?')[0];
    const fail = (why: CexWhy, code?: string) => send(STATUS[why], { ok: false, why, ...(code ? { code } : {}) });

    if (path === '/api/cex/status' && req.method === 'GET') {
      if (!who) return fail('login');
      // `trading` is the server's switch; `tradingVerified` is false until someone has run it against the exchange.
      return send(200, { ...view(who), ...(sides.get(env)?.status(who) ?? { trading: 'off', tradingVerified: false, tradingVerifiedWhy: TRADING_NOT_VERIFIED }) });
    }
    if (path === '/api/cex/connect' && req.method === 'POST') {
      const b = await body();
      if (!b) return;
      if (!who) return fail('login');
      // Without a secret that survives a restart nothing is kept, so nothing is sent to the exchange either.
      if (!store) return fail('noStore');
      const key = pasted(b.key), secretKey = pasted(b.secret);
      if (!KEY.test(key) || !SECRET.test(secretKey)) return fail('format');
      if (connectLimit.take(`w:${who.toLowerCase()}`, true, now())) return fail('rate');
      const r = await readAccount(key, secretKey, deps);
      console.log(`[moa] exchange key for ${who}: ${r.ok ? 'checked and kept' : `not kept (${r.why}${r.code ? ` ${r.code}` : ''})`}`);
      if (!r.ok) return fail(r.why, r.code);
      const at = now();
      store.put(who, { key, secret: secretKey, connectedAt: at, checkedAt: at, balances: r.balances });
      return send(200, { ok: true, ...view(who) });
    }
    if (path === '/api/cex/refresh' && req.method === 'POST') {
      if (!(await body())) return;
      if (!who) return fail('login');
      const s = store?.get(who) ?? { state: 'none' as const };
      if (s.state !== 'ok') return fail(s.state);
      if (refreshLimit.take(`w:${who.toLowerCase()}`, true, now())) return fail('rate');
      const r = await readAccount(s.record.key, s.record.secret, deps);
      // A check that fails changes nothing: the key stays, with the time and balances of its last good check.
      if (!r.ok) return fail(r.why, r.code);
      store!.put(who, { ...s.record, checkedAt: now(), balances: r.balances });
      return send(200, { ok: true, ...view(who) });
    }
    if (path === '/api/cex/disconnect' && req.method === 'POST') {
      if (!(await body())) return;
      if (!who) return fail('login');
      const deleted = store?.remove(who) ?? false;
      // Without its key a wallet trades nothing: its trading switch goes off and its limits are forgotten.
      sides.get(env)?.forget(who);
      if (deleted) console.log(`[moa] exchange key for ${who}: deleted`);
      return send(200, { ok: true, deleted, ...view(who) });
    }
    return send(404, { error: 'not found' });
  }

  /**
   * The wallet's key and secret, for the trading side only: in memory, for the length of one call. Null when there
   * is none or it cannot be read. Never sent to a browser, logged or put in an error.
   */
  const creds = (who: string): { key: string; secret: string } | null => {
    const s = store?.get(who);
    return s?.state === 'ok' ? { key: s.record.key, secret: s.record.secret } : null;
  };

  return { handle, view, creds, canStore: !!store };
}

// One per server (per environment object): api.ts calls cexRoute and needs nothing else.
const made = new WeakMap<Env, ReturnType<typeof createCex>>();
/** The server's exchange-key routes. A test may give its own exchange (`deps.fetch`) before the first request. */
export function openCex(env: Env, deps?: CexDeps) {
  let c = made.get(env);
  if (!c || deps) { c = createCex(env, deps); made.set(env, c); }
  return c;
}
export const cexRoute = (env: Env, req: IncomingMessage, ctx: CexCtx) => openCex(env).handle(req, ctx);
