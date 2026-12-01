import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHOWCASE_VAULT, urlFor, viewAt } from './routes.ts';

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
