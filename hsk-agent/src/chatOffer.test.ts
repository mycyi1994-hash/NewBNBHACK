import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endsWithOffer } from './chatOffer.ts';

test('a reply that ends with a yes-or-no offer gets the two answers as buttons; an open question does not', () => {
  // The live answer the re-review saw (review10 r2 L05): it ended in an offer and nothing to press.
  assert.equal(endsWithOffer('금고는 거래소에서 팔 수 없어요. 그래서 풀이 안 오르면 수익이 없을 수도 있고, 보장은 아니에요. BTC 스프레드 에이전트를 골라 드릴까요?'), true);
  assert.equal(endsWithOffer('예산을 줄여 볼까요?'), true);
  assert.equal(endsWithOffer('Want me to pick the BTC one?'), true);
  assert.equal(endsWithOffer('Shall I show you the calmer one?'), true);
  assert.equal(endsWithOffer('Would you like me to explain the weather card? 🙂'), true);
  // open questions: two buttons cannot answer them
  assert.equal(endsWithOffer('어떤 코인이 궁금하세요?'), false);
  assert.equal(endsWithOffer('어느 쪽이 좋을까요?'), false);
  assert.equal(endsWithOffer('Which coin do you mean?'), false);
  assert.equal(endsWithOffer('Shall I explain how it works?'), false, 'an offer whose object is an open "how" is not a yes-or-no');
  // statements, and a question in the middle
  assert.equal(endsWithOffer('BTC만 가능성이 있어요.'), false);
  assert.equal(endsWithOffer('골라 드릴까요? 아니면 직접 보셔도 돼요.'), false);
  assert.equal(endsWithOffer(''), false);
});
