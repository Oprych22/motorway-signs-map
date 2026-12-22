import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { fetchFeatures, nextTurn } from '../../scripts/fetch-features.ts';

describe('nextTurn, when the key may be used', () => {
  test.each([
    ['12:02:30', 0, '12:02:30'],
    ['12:02:10', 0, '12:02:30'], // first production's own calls, at the start of the minute
    ['12:02:31', 1, '12:02:31'],
    ['12:02:31', 2, '12:04:30'], // two a minute
    ['12:02:51', 0, '12:04:30'], // too late to be done in this minute
    ['12:03:30', 0, '12:04:30'], // odd minutes are for the closures
    ['12:28:51', 0, '12:32:30'], // :30 and :44 are for what production asks hourly
    ['12:30:30', 0, '12:32:30'],
    ['12:43:00', 0, '12:46:30'],
    ['23:59:00', 0, '00:00:30'],
  ])('at %s, with %i made in this minute: at %s', (now, made, then) => {
    expect(nextTurn(new Date(`2026-12-19T${now}Z`), made).toISOString().slice(11, 19)).toBe(then);
  });
});

/** National Highways: 3 pages of phones, one of refuge areas. A clock that only moves when somebody waits. */
function service({ status = 200, next = (n: number): string | null => `/rlf/v1.0/roadLimitsAndFeatures?limitOrFeatureType=emergencyTelephone&page=${n}` } = {}) {
  let now = Date.parse('2026-12-19T12:26:40Z');
  const calls: { at: string; url: string; key: string | null }[] = [];
  const folder = mkdtempSync(join(tmpdir(), 'features-'));
  const run = (key: string | undefined = 'secret') => fetchFeatures({
    folder, key,
    now: () => new Date(now),
    sleep: ms => { now += ms; return Promise.resolve(); },
    log: () => undefined,
    fetch: (input, init) => {
      const url = new URL(input);
      calls.push({ at: new Date(now).toISOString().slice(11, 19), url: url.href, key: new Headers(init?.headers).get('Ocp-Apim-Subscription-Key') });
      const type = url.searchParams.get('limitOrFeatureType')!;
      const page = Number(url.searchParams.get('page') ?? 1);
      const more = type === 'emergencyTelephone' && page < 3 ? next(page + 1) : null;
      return Promise.resolve(new Response(JSON.stringify({ type, page }), { status, headers: more ? { 'x-next': new URL(more, url).href } : {} }));
    },
  });
  return { run, calls, folder };
}

describe('fetchFeatures', () => {
  test('reads every page of both kinds into a file each, at most 2 calls in a minute that is free', async () => {
    const { run, calls, folder } = service();
    await run();
    expect(calls.map(c => c.at)).toEqual(['12:26:40', '12:26:40', '12:28:30', '12:28:30']);
    expect(calls.every(c => c.key === 'secret' && c.url.startsWith('https://api.data.nationalhighways.co.uk/rlf/v1.0/'))).toBe(true);
    expect(readdirSync(folder).sort()).toEqual(['rlf-emergencyArea-all.json', 'rlf-emergencyTelephone-all.json']);
    expect(JSON.parse(readFileSync(join(folder, 'rlf-emergencyTelephone-all.json'), 'utf8'))).toEqual([1, 2, 3].map(page => ({ type: 'emergencyTelephone', page })));
  });

  test('a refusal stops it at once: production needs the calls that are left', async () => {
    const { run, calls, folder } = service({ status: 429 });
    await expect(run()).rejects.toThrow('429');
    expect(calls).toHaveLength(1);
    expect(readdirSync(folder)).toEqual([]);
  });

  test('paging that goes round, or to another host, stops', async () => {
    const round = service({ next: () => '/rlf/v1.0/roadLimitsAndFeatures?limitOrFeatureType=emergencyTelephone&page=1' });
    await expect(round.run()).rejects.toThrow('too many pages');
    expect(round.calls.length).toBeLessThan(20);
    const away = service({ next: () => 'https://elsewhere.example/' });
    await expect(away.run()).rejects.toThrow('unexpected host');
  });

  test('without a key it asks nothing', async () => {
    const { run, calls } = service();
    await expect(run('')).rejects.toThrow('NH_API_KEY');
    expect(calls).toEqual([]);
  });
});
