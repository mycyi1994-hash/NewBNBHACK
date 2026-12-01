import { test } from 'node:test';
import assert from 'node:assert/strict';
import { columnOf, groupByColumn } from './horizons.ts';
import { HORIZON } from './agents.ts';

// The builder listed its starting strategies by the rule table (HORIZON), the board by measured holding time
// (columnOf): 가디언 (trend200) was 장기 in the builder and 단기 under the chart (review10 r1 #8, r2 #3).
test('the builder groups its strategies in the same columns as the board', () => {
  const held: Record<string, number | undefined> = { trend200: 4, break: 30, rsi: 3, golden: 120, macd: undefined };
  const colOf = (r: 'trend200' | 'break' | 'rsi' | 'golden' | 'macd') => columnOf({ rule: r, holdDays: held[r] });
  const groups = groupByColumn(['trend200', 'break', 'rsi', 'golden', 'macd'] as const, colOf);
  assert.equal(HORIZON.trend200, 'long', 'the table says long');
  assert.deepEqual(groups, [
    { key: 'long', ids: ['golden'] },
    { key: 'swing', ids: ['break', 'macd'] },
    { key: 'short', ids: ['trend200', 'rsi'] },
  ], 'measured: trend200 is in 단기 as on the board; macd (no round trip) falls back to its table column');
  assert.deepEqual(groupByColumn(['rsi'] as const, () => null).map((g) => g.key), ['short'], 'a rule that cannot be placed uses its table column');
  assert.deepEqual(groupByColumn(['golden'] as const, () => 'short').map((g) => g.key), ['short'], 'empty columns are left out');
});
