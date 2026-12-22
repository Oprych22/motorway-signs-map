import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  fileFor, isPlain, junctionOf, limitsOf, matchRoutes, symbolOf, versionOf, type ClosedPart, type Layers, type LimitRow, type RouteRow,
} from '../../scripts/build-diversions.ts';
import type { Route, RouteIndex } from '../../src/diversions/types.ts';
import { runKey } from '../../src/diversions/decide.ts';
import { kmBetween, type Point } from '../../src/network/geo.ts';
import { loadNetwork } from '../../src/traffic/roads.ts';

const network = loadNetwork(new URL('../../data/network.json.gz', import.meta.url));
const byId = new Map(network.stretches.map(s => [s.id, s]));
const M6 = 'M6/southbound/J33-J32';

const row = (over: Partial<RouteRow> = {}): RouteRow => ({
  DiversionRouteGUID: 'R1', DiversionRouteID: 'M6/J33/J32/1', SRNClosureStretchGUID: 'C1', Description: 'M6 Southbound Closure: Junction 33 to 32',
  RouteNumber: 1, RouteType: 'Unplanned', RouteClassification: 'Class_1A', RecordState: 'Complete', SignageSymbol: 'Diamond - Hollow',
  LastmodifiedDatetime: Date.parse('2026-11-20T10:00:00Z'), RoadName: 'M6', Direction: 'Southbound', JunctionFrom: 'M6 J33', JunctionTo: 'M6 J32',
  TollOnRoute: null, ChargingZoneOnRoute: null, PermittedHoursOfOperationStart: null, PermittedHoursOfOperationEnd: null,
  HeightLimitMetres: null, WidthLimitMetres: null, LengthLimitMetres: null, WeightLimitTonnes: null, ...over,
});

const lonLat = (line: Point[]): [number, number][] => line.map(([lat, lon]) => [lon, lat]);
/** From one end of a stretch to the other by way of a point 4 km aside, as a diversion goes. */
function aside(line: Point[]): Point[] {
  const [a, b] = [line[0]!, line.at(-1)!];
  return [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.06], b];
}
/** National Highways' answer about one stretch, `over` the route's own fields. */
function layers(over: Partial<RouteRow> = {}, o: { closed?: Partial<ClosedPart>; shut?: Point[]; way?: Point[]; limits?: LimitRow[] } = {}): Layers {
  const { line } = byId.get(M6)!;
  return {
    closed: [{
      type: 'Feature', geometry: { type: 'LineString', coordinates: lonLat(o.shut ?? line) },
      properties: { SRNClosureStretchGUID: 'C1', RoadName: 'M6', Direction: 'Southbound', JunctionNumberFrom: 'J33', JunctionNumberTo: 'J32', ...o.closed },
    }],
    routes: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: lonLat(o.way ?? aside(line)) }, properties: row(over) }],
    limits: (o.limits ?? []).map(properties => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties })),
  };
}
const match = (given: Layers) => {
  const { routes, left } = matchRoutes(given, network);
  return { keys: [...routes.keys()], route: routes.get(M6), why: [...left.keys()] };
};

describe('matchRoutes', () => {
  test('a route whose road, direction, junctions, line and words all agree is for that stretch', () => {
    const { keys, route, why } = match(layers());
    expect(keys).toEqual([M6]);
    expect(why).toEqual([]);
    expect(route).toMatchObject({
      covers: [M6], symbol: { shape: 'diamond', solid: false }, notForHgv: false, limits: {}, changed: '2026-11-20', uses: [],
    });
    expect(route!.lines).toHaveLength(1);
    expect(route!.lines[0]!).toHaveLength(3);
  });

  test('one over several stretches is for exactly those together', () => {
    const run = ['M6/southbound/J34-J33', M6].map(id => byId.get(id)!);
    const line = run.flatMap(s => s.line);
    const { keys } = match(layers({ JunctionFrom: 'J34', Description: 'M6 J34 to J32' }, { closed: { JunctionNumberFrom: 'J34' }, shut: line, way: aside(line) }));
    expect(keys).toEqual(['M6/southbound/J34-J32']);
  });

  test('none for the A14: its closures are not checked against routes yet', () => {
    const { line } = byId.get('A14/eastbound/J21-J22')!;
    const said = { RoadName: 'A14', Direction: 'Eastbound' };
    const { keys } = match(layers(
      { ...said, DiversionRouteID: 'A14/J21/J22/1', Description: 'A14 Eastbound Closure: Junction 21 to 22', JunctionFrom: 'A14 J21', JunctionTo: 'A14 J22' },
      { closed: { ...said, JunctionNumberFrom: 'J21', JunctionNumberTo: 'J22' }, shut: line, way: aside(line) },
    ));
    expect(keys).toEqual([]);
  });

  const other = byId.get('M6/southbound/J34-J33')!.line;
  test.each<[string, string, Layers]>([
    ['a closed line on another stretch', 'its closed line is elsewhere', layers({}, { shut: other })],
    ['a closed line that goes on over the next', 'its closed line is elsewhere', layers({}, { shut: [...other, ...byId.get(M6)!.line] })],
    ['another direction in the route', 'its parts name other places', layers({ Direction: 'Northbound' })],
    ['another junction in the route', 'its parts name other places', layers({ JunctionTo: 'J31' })],
    ['words that narrow it', 'its words say more', layers({ Description: 'M6 J33 to J32 (For trapped traffic only)' })],
    ['a second route', 'one of several', layers({ RouteNumber: 2 })],
    ['a route to somewhere else', 'it does not lead from one end to the other', layers({}, { way: aside(other) })],
    ['a route the wrong way round', 'it does not lead from one end to the other', layers({}, { way: aside(byId.get(M6)!.line).reverse() })],
    ['a route along the closed road itself', 'it runs along the closed road', layers({}, { way: byId.get(M6)!.line })],
    ['a toll', 'a toll, a charge or set hours', layers({ TollOnRoute: 'Yes' })],
    ['a charging zone', 'a toll, a charge or set hours', layers({ ChargingZoneOnRoute: 'Y' })],
    ['a height in feet called metres', 'a limit that cannot be right', layers({ HeightLimitMetres: 14.3 })],
    ['an end that is no junction', 'not between two junctions', layers({}, { closed: { JunctionNumberTo: 'M55' } })],
  ])('left out: %s', (_what, reason, given) => {
    const { keys, why } = match(given);
    expect(keys).toEqual([]);
    expect(why).toEqual([reason]);
  });

  test('two routes for one stretch: neither, also when only one of them would have passed', () => {
    const [a, b] = [layers(), layers({ DiversionRouteGUID: 'R2', Description: 'Route for vehicles over 4.4m' })];
    expect(match({ ...a, routes: [...a.routes, ...b.routes] }).keys).toEqual([]);
  });

  test('one that was found to be wrong is never used again', () => {
    const { routes, left } = matchRoutes(layers(), network, ['M6/J33/J32/1']);
    expect([routes.size, ...left.keys()]).toEqual([0, 'found to be wrong']);
  });

  test('drafts, withdrawn and planned routes do not exist', () => {
    for (const over of [{ RecordState: 'Discontinued' }, { RecordState: 'Drafting' }, { RouteType: 'Planned' }]) expect(match(layers(over))).toMatchObject({ keys: [], why: [] });
  });

  test('a route says which motorways it runs along, the way it goes', () => {
    const line = byId.get(M6)!.line;
    const along = byId.get('M55/westbound/J2-J3')!.line;
    const [a, b] = [line[0]!, line.at(-1)!];
    expect(match(layers({}, { way: [a, ...along, b] })).route!.uses).toEqual(['M55/westbound/J2-J3']);
  });

  test('"not symbol led" wins over the symbol in the field, and class 2 is not for heavy goods vehicles', () => {
    const { route } = match(layers({ Description: 'M6 southbound closure: J33 - J32 (not symbol led)', RouteClassification: 'Class_2B' }));
    expect(route).toMatchObject({ symbol: null, notForHgv: true });
  });
});

describe('isPlain', () => {
  const place = { road: 'M1', direction: 'northbound', from: 'J29', to: 'J30' };
  test.each([
    'M1 Northbound Closure: Junction 29 to 30', 'Closures M1 Junction 30 to Junction 29', 'M1 JUNCTION 29 – JUNCTION 30 N/B CLOSURE',
    'M1-BD-12-0001 Northbound Junction 29 to 30.', 'M1/N/9/160 - M1 Junction 29 to 30 Closure - For Traffic to M1 North', 'M1 NORTHBOUND JUNCTION 29-30 CLOSURE',
    'M1 northbound within J29 - M1 northbound within J30', 'Closures M1 Jct 29 Jct 30 (route 1) (LONDONBOUND)', 'M1 Northbound', 'M1, J29 TO J30 – NORTHBOUND', null,
  ])('nothing new in: %s', words => {
    expect(isPlain(words, place)).toBe(true);
  });

  test.each([
    'M1 Junction 29 to 30 (Closure & Diversion is J29 to J31)', 'M1 Southbound Closure: Junction 29 to 30', 'M1 Junction 29 to 30 (vehicles under 4.4m)',
    'M1 Junction 29 to 30 - For Traffic from M18 North', 'M1 Northbound (Card 1 of 3)', 'M1 Junction 29 to 30 (route 2)', 'M1 Junction 29 to 30 Status: Non-operational',
    'M1 Junction 29 to 30 - For Off Peak Use Only', 'M1 Junction 29 to 30 (HGV)', 'M62-BD-12-0110 M62 Eastbound Junction 26 to 27', "M1 Junction 29 to 30 Traffic under 14'3\"",
  ])('more is said in: %s', words => {
    expect(isPlain(words, place)).toBe(false);
  });

  test('an A(M) road, and the M25', () => {
    expect(isPlain('A1(M)-BD-12-0066 A1(M) SOUTHBOUND JUNCTION 36 TO 35', { road: 'A1(M)', direction: 'southbound', from: 'J36', to: 'J35' })).toBe(true);
    expect(isPlain('M25 Anti-Clockwise Closure: Junction 9 to 8', { road: 'M25', direction: 'anti-clockwise', from: 'J9', to: 'J8' })).toBe(true);
    expect(isPlain('M25 Clockwise Closure: Junction 9 to 8', { road: 'M25', direction: 'anti-clockwise', from: 'J9', to: 'J8' })).toBe(false);
  });
});

describe('limitsOf', () => {
  const at = (RestrictionType: string, MeasureValue: number | null, MeasureUnit: string | null): LimitRow => ({ DiversionRouteGUID: 'R1', RestrictionType, MeasureValue, MeasureUnit });
  test('the strictest of the route and of the places on it', () => {
    expect(limitsOf(row({ HeightLimitMetres: 4.9, WeightLimitTonnes: 7.5 }), [at('height', 4.4, 'metres'), at('weight', 18, 'Tonnes'), at('width', 3, 'metres')]))
      .toEqual({ height: 4.4, weight: 7.5, width: 3 });
  });
  test('feet are turned into metres, rounded down', () => {
    expect(limitsOf(row(), [at('height', 15, 'feet')])).toEqual({ height: 4.57 });
  });
  test.each([
    ['14.3 metres high', at('height', 14.3, 'metres')], ['without a unit', at('height', 4.4, null)], ['without a size', at('weight', null, 'Tonnes')],
    ['tonnes high', at('height', 4.4, 'Tonnes')], ['of a kind not known', at('sign', 1, 'metres')],
  ])('none to be trusted with a limit %s', (_what, limit) => {
    expect(limitsOf(row(), [limit])).toBeNull();
  });
});

test.each([['M53 J12', 'M53', 'J12'], ['JUNCTION 2', 'M65', 'J2'], ['Jct 4a', 'M3', 'J4A'], ['A1M J42', 'A1(M)', 'J42'], ['M6 TOLL J1', 'M6', null], ['M5 J4A', 'M42', null], ['MINOR-ROAD', 'M1', null], [null, 'M1', null]])(
  'the junction in %s on the %s is %s', (text, road, junction) => {
    expect(junctionOf(text, road)).toBe(junction);
  });

test('the eight symbols are read, "Other" is none', () => {
  expect(symbolOf('Square - Solid')).toEqual({ shape: 'square', solid: true });
  expect([symbolOf('Other'), symbolOf(''), symbolOf(null)]).toEqual([null, null, null]);
});

describe('data/diversions', () => {
  const folder = new URL('../../data/diversions/', import.meta.url);
  const index = JSON.parse(readFileSync(new URL('../../data/diversions.json', import.meta.url), 'utf8')) as RouteIndex;
  const files = new Map(readdirSync(folder).map(name => [name, readFileSync(new URL(name, folder), 'utf8')]));

  test('has the files that data/diversions.json names, no other, and as it made them', () => {
    expect([...files.keys()].sort()).toEqual(Object.values(index.routes).sort());
    expect(versionOf(files)).toBe(index.version);
  });

  test('the About page says when they were read', () => {
    const day = new Date(index.read).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    expect(readFileSync(new URL('../../web/about.html', import.meta.url), 'utf8')).toContain(`emergency diversion routes, read on ${day}.`);
  });

  // National Highways changes routes every week. RUNBOOK, "Diversions".
  test('was read less than 12 months ago', () => {
    expect(Date.now() - Date.parse(index.read)).toBeLessThan(365 * 86_400_000);
  });

  test('each route is for stretches that follow on from one another, starts and ends near them, and is small', () => {
    expect(files.size).toBeGreaterThan(250);
    for (const [key, name] of Object.entries(index.routes)) {
      const route = JSON.parse(files.get(name)!) as Route;
      const run = route.covers.map(id => byId.get(id)!);
      expect(run).not.toContain(undefined);
      expect(runKey(route.covers)).toBe(key);
      expect(name).toBe(fileFor(key));
      run.slice(1).forEach((s, i) => expect(run[i]!.next).toContain(s.id));
      const end = ([lon, lat]: [number, number]): Point => [lat, lon];
      expect(kmBetween(end(route.lines[0]![0]!), run[0]!.line[0]!), key).toBeLessThan(1.6);
      expect(kmBetween(end(route.lines.at(-1)!.at(-1)!), run.at(-1)!.line.at(-1)!), key).toBeLessThan(3.1);
      for (const id of route.uses) expect(byId.has(id)).toBe(true);
      expect(files.get(name)!.length).toBeLessThan(6000);
    }
  });
});
