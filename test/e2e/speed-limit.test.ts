import { describe, expect, it } from 'vitest';
import { judge, readResult, type Result } from '../../e2e/speed-limit.ts';

const run = (frame: number, detail: number): Result => ({ counts: true, frame, detail, text: '' });
const LIMIT = { frame: 60, detail: 900 };

describe('readResult', () => {
  it('reads what the speed check shows', () => {
    const text = 'Speed check finished\n95% of frames within: 33.4 ms\nWorst frame: 120 ms\nWorst time to detail: 412 ms\nat: England';
    expect(readResult(text)).toEqual({ counts: true, frame: 33.4, detail: 412, text });
  });

  it('does not count a run that says so itself, or one that cannot be read', () => {
    expect(readResult('This run does not count\n95% of frames within: 33.4 ms\nWorst time to detail: over 15 s').counts).toBe(false);
    expect(readResult('Speed check finished').counts).toBe(false);
  });
});

describe('judge', () => {
  it('takes the middle of the three runs, for each number on its own', () => {
    const { verdict, words } = judge([run(50, 800), run(400, 100), run(55, 2000)], LIMIT, true);
    expect(verdict).toBe('good');
    expect(words).toContain('95% of frames within 55 ms, detail within 800 ms');
  });

  it('fails in CI when either number is over its limit', () => {
    expect(judge([run(61, 1), run(61, 1), run(1, 1)], LIMIT, true).verdict).toBe('bad');
    expect(judge([run(1, 901), run(1, 901), run(1, 1)], LIMIT, true).verdict).toBe('bad');
  });

  it('cannot fail or pass in CI before there is a limit, and says what to write down', () => {
    const { verdict, words } = judge([run(80, 1000), run(80.1, 1001), run(90, 1200)], null, true);
    expect(verdict).toBe('not judged');
    expect(words).toContain('{ frame: 121, detail: 1502 }');
    expect(judge([{ ...run(0, 0), counts: false, text: 'why' }], null, true)).toEqual({ verdict: 'not judged', words: expect.stringContaining('why') });
  });

  it('leaves out one run that does not count, and takes the slower of the other two', () => {
    const one = [run(10, 100), { ...run(1, 1), counts: false, text: 'why' }, run(20, 200)];
    const { verdict, words } = judge(one, LIMIT, true);
    expect(verdict).toBe('good');
    expect(words).toContain('95% of frames within 20 ms, detail within 200 ms, the middle of the 2 of 3 runs that count');
  });

  it('two runs that do not count are a failure once there is a limit, and always on a machine of our own', () => {
    const broken = [run(1, 1), { ...run(1, 1), counts: false, text: 'why' }, { ...run(1, 1), counts: false, text: 'why' }];
    expect(judge(broken, LIMIT, true)).toEqual({ verdict: 'bad', words: expect.stringContaining('why') });
    expect(judge(broken, null, false).verdict).toBe('bad');
    expect(judge(broken, null, true).verdict).toBe('not judged');
  });

  it('does not hold other machines to the limit of CI', () => {
    expect(judge([run(900, 9000), run(900, 9000), run(900, 9000)], LIMIT, false).verdict).toBe('good');
  });
});
