import { test } from 'node:test';
import assert from 'node:assert/strict';
import { axisDecimals, axisFixed, axisText, axisWhole, onGrid, wholeDollars } from './chartAxis.ts';

test('above $1,000 the axis reads whole dollars, grouped; below it keeps its decimals', () => {
  assert.equal(axisWhole(59424.2), '59,424');
  assert.equal(axisWhole(82500), '82,500');
  assert.equal(axisWhole(3012.6), '3,013');
  assert.equal(wholeDollars(59424.2), true);
  assert.equal(wholeDollars(999.99), false);
  assert.equal(wholeDollars(0.08), false);
});

test('below $1,000 the axis keeps about four significant digits, never fewer than cents', () => {
  assert.equal(axisDecimals(2.5), 3, 'HSK at $2.50 reads 2.500, not 2.50000');
  assert.equal(axisFixed(axisDecimals(2.5))(2.45), '2.450');
  assert.equal(axisDecimals(0.08123), 5);
  assert.equal(axisFixed(axisDecimals(0.08123))(0.08123), '0.08123');
  assert.equal(axisDecimals(150), 2);
  assert.equal(axisDecimals(999), 2);
});

test('grid labels next to a price tag step aside; tags, the crosshair and far labels stay; nothing below zero', () => {
  // A chart where one dollar is one pixel, tags at 60,632 (last price) and 59,124 (HSKSwap).
  const y = (p: number) => 70_000 - p;
  const tags = [60_632, 59_124];
  const say = (v: number) => axisText(v, axisWhole, 0, tags, y, 20);
  assert.equal(say(60_640), '', '60,640 sits under the 60,632 tag');
  assert.equal(say(59_120), '', '59,120 sits under the HSKSwap tag');
  assert.equal(say(60_500), '60,500', 'a label clear of the tags stays');
  assert.equal(say(60_632), '60,632', 'the tag itself is always written');
  assert.equal(say(59_124), '59,124');
  assert.equal(say(60_630.37), '60,630', 'the crosshair price (with a fraction) is written even next to a tag');
  assert.equal(say(-500), '', 'no negative price on the axis');
  assert.equal(axisText(-0.32918, axisFixed(3), 3, [], y, 20), '', 'nor a negative crosshair tag');
  assert.equal(axisText(0, axisFixed(3), 3, [], y, 20), '0.000');
  assert.equal(onGrid(2.45, 3), true);
  assert.equal(onGrid(2.4517, 3), false);
});
