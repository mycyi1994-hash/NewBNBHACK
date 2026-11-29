// "What happened", for the My agents tab under the chart: the latest things the hired agents did or decided,
// newest first. Built only from what is already recorded: each agent's own log (fills, orders that were not sent,
// days it skipped, an order waiting for the owner) and, for agents on auto, what the server's runner decided at its
// last look. Nothing is made up: an agent with none of these is listed as quiet, and the tab says it has done
// nothing yet. The owner's own acts (hiring, pausing, changing amounts) are not news about the agent and stay in
// its record on the My agents page.
import type { HiredAgent, LogEvent } from './runner.ts';
import type { Check } from './RunnerPanel.tsx';

type Told = Extract<LogEvent, { k: 'filled' | 'failed' | 'skipped' | 'expired' | 'asked' }>;
export type FeedItem =
  | { key: string; id: string; at: number; from: 'log'; e: Told }
  /** `at` is on this browser's clock (the server's time of the look, moved by the difference between the two). */
  | { key: string; id: string; at: number; from: 'runner'; c: Check };
export interface Feed {
  /** Newest first, at most `max`. */
  items: FeedItem[];
  /** How many more there are than shown. */
  more: number;
  /** The agents with nothing to show, in the order they were hired in. */
  quiet: string[];
}

const told = (h: HiredAgent, e: LogEvent): e is Told =>
  e.k === 'filled' || e.k === 'failed' || e.k === 'skipped' || e.k === 'expired' || (e.k === 'asked' && h.pending?.id === e.order.id);

/** The runner's look says something the agent's own log does not already say. */
function news(h: HiredAgent, c: Check): boolean {
  // Paused by its owner: the row says so; only a pause the server made (the move to a new vault) is news.
  if (c.k === 'paused') return c.why === 'moved';
  // A skip or an order is written to the agent's log at the same moment: once the log is here, it tells it.
  if (c.k === 'skip') return !h.log.some((e) => e.k === 'skipped' && e.at === c.at);
  if (c.k === 'order') return !h.log.some((e) => (e.k === 'filled' || e.k === 'failed') && e.at === c.at);
  return true;
}

/**
 * `checks`: the runner's last look at each agent on auto (from /api/auto/status; null for one not looked at yet).
 * `skew`: this browser's clock minus the server's, so a look's time can be compared with the log's times.
 */
export function mineFeed(hired: HiredAgent[], checks: { id: string; check: Check | null }[] | undefined, opts: { max?: number; skew?: number } = {}): Feed {
  const max = opts.max ?? 12, skew = opts.skew ?? 0;
  const all: (FeedItem & { n: number })[] = [];
  const spoke = new Set<string>();
  hired.forEach((h, n) => {
    h.log.forEach((e, i) => { if (told(h, e)) { all.push({ key: `${h.id}:${i}`, id: h.id, at: e.at, from: 'log', e, n }); spoke.add(h.id); } });
    const c = h.mode === 'auto' ? checks?.find((x) => x.id === h.id)?.check : null;
    if (c && news(h, c)) { all.push({ key: `${h.id}:look`, id: h.id, at: c.at + skew, from: 'runner', c, n }); spoke.add(h.id); }
  });
  // Newest first; at the same moment the agents keep the order of the list, and a log line comes before the look.
  all.sort((a, b) => b.at - a.at || a.n - b.n || (a.from === b.from ? 0 : a.from === 'log' ? -1 : 1));
  return {
    items: all.slice(0, max).map(({ n: _n, ...x }) => x),
    more: Math.max(0, all.length - max),
    quiet: hired.filter((h) => !spoke.has(h.id)).map((h) => h.id),
  };
}

/** When something happened, for a short list: "just now", minutes ago within the hour, the time today, else the day and time. */
export function feedWhen(at: number, now: number): { kind: 'now' } | { kind: 'min'; n: number } | { kind: 'time' | 'day'; date: Date } {
  const d = now - at;
  if (d < 60_000) return { kind: 'now' };
  if (d < 3_600_000) return { kind: 'min', n: Math.floor(d / 60_000) };
  const a = new Date(at), b = new Date(now);
  return { kind: a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate() ? 'time' : 'day', date: a };
}
