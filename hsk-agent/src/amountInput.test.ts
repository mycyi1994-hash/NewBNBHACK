import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountProblem, MAX_AMOUNT, wonText } from './amountInput.ts';

test('an empty field, 0 and under $1 are not amounts; too large is said too', () => {
  assert.equal(amountProblem(''), 'min');
  assert.equal(amountProblem('   '), 'min');
  assert.equal(amountProblem('0'), 'min');
  assert.equal(amountProblem('0.5'), 'min');
  assert.equal(amountProblem('.'), 'min');
  assert.equal(amountProblem('1'), null);
  assert.equal(amountProblem('100'), null);
  assert.equal(amountProblem(String(MAX_AMOUNT)), null);
  assert.equal(amountProblem('99999999'), 'max');
  assert.equal(amountProblem('60', 50), 'max');
});

test('dollars in won, as people say it', () => {
  assert.equal(wonText(100), '14만원');
  assert.equal(wonText(1000), '140만원');
  assert.equal(wonText(5), '7천원');
  assert.equal(wonText(0.5), '700원');
  assert.equal(wonText(100_000), '1.4억원');
});
