import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_BARS, MIN_BARS, wheelIsChart, wheelPixels, wheelRange } from './chartWheel.ts';

test('the plain wheel belongs to the page; Ctrl, ⌘ or a click into the chart gives it to the chart', () => {
  assert.equal(wheelIsChart({ ctrlKey: false, metaKey: false }, false), false);
  assert.equal(wheelIsChart({ ctrlKey: true, metaKey: false }, false), true);
  assert.equal(wheelIsChart({ ctrlKey: false, metaKey: true }, false), true);
  assert.equal(wheelIsChart({ ctrlKey: false, metaKey: false }, true), true);
});

test('lines and pages are turned into pixels', () => {
  assert.equal(wheelPixels(3, 1), 96);
  assert.equal(wheelPixels(1, 2), 120);
  assert.equal(wheelPixels(100, 0), 100);
});

test('wheel down zooms out and up zooms in, around the bar under the pointer', () => {
  const r = { from: 100, to: 260 };
  const out = wheelRange(r, 200, 100, 0, 600);
  assert.ok(out.to - out.from > 160, 'more bars in view');
  const inn = wheelRange(r, 200, -100, 0, 600);
  assert.ok(inn.to - inn.from < 160, 'fewer bars in view');
  // The anchor keeps its place on the plot: its share of the way across is the same before and after.
  const share = (x: { from: number; to: number }) => (200 - x.from) / (x.to - x.from);
  assert.ok(Math.abs(share(out) - share(r)) < 1e-9 && Math.abs(share(inn) - share(r)) < 1e-9);
  // One notch is a modest step, not a jump.
  assert.ok((out.to - out.from) / 160 < 1.25 && (out.to - out.from) / 160 > 1.1);
});

test('a sideways wheel pans by its share of the plot; the span stays within its bounds', () => {
  const p = wheelRange({ from: 0, to: 100 }, 50, 0, 60, 600);
  assert.deepEqual(p, { from: 10, to: 110 });
  const tiny = wheelRange({ from: 0, to: 14 }, 7, -2000, 0, 600);
  assert.ok(Math.abs(tiny.to - tiny.from - MIN_BARS) < 1e-9);
  const huge = wheelRange({ from: 0, to: 5000 }, 2500, 5000, 0, 600);
  assert.ok(Math.abs(huge.to - huge.from - MAX_BARS) < 1e-9);
});
