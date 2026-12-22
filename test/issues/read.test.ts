import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { parseClosures } from '../../src/events/parse/closures.ts';
import { parseFloods } from '../../src/events/parse/floods.ts';
import type { Freshness, RoadEvent, SourceName } from '../../src/events/types.ts';
import { readOutline, type Outline } from '../../src/issues/floods.ts';
import { nearestPoints } from '../../src/issues/place.ts';
import { readIssues } from '../../src/issues/read.ts';
import type { Hour, WeatherPoint } from '../../src/issues/types.ts';
import { readWeather } from '../../src/issues/weather.ts';
import { shiftClosures } from '../../src/sources/shift-closures.ts';
import points from '../../src/sources/weather-points.json' with { type: 'json' };
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const nearest = nearestPoints(roads, points as [number, number][]);
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`../fixtures/${name}`, import.meta.url))).toString('utf8')) as unknown;

const NOW = new Date('2026-12-17T22:10:00Z');
const H = 3_600_000;
const iso = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

const M6 = 'M6 Southbound Jct 6 to Jct 5 carriageway closure';
const closure = (over: Partial<RoadEvent> = {}): RoadEvent => ({
  source: 'closures-planned', id: 'c1', kind: 'closure', title: M6, place: '', status: 'active',
  start: iso(-H), end: iso(3 * H), line: [], management: 'carriagewayClosures', ...over,
});

const allFresh = (at = NOW): Map<SourceName, Freshness> => new Map(
  (['closures-planned', 'closures-unplanned', 'weather', 'floods'] as const).map(source => [source, { source, okAt: at.toISOString(), eventCount: 1 }]),
);

/** Weather fine everywhere, except `bad` hours at the point nearest one stretch. */
const weatherWith = (stretch: string, bad: Record<number, Partial<Hour>>): WeatherPoint[] => {
  const at = nearest.get(stretch)!;
  return (points as [number, number][]).map(([lat, lon], i) => ({
    lat, lon,
    hours: Array.from({ length: 48 }, (_, h): Hour => ({
      at: new Date(Date.UTC(2026, 11, 17, 20) + h * H).toISOString(),
      gustMph: 10, visibilityM: 20_000, snowCm: 0, rainMm: 0, tempC: 5,
      ...(i === at ? bad[h] : {}),
    })),
  }));
};

type Input = Parameters<typeof readIssues>[0];
const read = (over: Partial<Input> = {}) => readIssues({
  closures: [], floods: [], weather: null, outlines: new Map(), fresh: allFresh(), roads, points: nearest,
  now: NOW, env: 'staging', rule: 'active', ...over,
});
const stretch = (file: ReturnType<typeof read>, id: string) => file.stretches.find(s => s.id === id);

describe('closures', () => {
  test('an active mainline closure is closed now, confirmed', () => {
    const file = read({ closures: [closure()] });
    expect(stretch(file, 'M6/southbound/J6-J5')).toMatchObject({
      worst: 'closed',
      now: [{ source: 'closures', kind: 'closed', what: 'Closed', detail: M6, confirmed: true, start: iso(-H), end: iso(3 * H) }],
      comingUp: [],
    });
    expect(file.counts.closed).toBe(1);
  });

  test('an active closure whose end has passed is gone', () => {
    expect(read({ closures: [closure({ end: iso(-60_000) })] }).stretches).toEqual([]);
  });

  describe('what planned closures may have shut, for the diversions', () => {
    const J6 = 'M6/southbound/J6-J5';
    const shut = (o: Partial<RoadEvent>) => read({ closures: [closure(o)] }).plannedShut;
    const placed = { stretches: [J6], roads: [] };
    const nothing = { stretches: [], roads: [] };

    test.each<[string, Partial<RoadEvent>, typeof placed | typeof nothing]>([
      ['in force', {}, placed],
      ['in force, past its end by a day', { end: iso(-24 * H) }, placed],
      ['in its window, whatever its status', { status: 'suspended' }, placed],
      ['in its window, not yet confirmed', { status: 'planned' }, placed],
      ['over for under 3 hours, whatever its status', { status: 'suspended', end: iso(-3 * H + 60_000) }, placed],
      ['over for longer', { status: 'suspended', end: iso(-3 * H - 60_000) }, nothing],
      ['starting in an hour', { status: 'planned', start: iso(H), end: iso(9 * H) }, placed],
      ['starting in 2 hours', { status: 'planned', start: iso(2 * H), end: iso(9 * H) }, nothing],
      ['without any times', { status: null, start: null, end: null }, placed],
      ['of a slip road', { title: 'M6 Southbound Jct 5 exit slip road closure' }, placed],
      ['of an unknown type', { management: null }, placed],
      ['of lanes', { management: 'laneClosures' }, nothing],
      ['of lanes, filed as other', { management: 'other', title: 'M6 Southbound Jct 6 to Jct 5 lane 1 closure' }, nothing],
      ['set on signs', { source: 'closures-unplanned', id: 'signs/a/1', title: 'M6 southbound between J6 and J5', place: 'M6 southbound between J6 and J5' }, nothing],
    ])('%s', (_what, over, expected) => {
      expect(shut(over)).toEqual(expected);
    });

    test.each<[string, Partial<RoadEvent>, typeof placed | typeof nothing]>([
      ['active when it went, under 3 hours ago', { goneAt: iso(-3 * H + 60_000), end: iso(5 * H) }, placed],
      ['active when it went, longer ago', { goneAt: iso(-3 * H - 60_000), end: iso(5 * H) }, nothing],
      ['active past its end until it went', { goneAt: iso(-H), end: iso(-5 * H) }, placed],
      ['over when it went, 3 hours after its end', { status: 'planned', goneAt: iso(-H), end: iso(-3 * H - 60_000) }, nothing],
    ])('gone from the feed: %s', (_what, over, expected) => {
      const reported: string[] = [];
      const file = read({
        closures: [closure(over), closure({ ...over, id: 'c2', title: 'A30 eastbound Innis Down to Callywith carriageway closure' })],
        onUnplaced: e => reported.push(e.title),
      });
      expect(file.plannedShut).toEqual(expected);
      expect(file).toMatchObject({ stretches: [], unplaced: 0, counts: { closed: 0 } });
      expect(reported).toEqual([]);
    });

    test('one that cannot be placed shuts what is within a kilometre, both ways, on the motorways it names', () => {
      const line = [roads.byId.get('M42/northbound/J5A-J6')!.line.at(-1)!, roads.byId.get('M42/southbound/J7-J6')!.line.at(-1)!];
      const bridge = { title: 'Bridge closed', management: 'other', place: 'roundabout at A45/M42 J6' };
      const around = ['M42/northbound/J5A-J6', 'M42/northbound/J6-J7', 'M42/southbound/J6-J5', 'M42/southbound/J7-J6'];
      expect(shut({ ...bridge, line })).toEqual({ stretches: around, roads: [] });
      expect(shut({ ...bridge, line: line.map(([lat, lon]) => [lat, lon + 1]) })).toEqual({ stretches: [], roads: ['M42'] });
      expect(shut({ ...bridge, place: 'roundabout at A45/M42 J6; M6 northbound between J4 and J5', line })).toEqual({ stretches: around, roads: ['M6'] });
    });

    test('one that cannot be placed and has no points shuts all of the motorways it names', () => {
      expect(shut({ title: 'M5 both directions Jct 8 roundabout partial closure' })).toEqual({ stretches: [], roads: ['M5'] });
      expect(shut({ title: 'Bridge closed', management: 'other', place: 'roundabout at A45/M42 J6' })).toEqual({ stretches: [], roads: ['M42'] });
      expect(shut({ title: 'A30 eastbound Innis Down to Callywith carriageway closure' })).toEqual(nothing);
      expect(shut({ title: 'Carriageway closure' })).toEqual({ stretches: [], roads: ['?'] });
      expect(shut({ title: 'Lane 1 closure', management: 'other', place: 'M5 southbound between J4 and J5' })).toEqual(nothing);
    });
  });

  test('an A1(M) closure written "A1M" is on the map', () => {
    const file = read({ closures: [closure({ title: 'A1M Jct 59 Northbound Exit Slip Road Carriageway Closure' }), closure({ id: 'c2', title: 'A1M Jct 63 to Jct 62 Southbound carriageway closure' })] });
    expect(stretch(file, 'A1(M)/northbound/J58-J59')).toMatchObject({ worst: null, now: [{ what: 'Slip road closed' }] });
    expect(stretch(file, 'A1(M)/southbound/J63-J62')).toMatchObject({ worst: 'closed', now: [{ what: 'Closed' }] });
    expect(file.unplaced).toBe(0);
  });

  test('planned inside its window: due now but not confirmed, and not drawn', () => {
    const file = read({ closures: [closure({ status: 'planned' })] });
    expect(stretch(file, 'M6/southbound/J6-J5')).toMatchObject({ worst: null, now: [{ kind: 'closed', confirmed: false }] });
    expect(file.counts.closed).toBe(0);
  });

  test('planned inside its window under the other rule is drawn, still unconfirmed', () => {
    const file = read({ closures: [closure({ status: 'planned' })], rule: 'planned-in-window' });
    expect(stretch(file, 'M6/southbound/J6-J5')).toMatchObject({ worst: 'closed', now: [{ confirmed: false }] });
  });

  test('suspended is not in force', () => {
    expect(read({ closures: [closure({ status: 'suspended' })] }).stretches).toEqual([]);
  });

  test.each([
    ['11 h 59 m', 11 * H + 59 * 60_000, true],
    ['12 h 1 m', 12 * H + 60_000, false],
  ])('planned to start in %s is coming up: %s', (_name, inMs, coming) => {
    const file = read({ closures: [closure({ status: 'planned', start: iso(inMs), end: iso(inMs + 9 * H) })] });
    expect(stretch(file, 'M6/southbound/J6-J5')?.comingUp ?? []).toHaveLength(coming ? 1 : 0);
    expect(stretch(file, 'M6/southbound/J6-J5')?.now ?? []).toEqual([]);
  });

  test('a slip road closure in force is roadworks, not drawn', () => {
    const file = read({ closures: [closure({ title: 'M25 Clockwise Jct 22 Exit Slip Road closure' })] });
    expect(stretch(file, 'M25/clockwise/J21A-J22')).toMatchObject({ worst: null, now: [{ kind: 'roadworks', what: 'Slip road closed' }] });
  });

  test('narrow lanes in force are roadworks', () => {
    const file = read({ closures: [closure({ management: 'other', title: 'M6 Southbound Jct 6 to Jct 5 narrow lanes' })] });
    expect(stretch(file, 'M6/southbound/J6-J5')).toMatchObject({ worst: null, now: [{ kind: 'roadworks', what: 'Roadworks' }] });
  });

  test('an unplaced closure in force is counted and reported', () => {
    const seen: string[] = [];
    const file = read({
      closures: [closure({ title: 'A30 eastbound Innis Down to Callywith carriageway closure' })],
      onUnplaced: (e, reason) => seen.push(`${e.title}: ${reason}`),
    });
    expect(file.unplaced).toBe(1);
    expect(seen).toEqual(['A30 eastbound Innis Down to Callywith carriageway closure: not on the network']);
  });
});

describe('weather', () => {
  const id = 'M5/southbound/J29-J30';

  test('gusts of 55 mph this hour: a symbol and a count', () => {
    // Hour 2 is 22:00 to 23:00, the hour holding 22:10.
    const file = read({ weather: weatherWith(id, { 2: { gustMph: 55 } }) });
    const own = file.stretches.filter(s => nearest.get(s.id) === nearest.get(id));
    expect(own.length).toBeGreaterThan(0);
    expect(stretch(file, id)).toMatchObject({ symbol: 'gusts', now: [{ kind: 'weather', weather: 'gusts', what: 'Strong gusts', detail: 'Gusts up to 55 mph, forecast' }] });
    expect(file.counts.weather).toEqual({ gusts: own.length });
  });

  test('snow at 03:00 tomorrow is coming up, with its first hour and its most', () => {
    const file = read({ weather: weatherWith(id, { 7: { snowCm: 0.2 }, 8: { snowCm: 1.5 } }) });
    expect(stretch(file, id)).toMatchObject({
      symbol: null, now: [],
      comingUp: [{ kind: 'weather', weather: 'snow', what: 'Snow', detail: 'Snow up to 1.5 cm an hour, forecast', start: '2026-12-18T03:00:00.000Z', end: '2026-12-18T05:00:00.000Z' }],
    });
  });

  test('no weather answer, no weather issues', () => {
    expect(read({ weather: null }).counts.weather).toEqual({});
  });
});

describe('floods', () => {
  const square: Outline = [[[53.31, -2.44], [53.31, -2.42], [53.33, -2.42], [53.33, -2.44], [53.31, -2.44]]];
  const warning = (over: Partial<RoadEvent> = {}): RoadEvent => ({
    source: 'floods', id: 'F1', kind: 'flood', title: 'Flood warning', place: 'River Somewhere at Knutsford', status: 'Flood warning',
    start: iso(-5 * H), end: null, line: [], level: 2, ...over,
  });

  test('a warning marks every stretch it touches, and its area is in the file', () => {
    const file = read({ floods: [warning()], outlines: new Map([['F1', square]]) });
    const flooded = file.stretches.filter(s => s.symbol === 'flood');
    expect(flooded.length).toBeGreaterThanOrEqual(1);
    expect(flooded.map(s => s.id)).toContain('M6/northbound/J19-J20');
    expect(file.counts.floods).toBe(flooded.length);
    expect(stretch(file, 'M6/northbound/J19-J20')!.now).toEqual([expect.objectContaining({
      source: 'floods', kind: 'flood', what: 'Flood warning', detail: 'River Somewhere at Knutsford',
    })]);
    expect(file.floods).toEqual([{ id: 'F1', title: 'Flood warning', place: 'River Somewhere at Knutsford', warning: true, outline: [expect.any(Array)], placed: true }]);
    expect(file.floods[0]!.outline![0]![0]).toEqual([-2.44, 53.31]);
  });

  test('weather wins the symbol over a flood', () => {
    const file = read({
      floods: [warning()], outlines: new Map([['F1', square]]),
      weather: weatherWith('M6/northbound/J19-J20', { 2: { visibilityM: 100 } }),
    });
    expect(stretch(file, 'M6/northbound/J19-J20')).toMatchObject({ symbol: 'fog' });
  });

  test('a flood whose area could not be had is listed, on no stretch', () => {
    const file = read({ floods: [warning()], outlines: new Map([['F1', null]]) });
    expect(file.floods).toEqual([expect.objectContaining({ id: 'F1', outline: null, placed: false })]);
    expect(file.stretches).toEqual([]);
    expect(file.counts.floods).toBe(0);
  });

  test('an alert keeps no area in the file, and one no longer in force is not shown', () => {
    const file = read({
      floods: [warning({ id: 'A', level: 3, title: 'Flood alert' }), warning({ id: 'G', level: 4, title: 'Warning no longer in force' })],
      outlines: new Map([['A', square], ['G', square]]),
    });
    expect(file.floods).toEqual([expect.objectContaining({ id: 'A', warning: false, outline: null })]);
  });
});

describe('sources', () => {
  test('a source past its overdue time is late; either closures feed late makes closures late', () => {
    const fresh = allFresh();
    fresh.set('closures-unplanned', { source: 'closures-unplanned', okAt: iso(-16 * 60_000), eventCount: 1 });
    const file = read({ fresh, closuresReplayOf: '2026-12-15' });
    expect(file.sources.closures).toEqual({ readAt: iso(-16 * 60_000), late: true, replayOf: '2026-12-15' });
    expect(file.sources.weather).toEqual({ readAt: NOW.toISOString(), late: false });
    expect(file.sources.floods.late).toBe(false);
  });

  test('a source never read is late, with no time', () => {
    expect(read({ fresh: new Map() }).sources.floods).toEqual({ readAt: null, late: true });
  });
});

describe('the captures', () => {
  const capture = gz('closures-2026-12-15.json.gz') as { planned: unknown[]; unplanned: unknown[] };
  const capturedAt = new Date('2026-12-15T14:55:00Z');
  const input = (): Partial<Input> => ({
    closures: [
      ...parseClosures('closures-planned')(shiftClosures(capture.planned, capturedAt, NOW)),
      ...parseClosures('closures-unplanned')(shiftClosures(capture.unplanned, capturedAt, NOW)),
    ],
    floods: parseFloods([JSON.parse(readFileSync(new URL('../fixtures/floods.json', import.meta.url), 'utf8'))]),
    weather: readWeather((gz('weather.json.gz') as { pages: unknown[] }).pages),
    outlines: new Map([['031WAF114', readOutline(gz('flood-area.json.gz'))]]),
    closuresReplayOf: '2026-12-15',
  });

  test('give the same file twice, small enough to poll', () => {
    const first = read(input());
    expect(read(input())).toEqual(first);
    expect(first.generatedAt).toBe(NOW.toISOString());
    expect(first.counts.closed).toBeGreaterThan(0);
    expect(first.stretches.every((s, i, all) => i === 0 || all[i - 1]!.id < s.id)).toBe(true);
    expect(gzipSync(JSON.stringify(first)).length).toBeLessThan(100_000);
  });
});
