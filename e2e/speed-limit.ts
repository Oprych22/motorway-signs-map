/*
 * The highest numbers of the first three CI runs, 2026-12-17 (each 1.5 times its measurement): { 251, 2159 },
 * { 326, 2531 } and { 251, 1776 }. The highest of three keeps a slow machine on one day from failing the deploy.
 * To measure again, set this to null: each CI run then warns "Speed not judged" with the numbers.
 *
 * What the limit is worth: CI machines have no graphics chip, so this says nothing about a visitor's phone. It only
 * catches the page getting much slower than it was. Measure again after a change of machine in ci.yml.
 */
export const CI_LIMIT: Limit | null = { frame: 326, detail: 2531 };

/**
 * While the past plays: four pictures a second are work of their own, so the limit above does not fit. Set the same way,
 * 2026-12-19, from { 425, 4290 }, { 551, 6494 } and { 500, 6143 }.
 */
export const CI_LIMIT_PLAYING: Limit | null = { frame: 551, detail: 6494 };

export interface Limit {
  /** 95% of the frames while the map moves took at most this long, in ms. */
  frame: number;
  /** From a stop to all detail being drawn, at the slowest place, in ms. */
  detail: number;
}

export type Result = Limit & { counts: boolean; text: string };

/** From the text under "Copy results" of `?measure`. */
export function readResult(text: string): Result {
  const number = (label: string): number => Number(new RegExp(`^${label}: ([\\d.]+) ms$`, 'm').exec(text)?.[1] ?? NaN);
  const [frame, detail] = [number('95% of frames within'), number('Worst time to detail')];
  return { counts: text.startsWith('Speed check finished') && !Number.isNaN(frame + detail), frame, detail, text };
}

const middle = (numbers: number[]): number => numbers.sort((a, b) => a - b)[Math.floor(numbers.length / 2)]!;

/**
 * The middle of the runs that count. One run that does not count (a slow moment of a shared machine) is left out, and
 * of the two left the slower is taken; with more than one left out there is nothing to compare.
 */
export function judge(all: Result[], limit: Limit | null, inCi: boolean): { verdict: 'good' | 'bad' | 'not judged'; words: string } {
  const runs = all.filter(run => run.counts);
  const bad = all.find(run => !run.counts);
  const waiting = inCi && limit === null;
  if (bad && (runs.length < 2 || all.length - runs.length > 1))
    return { verdict: waiting ? 'not judged' : 'bad', words: `Too few runs count, so there is nothing to compare. ${bad.text}` };
  const frame = middle(runs.map(run => run.frame));
  const detail = middle(runs.map(run => run.detail));
  const of = runs.length === all.length ? `the middle of ${runs.length} runs` : `the middle of the ${runs.length} of ${all.length} runs that count`;
  const words = `95% of frames within ${frame} ms, detail within ${detail} ms, ${of}`;
  if (!inCi) return { verdict: 'good', words: `${words}. The limit is for CI's machines only` };
  if (!limit) {
    const next = `{ frame: ${Math.ceil(frame * 1.5)}, detail: ${Math.ceil(detail * 1.5)} }`;
    return { verdict: 'not judged', words: `${words}. No limit yet: set it in e2e/speed-limit.ts to ${next}` };
  }
  const fine = frame <= limit.frame && detail <= limit.detail;
  return { verdict: fine ? 'good' : 'bad', words: `${words}; the limits are ${limit.frame} and ${limit.detail} ms` };
}
