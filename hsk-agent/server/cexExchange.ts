// HashKey Global's signed REST API, read-only: the one question Moa asks the exchange with a user's API key is
// "what does this account hold?". This file is the only place in the server that sends a user's exchange key
// anywhere, and it can only send a GET to a path on READ_PATHS: there is no code here (or anywhere in Moa) that
// places or cancels an order, transfers or withdraws. server/cexExchange.test.ts holds it to that.
//
// Taken from the exchange's own documentation (read 29 Nov 2026):
//  - host, and the Python "GET Account balance" sample this file follows (sign `timestamp=<ms>`, then
//    GET /api/v1/account?timestamp=<ms>&signature=<hex>, key in the X-HK-APIKEY header):
//      https://hashkeyglobal-apidoc.readme.io/reference/preparations
//  - the signature (HMAC SHA256 of the query string plus body with the secret key as the HMAC key, hex; a
//    millisecond `timestamp` is required, `recvWindow` is optional and defaults to 5000) and its worked example,
//    which the test reproduces:
//      https://hashkeyglobal-apidoc.readme.io/reference/authentication-1
//  - GET /api/v1/account ("Retrieve account balance", weight 5): balances[].asset / total / free / locked:
//      https://hashkeyglobal-apidoc.readme.io/reference/get-account-information
//  - the error codes mapped in `refusal` below (HTTP 400 with {"code","msg"}):
//      https://hashkeyglobal-apidoc.readme.io/reference/error-codes
//  - HTTP 429 (rate limit) and 418 (address blocked after 429s): the "General API Information" on the first page.
// What the documentation does not offer: a way to read a key's permissions. "Get API Key Type"
// (GET /api/v1/account/checkApiKey) answers only master or sub account, so Moa cannot tell a read-only key from
// one that may trade or withdraw; the card says so and asks the user to make the key read-only at the exchange.
//   https://hashkeyglobal-apidoc.readme.io/reference/get-api-key-type
// Seen on the live exchange (one request with a made-up key, 29 Nov 2026): HTTP 400 {"code":"0102","msg":"Invalid APIKey"}.
// Not confirmed with a real key (there is none here): the success answer, and every refusal other than 0102.
import { createHmac } from 'node:crypto';

export const EXCHANGE_HOST = 'https://api-glb.hashkey.com';
/** Every path a user's key may be sent to. Read-only, GET only. */
export const READ_PATHS = ['/api/v1/account'] as const;
export type ReadPath = (typeof READ_PATHS)[number];
/** What Moa shows from the account: USDT and the coins the app trades. */
export const SHOWN_ASSETS = ['USDT', 'BTC', 'ETH', 'HSK'] as const;

export const TIMEOUT_MS = 8_000;
const RETRY_AFTER_MS = 400;

/** Why the exchange did not answer the question, in kinds the card can say in plain words. */
export type ExchangeWhy = 'key' | 'expired' | 'secret' | 'ip' | 'clock' | 'permission' | 'busy' | 'unreachable' | 'other';
export interface Refusal { ok: false; why: ExchangeWhy; code?: string }
export interface Balance { asset: string; total: string }
export type AccountRead = { ok: true; balances: Balance[] } | Refusal;

export interface ExchangeDeps { fetch?: typeof fetch; now?: () => number; timeoutMs?: number; retryAfterMs?: number }

/** HMAC SHA256 of the parameter string with the secret key, in hex: the `signature` parameter. */
export const sign = (secret: string, totalParams: string) => createHmac('sha256', secret).update(totalParams).digest('hex');

/**
 * The exchange's refusal as a kind. Only the code (digits) is kept: its message is never passed on, and nothing of
 * the request is.
 */
export function refusal(status: number, answer: unknown): Refusal {
  const b = (answer && typeof answer === 'object' ? answer : {}) as { code?: unknown; msg?: unknown };
  const raw = typeof b.code === 'string' || typeof b.code === 'number' ? String(b.code).trim() : '';
  const code = /^-?\d{1,6}$/.test(raw) ? raw : undefined;
  const msg = typeof b.msg === 'string' ? b.msg : '';
  const why = (w: ExchangeWhy): Refusal => ({ ok: false, why: w, ...(code ? { code } : {}) });
  if (status === 429 || status === 418 || code === '0003') return why('busy');
  // 0001 is two errors in the documentation: a wrong signature, and a missing or invalid field.
  if (code === '0001') return why(/signature/i.test(msg) ? 'secret' : 'other');
  if (code === '0102' || code === '-1002') return why('key');
  if (code === '0103') return why('expired');
  if (code === '0202') return why('ip');
  if (code === '-1021') return why('clock');
  if (code === '-1005' || code === '-3117' || code === '-1205') return why('permission');
  if (status >= 500 || !code) return why('unreachable');
  return why('other');
}

/** USDT and the traded coins from the account answer, totals only, exactly as the exchange wrote them. */
export function balancesOf(answer: unknown): Balance[] | null {
  const list = (answer as { balances?: unknown } | null)?.balances;
  if (!Array.isArray(list)) return null;
  const out: Balance[] = [];
  for (const asset of SHOWN_ASSETS) {
    const row = list.find((x) => (x as { asset?: unknown } | null)?.asset === asset) as { total?: unknown } | undefined;
    // A total that is not a plain number is left out (not read), never shown as zero.
    if (row && typeof row.total === 'string' && /^\d{1,30}(\.\d{1,30})?$/.test(row.total)) out.push({ asset, total: row.total });
  }
  return out;
}

/**
 * The one request: a signed GET to a read-only path. A path that is not on the list throws before anything is sent.
 * A redirect is refused, so the key header can never follow one to another address.
 */
async function signedGet(path: ReadPath, key: string, secret: string, deps: ExchangeDeps): Promise<{ status: number; answer: unknown } | null> {
  if (!(READ_PATHS as readonly string[]).includes(path)) throw new Error('not a read-only exchange path');
  const query = `timestamp=${(deps.now ?? Date.now)()}`;
  try {
    const r = await (deps.fetch ?? fetch)(`${EXCHANGE_HOST}${path}?${query}&signature=${sign(secret, query)}`, {
      method: 'GET', headers: { 'X-HK-APIKEY': key, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
    return { status: r.status, answer: await r.json().catch(() => null) };
  } catch {
    // No answer, a timeout, a redirect: the error's text (which can carry the address asked) goes nowhere.
    return null;
  }
}

/**
 * Read the account's balances with this key. One try, and one more only when the exchange did not answer at all (no
 * reply, a timeout, an HTTP 5xx); a refusal is final. Never throws; never returns or logs the key or the secret.
 */
export async function readAccount(key: string, secret: string, deps: ExchangeDeps = {}): Promise<AccountRead> {
  let last: Refusal = { ok: false, why: 'unreachable' };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((done) => setTimeout(done, deps.retryAfterMs ?? RETRY_AFTER_MS));
    const r = await signedGet('/api/v1/account', key, secret, deps);
    if (r && r.status >= 200 && r.status < 300) {
      const balances = balancesOf(r.answer);
      if (balances) return { ok: true, balances };
      // An answer without balances: its error code if it carries one, else an answer Moa cannot read.
      const said = refusal(r.status, r.answer);
      return said.code ? said : { ok: false, why: 'other' };
    }
    last = r ? refusal(r.status, r.answer) : { ok: false, why: 'unreachable' };
    if (last.why !== 'unreachable') break;
  }
  return last;
}

/** For the test only: the request function itself, to show that a path outside the list is never sent. */
export const signedGetForTest = signedGet as (path: string, key: string, secret: string, deps: ExchangeDeps) => Promise<{ status: number; answer: unknown } | null>;
