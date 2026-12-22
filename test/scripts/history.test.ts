import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import { differences, madeUp, withRows } from '../../scripts/compare.ts';
import { checkKeys, hoursBetween, localFiles, pieces, remakes } from '../../scripts/history.ts';
import { sumsQueries } from '../../src/history/queries.ts';
import { sumsInCode } from '../../src/history/sums.ts';

test('one check a minute, from the times in the log', () => {
  expect(checkKeys([
    { timestamp: '2026-12-18 14:56:07.120' }, { timestamp: '2026-12-18 14:55:42.957' }, { timestamp: '2026-12-18 14:55:59.001' },
  ])).toEqual(['raw/checks/2026/12/18/1455', 'raw/checks/2026/12/18/1456']);
});

test('a time that cannot be read is an error, not a wrong key', () => {
  expect(() => checkKeys([{ timestamp: 'soon' }])).toThrow(/soon/);
});

test('a long range is asked for in pieces of 6 hours', () => {
  const at = (iso: string) => new Date(iso);
  expect(pieces(at('2026-12-18T11:14:00Z'), at('2026-12-19T01:00:00Z'))).toEqual([
    { from: at('2026-12-18T11:14:00Z'), to: at('2026-12-18T17:14:00Z') },
    { from: at('2026-12-18T17:14:00Z'), to: at('2026-12-18T23:14:00Z') },
    { from: at('2026-12-18T23:14:00Z'), to: at('2026-12-19T01:00:00Z') },
  ]);
});

test('every hour that the range touches is made', () => {
  const hours = (from: string, to: string) => hoursBetween(new Date(from), new Date(to)).map(h => h.toISOString().slice(11, 16));
  expect(hours('2026-12-18T11:14:00Z', '2026-12-18T13:00:00Z')).toEqual(['11:00', '12:00']);
  expect(hours('2026-12-18T11:00:00Z', '2026-12-18T11:01:00Z')).toEqual(['11:00']);
});

test('files made here are written and read as in the bucket', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'history-'));
  const files = localFiles(pathToFileURL(`${folder}/`));
  expect(await files.readVersioned('history/days.json')).toBeNull();
  expect(await files.write('history/replay/2026-12-18/11.json', { a: 1 }, 'x')).toBe(true);
  expect(JSON.parse(readFileSync(join(folder, 'history/replay/2026-12-18/11.json'), 'utf8'))).toEqual({ a: 1 });
  expect(await files.read('history/replay/2026-12-18/11.json')).toEqual({ a: 1 });
});

test('a remake asks the Lambda for 6 whole hours at a time, up to the hour that is running', () => {
  expect(remakes(new Date('2026-12-18T11:14:00Z'), new Date('2026-12-19T01:10:00Z'))).toEqual([
    { from: '2026-12-18T11:00:00.000Z', to: '2026-12-18T17:00:00.000Z' },
    { from: '2026-12-18T17:00:00.000Z', to: '2026-12-18T23:00:00.000Z' },
    { from: '2026-12-18T23:00:00.000Z', to: '2026-12-19T02:00:00.000Z' },
  ]);
});

describe('comparing the SQL with the code', () => {
  const made = madeUp({ today: '2027-11-05', daysBack: 62, stretches: 8, seed: 7 });
  const sums = () => sumsInCode({ ...made, bankHolidays: new Set<string>(), today: '2027-11-05' });

  test('the same sums differ in nothing, and every other number is named', () => {
    expect(differences(sums(), sums())).toEqual([]);
    const other = sums();
    other.knownMinutes[3]! += 1;
    other.stretches[0]!.longestMinutes += 1;
    const gone = other.stretches.pop()!;
    const found = differences(other, sums());
    expect(found).toHaveLength(3);
    expect(found[0]).toMatch(/^knownMinutes/);
    expect(found[1]).toContain(`${other.stretches[0]!.stretch} longestMinutes`);
    expect(found[2]).toContain(gone.stretch);
  });

  test('a stretch that only Athena has is a difference too', () => {
    const other = sums();
    other.stretches.pop();
    expect(differences(sums(), other)).toHaveLength(1);
  });

  test('the made-up rows reach what is easy to get wrong', () => {
    const { stretches, countedDays } = sums();
    expect(stretches).toHaveLength(8);
    expect(stretches.some(s => s.timesQueued > 0 && s.closedDays > 0 && s.slowMinutes > 0)).toBe(true);
    expect(stretches.some(s => s.usualDays.some(n => n > 0))).toBe(true);
    expect(countedDays.some(n => n < 8)).toBe(true);
    expect(madeUp({ today: '2027-11-05', daysBack: 62, stretches: 8, seed: 7 })).toEqual(made);
  });

  test('the real queries run over rows put in their place, also over none', () => {
    const sql = sumsQueries({ database: 'db', today: '2027-11-05', notUsual: [] });
    const all = Object.values(withRows(sql, 'db', made)).join('\n');
    expect(all).not.toContain('"db".');
    expect(all).toContain(`'${made.spans[0]!.stretch}'`);
    expect(Object.values(withRows(sql, 'db', { spans: [], coverage: [] })).join('\n')).toContain('WHERE false');
  });
});
