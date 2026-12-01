import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHOWCASE_VAULT, agentAt, tradeUrl, urlFor, viewAt } from './routes.ts';

test('each screen has its own address, and the address opens it again', () => {
  const at = { pathname: '/', search: '' };
  for (const v of ['trade', 'agents', 'build', 'mine', 'trust'] as const) {
    const u = new URL(urlFor(v, at), 'http://x');
    assert.equal(viewAt(u.search, u.hash), v, v);
  }
  assert.equal(urlFor('agents', at), '/#market');
  assert.equal(urlFor('mine', at), '/#mine');
});

test('pages opened by address keep working: ?vault=, ?vault alone, ?trust', () => {
  assert.equal(viewAt(`?vault=${SHOWCASE_VAULT}`, ''), 'vault');
  assert.equal(viewAt('?vault', ''), 'vault');
  assert.equal(viewAt('?trust', ''), 'trust');
  assert.equal(viewAt('', ''), null);
  assert.equal(viewAt('', '#nothing'), null);
  assert.equal(urlFor('vault', { pathname: '/', search: '' }, SHOWCASE_VAULT), `/?vault=${SHOWCASE_VAULT}`);
  assert.equal(urlFor('vault', { pathname: '/', search: '' }), '/?vault');
});

test('leaving a page opened by address drops its query and keeps anything else', () => {
  assert.equal(urlFor('trade', { pathname: '/', search: `?vault=${SHOWCASE_VAULT}` }), '/#trade');
  assert.equal(urlFor('agents', { pathname: '/', search: '?trust' }), '/#market');
  assert.equal(urlFor('mine', { pathname: '/', search: '?agent=abc' }), '/?agent=abc#mine');
});

test('one agent open on the trade screen has an address, and the address opens it again', () => {
  const at = { pathname: '/', search: '' };
  const dex = tradeUrl(at, { id: 'tsmom-BTCUSDT-PERPETUAL', side: 'dex' });
  assert.equal(dex, '/#trade?agent=tsmom-BTCUSDT-PERPETUAL');
  const u = new URL(dex, 'http://x');
  assert.equal(viewAt(u.search, u.hash), 'trade', 'still the trade screen');
  assert.deepEqual(agentAt(u.hash), { id: 'tsmom-BTCUSDT-PERPETUAL', side: 'dex' });
  const cex = new URL(tradeUrl(at, { id: 'made:abc', side: 'cex' }), 'http://x');
  assert.deepEqual(agentAt(cex.hash), { id: 'made:abc', side: 'cex' });
  // Closing it: plain #trade, nothing to open.
  assert.equal(tradeUrl(at, null), '/#trade');
  assert.equal(agentAt('#trade'), null);
  assert.equal(agentAt('#market?agent=x'), null, 'only the trade screen opens an agent');
  assert.equal(agentAt('#trade?side=cex'), null);
  // A share link's query stays.
  assert.equal(tradeUrl({ pathname: '/', search: '?agent=s1' }, { id: 'x-BTC', side: 'dex' }), '/?agent=s1#trade?agent=x-BTC');
});
