import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agoOf, QUIET_SWAPS, usdAmount, usdPrice } from './swapText.ts';

// Round 9: the tab read "10h / 19h" and "59,124" (no dollar sign).
test('how long ago, in one unit a person reads', () => {
  const now = 1_800_000_000_000;
  assert.deepEqual(agoOf(now - 42_000, now), { n: 42, u: 's' });
  assert.deepEqual(agoOf(now - 5 * 60_000, now), { n: 5, u: 'm' });
  assert.deepEqual(agoOf(now - 10 * 3_600_000, now), { n: 10, u: 'h' });
  assert.deepEqual(agoOf(now - 3 * 86_400_000, now), { n: 3, u: 'd' });
  assert.deepEqual(agoOf(now + 5_000, now), { n: 0, u: 's' }, 'a clock a little ahead is "now", not negative');
});

test('prices carry the dollar sign and no cents above $1,000', () => {
  assert.equal(usdPrice(59_130.4), '$59,130');
  assert.equal(usdPrice(2_987.66), '$2,988');
  assert.equal(usdPrice(1.5), '$1.50');
  assert.equal(usdPrice(0.012345), '$0.01235');
  assert.equal(usdPrice(Number.NaN), '—', 'a price not read is not a number');
  assert.equal(usdAmount(500.744), '$500.74');
  assert.equal(usdAmount(12_345.6), '$12,346');
  assert.ok(QUIET_SWAPS > 1);
});
