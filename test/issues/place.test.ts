import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { parseClosures } from '../../src/events/parse/closures.ts';
import type { RoadEvent } from '../../src/events/types.ts';
import { isMainline, mayShutRoad, nearestPoints, placeClosure, readClosurePlace, roadsOf } from '../../src/issues/place.ts';
import points from '../../src/sources/weather-points.json' with { type: 'json' };
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const captures = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/closures-2026-12-15.json.gz', import.meta.url))).toString('utf8')) as {
  planned: unknown[]; unplanned: unknown[];
};
const closures = [...parseClosures('closures-planned')(captures.planned), ...parseClosures('closures-unplanned')(captures.unplanned)];

const closure = (title: string, over: Partial<RoadEvent> = {}): RoadEvent => ({
  source: 'closures-planned', id: 's/r', kind: 'closure', title, place: '', status: 'active',
  start: null, end: null, line: [], management: 'carriagewayClosures', ...over,
});

describe('readClosurePlace', () => {
  test.each<[string, ReturnType<typeof readClosurePlace>]>([
    ['M6 Southbound Jct 6 to Jct 5 carriageway closure', { road: 'M6', directions: ['southbound'], from: 'J6', to: 'J5', slip: false }],
    ['M25 Clockwise Jct 22 Exit Slip Road closure ', { road: 'M25', directions: ['clockwise'], from: 'J22', to: null, slip: true }],
    ['M606 southbound Jct 1 to Jct 26 dedicated lane to M62 eastbound closure ', { road: 'M606', directions: ['southbound'], from: 'J1', to: 'J26', slip: true }],
    ['A23 southbound Bolney exit slip road closure', null],
    ['M1 J10 northbound and southbound carriageway closure', { road: 'M1', directions: ['northbound', 'southbound'], from: 'J10', to: null, slip: false }],
    ['M53 Southbound Jct 7 to 10 Carriageway Closure', { road: 'M53', directions: ['southbound'], from: 'J7', to: 'J10', slip: false }],
    ['M25 Anti-Clockwise Jct 9 to Jct 8 Carriageway Closure', { road: 'M25', directions: ['anti-clockwise'], from: 'J9', to: 'J8', slip: false }],
    ['M25 Anticlockwise Jct 27 exit slip closure', { road: 'M25', directions: ['anti-clockwise'], from: 'J27', to: null, slip: true }],
    ['M61 Northbound Jct 9 to M6 Jct 30 carriageway closure', { road: 'M61', directions: ['northbound'], from: 'J9', to: null, slip: false }],
    ['M1 southbound Jct 23a exit slip road closure', { road: 'M1', directions: ['southbound'], from: 'J23A', to: null, slip: true }],
    ['A1(M) northbound Jct 7 to Jct 8 carriageway closure', { road: 'A1(M)', directions: ['northbound'], from: 'J7', to: 'J8', slip: false }],
    ['M56 Eastbound Jct 6 Carriageway Closure between exit and entry slips', { road: 'M56', directions: ['eastbound'], from: 'J6', to: null, slip: true }],
    ['M20 Jct 12 carriageway closure', { road: 'M20', directions: [], from: 'J12', to: null, slip: false }],
    ['A1M Jct 58 Northbound Entry Slip Road Carriageway Closure', { road: 'A1(M)', directions: ['northbound'], from: 'J58', to: null, slip: true }],
    ['A1M southbound Jct 15 exit slip road closure', { road: 'A1(M)', directions: ['southbound'], from: 'J15', to: null, slip: true }],
    ['A1m southbound Jct 35 exit slip road lane 1 closure', { road: 'A1(M)', directions: ['southbound'], from: 'J35', to: null, slip: true }],
    ['A3M southbound Jct 4 entry slip road closure', { road: 'A3(M)', directions: ['southbound'], from: 'J4', to: null, slip: true }],
    ['M18 southbound Jct 2 to A1M Jct 35 carriageway closure', { road: 'M18', directions: ['southbound'], from: 'J2', to: null, slip: false }],
    // A compass word alone is a place, not a direction: never painted by guess.
    ['M4 Jct 10 to Jct 11 East Reading carriageway closure', { road: 'M4', directions: [], from: 'J10', to: 'J11', slip: false }],
    ['M4 Westbound Jct 10 to Jct 11 East Reading carriageway closure', { road: 'M4', directions: ['westbound'], from: 'J10', to: 'J11', slip: false }],
    ['M25 Jct 4 Roundabout West Quadrant closure', { road: 'M25', directions: [], from: 'J4', to: null, slip: false }],
    ['M5 North and Southbound Jct 1 to Jct 2 carriageway closure', { road: 'M5', directions: ['northbound', 'southbound'], from: 'J1', to: 'J2', slip: false }],
    ['M62 East & Westbound Jct 26 carriageway closure', { road: 'M62', directions: ['eastbound', 'westbound'], from: 'J26', to: null, slip: false }],
  ])('%s', (title, expected) => {
    expect(readClosurePlace(title)).toEqual(expected);
  });
});

describe('placeClosure', () => {
  test('a closure from one junction to another covers the stretches between, on its own carriageway', () => {
    const placed = placeClosure(closure('M6 Southbound Jct 6 to Jct 5 carriageway closure'), roads);
    expect(placed).toEqual({ stretches: roads.run('M6', 'J6', 'J5')!.map(s => s.id) });
    expect(placed).toEqual({ stretches: ['M6/southbound/J6-J5'] });
  });

  test('a closure over several junctions takes every stretch', () => {
    expect(placeClosure(closure('M53 Southbound Jct 7 to 10 Carriageway Closure'), roads))
      .toEqual({ stretches: ['M53/southbound/J7-J8', 'M53/southbound/J8-J9', 'M53/southbound/J9-J10'] });
  });

  test('one junction named: the stretch starting there', () => {
    expect(placeClosure(closure('M61 Northbound Jct 9 to M6 Jct 30 carriageway closure'), roads))
      .toEqual({ stretches: ['M61/northbound/J9-M6'] });
  });

  test('a slip closure sits on the stretch ending at its junction', () => {
    expect(placeClosure(closure('M25 Clockwise Jct 22 Exit Slip Road closure', { management: 'carriagewayClosures' }), roads))
      .toEqual({ stretches: ['M25/clockwise/J21A-J22'] });
  });

  test('no direction word, even with a line, is never placed by guess', () => {
    const e = closure('M20 Jct 12 carriageway closure', { line: roads.byId.get('M20/eastbound/J11A-J12')!.line.slice(0, 3) });
    expect(placeClosure(e, roads)).toEqual({ unplaced: 'no direction' });
  });

  test('both directions named: both carriageways', () => {
    const placed = placeClosure(closure('M1 J10 northbound and southbound carriageway closure'), roads);
    expect('stretches' in placed && placed.stretches.map(id => id.split('/')[1]).sort()).toEqual(['northbound', 'southbound']);
  });

  test('a title that cannot be read is placed by its line, on the named road and direction only', () => {
    const line = roads.byId.get('M40/northbound/J14-J15')!.line;
    const mid = Math.floor(line.length / 2);
    const e = closure('M40 northbound near Warwick carriageway closure', { line: [line[mid]!, line[mid + 1]!] });
    expect(placeClosure(e, roads)).toEqual({ stretches: ['M40/northbound/J14-J15'] });
  });

  test('without a junction, the direction is still read up to the next road', () => {
    const line = roads.byId.get('M6/southbound/J19-J18')!.line;
    const mid = Math.floor(line.length / 2);
    const e = closure('M6 southbound M1 Jct 19 link road closure', { line: [line[mid]!] });
    expect(placeClosure(e, roads)).toEqual({ stretches: ['M6/southbound/J19-J18'] });
  });

  test('a road that is not in the network', () => {
    expect(placeClosure(closure('A30 eastbound Innis Down to Callywith carriageway closure'), roads))
      .toEqual({ unplaced: 'not on the network' });
  });

  test('every title with A1M or A3M in the captures that names a direction and a junction is placed on that road', () => {
    const evening = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/closures-2026-12-17-evening.json.gz', import.meta.url))).toString('utf8')) as { planned: unknown[] };
    const events = [...closures, ...parseClosures('closures-planned')(evening.planned)].filter(e => /^\s*A\d+M\b/i.test(e.title));
    const outcome = new Map(events.map(e => [e.title, placeClosure(e, roads)]));
    expect(outcome.size).toBeGreaterThan(15);
    const unplaced = [...outcome].filter(([, p]) => 'unplaced' in p).map(([title]) => title);
    // "NB" is no direction word, and a direction after another road's name may be that road's.
    expect(unplaced).toEqual(['A1M NB L1 closed between MP 48/6 and 49/4', 'A1M Jct 56 to Jct 57 / A66M northbound lane 2 closure']);
    expect(outcome.get('A1M Jct 59 Northbound Exit Slip Road Carriageway Closure')).toEqual({ stretches: ['A1(M)/northbound/J58-J59'] });
    expect(outcome.get('A1M Jct 63 to Jct 62 Southbound Lane 1 Closure (2)')).toEqual({ stretches: ['A1(M)/southbound/J63-J62'] });
  });

  test('the roads that a closure is on, for one without a stretch', () => {
    const on = (title: string, place = '') => roadsOf(closure(title, { place }));
    expect(on('M18 northbound Jct 7 to M62 westbound Jct 35, carriageway closure', 'M62 westbound between J35 and J34; M18 northbound between J6 and J7')).toEqual(['M18', 'M62']);
    expect(on('A494 Eastbound Park Gate to M56 Jct 15 carriageway closure', 'M56 eastbound between A494 and J15')).toEqual(['A494', 'M56']);
    expect(on('A66 Eastbound Jct 40 to Kemplay bank carriageway closure', 'A66 eastbound between M6 and A6')).toEqual(['A66']);
    expect(on('Bridge closed', 'roundabout at A45/M42 J6')).toEqual(['A45', 'M42']);
    expect(on('A1M southbound closure', 'A1(M) southbound between J16 and J15')).toEqual(['A1(M)']);
    expect(on('M6 Toll northbound closure')).toEqual(['M6 Toll']);
    expect(on('Carriageway closure')).toEqual([]);
  });

  test.each([
    ['carriagewayClosures', 'M6 Southbound Jct 6 to Jct 5 carriageway closure', true],
    ['carriagewayClosures', 'M25 Clockwise Jct 22 Exit Slip Road closure', true],
    [null, 'M6 Southbound', true],
    ['somethingNew', 'M6 Southbound', true],
    ['other', 'Bridge closed', true],
    ['other', 'M6 Southbound Jct 6 to Jct 5 narrow lanes', false],
    ['other', 'Hardshoulder closure', false],
    ['other', 'A1M NB L1 closed between MP 48/6 and 49/4', false],
    ['laneClosures', 'M6 Southbound carriageway closure', false],
  ])('a closure of type %s, "%s", may shut the road: %s', (management, title, may) => {
    expect(mayShutRoad(closure(title, { management }))).toBe(may);
  });

  test('isMainline: carriageway closures that are not slips', () => {
    expect(isMainline(closure('M6 Southbound Jct 6 to Jct 5 carriageway closure'))).toBe(true);
    expect(isMainline(closure('M25 Clockwise Jct 22 Exit Slip Road closure'))).toBe(false);
    expect(isMainline(closure('M6 Southbound Jct 6 to Jct 5 carriageway closure', { management: 'other' }))).toBe(false);
    expect(isMainline(closure('A30 eastbound Innis Down to Callywith carriageway closure'))).toBe(true);
  });
});

describe('the capture of 2026-12-15', () => {
  const carriageway = closures.filter(e => e.management === 'carriagewayClosures');
  const lines = carriageway.map(e => {
    const placed = placeClosure(e, roads);
    const outcome = 'stretches' in placed ? `placed ${placed.stretches.join(' ')}` : `unplaced ${placed.unplaced}`;
    return `${isMainline(e) ? 'mainline' : 'slip'} | ${e.title} | ${outcome}`;
  });

  test('every carriageway closure is placed or unplaced with a reason, as written down', async () => {
    expect(carriageway).toHaveLength(292);
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('./closures-placed-2026-12-15.txt');
  });

  test('the motorway mainline closures are placed', () => {
    const placed = lines.filter(l => l.startsWith('mainline') && l.includes('| placed '));
    expect(placed.length).toBeGreaterThanOrEqual(MAINLINE_PLACED);
  });
});

/**
 * All 21 mainline closures on motorways; the other 88 mainline ones are on A roads, which are not in the network.
 * The plan's floor of 60 of 109 counted those.
 */
const MAINLINE_PLACED = 21;

describe('nearestPoints', () => {
  const nearest = nearestPoints(roads, points as [number, number][]);

  test('every stretch has a weather point', () => {
    expect(nearest.size).toBe(roads.byId.size);
  });

  test('a stretch near Exeter takes the Exeter point', () => {
    const exeter = points.findIndex(([lat, lon]) => lat === 50.685345 && lon === -3.496657);
    expect(exeter).toBeGreaterThanOrEqual(0);
    expect(nearest.get('M5/southbound/J29-J30')).toBe(exeter);
  });
});
