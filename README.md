# Moa: AI trading agents for beginners, on HSK Chain

Moa is an entry for the **HSK Chain Horizon Hackathon · Seoul, Track 1 (AI Agent Trading)**.

Moa lets people who have never traded do three things:
- give a trading agent a small amount of money and let it work;
- see in plain words what that agent does;
- stop it or take the money out at any time.

Every agent follows one fixed rule on one coin. It trades on HSKSwap from **the user's own vault**: a contract on
HSK Chain that only the user can withdraw from, with the limits and stop-loss its owner sets enforced on-chain. (A new
vault starts with $50 per trade, $100 a day and a 15% stop-loss; the first vaults, version 2, have none until their
owner sets them. The one funded vault today is a version-3 vault, with limits its owner lowered further.)

**Live app:** https://grabitmoa.onrender.com · any vault, read-only, no login: `https://grabitmoa.onrender.com/?vault=<address>`
(`?vault` alone lists every vault the factories made) · how Moa earns and its risks: `?trust`

Log in with a wallet on HSK Chain. Without one, the whole app works as a demo that sends nothing.

한국어: [README.ko.md](README.ko.md)

## Status (1 Dec 2026)

| Part | State |
| --- | --- |
| Live app, demo mode and wallet login | running |
| Vault factory version 3 on HSK Chain mainnet, source published | deployed 28 Nov |
| Moa AI decision record, public | one decision per coin every 4 hours since 28 Nov. The calls failed for most of 28 Nov (API credit) and each failure is recorded as "kept"; working again on 29 Nov |
| Each AI decision graded against holding, public | in the app's decision log: at the next decision (grades since 28 Nov) and a day later (grades since 29 Nov) |
| An agent trading on its own on mainnet | done 29 Nov: the default basket, hired on auto, bought $3.33 of WBTC from a version-3 vault ([tx](https://hsk.blockscout.com/tx/0xcc31638692e0acfdebdf72b2c595f08fd9b000974745fb62b0ece53da7d161cc)) |
| A vault's guards, tested by anyone | on the public vault page: six simulated calls as the agent key, five refused by the contract, one normal trade passes (results below) |
| Moa AI's decision hashes on HSK Chain | built and tested on a fork; **not switched on yet on mainnet** (`MOA_AI_ANCHOR=on`) |
| Trading on the HashKey exchange ("CEX 전략") | built and **switched off**: bounded orders with the user's own API key exist behind a server switch and a per-wallet switch with limits; **never run against the real exchange** (tested against a stand-in only). With the switches off, which is how the live app runs, a key shows the exchange balance and no order is sent |
| A stop-loss on mainnet | **not done yet** (fork only) |
| A liquidity supply on mainnet | **not done yet** (fork only) |
| A version-3 vault holding money | done 29 Nov: [`0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6`](https://grabitmoa.onrender.com/?vault=0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6), 29 USDT deposited, stop-loss 10% and limits $2 per trade and $2 a day (set by its owner; lowered from $5 on 30 Nov, [tx](https://hsk.blockscout.com/tx/0xfc5201b38adf02a1eb655b968a0ebd261e1658209291da75ee5125b7326b18a7)) |
| Demo video | **not done yet** |
| Audit | **none**; the contracts are open and unaudited |

## What Track 1 asks for, and where to see it

The track's own words are in the left column (from the hackathon page).

| The track asks for | In Moa | Where |
| --- | --- | --- |
| "automated trading on a decentralized exchange such as HSKSwap" | Agents trade on HSKSwap from the user's own vault | `hsk-agent/contracts/src/MoaVault.sol`, `hsk-agent/server/executor.ts`; on mainnet: a $1 trade from the chat and the default basket's own $3.33 trade on auto (table below) |
| "monitor markets" | The server reads HashKey Global candles and the three HSKSwap pools, and records the gap between them every 5 minutes | `hsk-agent/src/cex.ts`, `src/dex.ts`, the Arbitrage tab |
| "analyze on-chain data" | The on-chain tab reads the pools' swaps (who bought, who sold, how much); Moa AI's snapshot carries the pool gap and HSK's flow when they could be read | `hsk-agent/server/onchainStore.ts`, Trade → On-chain |
| "identify signals" | Rule agents with published parameters, and Moa AI: a model that sets a share every 4 hours | `hsk-agent/src/agents.ts`, `src/aiPilot.ts`; `/api/ai/decisions?asset=BTC` |
| "execute orders autonomously" | An agent hired to "run on its own" trades from the server inside its budget and the vault's limits | `hsk-agent/server/autoRunner.ts`; first trade on mainnet 29 Nov ([tx](https://hsk.blockscout.com/tx/0xcc31638692e0acfdebdf72b2c595f08fd9b000974745fb62b0ece53da7d161cc)) |
| "arbitrage and spread opportunities in real time" | The Arbitrage tab: pool against exchange, net of fees and price impact, with the break-even size; a spread-hunter agent | `hsk-agent/src/spread.ts`. Moving money between venues is not modelled, and the app says so |
| "sustained profitability" | Not claimed. After real costs no agent here clearly beat holding over three years, and the app shows that instead of a winner | "Honest numbers" below; `hsk-agent/research/` |
| "strict risk controls and stop-loss rules" | Enforced by the vault contract: per-trade and daily limits, listed coins only, a price floor, a stop-loss anyone can trigger, no withdrawal by the agent | `MoaVault.sol`; fork tests 69 + 51 + 53, Foundry 20; **a stop-loss on mainnet not done yet** |
| "a conversational interface … positions and profit and loss in real time … adjust position size, trade frequency, risk appetite and target assets" | Moa sits on every screen: it explains the market and the spread, recommends an agent, and proposes an order or a plan that runs only from its Confirm button. Asked "how are my agents?", it shows each agent's state, money spent, value now and profit or loss, and what the vault holds. Asked to change one (budget, amount per buy, pause, resume, delete, the same agent on another coin), it shows the change as before → after and applies it on Confirm; the vault's own limits and stop-loss stay wallet-signed | `hsk-agent/src/MoaFeed.tsx`, `src/chatAgents.ts`, `server/moaTools.ts`, My agents |

## Official HSK products used

Each row was checked against HSK Chain mainnet on 28 Nov 2026 (block 30,775,459).

| Product | What Moa uses it for | Address / endpoint | Checked |
| --- | --- | --- | --- |
| HSK Chain mainnet RPC | every read and every transaction | `https://mainnet.hsk.xyz` | `eth_chainId` = 177 |
| HSKSwap SwapRouter02 | the only contract a vault may trade through | `0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3` | `WETH9()` is WHSK; `factory()` is the factory below |
| HSKSwap factory | finding the pools | `0x972cA9D1662F5e029cD18327D29026532E84c742` | `getPool(coin, USDT, 3000)` returns the three pools below |
| HSKSwap pools, 0.30% | prices, depth, swaps, the 10-minute average the vault's price floor reads | WHSK/USDT `0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC` · WETH/USDT `0xb92b79ed6b370D5cFee2E14B1D0983C258304C16` · WBTC/USDT `0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A` | `fee()` = 3000 on each |
| HSKSwap position manager | liquidity supply (the DEX tab) | `0xDF0A9b833Db0E4CeEa103A4408f3B68e7FC0cad5` | `factory()` is the factory above |
| Tokens | what vaults hold | USDT `0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029` · WHSK `0xB210D2120d57b758EE163cFfb43e73728c471Cf1` · WETH `0xefd4bC9afD210517803f293ABABd701CaeeCdfd0` · WBTC `0x6119ca49a79f5825c8b345f8d7ac36b272565b14` | `symbol()` and `decimals()` (6, 18, 18, 8) |
| HashKey Global market data | candles for every agent and the "exchange" side of the spread | `https://api-glb.hashkey.com` | HTTP 200 |
| HSK Chain explorer (Blockscout) | published contract source, the public vault view's history, every link in the app | `https://hsk.blockscout.com` | both factories read as verified through its API |
| Multicall3 | reading many vaults in one request | `0xcA11bde05977b3631167028862bE2a173976CA11` | 3,808 bytes of code on mainnet |

## Where this code comes from

- **Built for this hackathon, from scratch.** Everything in `hsk-agent/` was written from 21 November 2026 on, and is
  still being worked on (see the commit dates).
- **The repository is reused.** This repository and branch first held an unrelated project (an entry for BNB Hack,
  "Ijaro/Yieldvest"). That code was deleted on 27 November 2026. Commits before 21 November 2026 in the history
  belong to that project and are not part of Moa.
- **AI-assisted.** Moa was built with an AI coding agent (Claude Code) working from the author's instructions and
  reviews.

## On HSK Chain mainnet (checked on-chain, 1 Dec 2026)

| What | Address / transaction |
| --- | --- |
| MoaVaultFactory version 2, source published | [`0xd6bF84aF1a81EB88EF2fD0c5B254b955E8256546`](https://hsk.blockscout.com/address/0xd6bF84aF1a81EB88EF2fD0c5B254b955E8256546) |
| MoaVaultFactory **version 3**, deployed 28 Nov 2026 (new vaults start with $50 per trade, $100 a day, a 15% stop-loss; guardian halt; agent sessions) | [`0x57669b1ff8e4c8ee9770b857eee35c6c3080eade`](https://hsk.blockscout.com/address/0x57669b1ff8e4c8ee9770b857eee35c6c3080eade) · [deployment tx](https://hsk.blockscout.com/tx/0xb1db645e719cf5697485411857cdc70a56619aaf2313605c0ffe33ef02bccd7e) |
| A user's vault, made by the factory when that wallet logged in | [`0x6A355aE335f06971C337c900783C2e016410b33C`](https://hsk.blockscout.com/address/0x6A355aE335f06971C337c900783C2e016410b33C) · [creation tx](https://hsk.blockscout.com/tx/0x3b69260d046140866ca1b5429c625c69e9a5f1cf93efd3c54c5d84f60f1afb0b) · [in the app, read-only](https://grabitmoa.onrender.com/?vault=0x6A355aE335f06971C337c900783C2e016410b33C) |
| A version-3 vault with money in it, made when its owner moved from the vault above | [`0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6`](https://hsk.blockscout.com/address/0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6) · [in the app, read-only](https://grabitmoa.onrender.com/?vault=0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6) |
| **An agent's own trade**: the default basket, on auto, bought $3.33 of WBTC from that vault (29 Nov 2026 11:28 UTC; sent by the agent wallet, note "BTC basket: rebalance to 67%, auto") | [tx](https://hsk.blockscout.com/tx/0xcc31638692e0acfdebdf72b2c595f08fd9b000974745fb62b0ece53da7d161cc) |
| The owner setting that vault's limits and stop-loss | [limits](https://hsk.blockscout.com/tx/0x9a961810f308db11db20851c004f9d23b3ed66c240c21caae7dc4182db934bde) · [stop-loss](https://hsk.blockscout.com/tx/0x0be563b67d4e0b57f2856cd2487a0478ddf2c0b3c4ff7067ae3b81146d2ee200) |
| First trade through a vault ($1 of WBTC on HSKSwap; an earlier vault version) | [tx](https://hsk.blockscout.com/tx/0x955cd89b5e89200d606300df1afeca3c3adb337c200e6743af7b64595c2441ee) |
| Agent wallet (may call `trade` and `stopOut` only; cannot withdraw) | [`0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE`](https://hsk.blockscout.com/address/0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE) |

**Moa AI has run on the deployed server**: the model answered twice per coin on 28 Nov 2026 (02:42 and 04:34 UTC;
all six answers were "hold 0%"; for example the HSK decision with hash `0x9be4247b…79b9c884`). From 08:03 UTC the
calls failed because the API key ran out of credit; each failure is recorded as a held decision and the app showed
"AI connection problem" until the calls succeeded again on 29 Nov. Anyone can read the record at
[`/api/ai/decisions?asset=HSK`](https://grabitmoa.onrender.com/api/ai/decisions?asset=HSK). No vault has traded on a
Moa AI decision yet.

**Can the agent take the money?** The public vault page has a button that asks the vault itself, with simulated
calls (`eth_call`, nothing is sent) made as the agent key. On the vault above, at block 30,803,785 (29 Nov 2026):

| Tried as the agent | The contract's answer |
| --- | --- |
| take the vault's USDT out | refused: `NotOwner()` |
| buy $6 at once (the limit is $5) | refused: `TradeTooLarge(6000000, 5000000)` |
| buy a coin that is not listed | refused: `MarketDisabled()` |
| buy at twice the going price | refused: `SlippageTooLoose(…)` |
| a stranger trades with the vault's money | refused: `NotAgent()` |
| a normal $1 buy inside the limits | passes |

The same six calls were then sent for real on a fork of mainnet: the five revert and the normal buy fills for the
simulated amount (`contracts/scripts/probe-fork-test.mjs`, 35 checks).

**Not yet done on mainnet** with the current version:
- a stop-loss;
- a liquidity supply.

They have been run on a local fork of mainnet only (scripts in `hsk-agent/contracts/scripts/`). The contracts are
**unaudited**.

**Vault version 3: the factory is deployed** (28 Nov 2026, checked on-chain: 20,762 bytes of code, the starting
limits above, the deploying wallet as guardian, platform fee 0). Its first vault traded on 29 Nov (table above).
Its tests, last run on 29 Nov 2026:
- fork tests: `fork-test.mjs` 69/69 and `fee-fork-test.mjs` 51/51;
- moving a wallet from a version-2 vault to a version-3 one, walked on a fork through the calls the app sends:
  `upgrade-fork-test.mjs` 53/53 (the app's card: make the new vault, take everything out of the old one, put USDT in);
- a randomized fork fuzz test: 1,503 checks in the last run (300 steps), 0 failed;
- Foundry: 20 tests, 5 of them invariants (256 runs × 80 calls); line coverage of MoaVault 99.2%, branches 67.1%
  (`contracts/audit/coverage.txt`, re-run 28 Nov on the deployed source).
- Slither, re-run 29 Nov on the deployed source:
  0 high findings and 12 rated medium, each reviewed and kept with reasons in `contracts/MAINNET.md`
  (`contracts/audit/slither.txt`).

Version 3 adds:
- a price floor from the pool's 10-minute average instead of the price now;
- safe starting limits that the owner can change;
- a per-vault agent session with an expiry, coins and a per-trade cap, which the owner can revoke;
- optional on-chain budgets per agent;
- a guardian that can halt agent trading on every vault (funds, withdrawals and stop-loss untouched);
- creator fees approved per hired agent;
- a platform-fee switch that is 0 and capped at 0.2% in the contract, and charged to a vault only up to the rate its owner
  accepted (`acceptPlatformFee`).

The server tells versions apart and sends version-2 vaults only the calls they have; a wallet with a version-2 vault
moves to a new one from the app (three steps, two wallet confirmations). [`docs/MAINNET_CHECKLIST.md`](docs/MAINNET_CHECKLIST.md) lists what will be run and recorded here.

## What a user sees

- **Trade.** A coin's chart, from the exchange (HashKey Global) or from HSKSwap.
  - Under the chart, the agents for that coin in four columns: long term, mid term, short term, and a recommended
    mix (the coin's default 60%, a mid-term agent 30%, Moa AI 10%, chosen by a fixed rule, never from results), each
    ending in "see more". A switch shows the same list as DEX strategies (they trade on HSKSwap from the vault) or
    CEX strategies (they would trade on the HashKey exchange; the API key is asked for when one is started).
  - On HSKSwap: the pool's liquidity in blocks and six ready-made liquidity strategies.
- **Arbitrage.** A tab under the chart with three cards. (1) Buy cheap on HSKSwap and sell back: the gap between the
  pool and HashKey Global now, and for $10/$50/$100 what is left after a round trip if the gap closes; the "spread
  hunter" agent can be hired from the card and trades from the vault (it buys only when the gap clears costs and the
  pool has been seen closing one; with no buy in its record yet, hiring asks an explicit tick). (2) Both sides at
  once and (3) funding carry (hold the coin, short the perpetual) show live numbers, the funding from HashKey's last
  100 settlements, and need the exchange. Below: the gap record (every 5 minutes, 14 days) and the funding history.
- **Moa AI.** One agent per coin (BTC, ETH, HSK) whose decision is made by an AI model: every 4 hours it reads a
  snapshot of numbers (returns, averages, volatility and, when the server could read them, the HSKSwap pool against the
  exchange and HSK's on-chain flow; since 28 Nov most decisions carry the pool gap, and HSK's carry its flow) and
  answers with the share of the budget to hold and a reason. Code, not the model, sets the limits (see below). Every
  decision is recorded with a hash and is public: `/api/ai/decisions?asset=BTC`. It has no backtest and says so; its
  result is counted from its first recorded decision.
  Each decision that changed the share is graded against keeping the old share, twice: at the next decision (about 4
  hours on) and a day later; a decision that kept the share is not graded, since it changed nothing. The count of better, worse and same is shown above the log
  (`gradeAll` in `src/aiPilot.ts`).
- **Agent market.** Three tabs. Recommended: Moa's default and Moa AI. Marketplace: every agent, filtered by coin,
  long / mid / short term, list (default, classics, lab) and search. People-made: a ranking. One card per agent: a
  mark, a plain one-line rule, and what 1,000,000 won (or $1,000) given to it would be now, with just holding the
  coin under it, for 3 months, 1 year or 3 years. Moa's own agents are grouped, not ranked: the default, the ones
  that beat holding, the calmer ones, classics, and a lab for experimental short-term agents (with a warning). Agents come from published research (each cites its
  paper), classic rules, short-term versions on 1h/4h candles, and agents other people made and shared.
- **Make an agent.** Four short steps (coin, starting point, when to buy and sell, name), with the past result
  redrawn on every change. You can choose to check the price daily, every 4 hours or every hour.
- **Share an agent.** A made agent can be shared with a link. Others can hire it and like it; the people-made tab
  ranks shared agents by their result over the period shown (or by likes, hires or newest), shows the maker and the
  real like and hire counts, and labels each "made by a person, not verified". Ten working examples written by the
  Moa team are in the same ranking and are labelled as examples; no count is seeded. A share may carry a creator fee (at most 1%) only
  when the server makes version-3 vaults, the only ones that can pay it, and only to a creator the hirer approved.
- **My agents.** Each agent's money, holdings and profit or loss, a portfolio ring, and a running indicator; the
  same as a compact portfolio in the tab under the chart, with what each agent last did and why.
- **Moa** sits on the right of every screen. It explains, recommends an agent, asks before each trade (or lets the
  agent run on its own), and reports.

## What is a model and what is not

- **Moa AI's decisions are made by a model** (Claude, through the Anthropic API): one call per coin per closed
  4-hour candle, answering in a fixed form (a target share from 0 to 1, a reason in English and Korean, the numbers
  it leaned on). The model never trades and never sees an instruction from outside: its input is numbers the server
  computed. **Code sets the limits** (`src/aiPilot.ts`, `server/aiPilot.ts`):
  - the target is clamped to 0–100% and rounded to 5%;
  - it rises at most 25 points and falls at most 50 points per decision (risk comes off faster than it goes on),
    and a change under 10 points is no change;
  - old data, a failed or late call, a refusal, or an answer that does not fit the form all mean "hold the last
    target", and are recorded as such;
  - orders go through the same path as every other agent: inside the agent's budget, the vault's per-trade and daily
    limits and its stop-loss, which the contract enforces;
  - `MOA_AI_TRADER=off` switches it off; without an API key it shows "AI not connected" and cannot be hired on auto.
- **Every other agent is a fixed rule, not a model.** An agent's rule is data (`src/spec.ts`, `src/agents.ts`).
  **Moa's recommendation is a fixed rule too** (`src/recommend.ts`): the default chosen in advance from the
  literature (a basket: half held, half a slow trend blend on BTC and ETH; plain daily buying on HSK), never a
  backtest winner and never a lab agent.
- **The chat uses Claude through the Anthropic API.** It answers questions and fills forms. It never places an
  order on its own: it can only propose one, and the order runs from the card's Confirm button, which carries a
  one-time signed ticket for that wallet and that exact order (5 minutes). Agents the user set to run on their own
  trade inside their budget and the vault's limits. The chat endpoint refuses a request sent from another site's page (it checks the Origin
  header a browser sends) and is rate-limited.

## Honest numbers

- Backtests are past results on daily candles over 3 years (90 days or 1 year for hourly and 4-hour agents). Every
  trade pays HSKSwap's 0.3% fee, the moving gap between the pool and the exchange price (measured from the pool's
  recent swaps, or a stated 0.5% when there are too few), and price impact from the pool's real depth at the
  hire-default size of a $100 budget. The detail view shows the same backtest at $1,000 and $10,000 and warns where
  the pools are too thin. Past results do not promise future ones.
- **The label "beat holding" is hard to earn.** An agent gets it only if, over the full window and after costs, its
  excess over holding clears a luck hurdle (excess Sharpe ≥ √(2·ln 30 / years): what the best of 30 agents with no
  skill would show), it beat holding in at least 2 of the 3 twelve-month blocks, and it held the coin at least a
  quarter of the time. **Today no agent on any coin earns it, and the app says so** instead of showing a winner.
- A walk-forward check of fourteen ways to pick an agent (pick with data before a date, score the next 90 days,
  monthly; `hsk-agent/research/rank-sim.ts`, results in `rank-sim.md`) found no way to call a winner: across the three
  coins the best rules averaged +0.8 to +1.5 points per 90 days against holding and the worst −2.1, over 44
  overlapping windows. The default Moa ships (the basket, on BTC and ETH) averaged −1.6 and was ahead in 24 of 44:
  it is there for a smaller fall, not to beat holding, and the app does not claim it does. That, and the literature read in `hsk-agent/research/strategy-selection.md`, is why Moa's
  default is fixed in advance and not picked from these backtests. The published strategies use their published
  parameters, not ones tuned on this data.
- Each backtest still shows its last three months separately in the detail view.
- Short-term agents (1h/4h) mostly lost money after costs. They sit in the lab, are never recommended, and can be
  hired only after ticking "it's experimental, hire it anyway".
- Each live order carries a keccak256 hash of the inputs it was decided on in the vault's trade note; the app shows
  those inputs and recomputes the hash.
- Lists are ordered by group, then by whether an agent is working now, then by the smaller worst drop. The only
  popularity figures Moa shows are the like and hire counts of shared agents, counted one per wallet and never seeded.

## Roadmap

1. **Every wallet on vault version 3**: a price floor from the pool's 10-minute average, agent sessions that expire,
   per-agent budgets on-chain, a guardian halt, creator fees (the factory and the funded vault are on mainnet now).
2. **A public track record for Moa AI**: decisions anchored on HSK Chain, its graded calls and real trades published
   monthly next to just holding.
3. **An agent market with creators**: shared agents earn an on-chain fee the hirer approves.
4. **An audit before any marketing of real money**, then more HSK Chain venues as liquidity grows.

## Repository

```
hsk-agent/            the whole app (Render root directory)
  src/                React 19 + TypeScript app: screens, agents, rules, LP math
  server/             Node server: API, Moa AI and chat (Anthropic), sessions, auto runner, executor
  contracts/          MoaVault + MoaVaultFactory (Solidity), fork tests, mainnet scripts
  tests/ui/           screen checks (Playwright): every screen at 1440 and 390, key flows
docs/                 demo script, pitch, mainnet checklist, submission text
```

`hsk-agent/README.md` covers how to run it and the details of each part.
