import { describe, expect, test } from 'vitest';
import { parseLimits } from '../../src/events/parse/limits.ts';
import type { Freshness, RoadEvent, SourceName } from '../../src/events/types.ts';
import { readLimits } from '../../src/issues/limits.ts';
import { kmBetween } from '../../src/network/geo.ts';
import { placeLimit } from '../../src/issues/place.ts';
import { readIssues } from '../../src/issues/read.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import { loadLimits } from '../fixtures/load.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const capture = loadLimits();
const planned = parseLimits('speed-limits-planned')(capture.planned);
const unplanned = parseLimits('speed-limits-unplanned')(capture.unplanned);
const NOW = new Date('2026-12-19T23:05:00Z');
const read = (limits: RoadEvent[], ages: Partial<Record<SourceName, number>> = {}) => readLimits({
  limits, roads, now: NOW, env: 'production',
  fresh: new Map((['speed-limits-planned', 'speed-limits-unplanned'] as const).map((source): [SourceName, Freshness] =>
    [source, { source, okAt: new Date(NOW.getTime() - (ages[source] ?? 1) * 60_000).toISOString(), eventCount: 1 }])),
});

const whole = roads.byId.get('M6/northbound/J4-J4A')!.line;
const J4 = 'M6 northbound between J4 and J4A';
const ID = 'M6/northbound/J4-J4A';
const onSigns = (over: Partial<RoadEvent> = {}): RoadEvent => ({
  source: 'speed-limits-unplanned', id: 'signs/a', kind: 'speedLimit', title: J4, place: J4, status: 'active',
  start: '2026-12-19T20:13:00Z', end: null, line: [], lines: [whole], km: 6.1, mph: 40, advisory: false, ...over,
});
const roadworks = (over: Partial<RoadEvent> = {}): RoadEvent => onSigns({
  source: 'speed-limits-planned', id: '1/1', start: '2026-11-03T05:50:00Z', end: '2027-04-09T20:00:00Z', mph: 50, ...over,
});

describe('the capture', () => {
  test('limits on signs are on the stretch the words name; the rest is counted by its reason', () => {
    const { limits, notPlaced } = read(unplanned);
    expect(notPlaced).toEqual({ unread: 18, 'not on the network': 8 });
    expect(Object.fromEntries(limits)).toMatchObject({
      // Three signals, 40, 50 and 30: the lowest.
      'M25/anti-clockwise/J9-J8': [{
        mph: 30, advisory: false, roadworks: false, since: expect.stringMatching(/^2026-12-19T19:53/), onPart: true,
        parts: [{ fromKm: 3.431, toKm: 4.336 }], // of 12 km
      }],
      'M56/eastbound/J4-J3': [{ mph: 50, advisory: true }],
      'M6/northbound/J5-J6': [{ mph: 40, advisory: false }],
      // Two signals that follow on each other, and one 1.5 km on.
      'M23/southbound/J8-J9': [{ mph: 60, parts: [{ fromKm: 6.854, toKm: 8.963 }, { fromKm: 10.459, toKm: 11.338 }] }],
    });
    expect(limits.size).toBe(16); // 27 signals
    expect([...limits.values()].filter(l => l.some(x => !x.advisory))).toHaveLength(10);
  });

  test('roadworks limits: where their lines are, without slip roads and the 60 m or less that run onto a stretch', () => {
    const { limits, notPlaced } = read(planned);
    expect(notPlaced).toEqual({ 'on a slip road': 2, 'hardly on the stretch': 1, 'not on the network': 27 });
    expect(limits.size).toBe(11);
    expect(limits.has('M23/northbound/J10A-J10')).toBe(false);
    expect(limits.has('M42/northbound/J8-J9')).toBe(false);
    expect(Object.fromEntries(limits)).toMatchObject({
      'M4/eastbound/J18-J17': [{ mph: 50, advisory: false, roadworks: true, since: null, onPart: true, parts: [{ fromKm: 4.247, toKm: 8.829 }] }],
      'M5/northbound/J22-J21': [{ mph: 50, parts: [{ fromKm: 13.2, toKm: 15.071 }] }],
      'M27/eastbound/J10-J11': [{ mph: 50, onPart: false }],
    });
  });
});

describe('placeLimit', () => {
  test.each([
    ['within a junction', 'M25 clockwise within J14', 'unread'],
    ['a slip road', 'M62 J34 eastbound access', 'unread'],
    ['a link road', 'link road from M6 J4A southbound to M42 J8', 'unread'],
    ['a road we do not have', 'A34 northbound between A33 and A272', 'not on the network'],
    ['a stretch we do not have', 'M6 northbound between J98 and J99', 'not on the network'],
  ])('%s is not guessed', (_what, place, reason) => {
    expect(placeLimit(onSigns({ place }), roads)).toEqual({ unplaced: reason });
    expect(placeLimit(roadworks({ place, lines: [] }), roads)).toEqual({ unplaced: reason });
  });

  test('roadworks between places we call otherwise go by their line, on the road and direction named', () => {
    const line = roads.byId.get(ID)!.line;
    const place = 'M6 northbound between the A452 and the A446';
    expect(placeLimit(roadworks({ place, lines: [line] }), roads)).toEqual({ stretches: [ID] });
    // The other carriageway is a few metres away, and only the words tell them apart.
    const other = placeLimit(roadworks({ place: place.replace('north', 'south'), lines: [line] }), roads) as { stretches: string[] };
    expect(other.stretches).toContain('M6/southbound/J4A-J4');
    expect(other.stretches.every(id => id.startsWith('M6/southbound/'))).toBe(true);
    expect(placeLimit(roadworks({ place, lines: [] }), roads)).toEqual({ unplaced: 'not on the network' });
    expect(placeLimit(onSigns({ place, lines: [line] }), roads)).toEqual({ unplaced: 'not on the network' });
  });
});

test('roadworks on a slip road only are left out, beside a lane closure they are not', () => {
  for (const title of ['M6 northbound Jct 4 exit slip road lane 1 closure', 'M6 Jct 4 entry and exit slip roads closed']) {
    expect(placeLimit(roadworks({ title }), roads)).toEqual({ unplaced: 'on a slip road' });
  }
  for (const title of ['M6 northbound Jct 4 lane 1 closure and exit slip road', 'M6 northbound narrow lanes']) {
    expect(placeLimit(roadworks({ title }), roads)).toEqual({ stretches: [ID] });
  }
});

/** The stretch's line from one km to another, on it or `offKm` north of it. */
function piece(from: number, to: number, offKm = 0): [number, number][] {
  const points: [number, number][] = [];
  let walked = 0;
  whole.forEach((b, i) => {
    const a = whole[i - 1];
    if (!a) return;
    const km = kmBetween(a, b);
    for (let at = walked; at < walked + km; at += 0.01) {
      const share = (at - walked) / km;
      if (at >= from && at <= to) points.push([a[0] + share * (b[0] - a[0]) + offKm / 111.195, a[1] + share * (b[1] - a[1])]);
    }
    walked += km;
  });
  return points;
}

describe('the part of the stretch', () => {
  const on = (from: number, to: number, over: Partial<RoadEvent> = {}) => onSigns({ id: `${from}`, lines: [piece(from, to)], km: to - from, ...over });
  const one = (...limits: RoadEvent[]) => read(limits).limits.get(ID)?.[0];
  const parts = (...limits: RoadEvent[]) => one(...limits)?.parts.map(p => [p.fromKm, p.toKm].map(km => Math.round(km * 20) / 20));

  test('as long as its line', () => {
    expect(parts(on(1, 2))).toEqual([[1, 2]]);
    expect(one(on(1, 2))!.onPart).toBe(true);
    expect(one(on(0, 5.4))!.onPart).toBe(true);
    expect(one(on(0, 5.6))!.onPart).toBe(false);
  });

  test('signals with the same limit join when at most 500 m apart, roadworks only when they touch', () => {
    expect(parts(on(1, 2), on(2.45, 3), on(4, 4.5))).toEqual([[1, 3], [4, 4.5]]);
    expect(parts(on(1, 2), on(2.45, 3, { mph: 50 }))).toEqual([[1, 2]]);
    const works = (from: number, to: number) => ({ ...roadworks(), id: `w${from}`, lines: [piece(from, to)], km: to - from });
    expect(parts(works(1, 2), works(2.45, 3), works(3.02, 4))).toEqual([[1, 2], [2.45, 4]]);
  });

  test('under 200 m is left out, unless the record is no longer than that', () => {
    expect(parts(on(5, 5.15, { km: 1 }))).toBeUndefined();
    expect(read([on(5, 5.15, { km: 1 })]).notPlaced).toEqual({ 'hardly on the stretch': 1 });
    expect(parts(on(5, 5.15))).toEqual([[5, 5.15]]);
    expect(parts(on(5, 5.25, { km: 1 }))).toEqual([[5, 5.25]]);
  });

  test('a line beside the road, or none at all, covers nothing', () => {
    expect(parts(onSigns({ lines: [piece(1, 2, 0.1)] }))).toBeUndefined();
    expect(parts(onSigns({ lines: [] }))).toBeUndefined();
  });
});

describe('one limit of each sort', () => {
  const all = (...limits: RoadEvent[]) => read(limits).limits.get(ID);

  test('the lowest; a mandatory and an advisory one, on signs and for roadworks, are kept apart', () => {
    expect(all(onSigns({ id: 'a', mph: 50 }), onSigns({ id: 'b', mph: 40, advisory: true }), onSigns({ id: 'c', mph: 60 }), roadworks())).toMatchObject([
      { mph: 50, advisory: false, roadworks: false }, { mph: 40, advisory: true, roadworks: false }, { mph: 50, advisory: false, roadworks: true, since: null },
    ]);
  });

  test('since the first of the signals that say so', () => {
    expect(all(onSigns({ id: 'a' }), onSigns({ id: 'b', start: '2026-12-19T19:00:00Z' }), onSigns({ id: 'c', mph: 60, start: '2026-12-19T18:00:00Z' })))
      .toMatchObject([{ mph: 40, since: '2026-12-19T19:00:00Z' }]);
    expect(all(onSigns({ id: 'a', start: null }))).toMatchObject([{ since: null }]);
  });

  test('a speed that no sign shows is counted, not shown', () => {
    expect(read([onSigns({ mph: null })])).toEqual({ limits: new Map(), notPlaced: { 'not a speed we know': 1 } });
  });

  test('roadworks that ended since they were last read are over', () => {
    expect(all(roadworks({ end: '2026-12-19T23:00:00Z' }))).toBeUndefined();
  });
});

test('a late source shows nothing, and the other goes on', () => {
  const both = [onSigns(), roadworks()];
  expect(read(both, { 'speed-limits-unplanned': 16 }).limits.get(ID)).toMatchObject([{ mph: 50, roadworks: true }]);
  expect(read(both, { 'speed-limits-planned': 151 }).limits.get(ID)).toMatchObject([{ mph: 40 }]);
  expect(read(both, { 'speed-limits-planned': 151, 'speed-limits-unplanned': 16 }).limits.size).toBe(0);
  expect(readLimits({ limits: both, roads, now: NOW, env: 'production', fresh: new Map() }).limits.size).toBe(0);
});

describe('in issues.json', () => {
  const issues = (closures: RoadEvent[], limits?: Parameters<typeof readIssues>[0]['limits']) => readIssues({
    closures, floods: [], weather: null, outlines: new Map(), fresh: new Map(), roads, points: new Map(), now: NOW,
    env: 'production', rule: 'active', ...(limits ? { limits } : {}),
  });
  const { limits } = read([onSigns()]);
  const closure: RoadEvent = {
    ...onSigns(), source: 'closures-unplanned', kind: 'closure', management: 'carriagewayClosures',
  };

  test('a stretch with only a limit is there, and counts as nothing else', () => {
    const file = issues([], limits);
    expect(file.stretches).toEqual([{
      id: ID, now: [], comingUp: [], worst: null, symbol: null,
      limits: [expect.objectContaining({ mph: 40, advisory: false, roadworks: false, since: '2026-12-19T20:13:00Z', onPart: false })],
    }]);
    expect(file.counts).toEqual({ closed: 0, floods: 0, weather: {} });
  });

  test('none where the carriageway is closed, but beside a lane closure', () => {
    expect(issues([closure], limits).stretches).toEqual([expect.not.objectContaining({ limits: expect.anything() })]);
    expect(issues([{ ...closure, management: 'laneClosures' }], limits).stretches[0]).toMatchObject({ limits: [{ mph: 40 }], now: [{ what: 'Lane closures' }] });
  });

  test('without limits the file is as before', () => {
    expect(JSON.stringify(issues([closure]))).not.toContain('limit');
  });
});
