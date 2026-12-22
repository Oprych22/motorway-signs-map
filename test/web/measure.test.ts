import { describe, expect, it } from 'vitest';
import { problems, readsOf, summarise, type Run } from '../../web/src/measure.ts';

const run = (over: Partial<Run> = {}): Run => ({
  frames: Array.from({ length: 100 }, (_, i) => ({ gap: i + 1, moving: true })),
  stops: [
    { place: 'the M25', ms: 120 },
    { place: 'Birmingham', ms: 480 },
  ],
  errors: [],
  interrupted: false,
  ready: true,
  signs: true,
  reads: { server: 40, bytes: 900_000, cache: 0 },
  ...over,
});

describe('summarise', () => {
  it('gives the 95th percentile, the worst frame and the share over 20 ms', () => {
    expect(summarise(run())).toMatchObject({ p95: 95, worst: 100, over20: 0.8, moving: 100, worstStop: 480, worstPlace: 'Birmingham' });
  });

  it('does not let quiet frames, when the map stands still, improve the result', () => {
    const still = Array.from({ length: 900 }, () => ({ gap: 1, moving: false }));
    expect(summarise(run({ frames: [...run().frames, ...still] }))).toMatchObject({ p95: 95, over20: 0.8, moving: 100, all: 1000 });
  });

  it('counts a long gap while standing still as the worst of all frames', () => {
    const frames = [...run().frames, { gap: 700, moving: false }];
    expect(summarise(run({ frames }))).toMatchObject({ worst: 100, worstAny: 700 });
  });

  it('is never valid when detail did not arrive, a file failed or the page was left', () => {
    expect(summarise(run()).valid).toBe(true);
    expect(summarise(run({ stops: [{ place: 'the M25', ms: null }, { place: 'Birmingham', ms: 90 }] }))).toMatchObject({
      valid: false,
      worstStop: null,
      worstPlace: 'the M25',
    });
    expect(summarise(run({ errors: ['Failed to fetch'] })).valid).toBe(false);
    expect(summarise(run({ interrupted: true })).valid).toBe(false);
    expect(summarise(run({ frames: [], stops: [] })).valid).toBe(false);
  });
});

describe('a run that does not count', () => {
  const why = (over: Partial<Run>): string => {
    expect(summarise(run(over)).valid).toBe(false);
    return problems(run(over)).join(' ');
  };

  it('says nothing about a good run', () => expect(problems(run())).toEqual([]));

  it('is one where the map was not ready before the start', () => expect(why({ ready: false })).toContain('not ready'));

  it('is one without the signs on the map', () => expect(why({ signs: false })).toContain('signs'));

  it('is one that read tiles from the cache, or none at all', () => {
    expect(why({ reads: { server: 40, bytes: 900_000, cache: 1 } })).toContain('cache');
    expect(why({ reads: { server: 0, bytes: 0, cache: 0 } })).toContain('No tiles');
  });

  it('is one where a file failed', () => expect(why({ errors: ['gone'] })).toContain('gone'));
});

describe('readsOf', () => {
  const url = 'https://example.com/tiles/roads.pmtiles';
  const read = (name: string, transferSize: number, encodedBodySize: number) => ({ name, transferSize, encodedBodySize });

  it('tells pieces sent by the server from pieces out of the cache', () => {
    expect(readsOf([read(url, 2700, 2391), read(url, 1300, 1000), read(url, 0, 500)], url)).toEqual({ server: 2, bytes: 3391, cache: 1 });
  });

  it('takes a piece that was only checked with the server, or sent in part, for a cached one', () => {
    expect(readsOf([read(url, 300, 2391)], url)).toEqual({ server: 0, bytes: 0, cache: 1 });
  });

  it('leaves out other files, and reads the map called off', () => {
    expect(readsOf([read('https://example.com/a.js', 900, 600), read(url, 0, 0), read(url, 300, 0)], url)).toEqual({ server: 0, bytes: 0, cache: 0 });
  });
});
