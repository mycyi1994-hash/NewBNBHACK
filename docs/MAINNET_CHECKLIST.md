# Mainnet record: what to run and what to write down

Each run below is done by the owner, from the owner's wallet, on HSK Chain mainnet (chain 177), with a few dollars.
Nothing here is sent by the server on its own except where a step says "auto". After each step, put the
transaction link into the table at the end and into the root README.

## Before

- A wallet on HSK Chain with a little HSK for gas and 5–10 USDT.
- Open https://grabitmoa.onrender.com and log in (one signature). The account menu shows your vault address.

## 1. Deposit

Account menu → Deposit → send 5 USDT to the vault.
Record the deposit transaction.

## 2. An agent trade that you approve

1. Agent market → pick a BTC agent → 맡기기.
2. Set "한 번에 $1", "총 예산 $2" and the mode "매번 묻기".
3. When the agent asks in Moa's chat, press buy.

Record the trade transaction (the vault's `trade` call, sent by the agent wallet).

If the agent's rule does not ask today, a direct order shows the same path: type "BTC 1달러 사줘" in the chat;
Moa proposes the order as a card, and it runs only when you press the card's Confirm button (a one-time ticket for
your wallet and that order, valid for 5 minutes).

## 3. An agent on its own (auto)

1. Hire an agent with "알아서 하기", "$1" per buy and a "$2" budget.
2. Set a daily limit when the sheet asks (one owner transaction).
3. Wait for the agent's next decision. The server checks every 5 minutes; an hourly made agent decides on each
   closed hourly candle.

Record the limit transaction and the first auto trade.

## 3b. Moa AI on its own

1. Agent market → Moa AI · BTC → 맡기기, "알아서 하기", a "$10" budget.
2. Moa AI decides once per closed 4-hour candle (00:00, 04:00 … UTC). It trades only when its target share is at
   least 10 points away from what the agent holds, so the first order may take a decision or two.
3. Open 판단 기록 on the card and press 해시 확인 on the decision the order came from.

Record the first Moa AI trade and the hash of its decision.

## 4. Stop-loss

In the account menu, set a stop-loss (e.g. 5%) on the vault (one owner transaction). A stop-out happens only if a
holding really falls that far: record it if it happens, otherwise record only the setting transaction and say
"not triggered".

## 5. Liquidity blocks

DEX tab → 유동성 공급 전략 → 조금씩 모으기 → 넣을 돈 $5 → 공급하기.
Your wallet signs the exact-amount approval, then one transaction that mints every block. Then remove it again
from 이 풀의 내 포지션.

Record the approval, the mint and the removal.

## 6. Withdraw

Account menu → Withdraw everything.
Record it.

## Record

| Step | Transaction | Date |
| --- | --- | --- |
| Deposit (29 USDT into vault `0xCe9E…EcB6`) | [`0x2afa…9b9f`](https://hsk.blockscout.com/tx/0x2afafe0bfc90fa9d3c9b9f9ba6c30e485f81435deab5e18fd120198f780e9b9f) | 29 Nov |
| Approved agent trade ($1 of WBTC, from the chat; an earlier vault version) | [`0x955c…41ee`](https://hsk.blockscout.com/tx/0x955cd89b5e89200d606300df1afeca3c3adb337c200e6743af7b64595c2441ee) | 26 Nov |
| Limits (owner): $5 / $5, then $2 / $2 | [`0x9a96…4bde`](https://hsk.blockscout.com/tx/0x9a961810f308db11db20851c004f9d23b3ed66c240c21caae7dc4182db934bde) · [`0xfc52…18a7`](https://hsk.blockscout.com/tx/0xfc5201b38adf02a1eb655b968a0ebd261e1658209291da75ee5125b7326b18a7) | 29 Nov · 30 Nov |
| Auto trade (the default basket, $3.33 of WBTC) | [`0xcc31…61cc`](https://hsk.blockscout.com/tx/0xcc31638692e0acfdebdf72b2c595f08fd9b000974745fb62b0ece53da7d161cc) | 29 Nov |
| Moa AI trade (and its decision hash) | | |
| Stop-loss setting (owner): 10% | [`0x0be5…e200`](https://hsk.blockscout.com/tx/0x0be563b67d4e0b57f2856cd2487a0478ddf2c0b3c4ff7067ae3b81146d2ee200) | 29 Nov |
| Liquidity: approval / mint / removal | | |
| Withdraw | | |
