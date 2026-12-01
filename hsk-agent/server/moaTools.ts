// The chat's tools about the user's own hired agents, as plain functions the model's tool calls are handed to
// (server/moaAgent.ts). No model and no network here, so they are tested as they are.
//
// Where the data comes from: the hired agents live in the user's browser (the guest's in demo mode, the wallet's
// after login); the server keeps only the ones on auto, and only for a logged-in wallet. So the browser sends a
// compact summary of what "My agents" shows with each question (src/chatAgents.ts, mineSummary), and the tools
// answer from that. It is the one source that is true in demo mode and for a logged-in wallet alike. What the
// browser says can only change what its own user is told: nothing here changes an agent. A change the model asks
// for is checked by code (checkChange) and goes back as a card; the browser checks it again against the live agents
// and applies it only from the card's Confirm, through the same functions the buttons on "My agents" call.
import { checkChange, checkCoin, MAX_BUDGET, type AgentChange, type Checked, type Diff, type MineAgent, type MineSummary } from '../src/chatAgents.ts';
import { cleanVaultChange, type VaultChange } from '../src/chatOrders.ts';
import { BASKET_HOW } from '../src/quantText.ts';

const usd = (v: number) => `$${Math.abs(v - Math.round(v)) < 0.005 ? Math.round(v) : v.toFixed(2)}`;
const STATE = { paused: 'paused', confirm: 'waiting for the user to answer its order', done: 'budget used up', working: 'running', waiting: 'running, waiting for its next chance' } as const;
const CHECKS = { hour: 'every hour', '4h': 'every 4 hours', day: 'once a day', week: 'once a week' } as const;
const pace = (a: MineAgent) => (a.kind === 'collect' ? 'buys once a day by its rule' : a.kind === 'plan' ? (a.paceEditable ? `buys ${CHECKS[a.checks]}` : 'its plan has no buying step') : a.rule === 'aiPilot' ? 'its share is set every 4 hours' : a.rule === 'basket' ? BASKET_HOW.en : `decides when its candle closes, ${CHECKS[a.checks]}`);

/** The vault for the model: what it holds and the owner's settings, nothing else. Null when there is none or it was not read. */
export function vaultBrief(v: unknown) {
  const x = v as { configured?: boolean; usdtBalance?: string; holdings?: { symbol: string; amount: string; costUsdt?: string; valueUsdt?: string }[]; maxTradeUsdt?: string; maxDailyUsdt?: string; remainingTodayUsdt?: string; stopLossBps?: number; paused?: boolean } | null;
  if (!x?.configured) return null;
  return {
    usdt: x.usdtBalance ?? 'not read',
    holdings: (x.holdings ?? []).map((h) => ({ coin: h.symbol, amount: h.amount, costUsdt: h.costUsdt ?? 'not read', valueNowUsdt: h.valueUsdt ?? 'not read' })),
    limits: { perTradeUsdt: x.maxTradeUsdt ?? 'none', perDayUsdt: x.maxDailyUsdt ?? 'none', ...(x.remainingTodayUsdt !== undefined ? { leftTodayUsdt: x.remainingTodayUsdt } : {}) },
    stopLoss: x.stopLossBps ? `${x.stopLossBps / 100}%` : 'off',
    lockedByOwner: !!x.paused,
  };
}

/** get_my_agents: the user's hired agents and their money, as the app shows them. */
export function mineTool(mine: MineSummary | null, vault: unknown) {
  if (!mine) return { known: false, note: 'This app version did not send the user\'s agents. Say you cannot see them here and point to My agents.' };
  const t = mine.total;
  const mode = mine.demo ? 'DEMO: no vault is connected, the agents only ask and nothing is sent. Say it is a demo.' : 'a real vault is connected';
  if (!mine.agents.length) return { agents: [], note: 'The user has hired no agent yet. Say so; offer to recommend one (recommend_agent).', mode, vault: vault ?? (mine.demo ? 'none (demo)' : 'not read') };
  return {
    shownToUser: 'a card with every agent, the total and the vault is under your reply; do not repeat every number, say the one or two that matter',
    mode,

    agents: mine.agents.map((a) => ({
      id: a.id, name: a.name, coin: a.coin, state: STATE[a.state], works: a.mode === 'auto' ? 'on its own' : 'asks before each trade',
      budgetUsd: a.budgetUsd, ...(a.perBuyUsd !== null ? { perBuyUsd: a.perBuyUsd } : { sizing: 'holds a share of its budget; no amount per buy' }), spentUsd: a.spentUsd,
      holds: a.holds, valueNowUsd: a.holds > 0 ? a.valueUsd : 0, ...(a.atCost ? { valueNote: 'no price read: counted at cost' } : {}),
      profitOrLossUsd: a.pnlUsd ?? 'not known: nothing has filled yet, or no price is read',
      ...(a.pnlPct !== null ? { profitOrLossPct: +(a.pnlPct * 100).toFixed(1) } : {}),
      pace: pace(a), paceCanChange: a.paceEditable,
    })),
    ...(t.count > mine.agents.length ? { notListed: t.count - mine.agents.length } : {}),
    total: { agents: t.count, budgetUsd: t.budgetUsd, spentUsd: t.spentUsd, coinsValueNowUsd: t.valueUsd, profitOrLossUsd: t.pnlUsd ?? 'not known: nothing has filled yet' },
    vault: vault ?? (mine.demo ? 'none (demo)' : 'not read'),
  };
}

function diffText(d: Diff): string {
  if (d.what === 'state') return d.to === 'removed' ? `delete ${d.name} (it sells nothing: coins it bought stay in the vault${d.from === 'running' ? '; it stops working' : ''})` : `${d.name}: ${d.from} → ${d.to}`;
  if (d.what === 'pace') return `${d.name}: buys ${CHECKS[d.from]} → ${CHECKS[d.to]}`;
  return `${d.name}: ${d.what === 'budget' ? 'budget' : 'amount per buy'} ${usd(d.from)} → ${usd(d.to)}`;
}

/** Why a change was refused, in plain words for the model to pass on, with the nearest real thing where there is one. */
export function refusalText(r: Extract<Checked, { ok: false }>): string {
  const n = r.agent?.name ?? 'That agent';
  switch (r.why) {
    case 'none': return 'The user has hired no agent, so there is nothing to change. Offer to recommend one.';
    case 'unknown': return 'No hired agent has that id. Call get_my_agents and use an id from it; if the user named none and has several, ask which.';
    case 'badAction': return 'Not a change the app has. Possible: amounts, pause, resume, pace, remove.';

    case 'noAmount': return 'No amount was given. Ask how much.';
    case 'badAmount': return 'That is not a positive dollar amount.';
    case 'tooSmall': return 'Refused: under $1 an agent can never send an order. To stop it, propose a pause.';
    case 'tooBig': return `Refused: above ${usd(r.limit ?? MAX_BUDGET)}, the most the chat proposes. A larger amount is typed in the sheet (the pencil on My agents).`;
    case 'budgetUnderBuy': return `Refused: that budget is below the ${usd(r.limit ?? 0)} ${n} buys each time. Propose both a budget and a smaller amount per buy, or a budget of at least ${usd(r.limit ?? 0)}.`;
    case 'buyOverBudget': return `Refused: one buy cannot be more than its whole budget (${usd(r.limit ?? 0)}). Propose a larger budget too, or a smaller amount.`;
    case 'noPerBuy': return `${n} holds a share of its budget and has no amount per buy. Its budget is its size: propose a budget instead.`;
    case 'same': return `${n} is already set that way. Nothing to change.`;
    case 'paused': return `${n} is already paused.`;
    case 'notPaused': return `${n} is not paused.`;
    case 'done': return `${n} has used up its budget and is not running; a larger budget would start it again.`;
    case 'noneRunning': return 'No agent is running, so there is nothing to pause.';
    case 'nonePaused': return 'No agent is paused, so there is nothing to resume.';
    case 'badPace': return 'A pace is hour, day or week.';
    case 'fixedPace': return `${n} cannot be told another pace: it ${r.agent ? pace(r.agent) : 'follows its rule'}. Say so plainly. The nearest real things: a smaller budget or amount per buy (amounts), pausing it, or a plan of the user's own that buys every hour, day or week (propose_plan).`;
  }
}

export type ChangeOut = { ok: true; change: AgentChange; content: string } | { ok: false; content: string };
/** propose_agent_change: checked by code; a good one becomes a card with a Confirm button, a bad one a plain reason. */
export function changeTool(input: unknown, mine: MineSummary | null): ChangeOut {
  if (!mine) return { ok: false, content: 'The user\'s agents were not sent with this question, so no change can be proposed. Point to the pencil and pause buttons on My agents.' };
  const r = checkChange(input, mine.agents);
  if (!r.ok) return { ok: false, content: refusalText(r) };
  return {
    ok: true, change: r.change,
    content: `Shown to the user as a card with a Confirm button: ${r.diffs.map(diffText).join('; ')}. Nothing has changed and no trade is sent; it changes only if they press Confirm. Say that in one sentence.${mine.demo ? ' This is the demo: say so.' : ''}`,
  };
}

export type HireOut = { ok: true; hire: { agentId: string; from: string }; content: string } | { ok: false; content: string };
/** propose_agent_on_coin: the same rule on another coin is a new hire. Checked against the market list. */
export function coinTool(input: unknown, mine: MineSummary | null, market: { id: string; rule: string; base: string; runnable: boolean }[]): HireOut {
  if (!mine) return { ok: false, content: 'The user\'s agents were not sent with this question. Point to the agent market.' };
  const x = (input ?? {}) as { agent?: unknown; coin?: unknown };
  const r = checkCoin(x.agent, x.coin, mine.agents);
  if (!r.ok) {
    const n = r.agent?.name ?? 'That agent';
    return { ok: false, content: r.why === 'unknown' ? 'No hired agent has that id. Call get_my_agents and use an id from it.'
      : r.why === 'notTradable' ? 'The vault trades only HSK, ETH and BTC on HSKSwap. No agent can be hired on another coin.'
        : r.why === 'sameCoin' ? `${n} is already on that coin.`
          : r.why === 'plan' ? `${n} is a plan made in the chat. For another coin, make a new plan with propose_plan.`
            : `${n} is an agent someone made for one market; it has no version on another coin. Offer recommend_agent for that coin.` };
  }
  const a = market.find((m) => m.rule === r.rule && m.base === r.coin && m.runnable);
  if (!a) return { ok: false, content: `There is no ${r.coin} version of ${r.from.name} to hire. Offer recommend_agent for ${r.coin}.` };
  return { ok: true, hire: { agentId: a.id, from: r.from.id }, content: `Shown to the user: the ${r.coin} version as a card with a Hire button. It is a new hire with its own budget, set in the hire sheet they confirm. ${r.from.name} keeps running until they pause it; say both in one or two sentences.` };
}

export type VaultOut = { ok: true; change: VaultChange; content: string } | { ok: false; content: string };
/**
 * propose_vault_change: the vault's own limits, stop-loss and lock are on chain and only the owner's wallet can
 * change them. This only opens the card the wallet signs.
 */
export function vaultTool(input: unknown, hasVault: boolean): VaultOut {
  if (!hasVault) return { ok: false, content: 'There is no vault here (the demo, or not logged in), so there is nothing on chain to change. Say so; they log in from the top bar first.' };
  const x = (input ?? {}) as { setting?: unknown; value?: unknown };
  const v = typeof x.value === 'number' ? x.value : undefined;
  const change = cleanVaultChange(
    x.setting === 'dailyLimit' ? { kind: 'limits', perDay: v === 0 ? null : v }
      : x.setting === 'tradeLimit' ? { kind: 'limits', perTrade: v === 0 ? null : v }
        : x.setting === 'stopLoss' ? { kind: 'stop', pct: v }
          : x.setting === 'lock' || x.setting === 'unlock' ? { kind: 'lock', on: x.setting === 'lock' } : null,
  );
  if (!change) return { ok: false, content: 'Not a valid vault setting. A limit is a positive dollar amount (0 removes it); a stop-loss is 1 to 90 percent (0 turns it off).' };
  return { ok: true, change, content: 'Shown to the user as a card their own wallet signs. You cannot sign it and nothing has changed on chain; say so in one sentence.' };
}

/* ---------- what the model reads: plain words, no field names ---------- */

/**
 * A field name in plain words: "valueNowUsd" → "value now USD", "worthDoingNow" → "worth doing now", "ret30dPct" →
 * "ret30d %". The model repeated field names to people ("actionableNow가 false"); a tool result with none in it gives
 * it none to repeat. Keys that are words already ("$100", "+1%", "coin") stay as they are.
 */
export function plainKey(k: string): string {
  if (!/[a-z0-9][A-Z]|[A-Z][A-Z][a-z]/.test(k)) return k;
  return k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').split(' ').map((w) => {
    const l = w.toLowerCase();
    return l === 'pct' ? '%' : l === 'usd' ? 'USD' : l === 'usdt' ? 'USDT' : l === 'hsk' ? 'HSK' : l;
  }).join(' ');
}
/** Every key of a tool result, at any depth, in plain words. Values are left as they are. */
export function plainKeys(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(plainKeys);
  if (x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) return Object.fromEntries(Object.entries(x).map(([k, v]) => [plainKey(k), plainKeys(v)]));
  return x;
}
/** The one way a tool result becomes the text the model reads (server/moaAgent.ts): JSON with plain-word keys. */
export const toolContent = (x: unknown): string => JSON.stringify(plainKeys(x));
