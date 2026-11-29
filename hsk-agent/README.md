# Moa app: how it works and how to run it

See the [root README](../README.md) for what Moa is, what is on mainnet, and where the code comes from.

## Run

Server-side secrets go in `.env.local` (git-ignored):

```
ANTHROPIC_API_KEY=...            # Moa AI's decisions and Moa's chat; without it Moa AI is off and the chat uses the on-device parser
# optional: MOA_AI_TRADER=off      # switch Moa AI off (it holds its last target; nothing follows it)
# optional: MOA_AI_ANCHOR=on       # record each round of Moa AI's decisions on HSK Chain (off by default; see below)
# optional: real vaults. The factory makes one vault per logged-in wallet; the agent key trades for them.
MOA_FACTORY_ADDRESS=0x...
MOA_AGENT_PRIVATE_KEY=0x...
MOA_RPC_URL=https://mainnet.hsk.xyz
# optional: MOA_DATA_DIR, MOA_SESSION_SECRET, MOA_MAX_VAULTS_PER_DAY
```

```bash
npm install
npm run dev        # http://127.0.0.1:5180
npm test           # rules, backtests, fills, journal, spread, recommendation, runner, sessions, auto runner, sharing, moving vaults, LP math, exchange keys, the chat's agent tools
npm run test:ui    # screen checks: starts the built server in demo mode and runs Playwright (needs Playwright installed)
npm run lint:css   # reports CSS selectors no source file uses
npm run build      # typecheck + production build
npm start          # production server (after build); see DEPLOY.md
```

Without a factory address, or before a wallet logs in, the app is a **demo**: agents ask, nothing is sent.

## Parts

| Part | Files | Notes |
| --- | --- | --- |
| Agents and backtests | `src/agents.ts`, `src/spec.ts`, `src/ruleText.ts` | Each agent is one rule on one coin, scored on 3 years of daily candles (HashKey Global; Gate spot joined in front where HashKey's history is shorter, marked on the chart). Made agents may use 4-hour or hourly candles (1 year / 90 days). Every trade pays the 0.3% pool fee, the pool's gap to the exchange and price impact (`src/fills.ts`, below). |
| Moa AI | `src/aiPilot.ts`, `server/aiPilot.ts`, `server/aiStore.ts`, `src/AiPanel.tsx` | One agent per coin (BTC, ETH, HSK). Once per closed 4-hour candle the server builds a snapshot of numbers and asks Claude for a target share (structured output: target, reason in two languages, signals). Limits in code: clamp 0–1, round to 5%, up at most 25 points per decision and down at most 50 (risk comes off faster than it goes on), a 10-point band, a cool-down; stale data, a failed or late call, a refusal, a cut-off or malformed answer all hold the last target. Each decision records the limits it was made under (`limits`) and the input groups it lacked (`missing`: the pool is read twice, then taken from the server's last recorded gap with its age, else named as missing; the same for the HSK flow). A failed call records its kind, the feed says `trouble`, and `/api/health` says `ai: failing` (`server/aiHealth.ts`). Decisions are stored with a keccak256 hash in `MOA_DATA_DIR/ai-decisions.json` and served at `GET /api/ai/decisions?asset=`; the chat has a `get_ai_decision` tool. Orders use the weight path every research agent uses (budget, band, the vault's limits). No backtest: a paper result from the first decision, and a scorecard that grades every decision (kept ones too) against holding, at the next decision and 24 hours later (`gradeAll`; `scoreNext`/`gradesNext` and `score`/`grades` in the feed). |
| Moa AI's decisions on chain | `src/aiAnchor.ts`, `server/aiAnchor.ts`, `server/executor.ts` (`sendAnchor`) | Off unless `MOA_AI_ANCHOR=on`. After each round (every coin decided for a closed 4-hour candle, kept shares included) the agent wallet sends one transaction to itself, value 0, whose input is the candle time and the three decision hashes. The feed names the transaction per decision (`anchors`) and the state (`anchor`: off, on, failing with the reason); `/api/health` says the same. The decision log links each anchored decision to the explorer, and "Check hash" then reads the transaction's input from the chain and compares. Format, limits and cost: *Moa AI's decisions on HSK Chain* below. |
| Real trades on the chart | `src/realFills.ts`, `src/chartMarks.ts`, `src/Trade.tsx`, `src/ChartExtras.tsx` (`FillSwitch`) | The user's own hired agents' fills, from the record this browser keeps (and the server sends back for agents on auto), drawn on the coin's chart: ▲ under the bar for a buy, ▼ over it for a sell, in the agent's colour, joined into one dot with a count when crowded (the same grouping as the backtest's marks). A press opens what was traded, when, and the transaction. In demo mode nothing is sent: the orders the user approved are drawn hollow, marked as demo, with no link. Nothing is drawn that the record does not hold. The "My trades" switch in the chart's controls turns them off; a row on My agents opens the chart at that agent's last trade. Not drawn while a backtest is on the candles. |
| Agent market | `src/Agents.tsx`, `src/MarketCard.tsx`, `src/CexConnect.tsx` | One page. A switch at the top, "DEX 전략 \| CEX 전략": DEX is every agent there is (`tradesOn` in `src/agents.ts` says where an agent trades; today always HSKSwap from the user's vault); CEX holds only the card that connects an exchange API key and one line that exchange orders are not sent yet. On the DEX side: one coin and one period for the page, the coin's default as the large card with the line about holding over it, Moa AI beside it under its own heading, then the tiers as a grid of one card (mark, name, one line, the money with holding under it, a curve, Details and Hire), the classics and the lab folded (the lab's warning on the fold), and last the agents people shared. Each agent appears once. Green is only money above what was put in; nothing on a card is red. |
| Recommendation | `src/recommend.ts` | A fixed rule, no model. 1. Agents that can trade on HSKSwap, for the coin asked about. 2. The coin's default, chosen in advance from the literature: the basket (half held, half × the share of positive 3/6/12-month returns, read monthly) on BTC and ETH, daily buying on HSK. 3. If already hired, the next in list order within the user's risk level. Lab agents are never recommended. |
| Agent list cache | `server/agentCache.ts`, `src/agentWire.ts`, `src/agentsClient.ts` | The server scores every agent every 5 minutes and serves the lists at `GET /api/agents` with the time they were scored; the browser shows "as of N min ago" and scores the list itself only if the server does not answer in 8 seconds. A user's own made agents are always scored in the browser. |
| Making an agent | `src/Builder.tsx`, `src/madeStore.ts` | The rule is data ("this is above/below that"), read by one interpreter that decides on past candles only, long only. A sentence reader with fixed patterns (no model) can start one. |
| Research-based agents | `src/agents.ts`, `src/quantText.ts`, `src/shortText.ts` | Volatility-targeted holding, a Donchian ensemble, multi-horizon momentum, core plus trend, a moving-average ensemble, a breakout with a 3×ATR trailing stop, and that stop added to Turtle/Donchian, with published parameters and the paper cited on each. These hold a share of their budget and rebalance when the target moves past a band (10–15 points); a buy never goes past the agent's budget or the vault's per-trade limit. Short-term versions run on 1h/4h candles and are labelled as Moa's versions with no published test. |
| Sharing | `src/share.ts`, `src/Shared.tsx`, `server/shareStore.ts` | A made agent can be published with a link and a creator fee (0–1%). A fee can be asked only where the server's current factory makes version-3 vaults, which can pay it (`creatorFees` in `/api/terms`); otherwise the picker is not shown and the server refuses a fee. The server stores the rule (checked with the same validator), the name, the creator's wallet from the login session, the fee and a real hire count, in `MOA_DATA_DIR/shared.json`. Limits: 40-character names, 10 live and 50 total shares per wallet. |
| Hiring and running | `src/HireSheet.tsx`, `src/runner.ts`, `server/autoRunner.ts` | **Asks first:** each order waits for the user's OK while the app is open. **On its own:** the server checks every 5 minutes, on the agent's own candle interval, and sends orders inside the agent's budget and the vault's limits. A check reads every vault side by side in one Multicall3 request (five reads a vault); every market read has a deadline and one agent's signal may take 30 seconds at most, so a node that stops answering costs a check seconds, not the whole interval. |
| Vault and execution | `contracts/src/MoaVault.sol`, `contracts/src/MoaVaultFactory.sol`, `server/executor.ts` | One vault per user. Only the owner withdraws. The agent key may only `trade` (USDT ↔ WHSK/WETH/WBTC on HSKSwap) and `stopOut`. Per-trade and per-day limits, and a worst accepted price. Version 3 (factory on mainnet since 28 Nov 2026; `contracts/MAINNET.md`, *Version 3 hardening*): a price floor from the pool's 10-minute average; vaults start with $50 per trade, $100 a day and a 15% stop-loss the owner can change; the agent key works only inside a **session** the owner sets per vault (until a date, on chosen coins, at most so much per buy) and can revoke; optional on-chain budgets per hired agent; a factory guardian that can halt agent trading everywhere (never funds); creator fees approved per hired agent (at most 1%); a platform-fee switch that is 0 and can never exceed 0.2%. The executor reads each vault's version and session and never sends a call the vault lacks or a trade its session does not cover. Anyone may trigger a due stop-loss, which is refused while the pool price is away from its 10-minute average. Orders go only to the logged-in wallet's vault. |
| Under the chart | `src/Dock.tsx`, `src/Venues.tsx`, `src/MineDock.tsx`, `src/RemoveAgent.tsx`, `src/CexConnect.tsx` | The Agents tab starts with a two-option switch, DEX strategies / CEX strategies, by where an agent trades (`tradesOn` in `src/agents.ts`; every rule has an answer and a test fails for one without). DEX is everything Moa has: it trades on HSKSwap from the vault. Top to bottom: Moa AI and Moa's default (side by side on a wide panel), one line on how to read the badges, the tiers, then the pool's own strategies (the spread hunter, which leads to the Spread tab, and the liquidity strategies, which open the studio). Every agent is one card of the same shape. CEX is the card that connects a HashKey Global API key and a plain statement of what works and what does not: no order is sent to the exchange and no agent is listed there. My agents is the total first, a warning with what to do when the budgets ask for more than the vault holds, then one card per agent with edit, pause and delete. Deleting asks once, in the same confirmation everywhere (`RemoveProvider`), and says that it sells nothing. |
| Runner status | `server/autoRunner.ts`, `src/RunnerPanel.tsx` | `GET /api/auto/status`: whether the auto runner is alive, its last and next check, how long the last check took (`lastPassMs`), whether one is under way (`runningSince`), and errors, for anyone; each agent's last decision and reason only for its own logged-in wallet. Shown on My agents and in the vault view. |
| Chat orders and vault changes | `src/chatOrders.ts`, `POST /api/moa/propose` | "BTC 1달러 사줘" becomes a proposed order with a one-time ticket, run only from the card's Confirm. "하루 한도 30달러로", "손절 10%로", "잠가줘" become a card the owner's wallet signs (`setLimits` / `setStopLoss` / `setPaused`); Moa never signs. Works without the AI. |
| My agents in the chat | `src/chatAgents.ts`, `src/MineCards.tsx`, `server/moaTools.ts`, `src/hireSteps.ts` | "내 에이전트 어때?" shows one card: every hired agent (state, spent of budget, value now, profit or loss), the total and what the vault holds, from the same functions My agents uses (`src/portfolio.ts`). "든든 바구니 예산을 50달러로", "듀얼 멈춰", "다시 켜줘", "듀얼 삭제해줘" become a card with before → after and one Confirm, which calls what the buttons on My agents call (`applyChange` in `src/App.tsx`); nothing here sends a trade, and deleting sells nothing. Every change is checked by code (`checkChange`): on the server when the AI asks for it, and in the browser on the card and on Confirm. The hired agents live in the browser (the server has only the ones on auto), so the browser sends a compact summary with each question and the AI's tools (`get_my_agents`, `propose_agent_change`, `propose_agent_on_coin`, `propose_vault_change`) answer from it; that is true in the demo and for a logged-in wallet alike. How often an agent trades can change only for a plan made in the chat (hour, day, week); market agents decide on their own candles and the chat says so. Another coin is a new hire through the hire sheet. The vault's stop-loss, limits and lock stay the owner's wallet's: the chat opens the card the wallet signs. Amounts a version-3 vault also keeps on chain open the hire sheet instead of being saved from the chat. Works without the AI (a fixed reader, `readAgentAsk`). |
| Moa (chat) | `server/moaAgent.ts`, `src/MoaFeed.tsx` | Claude through the Anthropic API, with tools to read the market, recommend an agent, draft a plan, set a liquidity plan, read Moa AI's decisions, see the user's hired agents and propose a change to one, and propose a trade.
 A proposed trade runs only from the card's Confirm button, which carries a one-time signed ticket for that wallet and that exact order. Answers stream; on timeout the browser answers with the on-device parser, marked offline. |
| Liquidity on HSKSwap | `src/lp.ts`, `src/LpStudio.tsx`, `src/LpBlocks.tsx`, `src/lpStrategies.ts`, `src/lpAmount.ts` | Liquidity in blocks: each block is one Uniswap V3 position through HSKSwap's own position manager (`0xDF0A9b83…0cad5`), all minted in one transaction from the user's wallet after exact-amount approvals. Six ready-made strategies (no past or expected returns shown), three plain questions, or a block-by-block editor. Positions can be collected or removed. |
| Spread | `src/spread.ts`, `src/SpreadPanel.tsx`, `server/spreadStore.ts` | Pool price vs HashKey Global (Gate as fallback): gross gap, net after the pool fee, an assumed 0.1% exchange fee and price impact, break-even size. The server records the gap every 5 minutes for 14 days (`/api/spread`); Moa has a `get_spread` tool. The spread hunter agent trades on HSKSwap only. |
| HSK on-chain watch | `src/onchain.ts`, `src/OnchainPanel.tsx`, `server/onchainStore.ts` | The server reads the WHSK/USDT pool's Swap logs from HSK Chain and the liquidity within ±2%; `/api/onchain`. The newest blocks first, then back to 30 days in chunks of 5,000 blocks, at most 30 log reads a pass and 30 a minute for the whole server (`setLogPace`), each chunk saved as it is read: a failed call costs one chunk and a restart continues. The view is served once a day is read and says how far back it reaches (`read`); new blocks every 10 minutes after that. A watch signal in its own tab and in Moa's market answer, not a hireable agent: 30 days is too short to backtest. |
| Pool depth | `src/dex.ts`, `src/depth.ts` | Read from the pool's price, in-range liquidity and initialized ticks on HSK Chain (chain 177), three Multicall3 requests a pool. At most 4 calls to the node in flight. |
| Heatmap | `src/ChartExtras.tsx`, `server/nanoFrame.ts` | The "Heatmap" switch shows the fire chart of nanotradingclub, a separate project by the same author, in a frame from its development site. The server reads that site's frame headers and links out instead when framing is not allowed. |
| Vault view and trust page | `src/VaultView.tsx`, `src/vaultRead.ts`, `src/Trust.tsx` | `?vault=0x…` shows any vault's holdings, limits, stop-loss and history (HSK Chain RPC + Blockscout, read in the browser) without login. The vault is read in one Multicall3 request, so every number is from one block. `?trust` explains who earns what (no platform fee), custody, and the risks, with live pool depth. |
| "Can the agent take my money?" | `src/vaultProbe.ts`, `src/VaultProbe.tsx`, `contracts/scripts/probe.mjs` | A button on the vault page that anyone can press, with no wallet. It simulates (`eth_call` only, sender set to the vault's `agent()`; nothing is signed or sent) five things the vault must refuse (the agent withdrawing, buying over the per-trade limit, trading an unlisted coin, buying at half the price floor, a stranger calling `trade`) and one normal $1 buy that should pass, all pinned to one block. Each row shows the contract's own error (`NotOwner()`, `TradeTooLarge(…)`) under a plain sentence. What could not be run is "not tested", never "blocked": a vault with no per-trade limit, an empty vault, an older version without a function (read from the code's selectors, as the executor does), a node that did not answer. A normal buy that fails for an ordinary reason (locked, the day's limit used up, session over) says that reason and is not counted. The same test from the command line: `node --experimental-strip-types contracts/scripts/probe.mjs 0xVAULT`. |
| Block and age of on-chain numbers | `src/ReadStamp.tsx`, `src/readStamp.ts` | One line, "Block 30,775,459 · read 2 min ago", on the vault page, the spread tab and the on-chain tab. The block rides on the read itself (Multicall3's `getBlockNumber` in the same request; the head the server's log reader reached), never an extra call or a new polling loop. Where the block is not known (an on-chain record written before it was kept) the line gives the time only. |
| Account | `src/account.ts`, `server/session.ts` | Login is one wallet signature (no transaction). The server pays the gas to make the user's vault. |
| Moving to a new vault | `src/move.ts`, `src/MoveVault.tsx`, `server/executor.ts` (`moveStatus`, `upgradeVault`) | Vaults cannot be upgraded. A wallet whose vault an earlier factory made is shown one card with three steps: Moa makes the new vault (`POST /api/vault/upgrade`, no signature), the owner takes everything out of the old one and puts the USDT into the new one (two wallet confirmations when it holds only USDT). The step that is waiting is read from the chain (`GET /api/vault`: `upgrade`, `moved`, `old`), so it survives a closed tab; an old vault that still holds anything stays on screen. Only USDT is moved: a coin sent into a vault has no cost on its books, so the stop-loss would not cover it. The wallet's agents on auto are paused, with the reason, until the owner resumes them. `contracts/MAINNET.md`, *Moving an existing wallet to a new vault*. |

## How agents are scored (and what "beats holding" means)

- **Fills** (`src/fills.ts`): each trade pays, per side, the 0.3% HSKSwap fee, the pool's moving gap to the exchange
  (measured from the pool's own swaps, or a stated 0.5% when there are too few), and price impact from the pool's real
  depth at a $100 budget. The detail view repeats the backtest at $1,000 and $10,000 and flags where impact passes 1%.
- **Three parts of every backtest** (`run` in `src/agents.ts`): the early part; the year that ends three months ago;
  and the last twelfth (about three months of three years), shown on its own in the detail view.
- **One definition of "beats holding"** (`beatsHold`, `holdTest`): over the full window, net of costs, the excess
  over holding clears the luck hurdle (annualised excess Sharpe ≥ √(2·ln 30 / years)), the agent beat holding in at
  least 2 of the 3 twelve-month blocks, and it held the coin at least 25% of the time on average. No agent passes
  today; the lists then show one line saying so.
- **Tiers, not ranks** (`tierOf`): default, ahead (passes the rule above), calmer (a smaller worst drop than holding
  while holding the coin at least a quarter of the time), classic, lab (hourly and 4-hour agents and the 7/28/91-day
  momentum agent; hired only after an explicit confirmation). Inside a tier: working now first, then the smaller
  worst drop.
- **Cards show money for a period** (`src/Perf.tsx`, `src/vsHold.ts`, `periodResult`): what a stake would be now over
  3 months, 1 year or 3 years, with holding under it. The badge is the difference of the two rounded amounts on screen.
  It is green only when the agent also made money; ahead of holding but still down is grey ("lost $86 less").
- **One line over each list** (`HoldLine`): while no agent passes the rule, it says what the badges show for the period
  on screen, then the rule over the whole record, with the record's real length for a young coin.
- **Moa AI leads the list under the chart** (`src/AiRow.tsx`): what it is, the share it holds now, Hire, and that it
  has no past results. It sits outside the tiers and is never the recommendation; Moa's pick in the chat adds one
  line that it exists.
- **Nothing is picked from these backtests.** The label rule reads the whole window; Moa's default was fixed in
  advance, so no data is held back for it.
- No rule's numbers were tuned on this data (published or standard settings); agents users build are flagged as
  possibly tuned by hand.

## Exchange API key (HashKey Global): read-only

A logged-in wallet can connect its own HashKey Global account with an API key (`src/CexConnect.tsx`, the card on the
exchange side of the lists; `?cexcard` shows it alone). Today this shows the account's balances. Moa places no order
on the exchange: every agent trades on HSKSwap from the user's vault.

- **Only read-only calls exist.** `server/cexExchange.ts` is the one place a user's key is sent anywhere, and it can
  only send a signed `GET` to a path on its list, which holds one path: `/api/v1/account` (balances). There is no code
  that orders, cancels, transfers or withdraws; `server/cexExchange.test.ts` checks the requests and the source.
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
node --experimental-strip-types scripts/probe-fork-test.mjs # "can the agent take my money?": the simulations, then the same calls sent for real (ANVIL=/path/to/anvil to use Foundry's anvil)
node --experimental-strip-types scripts/fuzz-fork-test.mjs # random steps against a model of the vault (FUZZ_RUNS, FUZZ_SEED)
sh scripts/foundry-setup.sh && forge test                  # Solidity unit and invariant tests (Foundry), mock pool
node scripts/lp-fork-test.mjs                              # liquidity blocks: mint, earn fees, collect, remove
node --experimental-strip-types scripts/anchor-fork-test.mjs # Moa AI's decisions on chain: anchor, read back, limits, gas (needs anvil; ANVIL=/path/to/anvil)
npx hardhat node --port 8546 &                             # then: node scripts/fork-setup.mjs; cd .. && npx vite --mode fork
```

Mainnet deployment steps: [`contracts/MAINNET.md`](contracts/MAINNET.md). The scripts check every address on-chain,
show the plan and gas first, and ask for a typed word before each transaction. Keys are typed into a hidden prompt
and never stored.

## Deploy

[`DEPLOY.md`](DEPLOY.md) (Render, root directory `hsk-agent`). The service has a persistent disk, so each deploy
takes it offline for a minute or two.
