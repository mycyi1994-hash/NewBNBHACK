import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageOf, blockText } from './readStamp.ts';

test('the age of a read, in the unit a person would say', () => {
  const t0 = 1_800_000_000_000, min = 60_000;
  assert.deepEqual(ageOf(t0, t0), { unit: 'now' });
  assert.deepEqual(ageOf(t0, t0 + 59_999), { unit: 'now' });
  assert.deepEqual(ageOf(t0, t0 + 2 * min + 5), { unit: 'min', n: 2 });
  assert.deepEqual(ageOf(t0, t0 + 59 * min), { unit: 'min', n: 59 });
  assert.deepEqual(ageOf(t0, t0 + 60 * min), { unit: 'hour', n: 1 });
  assert.deepEqual(ageOf(t0, t0 + 47 * 60 * min), { unit: 'hour', n: 47 });
  assert.deepEqual(ageOf(t0, t0 + 49 * 60 * min), { unit: 'day', n: 2 });
  assert.deepEqual(ageOf(t0, t0 - 5 * min), { unit: 'now' }, 'a read "in the future" (a clock that is off) is just now, never a negative age');
  assert.deepEqual(ageOf(NaN, t0), { unit: 'now' });
});

test('a block is printed only when it is a real block number; nothing is made up', () => {
  assert.equal(blockText(30_775_459), '30,775,459');
  for (const v of [undefined, null, 0, -1, NaN, 1.5]) assert.equal(blockText(v), undefined, String(v));
});
