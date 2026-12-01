// What the app says about the spread hunter (src/spread.ts). No published source: it is Moa's own rule, and its only
// evidence is the gap history this server has recorded.
import type { RuleText } from './ruleText.ts';

export type SpreadTextRule = 'spread';

export const SPREAD_TEXT: Record<'en' | 'ko', Record<SpreadTextRule, RuleText>> = {
  en: {
    spread: {
      nick: 'Spread Hunter', rule: 'HSKSwap discount · round trip', line: 'Buys on HSKSwap when it is cheaper than usual against HashKey Global by more than a round trip costs, on a pool that trades and has closed such a discount before; sells back on HSKSwap.',
      rules: ['Each pool keeps a steady gap to the exchange (its median over the last 3 days): that is its usual gap, not a discount. Pool price under its usual gap by more than a round trip on HSKSwap (0.6% plus the pool’s price impact), the record shows this pool closing such a discount before, and the pool’s price changed at least 3 times in the last day: buy on HSKSwap.', 'Sell on HSKSwap at the first of: the pool back at its usual gap from the exchange price it saw when it bought (the discount, less the round trip), the gap back to usual with the pool above its buy, 3 days held, or the pool 5% under the buy.'],
      risk: 'It holds the coin while it waits, so a falling market can cost more than the discount (the 5% stop limits that). A pool that rarely trades may not come back within 3 days; it does not buy on one that has not traded in the last day.',
      origin: 'Moa’s own rule', from: 'Moa’s rule on the HSKSwap price against HashKey Global (Gate when HashKey Global does not answer), recorded by this server every 5 minutes.',
      users: 'Only Moa. No record of anyone else running it.',
      proof: 'No published test. The only evidence is the gap history this server has recorded, and the past result appears only once a day of records has built up.',
      fit: 'You want to buy the coin cheaper than the exchange price and accept holding it for a while.', good: 'A thin pool that lags the exchange and catches up.', ov: '',
    },
  },
  ko: {
    spread: {
      nick: '스프레드 헌터', rule: 'HSKSwap 할인 · 왕복', line: 'HSKSwap이 평소보다 왕복 비용 이상 싸고, 거래가 있고, 전에 할인을 닫은 기록이 있는 풀에서 사요. 되팔기도 HSKSwap에서 해요.',
      rules: ['풀마다 거래소와 늘 나는 차이가 있어요(지난 3일의 가운데 값). 그건 할인이 아니라 평소 차이예요. 풀 가격이 평소 차이보다 HSKSwap 왕복 비용(0.6%와 풀 가격 영향) 이상 싸고, 이 풀이 전에 이런 할인을 닫은 기록이 있고, 지난 하루 풀 가격이 3번 이상 움직였으면 HSKSwap에서 사요.', '살 때 본 거래소 가격 기준으로 풀이 평소 차이로 돌아오거나(할인에서 왕복 비용을 뺀 만큼 남아요), 풀이 산 값보다 오른 채 평소 차이로 돌아오거나, 3일이 지나거나, 산 값보다 5% 떨어지면 HSKSwap에서 팔아요.'],
      risk: '기다리는 동안 코인을 들고 있어서, 시장이 떨어지면 할인보다 더 잃을 수 있어요(5% 손절이 막아요). 거래가 드문 풀은 3일 안에 돌아오지 않을 수 있어서, 지난 하루 거래가 없는 풀에서는 사지 않아요.',
      origin: 'Moa 자체 규칙', from: 'HSKSwap 가격과 HashKey Global 가격(답이 없으면 Gate)을 이 서버가 5분마다 기록해서 판단해요.',
      users: 'Moa만 써요. 다른 곳에서 쓴 기록은 없어요.',
      proof: '공개된 검증은 없어요. 이 서버가 기록한 가격 차이가 유일한 근거이고, 기록이 하루 쌓인 뒤부터 지난 결과를 보여 줘요.',
      fit: '코인을 거래소보다 싸게 사고, 잠시 들고 있어도 괜찮은 분.', good: '풀이 거래소를 늦게 따라가다 따라잡을 때.', ov: '',
    },
  },
};
