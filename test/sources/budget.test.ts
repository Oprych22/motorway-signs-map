import { afterEach, describe, expect, test, vi } from 'vitest';
import { production } from '../../infra/config.ts';
import { SOURCES } from '../../src/events/registry.ts';
import type { SourceName } from '../../src/events/types.ts';
import { closuresSource } from '../../src/sources/closures.ts';
import { limitsSource } from '../../src/sources/limits.ts';
import { nhSource } from '../../src/sources/nh.ts';
import type { SnapshotSource } from '../../src/sources/source.ts';
import { takingTurns, type CallLog } from '../../src/sources/turns.ts';
import { loadFixture } from '../fixtures/load.ts';

/** What the National Highways key allows, for all feeds together. */
const CALLS_A_MINUTE = 10;
const NEXT = 'https://api.data.nationalhighways.co.uk/next';

type Access = { getKey: () => Promise<string>; fetch: typeof fetch };
const MADE: Partial<Record<SourceName, (o: Access) => SnapshotSource>> = {
  'closures-unplanned': o => closuresSource({ type: 'unplanned', ...o }),
  'closures-planned': o => closuresSource({ type: 'planned', ...o }),
  'speed-limits-unplanned': o => limitsSource({ type: 'unplanned', ...o }),
  'speed-limits-planned': o => limitsSource({ type: 'planned', ...o }),
};

/** The minutes of the hour in which a schedule runs: "1/2", "30" or "0,2,4". */
function minutesOf(schedule: string): number[] {
  const [, minutes, rest] = /^cron\((\S+) (.+)\)$/.exec(schedule)!;
  expect(rest).toBe('* * * ? *');
  return minutes!.split(',').flatMap(part => {
    const [from, step] = part.split('/').map(Number);
    return step ? Array.from({ length: Math.ceil((60 - from!) / step) }, (_, i) => from! + i * step) : [from!];
  });
}

/** The same numbers every time. */
function dice(seed: number): () => number {
  let n = seed;
  return () => (n = (n * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}

afterEach(() => { vi.useRealTimers(); });

/** The Lambdas are stopped after this. */
const LAMBDA_MS = 50_000;

interface Days {
  /** How many seconds into its minute a run starts. */
  second: (feed: string) => number;
  pages: (feed: string) => number;
  /** How long a call takes, in ms, from a number between 0 and 1. */
  takes?: (random: number, feed: string) => number;
  /** How many calls of a signs run in this minute are answered 503 first. */
  signsFail?: (minute: number) => number;
  /** National Highways answers 429 to the calls over 10. */
  enforced?: boolean;
  /** Closures and limits do not wait. */
  unlimited?: boolean;
}

/** Two hours of production in pretended time, every run of every schedule. Gives the most calls in any 60 seconds. */
async function twoHours(o: Days): Promise<{ most: number; calls: number; refused: number; errors: string[]; longest: number }> {
  vi.useFakeTimers({ now: Date.parse('2026-12-20T00:00:00Z') });
  const random = dice(7);
  const takes = o.takes ?? (r => 300 + r * 250);
  const times: number[] = [];
  const errors: string[] = [];
  let [refused, longest] = [0, 0];
  const later = (ms: number) => new Promise<void>(done => { setTimeout(done, ms); });
  let log = { calls: [] as number[], version: 0 };
  const shared: CallLog = {
    read: async () => { await later(5); return log; },
    write: async (calls, version) => {
      await later(5);
      if (log.version !== version) return false;
      log = { calls, version: version + 1 };
      return true;
    },
  };
  const server = (feed: string, fails: number): typeof fetch => {
    let [made, page] = [0, 0];
    return async () => {
      const over = o.enforced && times.filter(at => at > Date.now() - 60_000).length >= CALLS_A_MINUTE;
      if (over) refused += 1;
      else times.push(Date.now());
      made += 1;
      const fail = made <= fails;
      await later(takes(random(), feed));
      if (over) return new Response('', { status: 429 });
      if (fail) return new Response('', { status: 503 });
      page += 1;
      return new Response('{}', page < o.pages(feed) ? { headers: { 'x-next': NEXT } } : {});
    };
  };
  const getKey = async () => 'not-a-real-key';
  const run = (feed: string, source: SnapshotSource) => {
    setTimeout(() => {
      const start = Date.now();
      void source.fetchPages()
        .catch((e: Error) => errors.push(`${feed}: ${e.message}`))
        .finally(() => { longest = Math.max(longest, Date.now() - start); });
    }, o.second(feed) * 1000);
  };
  for (let minute = 0; minute < 120; minute++) {
    run('signs', nhSource({ getKey, fetch: server('signs', o.signsFail?.(minute) ?? 0) }));
    for (const [name, make] of Object.entries(MADE) as [SourceName, (o: Access) => SnapshotSource][]) {
      if (!minutesOf(SOURCES[name].timing.schedule).includes(minute % 60)) continue;
      const answer = server(name, 0);
      run(name, o.unlimited ? make({ getKey, fetch: answer }) : takingTurns(shared, counted => make({ getKey, fetch: counted }), { fetch: answer }));
    }
    await vi.advanceTimersByTimeAsync(60_000);
  }
  await vi.advanceTimersByTimeAsync(120_000);
  times.sort((a, b) => a - b);
  const most = Math.max(...times.map((from, i) => times.slice(i).filter(at => at < from + 60_000).length));
  return { most, calls: times.length, refused, errors, longest };
}

const SIGN_PAGES = loadFixture().length;
/** As on 2026-12-19: planned closures fill 2 pages, the rest 1. */
const usual = (feed: string) => (feed === 'signs' ? SIGN_PAGES : feed === 'closures-planned' ? 2 : 1);
const endless = (feed: string) => (feed === 'signs' ? SIGN_PAGES : 99);
const random = dice(3);
/** The signs start at :12 every minute, to within 0.1 s (an hour of 2026-12-18); when the others do nobody says. */
const SECONDS: [string, (feed: string) => number][] = [
  ['together', () => 12],
  ['far apart', feed => ({ signs: 12, 'closures-unplanned': 55, 'closures-planned': 59 })[feed] ?? 1],
  ['the limits last', feed => ({ signs: 12, 'closures-unplanned': 1 })[feed] ?? 58],
  ['anywhere', feed => (feed === 'signs' ? 12 : random() * 59)],
];

describe.each(SECONDS)('the schedules starting %s', (_name, second) => {
  // Page times within a factor of 2, as here, are what makes this certain: after a much slower run than the next, more
  // of its calls fall in the same 60 seconds. Then the test below applies.
  test('signs of 5 pages without retries: at most 10 calls in any 60 seconds, and every run comes through', async () => {
    const { most, calls, errors } = await twoHours({ second, pages: usual });
    expect(SIGN_PAGES).toBe(5);
    expect(most).toBeLessThanOrEqual(CALLS_A_MINUTE);
    expect(errors).toEqual([]);
    expect(calls).toBe(120 * SIGN_PAGES + 2 * (30 + 2 + 28 + 1));
  });

  test('so too with endless lists of the others', async () => {
    expect((await twoHours({ second, pages: endless })).most).toBeLessThanOrEqual(CALLS_A_MINUTE);
  });

  test('a run that finds no room, with slow answers too, ends well before its Lambda is stopped', async () => {
    const { longest, errors } = await twoHours({ second, pages: endless, takes: (r, feed) => (feed === 'signs' ? 300 : r * 7_900) });
    expect(errors.filter(e => e.includes('No room')).length).toBeGreaterThan(0);
    expect(longest).toBeLessThan(LAMBDA_MS - 10_000);
  });

  // With retries it can pass 10, and National Highways then answers 429. Not certain: a run that has used both retries
  // has none left for a 429, and when that comes every minute, or with slow answers, some runs fail.
  test.each([
    ['1 call', 1, undefined], ['1 call and slow answers', 1, (r: number) => 50 + r * 3_000], ['2 calls', 2, undefined],
  ])('a signs run in three with %s failing: some calls are refused, and every signs run still succeeds', async (_what, fails, takes) => {
    const { refused, errors } = await twoHours({
      second, pages: usual, enforced: true, signsFail: minute => (minute % 3 === 0 ? fails : 0), ...(takes ? { takes } : {}),
    });
    expect(refused).toBeGreaterThan(0);
    expect(errors.filter(e => e.startsWith('signs'))).toEqual([]);
  });
});

test('without taking turns it would be more', async () => {
  expect((await twoHours({ second: SECONDS[1]![1], pages: endless, unlimited: true })).most).toBeGreaterThan(CALLS_A_MINUTE);
});

test('every source that production asks of National Highways is in those schedules', () => {
  const open = ['floods', 'holidays', 'weather', 'warnings', 'tfl'];
  expect(production.sources.filter(name => !open.includes(name)).toSorted()).toEqual(Object.keys(MADE).toSorted());
});
