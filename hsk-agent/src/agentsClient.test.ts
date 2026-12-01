import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheOrWait, scoringNow } from './agentsClient.ts';

// Round 10 (team S): a slow cache is waited for, said ("점수 계산 중"), and never replaced by scoring in the browser.
const realFetch = globalThis.fetch;
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('a server still scoring is asked again until it answers; the screens can say so meanwhile', async () => {
  let calls = 0, sawScoring = false;
  globalThis.fetch = (async () => {
    calls++;
    if (calls > 1) sawScoring ||= scoringNow();
    return calls < 3 ? answer(503, { error: 'The agents could not be scored right now.' }) : answer(200, { sets: [{ at: 123, key: 'm:X', agents: [] }] });
  }) as typeof fetch;
  try {
    const got = await cacheOrWait('keys=m:X', { pause: 5, max: 5_000 });
    assert.deepEqual(got, { agents: [], at: 123 });
    assert.equal(calls, 3);
    assert.equal(sawScoring, true, '"scoring" was on while it waited');
    assert.equal(scoringNow(), false, 'and off again once it answered');
  } finally { globalThis.fetch = realFetch; }
});

test('after the longest wait it fails (the screens offer a retry); leaving the screen stops the asking', async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return answer(503, {}); }) as typeof fetch;
  try {
    await assert.rejects(cacheOrWait('', { pause: 5, max: 40 }));
    assert.equal(scoringNow(), false);
    const stop = new AbortController();
    const p = cacheOrWait('', { pause: 50, max: 60_000, signal: stop.signal });
    await new Promise((r) => setTimeout(r, 10));
    const n = calls;
    stop.abort();
    await assert.rejects(p);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(calls, n, 'no ask after the screen moved on');
  } finally { globalThis.fetch = realFetch; }
});
