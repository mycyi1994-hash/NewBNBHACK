import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameRuleIn, sideOf } from './tradeSel.ts';
import type { Agent } from './agents.ts';
import { DEFAULT_MARKET } from './cex.ts';

const ag = (p: Partial<Agent>) => ({ id: 'x', rule: 'trend', kind: 'position', ...p }) as Agent;

test('switching the coin under an open agent: the same rule on the new coin, or nothing', () => {
  const eth = [ag({ id: 'trend-ETHUSDT-PERPETUAL', rule: 'trend' }), ag({ id: 'smart-ETH', rule: 'smart', kind: 'collect' }), ag({ id: 'rsi2h-ETHUSDT-PERPETUAL', rule: 'rsi2h', interval: '1h' })];
  assert.equal(sameRuleIn(ag({ id: 'trend-BTCUSDT-PERPETUAL', rule: 'trend' }), eth)?.id, 'trend-ETHUSDT-PERPETUAL');
  assert.equal(sameRuleIn(ag({ id: 'smart-BTC', rule: 'smart', kind: 'collect' }), eth)?.id, 'smart-ETH');
  assert.equal(sameRuleIn(ag({ id: 'rsi2h-BTCUSDT-PERPETUAL', rule: 'rsi2h', interval: '1h' }), eth)?.id, 'rsi2h-ETHUSDT-PERPETUAL');
  // No twin on that coin: the detail closes rather than showing another coin's agent.
  assert.equal(sameRuleIn(ag({ id: 'golden-BTCUSDT-PERPETUAL', rule: 'golden' }), eth), null);
  // An agent someone built reads one market: never carried over.
  assert.equal(sameRuleIn(ag({ id: 'made:1', rule: 'made' }), [ag({ id: 'made:2', rule: 'made' })]), null);
  // The same list (nothing changed yet) never answers with the agent itself.
  assert.equal(sameRuleIn(eth[0], eth), null);
});

test('자세히 from the market keeps the side it was pressed on', () => {
  const rule = ag({ kind: 'position', market: DEFAULT_MARKET });
  assert.equal(sideOf(rule, 'dex'), 'dex', 'DEX strategies open on the HSKSwap chart');
  assert.equal(sideOf(rule, 'cex'), 'cex');
  assert.equal(sideOf(ag({ kind: 'collect' }), 'cex'), 'dex', 'a schedule exists only on HSKSwap');
  // Asked from nowhere in particular (the chat, the builder): the agent's own side, as before.
  assert.equal(sideOf(rule), 'cex');
  assert.equal(sideOf(ag({ kind: 'collect' })), 'dex');
  assert.equal(sideOf(ag({ kind: 'position' })), null);
});
