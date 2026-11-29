// "Block 30,775,459 · read 2 min ago": the one line that says when, and at which block, numbers from the chain were
// read. The pure part: how old a read is, in the unit a person would say it in, and the block as a number to print.
// A block that is not known is not shown at all: the line then gives the time only.

export type Age = { unit: 'now' } | { unit: 'min' | 'hour' | 'day'; n: number };

/** How long ago `at` was, rounded down: under a minute is "just now"; a time in the future (a clock that is off) too. */
export function ageOf(at: number, now: number): Age {
  const m = Math.floor((now - at) / 60_000);
  if (!(m >= 1)) return { unit: 'now' };
  if (m < 60) return { unit: 'min', n: m };
  const h = Math.floor(m / 60);
  return h < 48 ? { unit: 'hour', n: h } : { unit: 'day', n: Math.floor(h / 24) };
}

/** A block number as it is printed (30,775,459), or undefined for anything that is not a real block number. */
export const blockText = (block: number | null | undefined): string | undefined =>
  (typeof block === 'number' && Number.isInteger(block) && block > 0 ? block.toLocaleString('en-US') : undefined);
