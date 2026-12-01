import { test } from 'node:test';
import assert from 'node:assert/strict';
import { perBuyOf } from './perBuy.ts';

const market = (rule: string) => ({ source: { type: 'market', agentId: `${rule}-BTC`, kind: 'position', rule, base: 'BTC' }, perBuyUsd: 100 }) as unknown as Parameters<typeof perBuyOf>[0];

test('a per-buy amount only for agents that buy in amounts', () => {
  assert.equal(perBuyOf(market('basket')), undefined, 'the basket holds a share of its budget');
  assert.equal(perBuyOf(market('aiPilot')), undefined, 'so does Moa AI');
  assert.equal(perBuyOf(market('dualMom')), 100);
  assert.equal(perBuyOf({ source: { type: 'custom', goal: '', plan: { steps: [] } }, perBuyUsd: 5 } as unknown as Parameters<typeof perBuyOf>[0]), 5);
});
