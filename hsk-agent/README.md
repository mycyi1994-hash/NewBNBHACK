# Moa app: how it works and how to run it

See the [root README](../README.md) for what Moa is, what is on mainnet, and where the code comes from.

## Run

Server-side secrets go in `.env.local` (git-ignored):

```
ANTHROPIC_API_KEY=...            # Moa AI's decisions and Moa's chat; without it Moa AI is off and the chat uses the on-device parser
# optional: MOA_AI_TRADER=off      # switch Moa AI off (it holds its last target; nothing follows it)
# optional: MOA_AI_ANCHOR=on       # record each round of Moa AI's decisions on HSK Chain (off by default; see below)
# optional: MOA_CEX_TRADING=on     # orders on HashKey Global with a user's own key (off by default; NEVER RUN against the real exchange; see below)
# optional: real vaults. The factory makes one vault per logged-in wallet; the agent key trades for them.
MOA_FACTORY_ADDRESS=0x...
MOA_AGENT_PRIVATE_KEY=0x...
MOA_RPC_URL=https://mainnet.hsk.xyz
# optional: MOA_DATA_DIR, MOA_SESSION_SECRET, MOA_MAX_VAULTS_PER_DAY
```

```bash
npm install
npm run dev        # http://127.0.0.1:5180
npm test           # rules, backtests, fills, journal, spread, recommendation and the recommended mix, the horizon columns, runner, sessions, auto runner, sharing, moving vaults, LP math, exchange keys, the chat's agent tools, exchange orders
npm run test:ui    # screen checks: starts the built server in demo mode and runs Playwright (needs Playwright installed)
npm run lint:css   # reports CSS selectors no source file uses
npm run build      # typecheck + production build
npm start          # production server (after build); see DEPLOY.md
```

Without a factory address, or before a wallet logs in, the app is a **demo**: agents ask, nothing is sent.

## Parts

| Part | Files | Notes |
| --- | --- | --- |
| Agents and backtests | `src/agents.ts`, `src/spec.ts`, `src/ruleText.ts` | Each agent is one rule on one coin, scored on 3 years of daily candles (HashKey Global; Gate spot joined in front where HashKey's history is shorter, marked on the chart). A younger coin (HSK) scores every daily agent, DCA included, from one start date (`coinWindow`), so "holding" is the same on every card of the coin; agents that never traded in the window are not listed. Decisions and live signals read closed candles only. Made agents may use 4-hour or hourly candles (1 year / 90 days). Every trade, and every DCA buy, pays the one side-cost function (`sideCost` in `src/fills.ts`, below). |
| Moa AI | `src/aiPilot.ts`, `server/aiPilot.ts`, `server/aiStore.ts`, `src/AiPanel.tsx` | One agent per coin (BTC, ETH, HSK). Once per closed 4-hour candle the server builds a snapshot of numbers and asks Claude for a target share (structured output: target, reason in two languages, signals). Limits in code: clamp 0–1, round to 5%, up at most 25 points per decision and down at most 50 (risk comes off faster than it goes on), a 10-point band, a cool-down; stale data, a failed or late call, a refusal, a cut-off or malformed answer all hold the last target. Each decision records the limits it was made under (`limits`) and the input groups it lacked (`missing`: the pool is read twice, then taken from the server's last recorded gap with its age, else named as missing; the same for the HSK flow). A failed call records its kind, the feed says `trouble`, and `/api/health` says `ai: failing` (`server/aiHealth.ts`). Decisions are stored with a keccak256 hash in `MOA_DATA_DIR/ai-decisions.json` and served at `GET /api/ai/decisions?asset=`; the chat has a `get_ai_decision` tool. Orders use the weight path every research agent uses (budget, band, the vault's limits). No backtest: a paper result from the first decision, and a scorecard that grades every decision that changed the share against keeping the old share, at the next decision and 24 hours later (a kept share changed nothing and is not graded) (`gradeAll`; `scoreNext`/`gradesNext` and `score`/`grades` in the feed). |
| Moa AI's decisions on chain | `src/aiAnchor.ts`, `server/aiAnchor.ts`, `server/executor.ts` (`sendAnchor`) | Off unless `MOA_AI_ANCHOR=on`. After each round (every coin decided for a closed 4-hour candle, kept shares included) the agent wallet sends one transaction to itself, value 0, whose input is the candle time and the three decision hashes. The feed names the transaction per decision (`anchors`) and the state (`anchor`: off, on, failing with the reason); `/api/health` says the same. The decision log links each anchored decision to the explorer, and "Check hash" then reads the transaction's input from the chain and compares. Format, limits and cost: *Moa AI's decisions on HSK Chain* below. |
| Real trades on the chart | `src/realFills.ts`, `src/chartMarks.ts`, `src/Trade.tsx`, `src/ChartExtras.tsx` (`FillSwitch`) | The user's own hired agents' fills, from the record this browser keeps (and the server sends back for agents on auto), drawn on the coin's chart: ▲ under the bar for a buy, ▼ over it for a sell, in the agent's colour, joined into one dot with a count when crowded (the same grouping as the backtest's marks). A press opens what was traded, when, and the transaction. In demo mode nothing is sent: the orders the user approved are drawn hollow, marked as demo, with no link. Nothing is drawn that the record does not hold. The "My trades" switch in the chart's controls turns them off; a row on My agents opens the chart at that agent's last trade. Not drawn while a backtest is on the candles. |
| Agent market | `src/Agents.tsx`, `src/MarketCard.tsx`, `src/marketStart.ts`, `src/cexStart.tsx` | Three tabs under one heading. **Recommended**: the coin's default as the large card with the line about holding over it, Moa AI beside it under its own heading, one row of other agents, two links onward. **Marketplace**: every agent in one card (mark, name, one line, the money with holding under it, a curve, Details and Hire), filtered by coin (or all), by how long it holds (long / mid / short term, `horizonOf`), by list (the main list, the classics, the lab, everything), saved ones and a name search; sorted by Moa's order, the period's result, the smallest worst drop or the name, and the sort is said in words; a page of cards and "Show more". The controls take at most two rows at any width (`fitOf`): what does not fit (on a phone everything but the side and the coin) is in one Filters sheet. The lab is never listed without its warning, and hiring from it still needs the confirmation. **Made by people**: the ranking (Sharing, below). A switch on the first two tabs, "DEX 전략 \| CEX 전략": DEX trades on HSKSwap from the user's vault (`tradesOn` in `src/agents.ts` is `dex` for every rule). CEX lists the same catalog, minus what needs the pool itself (`onCex`), each card wearing the exchange's chip, plus two strategies that exist only with an exchange account (two-sided arbitrage, collecting funding: one line each, no numbers on the card). Its action is "Start", which calls `startCex` (`src/cexStart.tsx`), and that flow is where an API key is asked for: there is no key field on this page. The past results on a CEX card are the same backtests, worked out with HSKSwap's costs, and the page says so. The page opens from elsewhere on a tab with a filter: `openMarket({ tab, filter: { horizon, coin, venue } })`, or the props `startTab`, `startFilter`, `startKey` on `<Agents>`. Green is only money above what was put in; nothing on a card is red. |
| Recommendation | `src/recommend.ts` | A fixed rule, no model. 1. Agents that can trade on HSKSwap, for the coin asked about. 2. The coin's default, chosen in advance from the literature: the basket (half held, half × the share of positive 3/6/12-month returns, read monthly) on BTC and ETH, daily buying on HSK. 3. If already hired, the next in list order within the user's risk level. Lab agents are never recommended. |
| Recommended mix ("추천 조합") | `src/recommend.ts` (`comboFor`, `comboMoney`, `comboDrop`, `splitBudget`), `src/ComboSheet.tsx` | One combination per coin with a basket default (BTC, ETH), set by a rule. Core 60%: the coin's default. Mid 30%: one agent of the 중기 column whose tier earns it a place ("beats holding" or "덜 출렁인"; a classic is only there for comparison): the Donchian ensemble or the moving-average ensemble (the two mid-term strategies `research/strategy-selection.md` §6 keeps as "calmer, not better") when one qualifies, else the first qualifying agent in the column's order; never a lab agent or one a user made; none qualifies, no mid part. AI 10%: Moa AI, while this server's AI is deciding. A missing part's share goes back to the core (no mid part: 90 / 10; no Moa AI: 70 / 30). HSK has no mix: its default is plain daily buying and the research allows no active part, so a mix would be the same thing (the card says so in one line). The card's money is each part's share of the whole stake through that part's own result for the period, added up from the amounts on screen; Moa AI's part is its recorded paper result (cash before its first decision). `comboDrop` is the mix's worst drop: one backtest of the parts at their shares, never rebalanced, for the card to show. "조합으로 맡기기" opens one sheet (total budget, the split, the hire sheet's safety lines); Confirm hands each part to the app's one hire function (`hireAgent` in `src/App.tsx`), each on "asks first". On a vault where hiring needs the owner's wallet per agent (a session to renew, on-chain budgets), the sheet says so and opens the ordinary hire sheet for each part in turn. |
| Agent list cache | `server/agentCache.ts`, `src/agentWire.ts`, `src/agentsClient.ts` | The server scores every agent every 5 minutes and serves the lists at `GET /api/agents` with the time they were scored. A set is never published without the pool's depth (`settledFillModel` waits for the pool read; with no depth to be had nothing is published and the last set stays); the fill model each set was scored with is kept on disk and used at the next start; the browser shows "as of N min ago" and scores the list itself only if the server does not answer in 8 seconds. A user's own made agents are always scored in the browser. |
| Making an agent | `src/Builder.tsx`, `src/madeStore.ts` | The rule is data ("this is above/below that"), read by one interpreter that decides on past candles only, long only. A sentence reader with fixed patterns (no model) can start one. |
| Research-based agents | `src/agents.ts`, `src/quantText.ts`, `src/shortText.ts` | Volatility-targeted holding, a Donchian ensemble, multi-horizon momentum, core plus trend, a moving-average ensemble, a breakout with a 3×ATR trailing stop, and that stop added to Turtle/Donchian, with published parameters and the paper cited on each. These hold a share of their budget and rebalance when the target moves past a band (10–15 points); a buy never goes past the agent's budget or the vault's per-trade limit. Short-term versions run on 1h/4h candles and are labelled as Moa's versions with no published test. |
| Sharing | `src/share.ts`, `src/Shared.tsx`, `src/sharedSeeds.ts`, `server/shareStore.ts` | A made agent can be published with a link and a creator fee (0–1%). A fee can be asked only where the server's current factory makes version-3 vaults, which can pay it (`creatorFees` in `/api/terms`); otherwise the picker is not shown and the server refuses a fee. The server stores the rule (checked with the same validator), the name, the creator's wallet from the login session and the fee in `MOA_DATA_DIR/shared.json`, with the wallets that hired it and the wallets that like it. **Counts are real:** hires and likes are the number of different wallets in those lists (one per wallet, the creator's own not counted, `POST /api/shared/like` toggles a like for the logged-in wallet); nothing in the app adds to them, and a zero is not printed (the like is a bare heart). **Ten examples** written by the Moa team are built in (`src/sharedSeeds.ts`) and served beside what people shared on every server: real rules checked by `problems()`, labelled "Example by the Moa team", with no nickname, wallet or fee, hired and liked like any other, and nobody can stop sharing them. **The ranking** (the market's "Made by people" tab) orders examples and people's agents by one rule (`rankShared`): by default the backtest's result against just holding the same coin over the page's period (`excessOf`; one coin's agents among themselves, or with every coin each against its own coin), or the server's likes, its hires, or the newest; the page says which, and that a past result promises nothing. It opens on the coin on screen, each row shows its worst drop, the examples wear their family's mark (`familyRuleOf`), and the rows carry the figures they are ranked by so a test can work the order out again. Limits: 40-character names, 10 live and 50 total shares per wallet. |
| Hiring and running | `src/HireSheet.tsx`, `src/runner.ts`, `server/autoRunner.ts` | **Asks first:** each order waits for the user's OK while the app is open. **On its own:** the server checks every 5 minutes, on the agent's own candle interval, and sends orders inside the agent's budget and the vault's limits. **What "budget" means:** an in/out agent fills its budget at cost while its signal is on, one slice a check (its per-trade amount, never above the vault's or the session's per-trade limit or what is left of the vault's day), sells all of it when the signal turns off, and fills again the next time: its budget is the most it holds at cost, freed by sales. A weight agent (and Moa AI) holds its target share of its budget, also at cost. A collect agent (DCA) buys its per-buy amount × the rule's multiple once a day until its budget is spent once. After the vault's stop-loss, or an order the vault refuses, an agent rests until its own next scheduled check (its next candle; the basket's next month; Moa AI's next 4 hours) and then decides afresh, and says so in its log. A buy the vault cannot pay in full buys what the vault holds (at least $1) and says so. `contracts/scripts/fill-fork-test.mjs` walks this on a fork. A check reads every vault side by side in one Multicall3 request (a few reads a vault); every market read has a deadline and one agent's signal may take 30 seconds at most, so a node that stops answering costs a check seconds, not the whole interval. |
| Vault and execution | `contracts/src/MoaVault.sol`, `contracts/src/MoaVaultFactory.sol`, `server/executor.ts` | One vault per user. Only the owner withdraws. The agent key may only `trade` (USDT ↔ WHSK/WETH/WBTC on HSKSwap) and `stopOut`. Per-trade and per-day limits, and a worst accepted price. Version 3 (factory on mainnet since 28 Nov 2026; `contracts/MAINNET.md`, *Version 3 hardening*): a price floor from the pool's 10-minute average; vaults start with $50 per trade, $100 a day and a 15% stop-loss the owner can change; the agent key works only inside a **session** the owner sets per vault (until a date, on chosen coins, at most so much per buy) and can revoke; optional on-chain budgets per hired agent; a factory guardian that can halt agent trading everywhere (never funds); creator fees approved per hired agent (at most 1%); a platform-fee switch that is 0 and can never exceed 0.2%. The executor reads each vault's version and session and never sends a call the vault lacks or a trade its session does not cover. Anyone may trigger a due stop-loss, which is refused while the pool price is away from its 10-minute average. Orders go only to the logged-in wallet's vault. |
| Under the chart | `src/Dock.tsx`, `src/Horizons.tsx`, `src/horizons.ts`, `src/Venues.tsx`, `src/MineDock.tsx`, `src/RemoveAgent.tsx` | The Agents tab has at most three layers of controls before the first agent: the tabs, one bar (the switch DEX strategies / CEX strategies, the period, and what just holding would be, said once), and one line (the side's caption, then how to read the badges). Moa AI is pinned in its own row over the columns. Under it four columns, and no long scroll: 장기, 중기, 단기 (an agent's column is how long it holds the coin once it buys: its measured holding time in the backtest weighted by days (the holding that covers the middle day in the coin), `horizonOf`, ≤ 10 days 단기, ≤ 60 days 중기, longer 장기; the rule's look-back only when there is no round trip to measure) and the recommended mix. A column has one line on what it means, its first rows in one shape (mark, name, the money now with the badge against holding, the action) and "더 보러가기 · N개", which goes to the agent market and hands the app the horizon, the coin and the side (`onMore` in `src/App.tsx` keeps them as `marketAsk` for the market page's start filter; N is how many hireable agents the catalog has for them, `catalogFor`). The order inside a column is a rule, not a ranking: Moa's default first, then the list order (tiers, lab last); the placement goes through one call, `boardColumns` in `src/Horizons.tsx`. Each row keeps a short comparison against holding ("보유 +8만") at every width. Lab agents can appear in 단기 with their mark, under the column's cost warning, and hiring one still asks for the tick. The spread hunter is a 단기 row that leads to its own tab; one entry under the columns opens the liquidity studio. Layout by the panel's width: four columns of four rows side by side (2000 wide: nothing to scroll); three columns of three rows with the mix as a band under them (1440); on a phone one list at a time behind a four-way switch. The CEX side is the same board from the same catalog (`onCex` in `src/agents.ts`: everything but the pool-only spread hunter; `tradesOn` stays 'dex') and the two exchange-only strategies as entries; it asks for no key. With the server's exchange orders off (production) the option reads "CEX · 꺼짐" and every action there is a grey "미리보기"; with them on, "CEX · 베타" and "시작". Buttons are one system: `.b-primary` (solid, 36px) and `.b-secondary` (outline), described at the top of their block in `src/styles.css`. My agents is the total first, a warning with what to do when the budgets ask for more than the vault holds, then one card per agent with edit, pause and delete. Deleting asks once, in the same confirmation everywhere (`RemoveProvider`), and says that it sells nothing. |
| Starting on the exchange | `src/cexStart.tsx`, `src/CexConnect.tsx` | `startCex(target)` opens one sheet from anywhere (`target`: `{ kind: 'agent', agent }`, `{ kind: 'arb2', asset }`, `{ kind: 'carry', asset }`, or the mix). What it shows follows the server's switch for exchange orders (`GET /api/cex/switch`, read once per page: `useCexSwitch` in `src/cexTrade.ts`). **Off** (the default, and what production runs): no steps, one short page (`CexPreview`): what the strategy would do on the exchange, that exchange orders are off on this server and nothing starts there, one button that opens the ordinary hire sheet for the same agent on the DEX (the spread hunter for two-sided arbitrage, nothing for funding), and, folded under it, the card that connects a HashKey Global API key (a key still shows the exchange balance). **On**: step 1 is that card, asked for here and not before (a wallet whose key is connected skips it); step 2 (`CexStartStep`, `src/cexStep.tsx`): a beta notice that is always there (never run against the real exchange; start small); the wallet's own switch, off until turned on here, with its two limits (per order, per day; defaults and maxima from `/api/cex/status`) and what was used today; then the start. An agent: "거래소에서 시작" hands `CexStartRequest` to the app, which opens the ordinary hire sheet in its exchange mode (`src/HireSheet.tsx`: the exchange's lines in place of the vault's, the budget inside the wallet's daily exchange limit, always on auto, and no hire where this server runs no auto agents); confirming hires it through the app's one `hireAgent` with `venue: 'cex'`. Two-sided arbitrage and the carry: an amount, a preview that says exactly what would be sent (the preview is the single-use ticket), one Confirm, and the result in plain words for every way it can end; an outcome the exchange did not report is shown as not confirmed, with what to look up there. The carry shows only where the perpetual's switch is on, and offers "닫기" when Moa has one open. The wallet's exchange order record (`GET /api/cex/orders`) opens from the same step. Every kind of refusal has one sentence in each language (`cwWhy` in `src/i18n.ts`; a test fails for a kind without one). Afterwards an agent hired on the exchange carries a CEX tag in every list, is left out of what the vault is asked to hold, and the runner panel says why it rests when exchange trading is off. `?cexstart=arb2:ETH` shows the flow alone on a page, for its screen tests. |
| My agents under the chart | `src/MineDock.tsx`, `src/MineEmpty.tsx`, `src/mineFeed.ts` | A small portfolio in three zones: the ring with the total in its centre, spent of budget, the coins bought against the USDT in the vault, and (first) the warning when the budgets ask for more than the vault holds; one row per agent with its state, money, result and edit, pause, delete, and the chart button when its record holds a trade; and what happened, newest first, from the agents' own logs and the runner's last look at each agent on auto, with the transaction link for a real fill and when the runner looks next. An agent with no event is said to have done nothing yet; nothing is made up. Side by side from a 1180px panel, the agents and the feed sharing a column from 640px, one column on a phone. Every figure comes from the functions the My agents page uses (`src/portfolio.ts`), so the two agree. With no agent: Moa's default for the coin on screen ready to start, the way to the list, and three true things; separate screens for demo, not logged in, loading (the tab's own shape) and a vault that could not be read (said so, with retry, never a zero). Whenever there is no vault (demo, not logged in, the vault being made) the tab with agents wears the 데모 badge and "주문은 어디에도 보내지 않아요", and the ring is labelled 예산. |
| Runner status | `server/autoRunner.ts`, `src/RunnerPanel.tsx` | `GET /api/auto/status`: whether the auto runner is alive, its last and next check, how long the last check took (`lastPassMs`), whether one is under way (`runningSince`), and errors, for anyone; each agent's last decision and reason only for its own logged-in wallet. Shown on My agents, in the vault view and in the My agents tab under the chart, all from one shared 30-second reader (`useRunnerStatus`). |
| Chat orders and vault changes | `src/chatOrders.ts`, `POST /api/moa/propose` | "BTC 1달러 사줘" becomes a proposed order with a one-time ticket, run only from the card's Confirm. "하루 한도 30달러로", "손절 10%로", "잠가줘" become a card the owner's wallet signs (`setLimits` / `setStopLoss` / `setPaused`); Moa never signs. Works without the AI. |
| My agents in the chat | `src/chatAgents.ts`, `src/MineCards.tsx`, `server/moaTools.ts`, `src/hireSteps.ts` | "내 에이전트 어때?" shows one card: every hired agent (state, spent of budget, value now, profit or loss), the total and what the vault holds, from the same functions My agents uses (`src/portfolio.ts`). "든든 바구니 예산을 50달러로", "듀얼 멈춰", "다시 켜줘", "듀얼 삭제해줘" become a card with before → after and one Confirm, which calls what the buttons on My agents call (`applyChange` in `src/App.tsx`); nothing here sends a trade, and deleting sells nothing. Every change is checked by code (`checkChange`): on the server when the AI asks for it, and in the browser on the card and on Confirm. The hired agents live in the browser (the server has only the ones on auto), so the browser sends a compact summary with each question and the AI's tools (`get_my_agents`, `propose_agent_change`, `propose_agent_on_coin`, `propose_vault_change`) answer from it; that is true in the demo and for a logged-in wallet alike. How often an agent trades can change only for a plan made in the chat (hour, day, week); market agents decide on their own candles and the chat says so. Another coin is a new hire through the hire sheet. The vault's stop-loss, limits and lock stay the owner's wallet's: the chat opens the card the wallet signs. Amounts a version-3 vault also keeps on chain open the hire sheet instead of being saved from the chat. Works without the AI (a fixed reader, `readAgentAsk`). |
| Moa (chat) | `server/moaAgent.ts`, `src/MoaFeed.tsx` | Claude through the Anthropic API, with tools to read the market, recommend an agent, draft a plan, set a liquidity plan, read Moa AI's decisions, see the user's hired agents and propose a change to one, and propose a trade.
 A proposed trade runs only from the card's Confirm button, which carries a one-time signed ticket for that wallet and that exact order. Answers stream; on timeout the browser answers with the on-device parser, marked offline. |
| Liquidity on HSKSwap | `src/lp.ts`, `src/LpStudio.tsx`, `src/LpBlocks.tsx`, `src/lpStrategies.ts`, `src/lpAmount.ts` | Liquidity in blocks: each block is one Uniswap V3 position through HSKSwap's own position manager (`0xDF0A9b83…0cad5`), all minted in one transaction from the user's wallet after exact-amount approvals. Six ready-made strategies (no past or expected returns shown), three plain questions, or a block-by-block editor. Positions can be collected or removed. |
| Arbitrage tab | `src/spread.ts`, `src/SpreadPanel.tsx`, `server/spreadStore.ts`, `src/carry.ts`, `src/cex.ts` (funding), `src/cexStart.tsx` | Three strategies on the gap between the HSKSwap pool and HashKey Global (Gate as fallback), one card each. **1. Buy low, sell back** (on HSKSwap) works today from the vault: the card shows the gap now and, for $10 / $50 / $100 (never more than the vault allows per trade), what a round trip costs and what is left if the pool comes back to its usual gap (`usualTrip`), with the pool's usual gap and how often its price moved in the last 24 hours beside it, and hires the spread hunter. Each pool keeps a steady gap to the exchange (its median over days: BTC about −0.5%, ETH +0.4%, HSK −0.55%), so every gap is read against that usual gap (`usualGap`: the median of the records of the 3 days before, from at least 12 records; unknown is said, never taken as zero). The hunter can be hired once a day of records exists, even with no buy in them (the hire sheet then asks for the same explicit tick as a lab agent, `needsLabConfirm`); it buys only when the pool is cheaper than usual by more than a round trip, on a pool the record has seen close such a discount and whose price changed in at least 3 records in the last day (`poolMoves`; a pool nobody trades cannot close one), and sells when the pool is back at its usual gap from the exchange price it bought against (the discount less the round trip: the gain the card promised), when the gap is back to usual with the pool above its buy, after 3 days, or at −5%. The card's "left if it returns to usual" is labelled as conditional and is never green. A hire never joins a hold half-way (`hunterIn` in `src/runner.ts`): it waits for the record's next buy. On auto the server's runner reads the hunter's signal from the server's own gap record on every pass (never from the ten-minute signal cache). **2. Both sides at once** and **3. Collect funding** need exchange orders, which are off unless the server's owner switched them on (each card's state line says which, from the one read of the server's switch): the cards show the live numbers (net per $100 if the other side could be sold on the exchange now, labelled so; HashKey's perpetual funding rate now and the average of its last 100 settlements per day, per year and per $1,000 in neutral ink, a rate below zero shown as a cost, and "본전까지 약 N일": the pool's round trip at $1,000 ÷ the funding per day, `breakEvenDays` in `src/carry.ts`), say that no exchange order is sent yet, and hand over to the exchange start flow (`startCex` in `src/cexStart.tsx`). Under the cards: the gap recorded every 5 minutes for 14 days (`/api/spread`) against the vault's own round trip at $100 around the pool's usual gap, with a footer counting the records where the pool was cheaper than usual by more than that round trip (`vaultStats`; the cross-venue band of `gapStats` counts gaps the vault cannot trade), and the last 100 funding settlements per perpetual. Moa's `get_spread` tool carries the same gap and funding numbers. `contracts/scripts/hunter-fork-test.mjs` walks a hired hunter on auto through a buy and a sell from a version-3 vault on a fork. |
| HSK on-chain watch | `src/onchain.ts`, `src/OnchainPanel.tsx`, `server/onchainStore.ts` | The server reads the WHSK/USDT pool's Swap logs from HSK Chain and the liquidity within ±2%; `/api/onchain`. The newest blocks first, then back to 30 days in chunks of 5,000 blocks, at most 30 log reads a pass and 30 a minute for the whole server (`setLogPace`), each chunk saved as it is read: a failed call costs one chunk and a restart continues. The view is served once a day is read and says how far back it reaches (`read`); new blocks every 10 minutes after that. A watch signal in its own tab and in Moa's market answer, not a hireable agent: 30 days is too short to backtest. |
| Pool depth | `src/dex.ts`, `src/depth.ts` | Read from the pool's price, in-range liquidity and initialized ticks on HSK Chain (chain 177), three Multicall3 requests a pool. At most 4 calls to the node in flight. |
| Heatmap | `src/ChartExtras.tsx`, `server/nanoFrame.ts` | The "Heatmap" switch shows the fire chart of nanotradingclub, a separate project by the same author, in a frame from its development site. The server reads that site's frame headers and links out instead when framing is not allowed. |
| Vault view and trust page | `src/VaultView.tsx`, `src/vaultRead.ts`, `src/Trust.tsx` | `?vault=0x…` shows any vault's holdings, limits, stop-loss and history (HSK Chain RPC + Blockscout, read in the browser) without login. A trade's on-chain note is read back into words (`src/vaultNote.ts`: "BTC 든든 바구니 · 비중 67%로 맞춤 · 자동") with the decision record's hash short and linked. The vault is read in one Multicall3 request, so every number is from one block. `?trust` explains who earns what (no platform fee), custody, and the risks, with live pool depth. |
| Addresses, Back and the trade screen | `src/routes.ts`, `src/backStack.ts`, `src/tradeSel.ts`, `src/chartAxis.ts`, `src/App.tsx`, `src/Trade.tsx` | Every screen has a hash (#trade, #market, #mine, #build); one agent open on the trade screen is `#trade?agent=<id>` (`&side=cex` on the exchange side), so a reload, a link or Forward opens it again. 자세히 from the market opens on the side it was pressed on (DEX strategies on the HSKSwap chart); ✕ and Back return to the market as it was left (tab, coin, filters, scroll). Switching the coin under an open agent opens the same rule on the new coin, or closes the detail (`sameRuleIn`). Back closes an open sheet (every `Modal`, and the chat sheet on a phone) before it moves between screens; moving to another screen on a phone closes the chat sheet. The price axis writes whole dollars grouped above $1,000 and about four significant digits below, nothing under zero, and leaves out a grid label that would sit under a price tag (`axisText`). Prices are drawn at their digits on first paint and roll only when they change. |
| "Can the agent take my money?" | `src/vaultProbe.ts`, `src/VaultProbe.tsx`, `contracts/scripts/probe.mjs` | A button on the vault page that anyone can press, with no wallet. It simulates (`eth_call` only, sender set to the vault's `agent()`; nothing is signed or sent) five things the vault must refuse (the agent withdrawing, buying over the per-trade limit, trading an unlisted coin, buying at half the price floor, a stranger calling `trade`) and one normal $1 buy that should pass, all pinned to one block. Each row shows the contract's own error (`NotOwner()`, `TradeTooLarge(…)`) under a plain sentence. What could not be run is "not tested", never "blocked": a vault with no per-trade limit, an empty vault, an older version without a function (read from the code's selectors, as the executor does), a node that did not answer. A normal buy that fails for an ordinary reason (locked, the day's limit used up, session over) says that reason and is not counted. The same test from the command line: `node --experimental-strip-types contracts/scripts/probe.mjs 0xVAULT`. |
| Block and age of on-chain numbers | `src/ReadStamp.tsx`, `src/readStamp.ts` | One line, "Block 30,775,459 · read 2 min ago", on the vault page, the Arbitrage tab and the on-chain tab. The block rides on the read itself (Multicall3's `getBlockNumber` in the same request; the head the server's log reader reached), never an extra call or a new polling loop. Where the block is not known (an on-chain record written before it was kept) the line gives the time only. |
| Account | `src/account.ts`, `server/session.ts` | Login is one wallet signature (no transaction). The server pays the gas to make the user's vault. |
| Moving to a new vault | `src/move.ts`, `src/MoveVault.tsx`, `server/executor.ts` (`moveStatus`, `upgradeVault`) | Vaults cannot be upgraded. A wallet whose vault an earlier factory made is shown one card with three steps: Moa makes the new vault (`POST /api/vault/upgrade`, no signature), the owner takes everything out of the old one and puts the USDT into the new one (two wallet confirmations when it holds only USDT). The step that is waiting is read from the chain (`GET /api/vault`: `upgrade`, `moved`, `old`), so it survives a closed tab; an old vault that still holds anything stays on screen. Only USDT is moved: a coin sent into a vault has no cost on its books, so the stop-loss would not cover it. The wallet's agents on auto are paused, with the reason, until the owner resumes them. `contracts/MAINNET.md`, *Moving an existing wallet to a new vault*. |

## How agents are scored (and what "beats holding" means)

- **Fills** (`src/fills.ts`): each trade pays, per side, the 0.3% HSKSwap fee, the pool's moving gap to the exchange
  (measured from the pool's own swaps, or a stated 0.5% when there are too few), and price impact from the pool's real
  depth at a $100 budget. The detail view repeats the backtest at $1,000 and $10,000 and flags where impact passes 1%.
  This is the one side-cost function (`sideCost`; `roundTripCost` for a buy and a sell): rule agents pay it on every
  trade, DCA agents on every buy (at the $10 base buy), Moa AI's paper result on every change of share (`paperTrack`, with the coin's own model, `coinFill` in `server/aiStore.ts`),
  and the spread hunter, the arbitrage cards and the funding break-even use it on the pool's own model (`poolOnly`:
  the fee and the impact; they trade on the pool price they read, so the pool's drift is their signal, not a cost).
- **How a number on a card is computed.** "100만원 맡겼다면 → 78만원" (English: $1,000) is the agent's return over the
  period chosen (3 months, 1 year, 3 years: `periodResult`) applied to that stake, rounded as the card shows it; the
  return is the backtest's own equity curve over those days, with every trade costed for a **$100 budget** (`ASSUMED_USD`,
  the hire sheet's default), and each list says so once ("비용은 $100 기준"). It is not costed at 100만원: on the
  BTC and ETH pools (about $900 within 2% of the price on 1 Dec 2026) a bigger budget pays much more price impact, which is why the hire
  sheet rescores the agent at the budget chosen before it is confirmed (`rescoreAt`) and the detail view shows $1,000
  and $10,000. "그냥 보유" under it is the same stake bought on the period's first day and held. A DCA agent's period is
  a fresh DCA started on the period's first day (its own buys in those days, valued at the last close); the lump sum
  under it is the wrong comparison, so its period says what to compare with instead (`vs`: none for plain daily buying,
  plain daily buying of the same days for the tilted ones). The mix's figure adds its parts' amounts (Moa AI at its
  paper result). Every figure is computed on closed daily candles, from the coin's one start date. An in/out agent with
  fewer than 10 buys in its whole record (`fewTrades`) shows its badge in grey with "거래 N번뿐" (the comparison moves to
  its tooltip in a row, and a line says it may be luck elsewhere). The lists come only from the server's cache: while a
  freshly started server is still scoring, the screens say "점수 계산 중" and wait (`cacheOrWait` in
  `src/agentsClient.ts`); the browser never scores a market's list itself (it could not cost price impact the same way).
- **Demo fills.** With no vault, an order the user approves is recorded as a "모의" fill (`paperFill` in `src/runner.ts`)
  at the pool price read then, less the 0.3% fee, so the position and its result show, marked 모의 / demo. Nothing is
  sent; the server never keeps one, and the app drops them once a real vault is connected.
- **Asking first, an in/out agent fills its budget in one yes** (`inOutPer` in `src/hireSteps.ts`: the whole budget, or
  the vault's per-trade limit when smaller); on its own it buys $10 at a time.
- **Three parts of every backtest** (`run` in `src/agents.ts`): the early part; the year that ends three months ago;
  and the last twelfth (about three months of three years), shown on its own in the detail view.
- **One definition of "beats holding"** (`beatsHold`, `holdTest`): over the full window, net of costs, the excess
  over holding clears the luck hurdle (annualised excess Sharpe ≥ √(2·ln 30 / years)), the agent beat holding in at
  least 2 of the 3 twelve-month blocks, and it held the coin at least 25% of the time on average. No agent passes
  today; the lists then show one line saying so.
- **Tiers, not ranks** (`tierOf`): default, ahead (passes the rule above), calmer (`isCalmer`: a worst drop at most
  three quarters of holding's AND an end at least 80% of holding's, while holding the coin at least a quarter of the
  time), classic, lab (hourly and 4-hour agents and the 7/28/91-day
  momentum agent; hired only after an explicit confirmation). Inside a tier: working now first, then the smaller
  worst drop.
- **Cards show money for a period** (`src/Perf.tsx`, `src/vsHold.ts`, `periodResult`): what a stake would be now over
  3 months, 1 year or 3 years, with holding under it. The badge is the difference of the two rounded amounts on screen.
  It is green only when the agent also made money; ahead of holding but still down is grey ("lost $86 less").
- **One line over each list** (`HoldLine`): while no agent passes the rule, it says what the badges show for the period
  on screen, then the rule over the whole record, with the record's real length for a young coin.
- **Moa AI has its own row pinned over the columns under the chart**, at every size (`src/Horizons.tsx`; `columnOf` is null for it): the share
  it holds now, Hire, and that it has no past results; where it is not deciding (no key, switched off) its last
  recorded decision read-only, or one calm line, and no hire button. It sits outside the tiers and is never the recommendation (in the recommended mix it is
  the smallest part); Moa's pick in the chat adds one line that it exists (`src/AiRow.tsx`).
- **Nothing is picked from these backtests.** The label rule reads the whole window; Moa's default was fixed in
  advance, so no data is held back for it.
- No rule's numbers were tuned on this data (published or standard settings); agents users build are flagged as
  possibly tuned by hand.

## Exchange API key (HashKey Global): read-only

A logged-in wallet can connect its own HashKey Global account with an API key (`src/CexConnect.tsx`: step 1 of
starting a strategy on the CEX side under the chart, `src/cexStart.tsx`, and the agent market's CEX side; `?cexcard`
shows it alone). By default this shows the account's balances and nothing else happens: every agent trades on
HSKSwap from the user's vault, and no order goes to the exchange unless the server's owner and then the wallet turn
that on (the next section).

- **This side is read-only.** `server/cexExchange.ts` and `server/cexKeys.ts` can only send a signed `GET` to a path
  on a list that holds one path: `/api/v1/account` (balances). Neither has code that orders, cancels, transfers or
  withdraws; `server/cexExchange.test.ts` checks the requests and the source. Orders are a separate module with its
  own list and its own switches (the next section).
- **Moa cannot check what a key may do.** HashKey Global's API does not report a key's permissions, so the card asks
  for a read-only key and says that Moa cannot verify it. Make the key read-only (and IP-restricted if you can) at the
  exchange.
- **How the key is kept** (`server/cexKeys.ts`): one file, `MOA_DATA_DIR/cex-keys.json`, one record per wallet, each
  sealed with AES-256-GCM under a key derived from the server's session secret (HKDF-SHA256, its own label), with a
  random IV per record and the wallet's address bound into the seal. The secret is never sent back to the browser,
  logged or put in an error; the browser sees the key masked (first 4 and last 4). Disconnect deletes the record.
- **Routes** (all need the wallet session; the key belongs to that wallet): `GET /api/cex/status`,
  `POST /api/cex/connect` (checks the key with the exchange, then keeps it), `POST /api/cex/refresh`,
  `POST /api/cex/disconnect`. Connect tries are rationed per wallet (3 a minute, 30 a day); a call to the exchange
  has an 8-second deadline and is retried once only when the exchange did not answer at all.
- **Environment it depends on:** `MOA_SESSION_SECRET` (or `MOA_AGENT_PRIVATE_KEY`, from which the session secret is
  derived) and `MOA_DATA_DIR`. With neither secret set, the session secret is random per run and the server refuses to
  keep a key (the card says so and its fields are disabled). Changing `MOA_SESSION_SECRET` makes the kept keys
  unreadable: users disconnect and connect again. The server must reach `https://api-glb.hashkey.com`; a key with an
  IP list at the exchange must include the server's outbound address.

## Exchange orders (HashKey Global): built, off, never run against the real exchange

**No order has ever been sent to the real exchange.** There is no working exchange key where this was built, and
none was asked for. Everything below was written from HashKey Global's API documentation and tested against a
stand-in exchange (`server/cexFake.ts`). `/api/cex/status` says so to the app: `tradingVerified: false`,
`tradingVerifiedWhy: "never run against the real exchange"`. Treat it as a beta until someone has run it with a
small real account.

**It is off.** A deploy changes nothing: the server sends no order unless its owner sets `MOA_CEX_TRADING=on`
(exactly that word), and then only for a wallet that turned trading on itself.

What exists (`server/cexOrders.ts` speaks to the exchange; `server/cexTrade.ts` decides who may, how much, and keeps
the record; `src/cexTrade.ts` has the types and the calls; the screens are the start flow, `src/cexStart.tsx` and `src/cexStep.tsx`, and the hire sheet's exchange mode: see "Starting on the exchange" in the table above):

- **One bounded spot order** (`placeSpot`): BTCUSDT, ETHUSDT or HSKUSDT. Never a market order: a LIMIT order with
  `timeInForce=IOC` (fill what fills at once, cancel the rest), priced at most 0.5% past the last price the server
  read itself from the public ticker a moment before, on the symbol's own price and quantity steps (read from the
  exchange's `exchangeInfo`). An order under the exchange's minimum, or that the steps round to zero, is refused
  before anything is sent, with the reason.
- **An agent hired on the exchange**: a hired agent with `venue: 'cex'` (`src/runner.ts`) is run by the server's auto
  runner like any other, but its orders go through `placeSpot` with its owner's key instead of to the vault, with
  the same books. While the server's switch or the wallet's is off, or there is no key, it is skipped and
  `/api/auto/status` says why (`check: { k: 'paused', why: 'cex', cex: 'serverOff' | 'walletOff' | … }`). An order
  whose outcome is unknown pauses the agent until its owner has looked. Its sells never ask for more than the
  account holds. It needs no vault of its own, but the auto runner only runs on a server that can trade vaults (a
  factory and an agent key; the hire sheet says so and hires nothing where it does not). Not there yet: a plan agent's price guards still read the pool
  price; a shared agent's creator fee is a vault mechanism and is not paid on exchange orders.
- **Arbitrage, one shot** (`arbOnce`), only when the HSKSwap pool is the cheaper side: sell the coin on the exchange
  and buy the same amount on HSKSwap from the vault (through `server/executor.ts`, the one vault path). **The
  exchange leg sells coins the account already holds**: Moa moves nothing between the vault and the exchange. The
  exchange leg goes first (it is the one that can come back partly filled or unknown); the vault then buys exactly
  what was sold. If the vault's buy fails, **the sale stands** and the answer says so (`exchangeOnly`, with the
  vault's reason): nothing is ever traded back to undo a leg. If the exchange leg is unknown, the vault does
  nothing. It is refused unless `exchange × (1 − 0.5%) × (1 − taker fee) ÷ (pool × (1 + slip) ÷ (1 − pool fee)) − 1`
  is at least 0.2% (the pool price and its impact at this size come from `src/spread.ts`), and the sale's limit is
  never under what that needs. Not covered: the pool moving between the read and the vault's buy (the vault's own
  price floor still applies), and the taker fee being the assumed 0.1%.
- **Funding carry** (`carryOpen`, `carryClose`), BTC and ETH only (HSK has no perpetual), and only with
  `MOA_CEX_FUTURES=on` as well: buy the coin on HSKSwap from the vault and short the same amount on the perpetual at
  1x, isolated. Before anything is bought, 1x isolated is set **and read back from the exchange**, the futures
  account's free margin is checked (Moa never moves money there) and the size must be at least one contract
  (0.001 coin). The vault buys first; the short follows for what it bought, in whole contracts. If the short does
  not open, the coin stays in the vault unhedged and the answer says so (`vaultOnly`). Closing closes the short first
  (`BUY_CLOSE`, which can only reduce a short, for no more than Moa opened and no more than the exchange says is
  there), then sells the coin. The module has no way to open a long.

The switches and limits, all on the server:

| What | How |
| :--- | :--- |
| The server | `MOA_CEX_TRADING=on`, else nothing is sent. The perpetual also needs `MOA_CEX_FUTURES=on`. Both off by default. |
| The wallet | Off until that wallet turns it on (`POST /api/cex/trading`), which records when. Only where the server is on and a key is connected. Turning it off always works. Disconnecting the key turns it off and forgets the limits. |
| Limits | Per order $50 and per UTC day $100 by default; the wallet can lower them or raise them up to `MOA_CEX_MAX_ORDER_USD` (default 200) and `MOA_CEX_MAX_DAY_USD` (default 500). A number over the maximum is refused, not lowered. What filled counts; an order whose outcome is unknown keeps counting in full; closing a carry counts nothing. |
| The ticket | Each action runs only from a single-use ticket the server signed for that wallet and that order (`POST /api/cex/propose`), valid five minutes: the same kind as the vault's chat orders, with its own label, so neither works in the other's place. |
| One at a time | While one of a wallet's orders is under way, another is refused (`inFlight`), not queued. |
| The record | `MOA_DATA_DIR/cex-trading.json`, no secret in it: every attempt with its client order id (made by the server before sending), time, symbol, side, size, limit price, the exchange's order id and status, what filled and at what average price, a fee only if the exchange's answer carried one, or the kind of refusal. Served to its wallet at `GET /api/cex/orders`. If the file cannot be read at start, trading stays off and the file is left alone. |

An order is sent **once**. When the answer is lost (no reply, a timeout, an HTTP 5xx, an error code that leaves it
open) it is never sent again: it is looked up by its client id, four times. What cannot be established is recorded
and reported as `unknown`, never as failed or filled, and the user has to look at the exchange.

What a user's key can reach: the eleven calls on `TRADE_CALLS` in `server/cexOrders.ts` (create, query and cancel for
spot and for the perpetual; set and read the leverage and margin type; read the short position and the futures
balance), the two public reads, and the balance read of the section above. There is no path that withdraws,
transfers between accounts, makes keys or touches sub-accounts anywhere in the code; `server/cexOrders.test.ts`
checks every request and scans the source for it, and shows that each check fails when the source is changed to
break it. **A key that may trade is needed** (the exchange's "TRADE" permission, which, per its documentation, also
covers transfers between sub-accounts: Moa has no such call, but the key could; never enable withdrawal).

Confirmed from the documentation (pages cited in the header of `server/cexOrders.ts`): the signature (its worked
example is reproduced in the test), the spot order create / query / cancel parameters and answers, IOC for limit
orders, the order statuses, the symbol filters, the perpetual's order parameters with the meaning of `SELL_OPEN` and
`BUY_CLOSE` in the page's own words, whole contracts, the leverage / margin type / positions / balance calls, and the
error codes. Seen on the live exchange without a key: the five symbols exist and trade, `HSKUSDT-PERPETUAL` does
not, one contract is 0.001 coin. Seen with a made-up key (two requests in all): both order endpoints answer
`{"code":"0102","msg":"Invalid APIKey"}`.

**Not confirmed** (nothing here was run with a working key): any successful answer of any signed call; whether the
answer to "create" already carries the final status (the code never relies on it); what a look-up of a missing order
answers; which characters a client order id may have (letters and digits are used); the exchange's page on position
modes (it could not be opened; the API reference alone was used); whether a given account may trade the perpetual at
all, and whether its USDT must first be moved to a futures account by the user; the fee (the order answers no longer
report it).

Routes (all but the first need the wallet session; the wallet is always the session's): `GET /api/cex/switch` (public:
the server's two switches and `tradingVerified: false`, nothing about a wallet; every screen words itself by it),
`POST /api/cex/trading {on, maxOrderUsd?, maxDayUsd?}`, `POST /api/cex/propose {kind: 'spot'|'arb'|'carryOpen'|'carryClose', asset, side?, usd?|qty?}`
→ a ticket, then `POST /api/cex/order`, `/api/cex/arb`, `/api/cex/carry/open`, `/api/cex/carry/close` with `{token}`, and
`GET /api/cex/orders`. Tests: `server/cexOrders.test.ts`, `server/cexTrade.test.ts`, and on a local fork with the real
vault path `contracts/scripts/cex-arb-fork-test.mjs` (`npm run test:cex` in `contracts/`; `ANVIL=/path/to/anvil` to
use Foundry's node).

## Moa AI's decisions on HSK Chain

The decisions are kept on the server with a keccak256 hash each. To make the record impossible to rewrite unnoticed,
the server can put each round's hashes on HSK Chain. A round is one closed 4-hour candle: the last decision each coin
recorded for it. A decision that kept the previous share is a decision too.

**The transaction.** From the agent wallet to itself, value 0, no contract. Its input data is the whole record
(104 bytes, format version 1; `src/aiAnchor.ts`):

| Offset | Bytes | Field |
| --- | --- | --- |
| 0 | 4 | tag `0x4d4f4101`: "MOA" in ASCII, then the format version `01` |
| 4 | 4 | the candle's open time, seconds since 1970 UTC, unsigned big-endian (a decision's `candle`) |
| 8 | 32 | the BTC decision's `hash` |
| 40 | 32 | the ETH decision's `hash` |
| 72 | 32 | the HSK decision's `hash` |

**Checking it yourself.** Read `GET /api/ai/decisions?asset=BTC`, `…=ETH`, `…=HSK` (add `&n=200` for more). Each
decision's `hash` is keccak256 of its canonical JSON without the `hash` field (keys sorted; `canonical` in
`src/journal.ts`). `anchors[hash]` names the transaction and block. Take each coin's last decision with the same
`candle`, build the 104 bytes above, and compare them with the transaction's input on the explorer or from any node
(`eth_getTransactionByHash`). The block's time shows the record existed then. The decision log does the same from
the browser: "Check hash" recomputes the hash, then reads the transaction's input and looks for it.

**Limits (it spends the agent wallet's gas).**

- Off unless `MOA_AI_ANCHOR=on`. A deploy changes nothing until that is set.
- One attempt per candle, ever, written to the store before anything is sent; only the last closed candle and the one
  before it are considered, never the older history.
- At most `MOA_AI_ANCHOR_PER_DAY` sends a UTC day (default 8).
- Nothing is sent when the wallet would be left under `MOA_AI_ANCHOR_FLOOR_HSK` (default 2 HSK, so trades keep their
  gas) or when one record would cost more than `MOA_AI_ANCHOR_MAX_FEE_HSK` (default 0.05 HSK).
- No retry. A failed or refused attempt is recorded with its reason; the next round gets its own one attempt.
- The send goes through the executor's one-at-a-time line with the same key as every trade, so nonces never collide.
- The state is public: `anchor` in the feed and in `/api/health` is `off`, `on` or `failing` (with `anchorWhy`).

**Cost, measured on a local fork (29 Nov 2026).** One record uses 25,160 gas. At mainnet's gas price read that day
(500 gwei) that is 0.0126 HSK a record and 0.0755 HSK a day at six a day, including HSK Chain's data fee
(0.000004 HSK a record). `contracts/scripts/anchor-fork-test.mjs` measures it again and prints both figures.

## Contracts on a local fork of mainnet (no real funds)

```bash
cd contracts && npm install && node scripts/compile.cjs
node --experimental-strip-types scripts/fork-test.mjs     # vault and factory checks
node --experimental-strip-types scripts/fee-fork-test.mjs # creator and platform fees, budgets (version 3) and the version-2 path
node --experimental-strip-types scripts/upgrade-fork-test.mjs # moving a wallet from a version-2 vault to a version-3 vault
node --experimental-strip-types scripts/fill-fork-test.mjs # an in/out agent on auto: fills its budget in slices, sells, buys again, the vault's day, a stop-loss and re-arm, a short vault (needs anvil; ANVIL=/path/to/anvil)
node --experimental-strip-types scripts/probe-fork-test.mjs # "can the agent take my money?": the simulations, then the same calls sent for real (ANVIL=/path/to/anvil to use Foundry's anvil)
node --experimental-strip-types scripts/fuzz-fork-test.mjs # random steps against a model of the vault (FUZZ_RUNS, FUZZ_SEED)
sh scripts/foundry-setup.sh && forge test                  # Solidity unit and invariant tests (Foundry), mock pool
node scripts/lp-fork-test.mjs                              # liquidity blocks: mint, earn fees, collect, remove
node --experimental-strip-types scripts/anchor-fork-test.mjs # Moa AI's decisions on chain: anchor, read back, limits, gas (needs anvil; ANVIL=/path/to/anvil)
node --experimental-strip-types scripts/hunter-fork-test.mjs # the spread hunter on auto: hired with no buy in its record, buys and sells through a version-3 vault when the gap record meets its rule (needs anvil)
npx hardhat node --port 8546 &                             # then: node scripts/fork-setup.mjs; cd .. && npx vite --mode fork
```

Mainnet deployment steps: [`contracts/MAINNET.md`](contracts/MAINNET.md). The scripts check every address on-chain,
show the plan and gas first, and ask for a typed word before each transaction. Keys are typed into a hidden prompt
and never stored.

## Deploy

[`DEPLOY.md`](DEPLOY.md) (Render, root directory `hsk-agent`). The service has a persistent disk, so each deploy
takes it offline for a minute or two.
