import { expect, test } from 'vitest';
import type { RawHour } from '../../src/history/hour.ts';
import { hoursOf, runHistory, type DaysFile } from '../../src/history/run.ts';
import type { Sign } from '../../src/signs/types.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import type { LiveFiles } from '../../src/traffic/run.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const stretch = roads.byId.get('M6/southbound/J19-J18')!;
const [lat, lon] = stretch.line[2]!;
const sign = (id: string): Sign => ({
  id, road: 'M6', direction: 'southbound', place: 'M6 southbound between J19 and J18', lat, lon, size: null, type: 'x', lines: ['QUEUE'], setAt: '2026-12-18T16:50:00Z',
});
const NOW = new Date('2026-12-18T18:34:00Z');
const H17 = new Date('2026-12-18T17:00:00Z');
const H18 = new Date('2026-12-18T18:00:00Z');

/** Checks every minute from `from` to `to` (minutes of the hour), one queueing sign all the time. */
const raw = (hour: Date, from = -5, to = 60): RawHour => ({
  hour, sources: {}, outlines: new Map(), signs: [{ at: new Date(hour.getTime() - 600_000), signs: [sign('a')] }],
  checks: Array.from({ length: to - from }, (_, i) => new Date(hour.getTime() + (from + i) * 60_000)).filter(c => c <= NOW),
});
const nothing = (hour: Date): RawHour => ({ hour, signs: [], checks: [], sources: {}, outlines: new Map() });

function memory(files: Record<string, unknown> = {}, meanwhile: (() => void)[] = []) {
  const log: { key: string; body: string; cacheControl?: string }[] = [];
  let version = 1;
  const store: LiveFiles = {
    read: async key => files[key] ?? null,
    readVersioned: async key => {
      const found = files[key] ? { body: structuredClone(files[key]), version: `v${version}` } : null;
      const other = meanwhile.shift();
      if (other) { other(); version += 1; }
      return found;
    },
    write: async (key, body, cacheControl, ifVersion) => {
      if (ifVersion !== undefined && ifVersion !== (files[key] ? `v${version}` : null)) return false;
      files[key] = structuredClone(body);
      if (key === 'history/days.json') version += 1;
      log.push({ key, body: JSON.stringify(body), cacheControl });
      return true;
    },
  };
  return { files, store, log, putRows: async (key: string, rows: object[]) => { log.push({ key, body: JSON.stringify(rows) }); } };
}
const run = (m: ReturnType<typeof memory>, hours: Date[], read: (hour: Date) => RawHour = h => raw(h)) =>
  runHistory({ hours, now: NOW, read: async h => read(h), files: m.store, putRows: m.putRows, roads, env: 'production', recorded: false });
const days = (m: ReturnType<typeof memory>) => m.files['history/days.json'] as DaysFile;

test('writes the facts, then the hour that names them, the rows, and the days last', async () => {
  const m = memory();
  expect(await run(m, [H17])).toEqual({ hours: 1, last: '2026-12-18T18:00:00.000Z' });
  expect(m.log.map(l => l.key)).toEqual([
    expect.stringMatching(/^history\/signs-\w{12}\.json$/), 'history/replay/2026-12-18/17.json',
    'history/spans/day=2026-12-18/17.json.gz', 'history/coverage/day=2026-12-18/17.json.gz', 'history/days.json',
  ]);
  expect(JSON.parse(m.log[2]!.body)).toEqual([expect.objectContaining({ stretch: stretch.id, state: 'queue', start: '2026-12-18T17:00:00.000Z', end: '2026-12-18T18:00:00.000Z' })]);
  expect(JSON.parse(m.log[3]!.body)).toEqual([{ hour: '2026-12-18T17:00:00.000Z', known_minutes: 60 }]);
});

test('two runs of one hour write the same bytes', async () => {
  const [a, b] = [memory(), memory()];
  await run(a, [H17]);
  await run(b, [H17]);
  await run(b, [H17]);
  expect(b.log.slice(-5)).toEqual(a.log);
});

test('a finished hour is kept by browsers for an hour, a recent one and the days for a minute', async () => {
  const m = memory();
  await run(m, [new Date('2026-12-18T16:00:00Z'), H17, H18]);
  const cache = (key: string) => m.log.find(l => l.key === key)!.cacheControl;
  expect(cache('history/replay/2026-12-18/16.json')).toBe('public, max-age=3600');
  expect(cache('history/replay/2026-12-18/17.json')).toBe('public, max-age=60');
  expect(cache('history/replay/2026-12-18/18.json')).toBe('public, max-age=60');
  expect(cache('history/days.json')).toBe('public, max-age=60');
  expect(m.log.find(l => l.key.startsWith('history/signs-'))!.cacheControl).toBe('public, max-age=31536000, immutable');
});

test('the days hold each quarter, first and last; other days stay as they were', async () => {
  const before: DaysFile = { first: '2026-12-17T11:14:00.000Z', last: '2026-12-17T20:00:00.000Z', days: { '2026-12-17': Array(96).fill(3) as number[] } };
  const m = memory({ 'history/days.json': before });
  await run(m, [H17, H18]);
  const { first, last, days: all } = days(m);
  expect([first, last]).toEqual(['2026-12-17T11:14:00.000Z', '2026-12-18T18:34:00.000Z']);
  expect(all['2026-12-17']).toEqual(before.days['2026-12-17']);
  expect(all['2026-12-18']!.slice(66, 77)).toEqual([null, null, 1, 1, 1, 1, 1, 1, 1, null, null]);
  expect(all['2026-12-18']).toHaveLength(96);
});

test('days changed by another run meanwhile: read again, and both stay', async () => {
  const m = memory({ 'history/days.json': { first: 'x', last: 'x', days: {} } }, [() => {
    m.files['history/days.json'] = { first: '2026-12-18T11:14:00.000Z', last: '2026-12-18T12:00:00.000Z', days: { '2026-12-16': [7] } };
  }]);
  await run(m, [H17]);
  expect(Object.keys(days(m).days).sort()).toEqual(['2026-12-16', '2026-12-18']);
  expect(days(m).first).toBe('2026-12-18T11:14:00.000Z');
});

test('days that keep changing are an error after 5 tries', async () => {
  const m = memory({ 'history/days.json': { first: 'x', last: 'x', days: {} } }, Array(9).fill(() => undefined) as (() => void)[]);
  await expect(run(m, [H17])).rejects.toThrow(/days.json/);
});

test('an hour without any raw files is written as unknown, and is no error', async () => {
  const m = memory();
  expect(await run(m, [H17], nothing)).toEqual({ hours: 1, last: null });
  expect(m.files['history/replay/2026-12-18/17.json']).toMatchObject({ start: null, steps: [], known: [] });
  expect(m.log.find(l => l.key.startsWith('history/spans'))!.body).toBe('[]');
  expect(m.files).not.toHaveProperty(['history/days.json']);
});

test('an hour that is now unknown empties its quarters', async () => {
  const m = memory({ 'history/days.json': { first: '2026-12-18T17:00:00.000Z', last: '2026-12-18T19:00:00.000Z', days: { '2026-12-18': Array(96).fill(2) as number[] } } });
  await run(m, [H17], nothing);
  expect(days(m).days['2026-12-18']!.slice(67, 73)).toEqual([2, null, null, null, null, 2]);
});

test('without a range, this hour and the one before; with one, at most 6 whole hours', () => {
  expect(hoursOf({}, NOW)).toEqual([H17, H18]);
  expect(hoursOf({ from: '2026-12-18T17:00:00Z', to: '2026-12-18T19:00:00Z' }, NOW)).toEqual([H17, H18]);
  expect(hoursOf({ from: '2026-12-18T12:00:00Z', to: '2026-12-18T18:00:00Z' }, NOW)).toHaveLength(6);
  for (const [from, to] of [['2026-12-18T11:00:00Z', '2026-12-18T18:00:00Z'], ['2026-12-18T17:30:00Z', '2026-12-18T18:00:00Z'], ['2026-12-18T17:00:00Z', '2026-12-18T17:00:00Z'], ['soon', 'later']])
    expect(() => hoursOf({ from: from!, to: to! }, NOW)).toThrow(/whole hours/);
  expect(() => hoursOf({ from: '2026-12-18T17:00:00Z' }, NOW)).toThrow(/whole hours/);
});
