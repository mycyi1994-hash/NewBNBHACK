import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clamp01, countAt, easeOut, lerp, linePath, mixAt, sampleAt, staggerDelay, wordStep } from './tween.ts';
import { stakeOf, won } from './vsHold.ts';

test('easeOut starts at 0, ends at 1, never goes back and is ahead of linear', () => {
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.equal(easeOut(-3), 0);
  assert.equal(easeOut(7), 1);
  let last = 0;
  for (let i = 1; i <= 100; i++) { const v = easeOut(i / 100); assert.ok(v >= last, `monotone at ${i}`); last = v; }
  assert.ok(easeOut(0.5) > 0.5, 'ease-out is past half way at half time');
});

test('lerp and clamp01', () => {
  assert.equal(lerp(10, 20, 0), 10);
  assert.equal(lerp(10, 20, 1), 20);
  assert.equal(lerp(10, 20, 0.25), 12.5);
  assert.equal(clamp01(-1), 0);
  assert.equal(clamp01(2), 1);
  assert.equal(clamp01(0.3), 0.3);
});

test('a counting amount in 만원: starts on the stake, ends on the exact figure, whole 만원 in between', () => {
  const stake = stakeOf('ko'), to = stake * 1.5932, f = (v: number) => won('ko', v);
  assert.equal(countAt(stake, to, 0, f), '100만원');
  assert.equal(countAt(stake, to, 1, f), won('ko', to));
  assert.equal(countAt(stake, to, 1, f), '159만원');
  let last = 100;
  for (let i = 0; i <= 60; i++) {
    const s = countAt(stake, to, i / 60, f);
    assert.match(s, /^\d{1,3}(,\d{3})*만원$/, s);
    const n = Number(s.replace(/[^\d]/g, ''));
    assert.ok(n >= last && n <= 159, `${s} is between the stake and the end, and never goes back`);
    last = n;
  }
});

test('a counting amount going down, and in dollars', () => {
  const f = (v: number) => won('en', v);
  assert.equal(countAt(1000, 934.4, 0, f), '$1,000');
  assert.equal(countAt(1000, 934.4, 1, f), '$934');
  assert.equal(countAt(1000, 1590.2, 0.5, f), won('en', lerp(1000, 1590.2, easeOut(0.5))));
  let last = 1000;
  for (let i = 0; i <= 40; i++) { const n = Number(countAt(1000, 934.4, i / 40, f).replace(/[^\d]/g, '')); assert.ok(n <= last && n >= 934); last = n; }
  // Past the end, or nothing to count: the end's own text, untouched by rounding on the way.
  assert.equal(countAt(1000, 1590.2, 1.4, f), '$1,590');
  assert.equal(countAt(1234.56, 1234.56, 0.3, f), '$1,235');
  // 1억 and over keeps its own format.
  assert.equal(countAt(1e6, 2.5e8, 1, (v) => won('ko', v)), '2.5억원');
});

test('stagger: a step apart, capped', () => {
  assert.equal(staggerDelay(0), 0);
  assert.equal(staggerDelay(2), 90);
  assert.equal(staggerDelay(40), 315);
  assert.equal(staggerDelay(-1), 0);
  assert.equal(staggerDelay(3, 30, 60), 60);
});

test('a text appearing word by word is out within 1.2 s however long it is', () => {
  for (const n of [1, 2, 8, 30, 120]) {
    const step = wordStep(n);
    assert.ok(step >= 0 && step <= 40);
    assert.ok((n - 1) * step + 300 <= 1200 + 1e-9, `${n} words take ${(n - 1) * step + 300} ms`);
  }
  assert.equal(wordStep(1), 0);
  assert.equal(wordStep(5), 40);
});

test('sampleAt reads a polyline at even steps, and mixAt blends two curves of different lengths', () => {
  const a = [[0, 0], [100, 100]] as const, b = [[0, 50], [50, 0], [100, 50]] as const;
  assert.deepEqual(sampleAt(a, 5, 100), [0, 25, 50, 75, 100]);
  assert.deepEqual(sampleAt(b, 5, 100), [50, 25, 0, 25, 50]);
  assert.deepEqual(sampleAt([], 5, 100), []);
  // A curve that covers only part of the width holds its ends.
  assert.deepEqual(sampleAt([[25, 10], [75, 30]], 5, 100), [10, 10, 20, 30, 30]);
  const sa = sampleAt(a, 5, 100), sb = sampleAt(b, 5, 100);
  assert.deepEqual(mixAt(sa, sb, 0, 100).map((p) => p[1]), sa);
  assert.deepEqual(mixAt(sa, sb, 1, 100).map((p) => p[1]), sb);
  assert.deepEqual(mixAt(sa, sb, 0.5, 100), [[0, 25], [25, 25], [50, 25], [75, 50], [100, 75]]);
  assert.equal(linePath([[0, 1], [10, 2.345], [20, 3]]), 'M0.0,1.0L10.0,2.3L20.0,3.0');
});
