import { test } from 'node:test';
import assert from 'node:assert/strict';
import { axisWhole, wholeDollars } from './chartAxis.ts';

test('above $1,000 the axis reads whole dollars, grouped; below it keeps its decimals', () => {
  assert.equal(axisWhole(59424.2), '59,424');
  assert.equal(axisWhole(82500), '82,500');
  assert.equal(axisWhole(3012.6), '3,013');
  assert.equal(wholeDollars(59424.2), true);
  assert.equal(wholeDollars(999.99), false);
  assert.equal(wholeDollars(0.08), false);
});
