# DoraHacks submission text

Paste-ready text for the HSK Chain Horizon Hackathon · Seoul build page. Fill the two marked blanks before sending.
Everything here is taken from the [README](../README.md); if the two differ, the README is right.

## Fields

- **Name:** Moa
- **Track:** Track 1, AI Agent Trading
- **One line:** An AI trading agent for people who have never traded: it trades on HSKSwap from your own vault on
  HSK Chain, inside limits the contract enforces, and shows everything it did and why.
- **Live app:** https://grabitmoa.onrender.com (no wallet needed: it opens as a full demo that sends nothing)
- **Git:** https://github.com/mycyi1994-hash/NewBNBHACK/tree/claude/dazzling-thompson-1kj2p2
  (use this link with the branch in it: the repository's default branch still shows an older, unrelated project)
- **Demo video:** `<link>` (script: [`DEMO.md`](DEMO.md))
- **In person in Seoul on 5 December:** `<yes / no>`

## Description (English)

**The problem.** A beginner cannot judge a trading bot, and handing money to an AI means trusting both its judgement
and its access to your funds. On a young chain the pools are thin, so costs decide the result, and most tools hide
that.

**What Moa does.**
- You hire an agent with a small budget. It trades on HSKSwap from **your own vault**: a contract on HSK Chain
  mainnet that only your wallet can withdraw from. The agent's key can trade listed coins only, inside the vault's
  per-trade and daily limits, above a price floor read from the pool's 10-minute average, with a stop-loss.
- **Moa AI** is an agent whose decision is made by an AI model: every 4 hours it reads a snapshot of numbers and
  answers with the share of the budget to hold and a reason. Code, not the model, keeps the limits (5% steps, at most
  25 points up and 50 down per decision, hold on any bad or missing answer). Every decision is public with a hash, and
  each one that changed the share is graded against keeping the old share, at the next decision and a day later.
- **Rule agents** come from published research, each shown as money against just holding. After real costs none
  clearly beat holding over three years, and the app says so instead of showing a winner.
- **A chat on every screen** explains, recommends and proposes; an order runs only from its Confirm button.
- **The Arbitrage tab** compares the HSKSwap pool with the exchange price, net of fees and price impact.

**On HSK Chain mainnet.** The vault factory (version 3, source published):
`0x57669b1ff8e4c8ee9770b857eee35c6c3080eade`. An agent's own trade from a user's vault (29 Nov 2026):
https://hsk.blockscout.com/tx/0xcc31638692e0acfdebdf72b2c595f08fd9b000974745fb62b0ece53da7d161cc. That vault:
`0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6` (public view:
https://grabitmoa.onrender.com/?vault=0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6). The README lists every address,
transaction and what has and has not been done on mainnet.

**Official HSK products used.** HSK Chain mainnet, HSKSwap (router, factory, three 0.30% pools, position manager),
HashKey Global market data, the HSK Chain explorer. The README has a table with each address and how it was checked.

**Tested.** 505 unit tests, 278 screen tests, fork tests against the real HSKSwap pools (69 + 51 + 53 + 35 + 17 + 22 + 23 + 19 checks), a fork
fuzz test, 20 Foundry tests with invariants, Slither (no high finding). The contracts are open and **unaudited**.

**Honest limits.** The README's status table says in bold what is not done yet.

## 설명 (한국어)

Moa는 처음 하는 사람을 위한 AI 트레이딩 에이전트입니다.
- 에이전트에게 적은 돈을 맡기면 HSKSwap에서 **내 금고**의 돈으로 거래합니다. 금고는 HSK Chain 메인넷의 컨트랙트이고
  출금은 내 지갑만 할 수 있습니다. 1회 한도, 하루 한도, 가격 하한, 손절은 컨트랙트가 지킵니다.
- **Moa AI**는 4시간마다 AI 모델이 비중을 정하는 에이전트입니다. 한도는 코드가 지키고, 판단은 해시와 함께 전부
  공개되며, 판단마다 "그냥 보유"와 비교해 채점합니다.
- 논문 기반 규칙 에이전트는 "그냥 보유"와 나란히 돈으로 보여 줍니다. 비용을 넣으면 확실히 이긴 에이전트가 없었고,
  앱이 그대로 말합니다.
- 모든 화면의 채팅이 설명하고 추천하고 제안합니다. 주문은 확인 버튼을 눌러야만 나갑니다.

한국어 안내: [README.ko.md](../README.ko.md)
