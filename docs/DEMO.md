# Demo video script (3 minutes)

Record at 1440×900 (or the 1210×935 laptop window) with the app in Korean. Log in with a wallet whose vault holds a
few USDT, with at least one agent hired on 알아서 하기 a day before, so My agents has something to show. Say only what
the screen shows; no promises of returns. The story in one line: **an agent trades for you from your own vault on
HSK Chain, code and the vault keep the limits, the chat shows and changes it, and all of it is public.**
The four-box pitch is in [`PITCH.md`](PITCH.md).

| Time | On screen | Narration |
| --- | --- | --- |
| 0:00–0:15 | Trade opens on the HSKSwap chart; the line at the top: "에이전트에게 맡기면, 내 금고에서 정해 둔 만큼만 대신 사고팔아요" | "Moa is for people who have never traded. You hire an agent; it trades on HSKSwap from your own vault, only inside the money and limits you set." |
| 0:15–0:40 | Under the chart: 장기 / 중기 / 단기 / 추천 조합, each row "100만원 맡겼다면 → N만원" with "그냥 보유" beside it; the line "1년은 대부분 보유보다 덜 잃었지만, 3년 내내 확실히 이긴 건 없었어요" | "Every agent is shown as money against simply holding, after HSKSwap's real costs. None clearly beat holding over three years, and the app says so instead of showing a winner. Agents are grouped by how long they hold." |
| 0:40–1:00 | The Moa AI row; open 판단 기록: the scorecard line "비중을 바꾼 판단 N번 · 호출 실패 N번", a decision's reason, 해시 확인 | "Moa AI is the agent whose decision is made by an AI model: every four hours it reads numbers and sets how much to hold. Code limits each move, any bad answer keeps the last share, and every decision is public with a hash anyone can check." |
| 1:00–1:20 | 맡기기 on 든든 바구니 → the hire sheet: 예산, ≈ 만원, "한 달에 한 번 보고, 비중이 25%p 넘게 바뀔 때만 사고팔아요", the checks ("예산보다 많이 들고 있지 않아요") | "I give it a budget and let it run. It looks once a month, never holds more than this budget, and only I can withdraw." |
| 1:20–1:40 | 내 에이전트 tab: the ring, each agent's state and result, 최근 한 일 with "거래 보기 ↗"; open one trade on the explorer | "Here is what my agents hold and did, with each real trade on HSK Chain." Say "this trade went from my vault to HSKSwap" only over a real trade. |
| 1:40–2:00 | Sidebar 금고 → the public vault page → "에이전트가 내 돈을 빼갈 수 있을까?" → 시험해 보기: five refused, one normal trade passes | "Can the agent take the money? Anyone can ask the vault itself: these are simulated calls as the agent's key. The contract refuses withdrawal, oversized trades, unlisted coins, bad prices and strangers. A normal trade passes." |
| 2:00–2:25 | The chat: "내 에이전트 어때?" → the status card; "든든 바구니 예산 30달러로 줄여줘" → before → after card → 확인; "한 번에 5달러만 쓰고 덜 자주 해줘" → each part answered | "The chat shows my positions and profit and changes them, but only after I press Confirm. When it cannot do part of a request, it says so and offers the nearest thing." |
| 2:25–2:45 | 아비트라지 tab: "싸게 사서 되팔기" with the gap, "평소 차이" and how often the pool price moved, "평소로 돌아오면 남는 돈"; 헌터에게 맡기기; the two exchange cards with 미리보기 | "Each pool keeps its own usual gap to the exchange. The hunter buys only when the pool is cheaper than usual by more than a round trip costs, and only a pool that actually trades; it sells when the gap returns to usual. Trading both sides needs the exchange, and that is switched off here: it says so." |
| 2:45–3:00 | The README's mainnet table on GitHub | "The vault factory, the vault and the agent's trades are on HSK Chain mainnet; the contracts are open and unaudited. Moa: an agent you can read, limit and stop." |

## Shots to have ready

- A hired agent on 알아서 하기 with at least one fill, so My agents and 최근 한 일 show a real trade.
- Moa AI's decision log with a few recorded decisions (it fills by itself, one per coin every 4 hours).
- The explorer page of one trade, and the public vault page of the vault used.
- Do not show the exchange side as if it trades: on this server its actions say 미리보기.
