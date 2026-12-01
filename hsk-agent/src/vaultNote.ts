// The note a vault stores with each trade, read back for the public vault page (src/VaultView.tsx). The runner writes
// it (src/runner.ts `chainNote`) in one of two shapes, cut to 120 characters by the executor:
//   "Moa agent BTC basket: rebalance to 67%, standing order from the owner"           (no decision record)
//   "0x<64 hex> BTC basket: rebalance to 67%, auto"                                    (with the decision record's hash)
// "BTC basket" is the coin and the rule id. Anything else (a chat or a hand order) is kept as its text, with a hash
// at the front still taken off so a raw 64-hex string never fills the row.
import type { RuleId } from './agents.ts';

export type NoteWhy =
  | { k: 'signalOn' } | { k: 'signalOff' } | { k: 'plan' }
  | { k: 'weight'; pct: string } | { k: 'daily'; mult: string } | { k: 'stop'; pct: string } | { k: 'take'; pct: string };
export interface ReadNote {
  /** The decision record's keccak256 hash, when the note starts with one. */
  hash?: string;
  /** Coin and rule of the agent that decided, when the note names one. */
  agent?: { base: string; rule: string };
  why?: NoteWhy;
  mode?: 'auto' | 'approved';
  /** What is left when the note is not one of the runner's shapes (never the hash). */
  text?: string;
}

const HASH = /^(0x[0-9a-fA-F]{64})\s*/;
const WHY: [RegExp, (m: RegExpExecArray) => NoteWhy][] = [
  [/^signal on$/, () => ({ k: 'signalOn' })],
  [/^signal off$/, () => ({ k: 'signalOff' })],
  [/^plan buy$/, () => ({ k: 'plan' })],
  [/^rebalance to ([\d.]+)%$/, (m) => ({ k: 'weight', pct: m[1] })],
  [/^daily buy x([\d.]+)$/, (m) => ({ k: 'daily', mult: m[1] })],
  [/^stop-loss -([\d.]+)%$/, (m) => ({ k: 'stop', pct: m[1] })],
  [/^take-profit \+([\d.]+)%$/, (m) => ({ k: 'take', pct: m[1] })],
];
const whyOf = (s: string): NoteWhy | undefined => { for (const [re, f] of WHY) { const m = re.exec(s.trim()); if (m) return f(m); } return undefined; };
const MODE: Record<string, 'auto' | 'approved'> = { auto: 'auto', approved: 'approved', 'standing order from the owner': 'auto', 'approved by the owner': 'approved' };

export function readNote(note: string): ReadNote {
  let rest = note.trim();
  const h = HASH.exec(rest);
  const hash = h?.[1];
  if (h) rest = rest.slice(h[0].length);
  rest = rest.replace(/^Moa agent /, '');
  // "<BASE> <rule>: <why>, <mode>" — the mode may be cut short by the 120-character limit, the why rarely.
  const m = /^([A-Z0-9]{2,10}) ([A-Za-z0-9]+): ([^,]+)(?:, (.*))?$/.exec(rest);
  const why = m ? whyOf(m[3]) : undefined;
  if (!m || !why) return { ...(hash ? { hash } : {}), ...(rest ? { text: rest } : {}) };
  const mode = m[4] !== undefined ? MODE[m[4].trim()] : undefined;
  return { ...(hash ? { hash } : {}), agent: { base: m[1], rule: m[2] }, why, ...(mode ? { mode } : {}) };
}

/** A rule id the app knows a name for, or undefined (the note is then shown with the id as written). */
export const knownRule = (rule: string, names: Record<string, string>): RuleId | undefined => (Object.prototype.hasOwnProperty.call(names, rule) ? rule as RuleId : undefined);
/** "0x693f…2b8b". */
export const shortHash = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;
