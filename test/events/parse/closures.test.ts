import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { parseClosures } from '../../../src/events/parse/closures.ts';
import { ShapeError } from '../../../src/signs/parse.ts';

const captures = JSON.parse(gunzipSync(readFileSync(
  new URL('../../fixtures/closures-2026-12-15.json.gz', import.meta.url),
)).toString('utf8')) as { planned: unknown[]; unplanned: unknown[] };

const parsePlanned = parseClosures('closures-planned');
const parseUnplanned = parseClosures('closures-unplanned');

const section = (place: string, posList: string) => ({
  locLinearLocation: {
    gmlLineString: { locGmlLineString: { posList } },
    supplementaryPositionalDescription: { locationDescription: place },
  },
});

const record = (over: Record<string, unknown> = {}) => ({
  idG: 'r1',
  situationRecordVersionTime: '2026-12-15T10:00:00.00Z',
  validity: {
    validityStatus: 'planned',
    validityTimeSpecification: { overallStartTime: '2026-12-15T20:00:00.00Z', overallEndTime: '2026-12-16T06:00:00.00Z' },
  },
  generalPublicComment: [{ comment: 'M1 northbound closure ' }],
  locationReference: section('M1 northbound between J1 and J2', '51.1 -0.1 51.2 -0.2'),
  ...over,
});

const page = (...records: unknown[]) => ({
  D2Payload: {
    situation: [{ idG: 's1', situationRecord: records.map(r => ({ sitRoadOrCarriagewayOrLaneManagement: r })) }],
  },
});

describe('the captures of 2026-12-15', () => {
  const planned = parsePlanned(captures.planned);
  const unplanned = parseUnplanned(captures.unplanned);

  test('reads the closure set on signs', () => {
    expect(unplanned).toHaveLength(1);
    const { line, ...rest } = unplanned[0]!;
    expect(rest).toEqual({
      source: 'closures-unplanned',
      id: 'signs/M11-S6230J/7-1797345792-b5180880-356a-4ae4-afb7-84aafe604192-close',
      kind: 'closure', title: 'M11 northbound within J6 before M25 J27 anti-clockwise access', status: 'active', management: 'laneClosures',
      place: 'M11 northbound within J6 before M25 J27 anti-clockwise access',
      // Its end is always 15 minutes after its start, also while it goes on for hours: not a time to believe.
      start: '2026-12-15T14:42:23.23Z', end: null,
    });
    expect(line).toHaveLength(9);
    expect(line[0]).toEqual([51.674544, 0.120628]);
  });

  test('keeps the management type: 292 carriageway closures, 534 other, 1 lane closure', () => {
    const counts: Record<string, number> = {};
    for (const e of [...planned, ...unplanned]) counts[String(e.management)] = (counts[String(e.management)] ?? 0) + 1;
    expect(counts).toEqual({ carriagewayClosures: 292, other: 534, laneClosures: 1 });
  });

  test('reads every record of every page, in both location shapes', () => {
    expect(planned).toHaveLength(826);
    expect(new Set(planned.map(e => e.id)).size).toBe(826);
    expect(planned.every(e => e.source === 'closures-planned')).toBe(true);
    // Every position in the files: 4,232 sections in groups and 191 alone.
    expect([...planned, ...unplanned].reduce((n, e) => n + e.line.length, 0)).toBe(37_498);
  });

  test('every event has a place, and, when planned, an end, and a line in England', () => {
    for (const e of [...planned, ...unplanned]) {
      expect(e.place).not.toBe('');
      // Of those set on signs the end is not to be believed, see readRecord.
      if (e.source === 'closures-planned') expect(e.end).toMatch(/Z$/);
      expect(e.line.length).toBeGreaterThanOrEqual(2);
      expect(e.line.every(([lat, lon]) => lat > 49 && lat < 56.5 && lon > -7 && lon < 2.5)).toBe(true);
    }
  });
});

test('a group of sections gives all their points and each place once', () => {
  const group = {
    locLocationGroupByList: {
      locationContainedInGroup: [
        section('M1 J1 exit', '51.1 -0.1 51.2 -0.2'),
        section('M1 J2 access', '51.5 -0.5 51.6 -0.6'),
        section('M1 J1 exit', '51.3 -0.3 51.4 -0.4'),
      ],
    },
  };
  const [event] = parsePlanned([page(record({ locationReference: group }))]);
  expect(event).toMatchObject({
    id: 's1/r1', title: 'M1 northbound closure', place: 'M1 J1 exit; M1 J2 access',
    line: [[51.1, -0.1], [51.2, -0.2], [51.5, -0.5], [51.6, -0.6], [51.3, -0.3], [51.4, -0.4]],
  });
});

test('of a repeated id the later version wins, whatever the order', () => {
  const at = (time: string, comment: string) =>
    page(record({ situationRecordVersionTime: time, generalPublicComment: [{ comment }] }));
  const older = at('2026-12-15T10:00:00.00Z', 'older');
  const newer = at('2026-12-15T11:00:00.00Z', 'newer');
  expect(parsePlanned([older, newer]).map(e => e.title)).toEqual(['newer']);
  expect(parsePlanned([newer, older]).map(e => e.title)).toEqual(['newer']);
});

test.each<[string, string | undefined, string | undefined, string]>([
  ['equal versions: the later in the feed', '2026-12-15T10:00:00.00Z', '2026-12-15T10:00:00.00Z', 'second'],
  ['no versions: the later in the feed', undefined, undefined, 'second'],
  ['only the first has a version: the first', '2026-12-15T10:00:00.00Z', undefined, 'first'],
  ['only the second has a version: the second', undefined, '2026-12-15T10:00:00.00Z', 'second'],
])('of a repeated id with %s wins', (_name, first, second, winner) => {
  const version = (time: string | undefined, comment: string) =>
    record({ situationRecordVersionTime: time, generalPublicComment: [{ comment }] });
  expect(parsePlanned([page(version(first, 'first'), version(second, 'second'))]).map(e => e.title)).toEqual([winner]);
});

test('no closures at all is a valid answer', () => {
  expect(parseUnplanned([{ D2Payload: { situation: [] } }])).toEqual([]);
});

test('one record without its details is kept, with gaps', () => {
  expect(parsePlanned([page({ idG: 'r1' })])).toEqual([{
    source: 'closures-planned', id: 's1/r1', kind: 'closure', title: '', place: '', status: null,
    start: null, end: null, line: [], management: null,
  }]);
});

test.each(['51.1 -0.1 51.2', '51.1 -0.1 x -0.2'])('an unreadable line "%s" is no line', posList => {
  const [event] = parsePlanned([page(record({ locationReference: section('M1', posList) }))]);
  expect(event).toMatchObject({ place: 'M1', line: [] });
});

const publication = { feedType: 'SituationPublication', publicationTime: '2026-12-15T14:56:37.37Z' };
const ending = (overallEndTime: string) => record({ validity: { validityTimeSpecification: { overallEndTime } } });

test('a publication that leaves the situation key out has no closures', () => {
  expect(parseUnplanned([{ D2Payload: publication }])).toEqual([]);
});

test('a record of another type is read like the rest', () => {
  const situationRecord = [{ sitAccident: { idG: 'b' } }, { sitRoadOrCarriagewayOrLaneManagement: record() }];
  const events = parseUnplanned([{ D2Payload: { situation: [{ idG: 's1', situationRecord }] } }]);
  expect(events.map(e => e.id)).toEqual(['s1/b', 's1/r1']);
});

test('a record without an id is named by its type', () => {
  const situationRecord = [{ sitAccident: { versionG: '1' } }];
  expect(() => parseUnplanned([{ D2Payload: { situation: [{ idG: 's1', situationRecord }] } }])).toThrow(/sitAccident/);
});

test.each([
  ['2026-07-01T10:00:00.00Z', '2026-07-01T10:00:00.00Z'],
  ['2026-07-01T10:00:00+01:00', '2026-07-01T09:00:00.000Z'],
])('the time %s becomes %s', (given, expected) => {
  expect(parsePlanned([page(ending(given))])[0]!.end).toBe(expected);
});

test.each(['2026-12-15T10:00:00', 'soonZ', 'soon'])('the time "%s" costs that record its time, not the feed', bad => {
  const events = parsePlanned([page(ending(bad), record({ idG: 'r2' }))]);
  expect(events.map(e => [e.id, e.end])).toEqual([['s1/r1', null], ['s1/r2', '2026-12-16T06:00:00.00Z']]);
});

describe('a list that looks cut short', () => {
  const records = (n: number) => Array.from({ length: n }, (_, i) => record({ idG: `r${i}` }));

  test('the first page of the capture alone is refused, both together are not', () => {
    expect(() => parsePlanned(captures.planned.slice(0, 1))).toThrow(ShapeError);
    expect(() => parsePlanned(captures.planned.slice(0, 1))).toThrow(/cut short/);
    expect(parsePlanned(captures.planned)).toHaveLength(826);
  });

  test('a last page of 500 records is full, one of 499 is not', () => {
    expect(() => parsePlanned([page(...records(500))])).toThrow(/cut short/);
    expect(() => parsePlanned([page(record()), page(...records(500))])).toThrow(/cut short/);
    expect(parsePlanned([page(...records(499))])).toHaveLength(499);
    expect(parsePlanned([page(...records(500)), { D2Payload: { situation: [] } }])).toHaveLength(500);
  });

  test('repeated records count too', () => {
    expect(() => parsePlanned([page(...Array.from({ length: 500 }, () => record()))])).toThrow(/cut short/);
  });
});

describe('a changed format is a ShapeError', () => {
  test.each<[string, unknown]>([
    ['a page that is text', '<html>Oops</html>'],
    ['a page without the situation list', { D2Payload: {} }],
    ['a situation without an id', { D2Payload: { situation: [{ situationRecord: [] }] } }],
    ['a situation without records', { D2Payload: { situation: [{ idG: 's1' }] } }],
    ['a record without an id', page(record({ idG: undefined }))],
    ['a situation that is not a list', { D2Payload: { ...publication, situation: {} } }],
    ['a payload without a list that is no publication', { D2Payload: { feedType: 'SituationPublication' } }],
    ['an error object', { statusCode: 500, message: 'Internal server error' }],
  ])('%s', (_name, bad) => {
    expect(() => parsePlanned([bad])).toThrow(ShapeError);
  });

  test('on any page', () => {
    expect(() => parsePlanned([page(record()), {}])).toThrow(/Page 2/);
  });

  test('a page without the situation key, when there are several', () => {
    const without = { D2Payload: publication };
    expect(() => parsePlanned([page(record()), without])).toThrow(ShapeError);
    expect(() => parsePlanned([page(record()), without])).toThrow(/Page 2/);
    expect(() => parsePlanned([without, page(record())])).toThrow(/Page 1/);
  });
});
