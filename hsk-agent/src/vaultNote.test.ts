import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNote, shortHash } from './vaultNote.ts';
import { chainNote } from './runner.ts';

const H = '0x693fcfc8e0a9f9a9f3cdda1747b6981df6c9a4a73d152b8b24492b437c1b58f6';

test('the live note with a decision record reads as agent, reason and mode, the hash kept apart', () => {
  // The note of the one agent trade in the showcase vault, as stored on chain.
  const r = readNote(`${H} BTC basket: rebalance to 67%, auto`);
  assert.deepEqual(r, { hash: H, agent: { base: 'BTC', rule: 'basket' }, why: { k: 'weight', pct: '67' }, mode: 'auto' });
  assert.equal(shortHash(H), '0x693f…58f6');
});

test('every note the runner writes reads back, with and without a hash', () => {
  const whys = [{ k: 'signalOn' }, { k: 'signalOff' }, { k: 'plan' }, { k: 'weight', pct: 40 }, { k: 'daily', mult: 1.5 }, { k: 'stop', pct: 10, key: 'x' }, { k: 'take', pct: 20, key: 'y' }] as const;
  const want = [{ k: 'signalOn' }, { k: 'signalOff' }, { k: 'plan' }, { k: 'weight', pct: '40' }, { k: 'daily', mult: '1.5' }, { k: 'stop', pct: '10' }, { k: 'take', pct: '20' }];
  whys.forEach((w, i) => {
    for (const mode of ['auto', 'ask'] as const) {
      const plain = readNote(chainNote('ETH trend200', w, mode));
      assert.deepEqual(plain, { agent: { base: 'ETH', rule: 'trend200' }, why: want[i], mode: mode === 'auto' ? 'auto' : 'approved' }, `${w.k} ${mode}`);
      const hashed = readNote(chainNote('ETH trend200', w, mode, H));
      assert.equal(hashed.hash, H);
      assert.deepEqual(hashed.why, want[i]);
    }
  });
});

test('a note that is not the runner\'s keeps its words, never the raw hash', () => {
  assert.deepEqual(readNote('Moa chat: buy 5 USDT of BTC'), { text: 'Moa chat: buy 5 USDT of BTC' });
  assert.deepEqual(readNote(`${H} something else`), { hash: H, text: 'something else' });
  assert.deepEqual(readNote(H), { hash: H });
  assert.deepEqual(readNote(''), {});
  // cut short by the 120-character limit inside the mode: the reason still reads, the mode is left out
  assert.deepEqual(readNote('Moa agent BTC basket: rebalance to 67%, standing ord'), { agent: { base: 'BTC', rule: 'basket' }, why: { k: 'weight', pct: '67' } });
});
