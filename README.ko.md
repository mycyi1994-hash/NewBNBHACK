# Moa: 처음 하는 사람을 위한 AI 트레이딩 에이전트 (HSK Chain)

**HSK Chain Horizon Hackathon · Seoul, 트랙 1 (AI Agent Trading)** 출품작입니다. 영어 원문: [README.md](README.md)

Moa로 할 수 있는 일은 세 가지입니다.
- 에이전트에게 적은 돈을 맡기고 일하게 합니다.
- 그 에이전트가 무엇을 하는지 쉬운 말로 봅니다.
- 언제든 멈추거나 돈을 꺼냅니다.

에이전트는 HSKSwap에서 **사용자 본인의 금고**로 거래합니다. 금고는 HSK Chain 위의 컨트랙트이고, 출금은 주인만 할 수
있습니다. 1회 한도, 하루 한도, 손절은 컨트랙트가 지킵니다. 새 금고는 1회 $50, 하루 $100, 손절 15%로 시작합니다.

**라이브 앱:** https://grabitmoa.onrender.com
- 지갑 없이 열면 전체가 데모로 동작하고 아무것도 보내지 않습니다.
- 금고 공개 화면(로그인 없음): `https://grabitmoa.onrender.com/?vault=<주소>`
- Moa AI 판단 기록: `https://grabitmoa.onrender.com/api/ai/decisions?asset=BTC`

## 지금 상태 (2026년 11월 29일)

| 항목 | 상태 |
| --- | --- |
| 라이브 앱 (데모 모드, 지갑 로그인) | 동작 중 |
| 금고 공장 버전 3, HSK Chain 메인넷, 소스 공개 | 11월 28일 배포 |
| Moa AI 판단 기록 (공개) | 11월 28일부터 4시간마다 코인별 1건. 28일 대부분은 호출 실패(API 크레딧)였고 실패는 "유지"로 기록. 29일부터 다시 동작 |
| 판단마다 그냥 보유와 비교해 채점 (공개) | 앱의 판단 기록에 표시: 다음 판단 때(11월 28일부터)와 하루 뒤(11월 29일부터) |
| 에이전트가 메인넷에서 스스로 거래 | 11월 29일 완료: 든든 바구니가 버전 3 금고에서 $3.33어치 WBTC를 자동으로 삼 ([거래](https://hsk.blockscout.com/tx/0xcc31638692e0acfdebdf72b2c595f08fd9b000974745fb62b0ece53da7d161cc)) |
| 금고가 막는지 누구나 시험 | 금고 공개 화면의 버튼: 에이전트 키로 6가지를 모의 호출, 5개는 컨트랙트가 거절하고 정상 거래 1건은 통과 |
| AI 판단 해시를 체인에 기록 | 포크에서 시험 완료. **메인넷에서는 아직 켜지 않음** |
| HashKey 거래소에서 거래 ("CEX 전략") | 만들어 두었고 **꺼져 있음**: 서버 스위치와 지갑별 스위치·한도 뒤에 있음. **실제 거래소에서 시험한 적 없음**(가짜 거래소로만 시험). 꺼진 상태(지금 라이브)에서는 키를 연결해 잔고만 보고 주문은 보내지 않음 |
| 메인넷 손절 | **아직 안 됨** (포크만) |
| 메인넷 유동성 공급 | **아직 안 됨** (포크만) |
| 돈이 든 버전 3 금고 | 11월 29일 완료: [`0xCe9E…EcB6`](https://grabitmoa.onrender.com/?vault=0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6), 29 USDT 입금, 손절 10%, 1회 $2, 하루 $2 (주인이 설정. 11월 30일 $5에서 낮춤, [tx](https://hsk.blockscout.com/tx/0xfc5201b38adf02a1eb655b968a0ebd261e1658209291da75ee5125b7326b18a7)) |
| 데모 영상 | **아직 안 됨** |
| 감사(audit) | **없음**. 컨트랙트는 공개돼 있고 감사받지 않았습니다 |

## 트랙 1 요구사항과 구현 위치

| 트랙 요구 | Moa에서 | 위치 |
| --- | --- | --- |
| HSKSwap 같은 DEX에서 자동 거래 | 에이전트가 사용자 금고에서 HSKSwap으로 거래 | `hsk-agent/contracts/src/MoaVault.sol`, `hsk-agent/server/executor.ts` |
| 시장 모니터링 | HashKey Global 캔들과 HSKSwap 풀 3개를 읽고, 둘의 차이를 5분마다 기록 | `hsk-agent/src/cex.ts`, `src/dex.ts`, 아비트라지 탭 |
| 온체인 데이터 분석 | 풀의 스왑(누가 사고 팔았는지)을 읽는 온체인 탭. Moa AI 입력에도 포함 | `hsk-agent/server/onchainStore.ts` |
| 신호 식별 | 논문 기반 규칙 에이전트와 Moa AI(4시간마다 모델이 비중을 정함) | `hsk-agent/src/agents.ts`, `src/aiPilot.ts` |
| 자율 주문 실행 | "알아서 하기"로 맡긴 에이전트는 서버가 예산과 금고 한도 안에서 거래 | `hsk-agent/server/autoRunner.ts`. 메인넷 첫 거래 11월 29일 |
| 차익, 스프레드 기회 | 아비트라지 탭: 풀과 거래소 가격 차이에서 수수료와 가격 영향을 뺀 값 | `hsk-agent/src/spread.ts`. 거래소 사이 자금 이동은 계산하지 않습니다 |
| 지속적 수익 | 주장하지 않습니다. 비용을 넣으면 3년 동안 그냥 보유를 확실히 이긴 에이전트가 없었고, 앱이 그대로 보여 줍니다 | `hsk-agent/research/` |
| 엄격한 위험 관리와 손절 | 금고 컨트랙트가 강제: 1회/하루 한도, 등록된 코인만, 가격 하한, 손절, 에이전트 출금 불가 | `MoaVault.sol`, 포크 테스트 69 + 51 + 53, Foundry 20 |
| 대화형 인터페이스 | 모든 화면 오른쪽의 Moa: 설명, 추천, 주문 제안, 내 에이전트 상태와 손익 보기, 예산·멈춤·삭제 바꾸기(확인 버튼을 눌러야 실행) | `hsk-agent/src/MoaFeed.tsx`, `src/chatAgents.ts` |

## Moa AI는 어떻게 판단하나

- 4시간 캔들이 닫힐 때마다 코인(BTC, ETH, HSK)마다 모델을 한 번 부릅니다.
- 모델은 서버가 계산한 숫자만 보고, "예산의 몇 %를 들고 있을지"와 이유를 정해진 형식으로 답합니다.
- **한도는 코드가 지킵니다** (`hsk-agent/src/aiPilot.ts`의 `guard`).
  - 0~100%로 자르고 5% 단위로 맞춥니다.
  - 한 번에 올릴 수 있는 폭은 25%p, 내릴 수 있는 폭은 50%p입니다.
  - 10%p보다 작은 변화는 무시합니다.
  - 데이터가 낡았거나, 호출이 실패하거나, 답이 형식에 안 맞으면 직전 비중을 유지하고 그 이유를 기록합니다.
- 판단마다 keccak256 해시가 붙고, 앱에서 다시 계산해 확인할 수 있습니다.
- 비중을 바꾼 판단만 두 번 채점합니다: 다음 판단 때(약 4시간 뒤)와 24시간 뒤에, 예전 비중을 그대로 뒀을 때와 비교합니다. 비중을 유지한 판단은 바꾼 게 없으니 채점하지 않습니다. "나음 / 못함 / 같음" 횟수를 기록 위에 보여 줍니다.
- 백테스트는 없습니다. 결과는 첫 판단부터 쌓입니다.

## 메인넷 주소

| 항목 | 주소 |
| --- | --- |
| 금고 공장 버전 3 | [`0x57669b1ff8e4c8ee9770b857eee35c6c3080eade`](https://hsk.blockscout.com/address/0x57669b1ff8e4c8ee9770b857eee35c6c3080eade) |
| 금고 공장 버전 2 | [`0xd6bF84aF1a81EB88EF2fD0c5B254b955E8256546`](https://hsk.blockscout.com/address/0xd6bF84aF1a81EB88EF2fD0c5B254b955E8256546) |
| 사용자 금고 (버전 3, 돈이 든 금고) | [`0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6`](https://hsk.blockscout.com/address/0xCe9Efcf1D4b698DEa245221654bac35cbD64EcB6) |
| 에이전트의 첫 자동 거래 ($3.33 WBTC, 11월 29일) | [거래](https://hsk.blockscout.com/tx/0xcc31638692e0acfdebdf72b2c595f08fd9b000974745fb62b0ece53da7d161cc) |
| 사용자 금고 (버전 2) | [`0x6A355aE335f06971C337c900783C2e016410b33C`](https://hsk.blockscout.com/address/0x6A355aE335f06971C337c900783C2e016410b33C) |
| 금고를 통한 첫 거래 ($1, 이전 금고 버전) | [거래](https://hsk.blockscout.com/tx/0x955cd89b5e89200d606300df1afeca3c3adb337c200e6743af7b64595c2441ee) |
| 에이전트 지갑 (거래와 손절만 가능, 출금 불가) | [`0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE`](https://hsk.blockscout.com/address/0x8C35f99f3c0D210EA54fe4AF68d5f548cCCC1bAE) |

사용한 공식 HSK 제품과 각각을 어떻게 확인했는지는 [README.md](README.md#official-hsk-products-used)의 표에 있습니다.

## 숫자에 대해

- 모든 백테스트에 HSKSwap 수수료 0.3%, 풀과 거래소의 가격 차이, 실제 풀 깊이로 계산한 가격 영향이 들어갑니다.
- "보유를 이김" 표시는 운으로 나올 수 있는 수준을 넘고, 3년 중 2년 이상 이기고, 4분의 1 이상 코인을 들고 있었을 때만 붙습니다. **지금은 어떤 에이전트도 이 표시를 받지 못했고, 앱이 그렇게 말합니다.**
- Moa의 기본값(BTC, ETH는 절반 보유 + 절반 느린 추세, HSK는 매일 조금씩 사기)은 백테스트 1등이 아니라 문헌을 근거로 미리 정한 것입니다.
- 과거 결과는 미래를 보장하지 않습니다.

## 실행

`hsk-agent/README.md`(영어)에 실행 방법과 각 부분의 설명이 있습니다.

```bash
cd hsk-agent && npm install && npm run build && npm start
```
