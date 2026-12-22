/**
 * Writes data/diversions/ (one file for each run of stretches that has an emergency route) and data/diversions.json
 * (which runs those are), from National Highways' open data on ArcGIS. No key. RUNBOOK, "Diversions".
 *
 * Usage: npx tsx scripts/build-diversions.ts [--from <folder>]
 * The three layers are kept in .local/diversions/ (or read from <folder>, to try a change without asking them again).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Feature, LineString, MultiLineString, Point as GeoPoint } from 'geojson';
import { runKey } from '../src/diversions/decide.ts';
import type { Route, RouteIndex, RouteLimits, RouteSymbol } from '../src/diversions/types.ts';
import { bearing, kmBetween, nearestOn, simplify, turn, type Point } from '../src/network/geo.ts';
import { NUMBERED_A_ROADS } from '../src/network/place.ts';
import type { Network, Stretch } from '../src/network/types.ts';
import { indexRoads, loadNetwork, type RoadIndex } from '../src/traffic/roads.ts';

const SERVICE =
  'https://services-eu1.arcgis.com/mZXeBXkkZpekxjXT/arcgis/rest/services/Diversion_Route_Data_Service_(Production_View)/FeatureServer';
const PAGE = 1000;

/** Layer 1, SRNClosureStretch: a closed piece of road, in one or more rows. */
export interface ClosedPart {
  SRNClosureStretchGUID: string; RoadName: string; Direction: string; JunctionNumberFrom: string | null; JunctionNumberTo: string | null;
}
/** Layer 2, DiversionRoute, as far as it is used. */
export interface RouteRow {
  DiversionRouteGUID: string; DiversionRouteID: string; SRNClosureStretchGUID: string; Description: string | null; RouteNumber: number;
  RouteType: string; RouteClassification: string; RecordState: string; SignageSymbol: string | null; LastmodifiedDatetime: number;
  RoadName: string; Direction: string; JunctionFrom: string | null; JunctionTo: string | null;
  TollOnRoute: string | null; ChargingZoneOnRoute: string | null;
  PermittedHoursOfOperationStart: string | null; PermittedHoursOfOperationEnd: string | null;
  HeightLimitMetres: number | null; WidthLimitMetres: number | null; LengthLimitMetres: number | null; WeightLimitTonnes: number | null;
}
/** Layer 3, DiversionPoint: a limit at one place on a route. */
export interface LimitRow { DiversionRouteGUID: string; RestrictionType: string; MeasureValue: number | null; MeasureUnit: string | null }

export interface Layers {
  closed: Feature<LineString | MultiLineString, ClosedPart>[];
  routes: Feature<LineString | MultiLineString, RouteRow>[];
  limits: Feature<GeoPoint, LimitRow>[];
}

/** A stretch is on a closed line when this much of it lies this near. */
const NEAR_KM = 0.03;
const MOST = 0.6;
/** A route that leaves or rejoins the road farther than this from the closed run is for something else, or for more than the run. */
const START_KM = 1.5;
const END_KM = 3;
/** A route runs along a stretch when this much of it lies this near, the same way. */
const ALONG_KM = 0.025;
const ALONG = 0.25;
const SAME_WAY = 45;
/** Of the drawn lines, in km. */
const TOLERANCE_KM = 0.01;

/** `A1M`, `A1(M)` and `M6 TOLL` as the network writes them. */
function roadName(text: string): string {
  const road = text.toUpperCase().replace(/\s/g, '');
  if (road === 'M6TOLL') return 'M6 Toll';
  return road.replace(/^(A\d+)\(?M\)?$/, '$1(M)');
}

/** `M53 J12`, `JUNCTION 2`, `Jct 4a` -> `J12`, `J2`, `J4A`; null for an end of another kind, or on another road. */
export function junctionOf(text: string | null, road: string): string | null {
  const [, on, number] = /^\s*(?:(M6 TOLL|[MA]\d+(?:\(?M\)?)?)\s+)?(?:JUNCTION|JCT|J)\s*\.?\s*(\d+[A-Z]?)\s*$/i.exec(text ?? '') ?? [];
  return number && (on === undefined || roadName(on) === road) ? `J${number.toUpperCase()}` : null;
}

const WAYS: Record<string, string> = { NORTH: 'northbound', SOUTH: 'southbound', EAST: 'eastbound', WEST: 'westbound', N: 'northbound', S: 'southbound', E: 'eastbound', W: 'westbound' };
/** What may be left of a description once its road, direction and junctions are taken out. */
const PLAIN = new Set(['CLOSURE', 'CLOSURES', 'CLOSED', 'BETWEEN', 'WITHIN', 'AND', 'TO', 'FOR', 'TRAFFIC', 'ROUTE', 'SYMBOL', 'LED', 'NOT', 'COASTBOUND', 'LONDONBOUND']);

/**
 * Whether the words beside a route say no more than what its fields say: this road, this direction, these two junctions.
 * Others narrow it ("for trapped traffic only", "vehicles over 4.4m", "for traffic from M42", "non-operational") or widen it
 * ("closure & diversion is J29 to J31"); nobody can list them all, so only known words pass.
 */
export function isPlain(description: string | null, o: { road: string; direction: string; from: string; to: string }): boolean {
  let left = ` ${(description ?? '').toUpperCase().replace(/\s+/g, ' ')} `;
  let good = true;
  /** Takes out every match; one that says something else than `expected` makes the whole unplain. */
  const take = (pattern: RegExp, expected: (match: string[]) => boolean): void => {
    left = left.replace(pattern, (...match) => {
      if (!expected(match as string[])) good = false;
      return ' ';
    });
  };
  take(/\b[AM]\d+(?:\(?M\)?)?-BD-\d+-\d+\b|\b[AM]\d+\/[NSEW]\/\d+\/\d+\b/g, () => true); // the number of the route card
  take(/\bROUTE 1\b/g, () => true);
  take(/\b(M6 TOLL|M\d+|A\d+(?:\(M\)|M\b)?)/g, ([, road]) => roadName(road!) === o.road);
  take(/\b(?:JUNCTIONS?|JCTS?|J) ?(\d+[A-Z]?)(?:(?: | ?[-–] ?| TO | AND )(?:JUNCTION |JCT |J)?(\d+[A-Z]?))?(?![\w'’]|\.\d)/g, ([, a, b]) =>
    [a, b].every(n => n === undefined || [o.from, o.to].includes(`J${n}`)));
  take(/\b(ANTI-?CLOCKWISE|CLOCKWISE)\b/g, ([, way]) => way!.replace('-', '') === o.direction.replace('-', '').toUpperCase());
  take(/\b(NORTH|SOUTH|EAST|WEST)(?:BOUND)?\b|\b([NSEW])\/?B\b/g, ([, way, letter]) => WAYS[way ?? letter!] === o.direction);
  return good && left.split(/[\s,:;.()–-]+/).filter(Boolean).every(word => PLAIN.has(word));
}

/** "Square - Hollow" -> { shape: 'square', solid: false }; anything else is no symbol. */
export function symbolOf(text: string | null): RouteSymbol | null {
  const [, shape, fill] = /^(Square|Triangle|Circle|Diamond) - (Solid|Hollow)$/.exec(text ?? '') ?? [];
  return shape ? { shape: shape.toLowerCase() as RouteSymbol['shape'], solid: fill === 'Solid' } : null;
}

/** What a limit on an English road can be. Outside it the unit is wrong (a height of "14.3 metres" is 14 feet 3). */
const SENSIBLE: Record<keyof RouteLimits, [number, number]> = { height: [2, 6], width: [1.5, 5], length: [5, 30], weight: [1, 44] };
const UNITS: Record<string, number> = { metres: 1, feet: 0.3048, Tonnes: 1 };

/** The strictest of the route's own limits and those at places on it; null when one of them cannot be right, or not be read. */
export function limitsOf(route: RouteRow, points: LimitRow[]): RouteLimits | null {
  const all: [string, number | null, string | null][] = [
    ['height', route.HeightLimitMetres, 'metres'], ['width', route.WidthLimitMetres, 'metres'],
    ['length', route.LengthLimitMetres, 'metres'], ['weight', route.WeightLimitTonnes, 'Tonnes'],
  ];
  const given = all.filter(([, value]) => value !== null);
  given.push(...points.map(p => [p.RestrictionType, p.MeasureValue, p.MeasureUnit] as [string, number | null, string | null]));
  const limits: RouteLimits = {};
  for (const [kind, value, unit] of given) {
    const range = SENSIBLE[kind as keyof RouteLimits] as [number, number] | undefined;
    const factor = UNITS[unit ?? ''];
    if (!range || value === null || factor === undefined || (unit === 'Tonnes') !== (kind === 'weight')) return null;
    // Rounded down: a limit is never said to be wider than it is. The small part is for 4.9 * 100 = 490.00000000000006.
    const size = Math.floor(value * factor * 100 + 1e-6) / 100;
    if (size < range[0] || size > range[1]) return null;
    const known = limits[kind as keyof RouteLimits];
    limits[kind as keyof RouteLimits] = known === undefined ? size : Math.min(known, size);
  }
  return limits;
}

const linesOf = (g: LineString | MultiLineString): Point[][] =>
  (g.type === 'LineString' ? [g.coordinates] : g.coordinates).map(line => line.map(([lon, lat]): Point => [lat!, lon!]));

/** Points along a line at most 50 m apart, each with the way the line goes there. */
function walked(line: Point[]): { at: Point; way: number }[] {
  return line.slice(1).flatMap((b, i) => {
    const a = line[i]!;
    const steps = Math.max(1, Math.ceil(kmBetween(a, b) / 0.05));
    const way = bearing(a, b);
    return Array.from({ length: steps }, (_, n) => ({ at: [a[0] + (n / steps) * (b[0] - a[0]), a[1] + (n / steps) * (b[1] - a[1])] as Point, way }));
  });
}

/** Degrees well over NEAR_KM anywhere in England. */
const NEAR_LAT = 0.001;
const NEAR_LON = 0.002;

/** How much of `stretch` lies within `km` of `lines`; with `sameWay`, only where they go its way. */
function shareNear(stretch: { at: Point; way: number }[], lines: Point[][], km: number, sameWay = false): number {
  const near = stretch.filter(({ at, way }) => lines.some(line => line.some((b, i) => {
    const a = line[i - 1];
    if (!a || at[0] < Math.min(a[0], b[0]) - NEAR_LAT || at[0] > Math.max(a[0], b[0]) + NEAR_LAT) return false;
    if (at[1] < Math.min(a[1], b[1]) - NEAR_LON || at[1] > Math.max(a[1], b[1]) + NEAR_LON) return false;
    return nearestOn(at, a, b).km <= km && (!sameWay || turn(way, bearing(a, b)) <= SAME_WAY);
  })));
  return near.length / stretch.length;
}

/** The stretches from junction `from` to `to` one way; null if they do not join. */
function runOf(roads: RoadIndex, own: Stretch[], from: string, to: string): Stretch[] | null {
  for (const first of own.filter(s => s.from === from)) {
    const run = [first];
    for (let s: Stretch | null = first; s && s.to !== to; ) {
      s = roads.after(s.id);
      if (!s || run.includes(s)) break;
      run.push(s);
    }
    if (run.at(-1)!.to === to) return run;
  }
  return null;
}

const round = (n: number): number => Number(n.toFixed(5));
/** `M6/southbound/J33-J32` -> `m6-southbound-j33-j32.json`: plain letters, so that it needs no escaping anywhere. */
export const fileFor = (key: string): string => `${key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;

/** Routes found to be wrong on the page, by DiversionRouteID ("M6/J33/J32/1"): never used again. Say why beside each. RUNBOOK, "Diversions". */
const WRONG: readonly string[] = [];

/** Every run of our stretches with a route that is surely for it, and why the other routes on our motorways were left out. */
export function matchRoutes(layers: Layers, network: Network, wrong = WRONG): { routes: Map<string, Route>; left: Map<string, string[]> } {
  const roads = indexRoads(network);
  // Not the A14 (design of 2026-12-22). A route for a motorway may still run along it, and `uses` says so.
  const ours = new Set(network.stretches.map(s => s.road).filter(road => !NUMBERED_A_ROADS.includes(road)));
  const carriageways = Map.groupBy(network.stretches, s => `${s.road}/${s.direction}`);
  const steps = new Map(network.stretches.map(s => [s.id, walked(s.line)]));
  const closed = Map.groupBy(layers.closed, f => f.properties.SRNClosureStretchGUID);
  const limits = Map.groupBy(layers.limits, f => f.properties.DiversionRouteGUID);
  const left = new Map<string, string[]>();
  const leave = (why: string, row: RouteRow): void => void left.set(why, [...(left.get(why) ?? []), `${row.DiversionRouteID}: ${row.Description ?? ''}`]);

  // Who else has a route for the same junctions: counted before anything is left out, so that the one left over never passes for the only one.
  const rivals = new Map<string, number>();
  const named = layers.routes.flatMap(feature => {
    const row = feature.properties;
    const pieces = closed.get(row.SRNClosureStretchGUID);
    if (row.RecordState !== 'Complete' || row.RouteType !== 'Unplanned' || !pieces) return [];
    const said = pieces[0]!.properties;
    const road = roadName(said.RoadName);
    if (!ours.has(road)) return [];
    const direction = said.Direction.toLowerCase();
    const [from, to] = [junctionOf(said.JunctionNumberFrom, road), junctionOf(said.JunctionNumberTo, road)];
    const key = `${road}/${direction}/${from}-${to}`;
    rivals.set(key, (rivals.get(key) ?? 0) + 1);
    return [{ feature, row, pieces, road, direction, from, to, key }];
  });

  const routes = new Map<string, Route>();
  for (const { feature, row, pieces, road, direction, from, to, key } of named) {
    if (wrong.includes(row.DiversionRouteID)) { leave('found to be wrong', row); continue; }
    if (!from || !to || from === to) { leave('not between two junctions', row); continue; }
    if (rivals.get(key)! > 1 || row.RouteNumber !== 1) { leave('one of several', row); continue; }
    const agree = [...pieces.map(p => p.properties).map(p => [p.RoadName, p.Direction, p.JunctionNumberFrom, p.JunctionNumberTo] as const),
      [row.RoadName, row.Direction, row.JunctionFrom, row.JunctionTo] as const]
      .every(([r, d, a, b]) => r && roadName(r) === road && d?.toLowerCase() === direction && junctionOf(a, road) === from && junctionOf(b, road) === to);
    if (!agree) { leave('its parts name other places', row); continue; }
    if (!isPlain(row.Description, { road, direction, from, to })) { leave('its words say more', row); continue; }
    if (row.TollOnRoute === 'Yes' || row.ChargingZoneOnRoute === 'Y' || row.PermittedHoursOfOperationStart?.trim() || row.PermittedHoursOfOperationEnd?.trim()) {
      leave('a toll, a charge or set hours', row); continue;
    }
    const own = carriageways.get(`${road}/${direction}`) ?? [];
    const run = runOf(roads, own, from, to);
    if (!run) { leave('not on our roads', row); continue; }

    const shut = pieces.flatMap(p => linesOf(p.geometry));
    const on = own.filter(s => shareNear(steps.get(s.id)!, shut, NEAR_KM) >= MOST);
    if (on.length !== run.length || !run.every(s => on.includes(s))) { leave('its closed line is elsewhere', row); continue; }

    const lines = linesOf(feature.geometry);
    const [starts, ends] = [lines[0]![0]!, lines.at(-1)!.at(-1)!];
    const [first, last] = [run[0]!.line[0]!, run.at(-1)!.line.at(-1)!];
    const there = kmBetween(starts, first) + kmBetween(ends, last);
    if (kmBetween(starts, first) > START_KM || kmBetween(ends, last) > END_KM || there >= kmBetween(starts, last) + kmBetween(ends, first)) {
      leave('it does not lead from one end to the other', row); continue;
    }
    // Pieces that do not join would be drawn with a hole in them.
    if (lines.some((line, i) => i > 0 && kmBetween(lines[i - 1]!.at(-1)!, line[0]!) > 0.05)) { leave('in pieces', row); continue; }
    const strictest = limitsOf(row, (limits.get(row.DiversionRouteGUID) ?? []).map(f => f.properties));
    if (!strictest) { leave('a limit that cannot be right', row); continue; }
    const box = around(lines);
    const uses = network.stretches.filter(s => s.line.some(inside(box)) && shareNear(steps.get(s.id)!, lines, ALONG_KM, true) >= ALONG).map(s => s.id);
    if (run.some(s => uses.includes(s.id))) { leave('it runs along the closed road', row); continue; }

    const covers = run.map(s => s.id);
    routes.set(runKey(covers), {
      covers,
      // "Not symbol led": whatever the field says, there is none on the road.
      symbol: /NOT SYMBOL LED/i.test(row.Description ?? '') ? null : symbolOf(row.SignageSymbol),
      notForHgv: !/^Class_1[AB]$/.test(row.RouteClassification),
      limits: strictest,
      changed: new Date(row.LastmodifiedDatetime).toISOString().slice(0, 10),
      uses: uses.sort(),
      lines: lines.map(line => simplify(line, TOLERANCE_KM).map(([lat, lon]): [number, number] => [round(lon), round(lat)])),
    });
  }
  return { routes, left };
}

function around(lines: Point[][]): [number, number, number, number] {
  const points = lines.flat();
  const [lats, lons] = [points.map(p => p[0]), points.map(p => p[1])];
  return [Math.min(...lats) - NEAR_LAT, Math.max(...lats) + NEAR_LAT, Math.min(...lons) - NEAR_LON, Math.max(...lons) + NEAR_LON];
}
const inside = ([south, north, west, east]: ReturnType<typeof around>) => ([lat, lon]: Point): boolean =>
  lat >= south && lat <= north && lon >= west && lon <= east;

/** The files by name, and the index that names them. */
export function filesOf(routes: Map<string, Route>, dates: { edited: string; read: string }): { files: Map<string, string>; index: RouteIndex } {
  const sorted = [...routes].sort(([a], [b]) => (a < b ? -1 : 1));
  const files = new Map(sorted.map(([key, route]) => [fileFor(key), JSON.stringify(route)]));
  if (files.size !== routes.size) throw new Error('Two runs would share a file');
  return { files, index: { version: versionOf(files), ...dates, routes: Object.fromEntries(sorted.map(([key]) => [key, fileFor(key)])) } };
}

export function versionOf(files: Map<string, string>): string {
  const hash = createHash('sha256');
  for (const [name, content] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`${name}\n${content}\n`);
  return hash.digest('hex').slice(0, 12);
}

async function ask(address: string): Promise<Record<string, unknown>> {
  const response = await fetch(address, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${address}: ${response.status}`);
  const answer = (await response.json()) as Record<string, unknown>;
  if (answer['error']) throw new Error(`${address}: ${JSON.stringify(answer['error'])}`); // ArcGIS says so with a 200
  return answer;
}

/** One layer whole, a page at a time, checked against the service's own count. */
async function download(layer: number): Promise<Feature[]> {
  const query = `${SERVICE}/${layer}/query?where=1%3D1`;
  const { count } = await ask(`${query}&returnCountOnly=true&f=json`);
  const features: Feature[] = [];
  while (features.length < Number(count)) {
    const page = (await ask(
      `${query}&outFields=*&outSR=4326&geometryPrecision=6&orderByFields=OBJECTID&resultRecordCount=${PAGE}&resultOffset=${features.length}&f=geojson`,
    ))['features'] as Feature[];
    if (page.length === 0) break;
    features.push(...page);
    await new Promise(done => setTimeout(done, 1000)); // gently
  }
  if (features.length !== count) throw new Error(`Layer ${layer}: ${features.length} of ${String(count)} records`);
  return features;
}

interface Download { edited: string; read: string }

async function main(args: string[]): Promise<void> {
  const given = args[0] === '--from' ? args[1] : undefined;
  if (args.length > 0 && !given) throw new Error('usage: npx tsx scripts/build-diversions.ts [--from <folder>]');
  const folder = given ?? fileURLToPath(new URL('../.local/diversions', import.meta.url));
  if (!given) {
    mkdirSync(folder, { recursive: true });
    const about = (await ask(`${SERVICE}/2?f=json`))['editingInfo'] as { dataLastEditDate: number };
    for (const layer of [1, 2, 3]) writeFileSync(join(folder, `${layer}.json`), JSON.stringify(await download(layer)));
    const dates: Download = { edited: new Date(about.dataLastEditDate).toISOString().slice(0, 10), read: new Date().toISOString().slice(0, 10) };
    writeFileSync(join(folder, 'about.json'), JSON.stringify(dates)); // last: without it the folder is not whole
  }
  const read = <T>(name: string): T => JSON.parse(readFileSync(join(folder, name), 'utf8')) as T;
  const layers: Layers = { closed: read('1.json'), routes: read('2.json'), limits: read('3.json') };
  const network = loadNetwork(new URL('../data/network.json.gz', import.meta.url));
  const { routes, left } = matchRoutes(layers, network);
  // Half of what there was is no refresh, but a change in their data that somebody has to look at.
  if (routes.size < 200) throw new Error(`Only ${routes.size} routes matched: has the data changed its shape? Nothing written`);

  const { files, index } = filesOf(routes, read<Download>('about.json'));
  const out = fileURLToPath(new URL('../data/diversions', import.meta.url));
  mkdirSync(out, { recursive: true });
  for (const old of readdirSync(out)) if (!files.has(old)) rmSync(join(out, old));
  for (const [name, content] of files) writeFileSync(join(out, name), content);
  writeFileSync(fileURLToPath(new URL('../data/diversions.json', import.meta.url)), `${JSON.stringify(index, null, 1)}\n`);

  const covered = new Set([...routes.values()].flatMap(r => r.covers));
  const bytes = [...files.values()].map(f => f.length).sort((a, b) => a - b);
  console.log(`${routes.size} runs have a route: ${[...routes.values()].filter(r => r.covers.length === 1).length} single stretches, ` +
    `${covered.size} of ${network.stretches.length} stretches in all. Left out on our roads:`);
  for (const [why, rows] of [...left].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${rows.length} ${why}`);
  console.log(`${bytes.reduce((a, b) => a + b, 0)} bytes, the middle file ${bytes[bytes.length >> 1]}, the largest ${bytes.at(-1)}. Version ${index.version}`);
  writeFileSync(join(folder, 'left-out.json'), JSON.stringify(Object.fromEntries(left), null, 1));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
