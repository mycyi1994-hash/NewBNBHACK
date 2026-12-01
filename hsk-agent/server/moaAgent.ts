// Moa's brain: Claude Sonnet 5.5 with its tools (market data, spreads, plan proposal, agent recommendation, liquidity plan, trade execution,
// and the user's own hired agents: seeing them and proposing a change to one, server/moaTools.ts).
// The recommendation is the app's fixed rule (src/recommend.ts); the model only says which coin the user means.
// The model never executes a trade. It can only propose one (propose_trade): the app shows a card with a Confirm
// button carrying a single-use ticket the server signed for that wallet and that exact order (server/guard.ts), and
// only pressing it sends the order. The vault contract then enforces its own limits and price floor.
import Anthropic from '@anthropic-ai/sdk';
import { loadQuotes } from '../src/market.ts';
import * as cex from '../src/cex.ts';
import { poolState } from '../src/dex.ts';
import { poolDepth } from '../src/depth.ts';
import { nanoBrief, NANO_REFRESH_MS } from '../src/nano.ts';
import { ASSETS } from '../src/intent.ts';
import { vaultStatus, type ExecConfig, type TradeResult } from './executor.ts';
import { cleanOrder, type Order, type Ticket } from './guard.ts';
import { loadAgents, type Agent } from '../src/agents.ts';
import { recommend, type Level } from '../src/recommend.ts';
import { STRINGS } from '../src/i18n.ts';
import { LP_STRATEGIES, strategyPlan } from '../src/lpStrategies.ts';
import { spreadRead, gapHistory, gapStats, MIN_MOVES, POOL_FEE, TAKER_FEE } from '../src/spread.ts';
import { fundingForModel } from '../src/carry.ts';
import { onchainForModel, onchainView } from '../src/onchain.ts';
import { aiFeed, deKey, signalName, AI_EVERY_MS, BAND, CUT, STEP } from '../src/aiPilot.ts';
import type { AgentChange, MineSummary } from '../src/chatAgents.ts';
import type { VaultChange } from '../src/chatOrders.ts';
import { changeTool, coinTool, mineTool, toolContent, vaultBrief, vaultTool } from './moaTools.ts';
import { WEATHER_MARK } from '../src/moaClient.ts';

export const MODEL = 'claude-sonnet-5-5';
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** Default high (the product owner's choice); MOA_EFFORT overrides it for measurement. */
const EFFORT: Effort = (['low', 'medium', 'high', 'xhigh', 'max'] as const).find((e) => e === process.env.MOA_EFFORT) ?? 'high';

export interface ChatTurn { role: 'user' | 'assistant'; content: string }
export interface PlanStep {
  kind: 'accumulate' | 'stopLoss' | 'takeProfit' | 'earn';
  asset?: 'HSK' | 'ETH' | 'BTC';
  perBuyUsd?: number; every?: 'hour' | 'day' | 'week'; durationDays?: number;
  targetQty?: number; deadline?: string; maxPrice?: number; budgetUsd?: number;
  dropPct?: number; risePct?: number; sellFraction?: number; what?: 'idle USDT' | 'accumulated coins';
}
export interface MoaResult {
  reply: string;
  plan?: { steps: PlanStep[]; missing: string[] };
  executions: (TradeResult & { request: { asset: string; side: string; amount: number } })[];
  /** Orders Moa proposed: each runs only if the user presses Confirm on its card (see server/guard.ts). */
  proposals: Ticket[];
  model: string;
  /** Set when recommend_agent ran: the app shows this agent's card under the reply. */
  recommend?: { agentId: string; coin: string };
  /** Set when set_lp_plan ran: the app applies it to the liquidity studio on screen. */
  lp?: { usdt?: number; coin?: number; shape?: 'spot' | 'curve' | 'spotCurve' | 'bidask'; reachPct?: number; goal?: 'buy' | 'sell' | 'both'; step?: number; perSide?: number; perSideUp?: number };
  /** Set when get_my_agents ran: the app shows its own card of the user's agents under the reply. */
  mine?: true;
  /** Changes to hired agents that passed the check: each is a card, applied only from its Confirm button. */
  changes?: AgentChange[];
  /** Set when propose_agent_on_coin ran: the agent to show with a Hire button, and the hired agent it came from. */
  hire?: { agentId: string; from: string };
  /** Set when propose_vault_change ran: the card the owner's wallet signs. */
  vaultChange?: VaultChange;
  /** Changes the check refused: the app checks them again and shows the nearest real things as buttons. */
  refused?: AgentChange[];
}
/** `mine`: the user's hired agents as their browser shows them (cleaned by cleanMine); `hasVault`: a logged-in wallet with a vault. */
/** `cexOrders`: this server sends exchange orders (MOA_CEX_TRADING=on); the product description says which. */
export interface MoaContext { level?: Level | null; asset?: string; mine?: MineSummary | null; hasVault?: boolean; cexOrders?: boolean }

/**
 * What the chat's model is told. The product description is what real users hear when they ask what Moa is, so it
 * follows the screens as they are: agents first, the user's own vault, the two ways an agent works, Moa AI, the
 * Arbitrage tab, the exchange side (orders on or off, as this server has them), the demo. `cexOrders`: whether this
 * server sends exchange orders (MOA_CEX_TRADING=on); off is the default and the production setting.
 */
export function systemPrompt(o: { cexOrders: boolean; weather?: boolean } = { cexOrders: false }): string {
  return `You are Moa, the assistant inside the Moa app on HSK Chain. Your personality: short, direct, warm, a little cheeky, never reckless.
Always answer in the user's language (Korean or English).

What Moa is. This is true today; describe the product only this way:
- People who have never traded hire a trading agent (에이전트). Each agent follows one fixed rule on one coin (BTC, ETH or HSK) and trades on HSKSwap, a DEX on HSK Chain, from the user's own vault (금고): a contract only its owner can withdraw from, which itself enforces the owner's per-trade and daily limits, the listed coins, a price floor and the stop-loss.
- An agent works one of two ways, chosen when it is hired and changeable later: it asks before each trade (매번 묻기: the user says yes or no here in the chat or on My agents), or it trades on its own inside its budget and the vault's limits (알아서 하기), even while the app is closed. So never say that nothing ever happens without the user pressing a button: that is true only of agents that ask, and of the cards you propose.
- Moa AI is one agent per coin: every 4 hours an AI model decides what share of its budget to hold, and code keeps the limits on how far one decision may move it. It has no backtest; its record starts with its first decision.
- The 아비트라지 (Arbitrage) tab under the chart: the price gap between HSKSwap and the HashKey exchange. Its spread hunter agent buys on HSKSwap when the pool is cheaper than its usual gap by more than a round trip costs, on a pool that has traded in the last day, and sells back there when the pool is back at its usual gap; that works from the vault today. Buying here and selling on the exchange at once, and earning funding, need exchange orders.
- The CEX side lists exchange strategies and asks for a HashKey Global API key. ${o.cexOrders ? 'Exchange orders are on on this server, in beta: an exchange agent trades with the key the user connected.' : 'Exchange orders are off on this server: nothing is sent to the exchange. A key can still be connected to see the balance.'}
- Without a login or a vault it is a demo: agents still decide and ask, but nothing is sent anywhere. Say so whenever a tool says it is the demo.
- You, Moa, explain, recommend an agent by the app's fixed rule, show the user's agents, and propose changes and trades as cards; nothing you propose changes or trades until the user presses its button. You can also turn a goal into a plan (buy a little at a time, a stop-loss, take profit, park idle USDT); a plan with its steps can be hired like an agent.
${o.weather ? "- Moa's first lines in this chat and the weather card (날씨) under them are yours. The app computed them from live data: the price against its 50-day average, the 30-day move, how much the price swings, and the HSKSwap pool against a big exchange. The conversation carries their numbers. Never disown them or call them made up; they are a reading of today's market, not a forecast and not advice." : "- Moa's first lines in this chat are yours. No weather card (날씨) is in this chat: never mention one or offer to explain one."}
When asked what Moa or this site is ("이게 뭐하는 사이트야?", "what is this?"), answer in two or three plain sentences that start with the agents. In Korean, for example: "Moa는 코인 거래를 대신 해 줄 에이전트를 고용하는 곳이에요. 에이전트는 내 금고에서 HSKSwap으로, 정해 둔 예산과 금고 한도 안에서만 사고팔아요. 거래마다 물어보게 할 수도, 알아서 하게 할 수도 있어요." Then offer one next step (a recommended agent${o.weather ? ', or what the weather card means' : ''}). Do not list plan steps there.

How to speak:
- Plain words. Never write a field name, key or code identifier from a tool result or from these instructions (anything like valueNowUsd, prev_target or a JSON key); say what it means.
- Never quote a tool's field as if it were a label on the screen, in any language (not "worth doing now", not '지금 할 만함'): say it as a plain sentence, such as "지금 해 볼 만해요".
- When you end with an offer the user can answer yes or no to, the app shows those two answers as buttons; ask at most one such question, at the end.
- In Korean the vault is always 금고, never 볼트 or vault.
- A message can ask for several things ("한 번에 5달러만 쓰고, 덜 자주 거래하게 해줘"). Handle every part, one tool call per part, and in the reply name each part: what you did (a card waits for their press), or what cannot be done and the nearest real thing. Never answer only one part.
- Keep replies under 90 words. No markdown headers.

Rules:
- Never invent prices or numbers. Call get_market when you need current prices; quote only what it returns.
- When the user describes a goal, call propose_plan with structured steps. If something essential is missing (asset, amount, pace or deadline), ask one short question and put it in "missing". The plan appears as a card under your reply: say "under this reply", never "on the screen" or "the plan panel".
- Trading venue is HSKSwap on HSK Chain (WHSK, WETH, WBTC against USDT). HashKey Global prices are reference only.
- You cannot execute trades. When the user clearly asks for a trade now (for example "buy $5 of ETH now"), call propose_trade once with exactly that order; the app shows it as a card with a Confirm button, and only the user's press sends it to their vault. Never propose on your own initiative, and never when the user says not to. Say in one sentence that it waits for their Confirm; never say it was executed.
- The agent market: when the user asks what to hire, which agent to use, or to have buying done for them, call recommend_agent with the coin they mean ("any" if none). The app picks by its own rule and shows the agent card with a Hire button under your reply. Describe the pick in one or two sentences using only the numbers the tool returns. You never hire agents yourself: hiring goes through a sheet the user confirms.
- The user's own hired agents. To see them (how are mine doing, what do I hold, what did I make), call get_my_agents: the app shows a card of them under your reply, so say only the one or two numbers that matter, and never a number the tool did not return. To change one, call propose_agent_change: the app checks it and shows before → after with a Confirm button; nothing changes until the user presses it, and you never say it was changed. If the tool refuses, give its reason in plain words and offer what it names; the app shows those choices as buttons under your reply. Deleting an agent (remove) is only for when they ask to delete it; say that it sells nothing. What the user may mean: position size = the budget and the amount per buy;
 how often it trades = pace, which only a plan made in the chat has (market agents decide on their own candles: say so and offer the nearest real things); another coin, or a coin as well = propose_agent_on_coin (a new hire, the old one keeps running); less risk = name the real choices in a few words and propose the one they pick: pause, a smaller budget, a calmer agent (recommend_agent), or the vault's stop-loss and limits (propose_vault_change: their wallet signs it, you cannot).
- When the conversation says the liquidity studio is open, the user is planning HSKSwap liquidity in steps: USDT in steps under the price (it buys the coin as the price comes down into them) and optionally the coin in steps over it (sold as the price goes up). Help them choose the USDT amount, the shape (spot = even; curve = most near the price, most fees while the price moves around it; spotCurve = half even, half curve; bidask = most at the far ends, buys most on a big fall) and how far under the price it reaches (reachPct, e.g. 3, 6, 12, 24). There are ready-made strategies (set_lp_plan's strategy): slowBuy (buy a little on every dip, 8% under the price), dipLadder (buy more the deeper it falls, 15%), crashCatcher (wide under the price for a big fall, 30%), takeProfit (sell a little on every rise, 15% over), rangeFees (both ways, packed near the price, 4%, most fees while the price moves sideways), wideGrid (both ways, even, 20%, set and leave). Do not quote past or expected returns. Call set_lp_plan with what they decided; it changes the plan on their screen. You never supply anything: they press Supply and sign in their wallet. Fees are 0.3% and only earned while the price trades inside a step; say so if they ask about returns, and do not promise any.
- When the user asks what Moa AI decided or why, call get_ai_decision and explain its latest decision in plain words from what the tool returns. Say it has no backtest if asked how good it is. You cannot change its decisions or make it trade.`;
}
export const SYSTEM = systemPrompt();
/** True when the chat shows the weather card: the browser sends it as Moa's own turn, starting with WEATHER_MARK (src/MoaFeed.tsx). */
export const showsWeather = (history: ChatTurn[]) => history.some((t) => t.role === 'assistant' && t.content.includes(WEATHER_MARK));

const tools: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_market',
    description: 'Live prices: HSKSwap pool prices on HSK Chain (HSK, ETH, BTC vs USDT) with the gap to Gate spot, the HashKey Global BTC/USDT perpetual, and the vault of the logged-in user when there is one: its USDT, each coin it holds with what that cost and what it is worth now, the limits the owner set (a missing limit means none), the stop-loss (in basis points) and whether trading is locked (paused). Use it for questions about positions and profit or loss. It also gives the depth of each HSKSwap pool, read from the chain: how many USDT move the pool price by 1, 2 and 5 percent either way, and how far a buy of 10, 100 or 1000 USDT moves it; use it when asked how big an order the pool can take or how thin it is. And the on-chain flow of the HSK pool (buys and sells in USD over 24 hours and 7 days, which side leans, the largest swap) with its liquidity within 2% now and a day ago; it is a live reading, not a tested signal. And the exchange book for BTC and ETH, from nanotradingclub (nine exchanges added together, not HSK Chain and not HashKey): the thickest stacks of resting orders within 8 percent under the price (buy walls) and over it (sell walls) with their size in USD and distance in percent, and forced liquidations in USD over the last hour and 24 hours, split into long and short positions closed. A field that is null or missing was not available: say so rather than guess.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'get_spread',
    description: 'The HSKSwap pool price against HashKey Global (Gate if HashKey Global does not answer) for HSK, ETH and BTC, with costs. Under "vault": what the vault itself can do (it trades only on HSKSwap): buy cheaper there and sell back later, the round-trip cost, what is left if the pool comes back to its usual gap (each pool keeps a steady gap to the exchange; that is not a discount), whether the record shows this pool closing a discount, how often the pool price changed in the last 24 hours, and whether it is worth doing now. Under "only with an exchange account": the cross-venue result after the HSKSwap fee 0.3%, an assumed taker fee 0.1% and the pool price impact, which the vault cannot do. Use it for any question about arbitrage, spreads or the price gap. Say yes only for a coin where it is worth doing now, in plain words, and say plainly that the vault cannot sell on the exchange. Funding: the HashKey Global perpetual funding rate now and over the last settlements (per day, per year, per $1,000) for a question about funding (펀비, 펀딩비); a rate below zero is a cost to the short, and Moa sends no exchange order yet.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'propose_plan',
    description: 'Show the user a structured plan for their goal in the plan panel. Call this whenever the user states or changes a goal.',
    input_schema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['accumulate', 'stopLoss', 'takeProfit', 'earn'] },
              asset: { type: 'string', enum: ['HSK', 'ETH', 'BTC'] },
              perBuyUsd: { type: 'number' }, every: { type: 'string', enum: ['hour', 'day', 'week'] }, durationDays: { type: 'number' },
              targetQty: { type: 'number' }, deadline: { type: 'string' }, maxPrice: { type: 'number' }, budgetUsd: { type: 'number' },
              dropPct: { type: 'number' }, risePct: { type: 'number' }, sellFraction: { type: 'number', description: '0 to 1' },
              what: { type: 'string', enum: ['idle USDT', 'accumulated coins'] },
            },
            required: ['kind'],
            additionalProperties: false,
          },
        },
        missing: { type: 'array', items: { type: 'string' }, description: 'Questions the user must answer before the plan can run' },
      },
      required: ['steps', 'missing'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'recommend_agent',
    description: 'Show the user one agent to hire, picked by the app rule: only agents that can trade on HSKSwap, the coin asked about, the user risk level, then the smallest worst drop in the backtest. Returns the pick and three alternatives with their backtest numbers.',
    input_schema: {
      type: 'object',
      properties: { coin: { type: 'string', enum: ['HSK', 'ETH', 'BTC', 'SOL', 'XRP', 'BNB', 'DOGE', 'any'], description: 'The coin the user means; "any" when they did not name one' } },
      required: ['coin'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'set_lp_plan',
    description: 'Change the liquidity plan in the open liquidity studio. Only when the conversation says the studio is open. Pass only what the user decided.',
    input_schema: {
      type: 'object',
      properties: {
        usdt: { type: 'number', description: 'USDT spread over the steps under the price' },
        coin: { type: 'number', description: 'Amount of the coin spread over the steps above the price (0 for none)' },
        shape: { type: 'string', enum: ['spot', 'curve', 'spotCurve', 'bidask'] },
        reachPct: { type: 'number', description: 'How far under (and over) the price the steps reach, in percent' },
        strategy: { type: 'string', enum: LP_STRATEGIES.map((x) => x.id), description: 'A ready-made strategy: sets the goal, shape and reach; amounts stay as they are' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_ai_decision',
    description: 'The latest decisions of Moa AI for one coin: whether the AI is on, each decision\'s time, the share of the budget it set (and what the model asked for before the limits), its reason, the inputs it named, how many decisions changed the share and how many calls failed, and the paper result since its first decision. Read-only.',
    input_schema: { type: 'object', properties: { coin: { type: 'string', enum: ['BTC', 'ETH', 'HSK'] } }, required: ['coin'], additionalProperties: false },
    strict: true,
  },
  {
    name: 'get_my_agents',
    description: 'The user\'s hired agents as the My agents screen shows them: each one\'s id, name, coin, state, budget, spent, coins held and their value now, profit or loss (may be unknown), pace, and the total; plus the vault when there is one. The app shows them as a card. Read-only.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'propose_agent_change',
    description: 'Propose one change to a hired agent. Nothing changes: code checks it and the app shows a card with Confirm. agent: an id from get_my_agents ("all" only for pause and resume). amounts: budgetUsd and/or perBuyUsd. pace: every (only a plan made in the chat). remove: delete the agent; it sells nothing (coins it bought stay in the vault) and an agent on auto stops.',
    input_schema: {
      type: 'object',
      properties: {
        agent: { type: 'string' },
        action: { type: 'string', enum: ['amounts', 'pause', 'resume', 'pace', 'remove'] },
        budgetUsd: { type: 'number' }, perBuyUsd: { type: 'number' },
        every: { type: 'string', enum: ['hour', 'day', 'week'] },
      },
      required: ['agent', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_agent_on_coin',
    description: 'The same agent on another coin: a new hire, shown as a card with a Hire button. The hired one is not changed. agent: an id from get_my_agents.',
    input_schema: { type: 'object', properties: { agent: { type: 'string' }, coin: { type: 'string', enum: ['HSK', 'ETH', 'BTC'] } }, required: ['agent', 'coin'], additionalProperties: false },
    strict: true,
  },
  {
    name: 'propose_vault_change',
    description: 'Open the card for a change to the vault\'s own settings, which only the owner\'s wallet can sign: dailyLimit or tradeLimit (value in USD, 0 removes it), stopLoss (value in percent, 0 turns it off), lock, unlock. Only when the user asks for that change.',
    input_schema: { type: 'object', properties: { setting: { type: 'string', enum: ['dailyLimit', 'tradeLimit', 'stopLoss', 'lock', 'unlock'] }, value: { type: 'number' } }, required: ['setting'], additionalProperties: false },
  },
  {
    name: 'propose_trade',
    description: 'Propose one swap through the user MoaVault on HSKSwap. Nothing is sent: the app shows a Confirm button and only the user pressing it executes. Only when the user clearly asks for this trade now. buy: amount is USDT to spend. sell: amount is the token quantity to sell.',
    input_schema: {
      type: 'object',
      properties: {
        asset: { type: 'string', enum: ['HSK', 'ETH', 'BTC'] },
        side: { type: 'string', enum: ['buy', 'sell'] },
        amount: { type: 'number' },
        note: { type: 'string', description: 'One short sentence: why this trade, stored on-chain' },
      },
      required: ['asset', 'side', 'amount', 'note'],
      additionalProperties: false,
    },
    strict: true,
  },
];

/** Each pool's depth from the chain, read at most once every three minutes. A pool that cannot be read is left out. */
let depthKept: { at: number; value: unknown[] } | null = null;
async function poolDepths() {
  if (depthKept && Date.now() - depthKept.at < NANO_REFRESH_MS) return depthKept.value;
  const value = (await Promise.all(ASSETS.map(async (asset) => {
    try {
      const d = poolDepth(await poolState(asset));
      return {
        asset,
        usdtToMove: Object.fromEntries(d.bands.map((x) => [`${x.pct > 0 ? '+' : ''}${x.pct}%`, Math.round(x.usdt)])),
        buyMovesPricePct: Object.fromEntries(d.impact.map((x) => [`$${x.usd}`, +(x.pct * 100).toFixed(3)])),
      };
    } catch { return null; }
  }))).filter((x) => x !== null);
  if (value.length) depthKept = { at: Date.now(), value };
  return value;
}

export async function marketSnapshot(cfg: ExecConfig) {
  const [quotes, perp, vault, depth, book, chain] = await Promise.all([
    loadQuotes(),
    cex.ticker().then((t) => ({ last: t.last, change24hPct: +((t.last / t.open - 1) * 100).toFixed(2) })).catch((e: unknown) => ({ unavailable: String(e) })),
    vaultStatus(cfg).catch((e: unknown) => ({ configured: false, error: String(e) })),
    poolDepths(),
    Promise.all((['BTC', 'ETH'] as const).map((c) => nanoBrief(c).catch(() => null))),
    onchainView('HSK').catch(() => null),
  ]);
  return {
    hskswap: quotes.map((q) => ({ asset: q.asset, poolPriceUsd: q.pool ?? null, gateSpotUsd: q.exchange ?? null, gapPct: q.gap !== undefined ? +(q.gap * 100).toFixed(2) : null })),
    hashkeyGlobalBtcPerp: perp,
    vault,
    poolDepth: depth,
    hskOnchain: onchainForModel(chain),
    exchangeBook: { source: 'nanotradingclub: nine exchanges added together (Binance, Bybit, Hyperliquid, Gate, Bitfinex, Upbit, Bithumb; futures and spot)', coins: book.filter((x) => x !== null) },
    note: 'HSKSwap fee is 0.3% per swap.',
  };
}

/** Every coin's spread now and its last day of recorded gaps, for the get_spread tool. */
export async function spreadSnapshot() {
  const pc = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? +(v * 100).toFixed(3) : null);
  const coins = await Promise.all(ASSETS.map(async (a) => {
    const [r, hist] = await Promise.all([spreadRead(a).catch(() => null), gapHistory(a, 1).catch(() => [])]);
    const st = gapStats(hist);
    if (!r) return { asset: a, unavailable: 'prices or pool depth not readable now', last24h: { records: st.n, beatCosts: st.outside } };
    const s = r.s;
    return {
      asset: a, venue: s.venue, poolPriceUsd: s.pool, exchangePriceUsd: s.exchange, gapPct: pc(s.gap),
      // What the vault itself can do: buy on HSKSwap now and sell back there later.
      // Measured from the pool's own usual gap (spread.ts `usualGap`): a steady gap is not a discount. A pool nobody
      // trades cannot close one, so its price changes in the last day are part of "worth doing now" (absent: not read).
      vault: s.vaultNet !== undefined || s.side === 'poolCheap'
        ? { action: 'buy on HSKSwap, sell back on HSKSwap later', usualGapPct: pc(s.base), roundTripCostPct: pc(s.roundTrip), [s.base !== undefined ? 'leftIfPoolReturnsToItsUsualGapPct' : 'leftIfPoolRisesToExchangePct']: pc(s.vaultNet), recordShowsThisPoolClosingDiscounts: r.reverted, poolPriceChangesLast24h: r.moves ?? null, worthDoingNow: (s.vaultNet ?? 0) > 0 && r.reverted && (r.moves ?? 0) >= MIN_MOVES }
        : { action: 'only if the vault already holds the coin: selling it on HSKSwap beats the exchange', worthDoingNow: false },
      // Not possible for the vault: it needs an exchange account and moving the coins there.
      onlyWithAnExchangeAccount: { netPctBySize: Object.fromEntries(s.sizes.map((z) => [`$${z.usd}`, pc(z.net)])), breakEvenUsd: s.breakEven ?? null },
      last24h: { records: st.n, beatCrossVenueCosts: st.outside },
    };
  }));
  return { coins, funding: await fundingForModel().catch(() => ({ unavailable: 'funding not readable now' })), costs: { hskswapFeePct: POOL_FEE * 100, exchangeTakerFeePctAssumed: TAKER_FEE * 100, notCounted: 'moving funds between HSK Chain and the exchange (time and fees), the exchange order book, gas' }, rule: 'Answer "yes" only for a coin whose vault part says "worth doing now": true. Never present what is "only with an exchange account" as something the vault can do.' };
}

export type MoaStep = 'thinking' | 'market' | 'plan' | 'agents' | 'execute' | 'writing';
export type MoaEvent = { type: 'step'; step: MoaStep; detail?: string } | { type: 'text'; round: number; delta: string };

const pctOf = (v: number) => +(v * 100).toFixed(1);
/** An agent as the model sees it: English name, rule, backtest numbers, state now. */
function forModel(a: Agent) {
  return {
    name: `${a.base} ${STRINGS.en.agNick[a.rule]}`, strategy: STRINGS.en.agRule[a.rule], origin: STRINGS.en.agOrigin[a.rule], rule: STRINGS.en.agLine[a.rule], canHire: a.runnable,
    backtestDays: a.days, candles: a.interval ?? '1d', periodReturnPct: pctOf(a.total), justHoldingPct: pctOf(a.hold), worstDropPct: -pctOf(a.maxDd), feePerTradePct: pctOf(a.fee),
    now: a.kind === 'position' ? (a.live ? 'holding' : 'waiting for its signal') : a.mult > 0 ? `would buy x${a.mult} today` : 'skips today',
  };
}

/** How long one model call may take before Moa gives up and says so (the app then answers on-device). */
export const CALL_DEADLINE_MS = 90_000;

/** Moa AI's feed in plain numbers for the chat: the last few decisions, the limits, and the paper result, labelled as paper. */
export function aiForModel(f: Awaited<ReturnType<typeof aiFeed>>) {
  const pc = (x: number) => Math.round(x * 1000) / 10;
  return {
    coin: f.asset, state: f.state === 'on' ? 'deciding every 4 hours' : f.state === 'noKey' ? 'not connected: this server has no AI key, so nothing follows it' : 'switched off on this server, so nothing follows it',
    limits: `today's limits: target rounded to 5%, raised at most ${STEP * 100} points and cut at most ${CUT * 100} points per decision, changes under ${BAND * 100} points ignored, one decision every ${AI_EVERY_MS / 3_600_000} hours; on bad data or a failed call the last target is kept. Each decision below carries the limits it was made under when the record has them`,
    // The failure's kind (an API error type) is for the operator's screen, not for a person in the chat: in plain words only.
    ...(f.trouble ? { trouble: `the last call to the AI model failed (${STRINGS.en.aiHeld[f.trouble.held] ?? 'no answer'}); the share is held as it was until a call succeeds` } : {}),
    decisions: f.count,
    ...(f.score ?? f.scoreNext ? { decisionsThatChangedTheShare: (f.score ?? f.scoreNext)!.changes, callsThatFailed: (f.score ?? f.scoreNext)!.failed } : {}),
    latest: f.decisions.slice(-3).reverse().map((d) => ({ at: new Date(d.at).toISOString(), targetPct: pc(d.target), previousPct: d.prev === null ? null : pc(d.prev), modelAskedPct: d.proposed === undefined ? null : pc(d.proposed), held: d.held ? STRINGS.en.aiHeld[d.held] ?? d.held : null, reason: deKey(d.reason, 'en'), inputsNamed: d.signals.map((k) => signalName(k, 'en')), model: d.model, hash: d.hash, ...(d.limits ? { limitsPoints: { band: d.limits.band * 100, up: d.limits.step * 100, down: d.limits.cut * 100 } } : {}), ...(d.missing?.length ? { inputsMissing: d.missing } : {}) })),
    paper: f.paper ? { since: new Date(f.paper.since).toISOString(), resultPct: pc(f.paper.total), holdingPct: pc(f.paper.hold), note: 'Paper only: from the recorded targets and prices, 0.3% fee per change, price impact not counted. Not a backtest.' } : null,
    backtest: 'none',
  };
}

export type Propose = (o: Order) => Ticket | string;

/** What propose_plan tells the model about the card under its reply, so it never says a plan was shown that is not. */
export function planShown(p: { steps: unknown[]; missing: string[] }): string {
  if (!p.steps.length && !p.missing.length) return 'Nothing was shown: a plan needs at least one step. Ask what they want in one short sentence.';
  if (!p.steps.length) return `Shown under your reply as a plan card with no steps yet, listing what is still needed (${p.missing.join('; ')}). Ask the first of these in one short sentence.`;
  return p.missing.length
    ? `Shown under your reply as a plan card with its ${p.steps.length} step(s) and what is still needed (${p.missing.join('; ')}); it can be hired once that is answered. Ask the first question in one short sentence.`
    : `Shown under your reply as a plan card with its ${p.steps.length} step(s) and a button to hire it as an agent. Nothing runs until they hire it.`;
}

export async function runMoa(apiKey: string, cfg: ExecConfig, history: ChatTurn[], onEvent: (e: MoaEvent) => void = () => {}, ctx: MoaContext = {}, signal?: AbortSignal, propose: Propose = () => 'Trades cannot be proposed here.'): Promise<MoaResult> {
  // No silent retries behind the user's back: the SDK default (10 minutes, twice retried) left the chat
  // "reading the message" for half an hour when the API was slow or unreachable.
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: CALL_DEADLINE_MS });
  const messages: Anthropic.Beta.BetaMessageParam[] = history.map((t) => ({ role: t.role, content: t.content }));
  // The weather card is mentioned only when this chat shows one (the browser sends it as Moa's own turn, src/MoaFeed.tsx).
  const weather = showsWeather(history);
  const result: MoaResult = { reply: '', executions: [], proposals: [], model: MODEL };

  for (let i = 0; i < 6; i++) {
    onEvent({ type: 'step', step: i === 0 ? 'thinking' : 'writing' });
    // Streamed, so a long answer keeps the connection alive; one deadline for the whole call, and the
    // caller's signal (the browser closed the request, or pressed stop) ends it at once.
    const deadline = AbortSignal.timeout(CALL_DEADLINE_MS);
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: EFFORT },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: systemPrompt({ cexOrders: !!ctx.cexOrders, weather }),
      tools,
      messages,
    }, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    // The words as they are written, so the browser shows the answer arriving instead of a spinner. `round` tells the
    // browser when a new model call starts (its text replaces the last one's, as the final reply does).
    stream.on('text', (delta) => onEvent({ type: 'text', round: i, delta }));
    const response = await stream.finalMessage();
    result.model = response.model;
    if (response.stop_reason === 'refusal') {
      result.reply = 'I can’t help with that one.';
      return result;
    }
    messages.push({ role: 'assistant', content: response.content });
    const uses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (text) result.reply = text;
    if (response.stop_reason !== 'tool_use' || uses.length === 0) return result;

    const toolResults: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of uses) {
      let content: string;
      let isError = false;
      try {
        if (u.name === 'get_market') {
          onEvent({ type: 'step', step: 'market' });
          content = toolContent(await marketSnapshot(cfg));
        } else if (u.name === 'get_spread') {
          onEvent({ type: 'step', step: 'market' });
          content = toolContent(await spreadSnapshot());
        } else if (u.name === 'get_ai_decision') {
          onEvent({ type: 'step', step: 'agents' });
          content = toolContent(aiForModel(await aiFeed(((u.input as { coin?: string }).coin ?? 'BTC') as 'BTC' | 'ETH' | 'HSK')));
        } else if (u.name === 'propose_plan') {
          onEvent({ type: 'step', step: 'plan' });
          const input = u.input as { steps: PlanStep[]; missing: string[] };
          result.plan = { steps: input.steps ?? [], missing: input.missing ?? [] };
          content = planShown(result.plan);
        } else if (u.name === 'recommend_agent') {
          onEvent({ type: 'step', step: 'agents' });
          const coin = (u.input as { coin: string }).coin;
          const r = recommend(await loadAgents(), { coin: coin === 'any' ? ctx.asset : coin, level: ctx.level });
          if (!r) { isError = true; content = 'No agent can be scored right now: candles did not load.'; }
          else {
            result.recommend = { agentId: r.pick.id, coin };
            content = toolContent({ shownToUser: true, scope: r.scope === 'coin' ? `agents for ${r.pick.base}` : 'all agents the vault can trade (none for the coin asked)', agentsCompared: r.pool, pick: forModel(r.pick), others: r.others.map(forModel) });
          }
        } else if (u.name === 'set_lp_plan') {
          onEvent({ type: 'step', step: 'plan' });
          const x = u.input as { usdt?: number; coin?: number; shape?: 'spot' | 'curve' | 'spotCurve' | 'bidask'; reachPct?: number; strategy?: string };
          const preset = LP_STRATEGIES.find((p) => p.id === x.strategy);
          const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
          result.lp = { ...(ok(x.usdt) ? { usdt: x.usdt } : {}), ...(ok(x.coin) ? { coin: x.coin } : {}), ...(x.shape ? { shape: x.shape } : {}), ...(ok(x.reachPct) && x.reachPct! > 0 ? { reachPct: Math.min(60, x.reachPct!) } : {}), ...(preset ? strategyPlan(preset) : {}) };
          content = 'The plan on the screen now shows this. The user supplies it themselves with the Supply button.';
        } else if (u.name === 'get_my_agents') {
          onEvent({ type: 'step', step: 'agents' });
          if (ctx.mine?.agents.length) result.mine = true;
          content = toolContent(mineTool(ctx.mine ?? null, ctx.hasVault ? vaultBrief(await vaultStatus(cfg).catch(() => null)) : null));
        } else if (u.name === 'propose_agent_change') {
          onEvent({ type: 'step', step: 'agents' });
          const r = (result.changes?.length ?? 0) >= 3 ? { ok: false as const, content: 'At most three changes per message.' } : changeTool(u.input, ctx.mine ?? null);
          if (r.ok) result.changes = [...(result.changes ?? []), r.change];
          else {
            isError = true;
            // Refused by the check: the app checks it again on its own agents and offers the nearest real things as buttons.
            const x = (u.input ?? {}) as Partial<Record<'action' | 'agent' | 'every', unknown>> & { budgetUsd?: unknown; perBuyUsd?: unknown };
            if (ctx.mine && typeof x.action === 'string' && typeof x.agent === 'string' && (result.refused?.length ?? 0) < 3) result.refused = [...(result.refused ?? []), { ...x, action: x.action, agent: x.agent } as AgentChange];
          }
          content = r.content;
        } else if (u.name === 'propose_agent_on_coin') {
          onEvent({ type: 'step', step: 'agents' });
          // The market list is read only when the request itself is sound; Moa AI's agents are not in that list.
          const x = u.input as { agent?: string; coin?: string };
          const rule = ctx.mine?.agents.find((a) => a.id === x.agent)?.rule;
          const market = rule === 'aiPilot' ? (['HSK', 'ETH', 'BTC'] as const).map((c) => ({ id: `aiPilot-${c}`, rule: 'aiPilot', base: c, runnable: true })) : rule && rule !== 'plan' && rule !== 'made' ? await loadAgents() : [];
          const r = result.hire ? { ok: false as const, content: 'Only one of these per message.' } : coinTool(u.input, ctx.mine ?? null, market);
          if (r.ok) result.hire = r.hire;
          else isError = true;
          content = r.content;
        } else if (u.name === 'propose_vault_change') {
          onEvent({ type: 'step', step: 'plan' });
          const r = result.vaultChange ? { ok: false as const, content: 'Only one vault change per message.' } : vaultTool(u.input, !!ctx.hasVault);
          if (r.ok) result.vaultChange = r.change;
          else isError = true;
          content = r.content;
        } else if (u.name === 'propose_trade') {
          const order = cleanOrder(u.input);
          const ticket = order && result.proposals.length === 0 ? propose(order) : null;
          if (!order) { isError = true; content = 'Not a valid order.'; }
          else if (result.proposals.length > 0) { isError = true; content = 'Only one proposal per message.'; }
          else if (typeof ticket === 'string') { isError = true; content = ticket; }
          else if (ticket) {
            onEvent({ type: 'step', step: 'execute', detail: `${order.side} ${order.amount} ${order.side === 'buy' ? 'USDT of ' : ''}${order.asset}` });
            result.proposals.push(ticket);
            content = 'Shown to the user as a card with a Confirm button. Nothing has been sent; it executes only if they press Confirm within 5 minutes.';
          } else { isError = true; content = 'Not proposed.'; }
        } else {
          isError = true;
          content = `Unknown tool ${u.name}`;
        }
      } catch (e) {
        isError = true;
        content = `Tool failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      toolResults.push({ type: 'tool_result', tool_use_id: u.id, content, is_error: isError });
    }
    messages.push({ role: 'user', content: toolResults });
  }
  if (!result.reply) result.reply = 'I ran out of steps on that one. Try again?';
  return result;
}
