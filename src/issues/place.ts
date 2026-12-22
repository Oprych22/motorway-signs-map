import type { RoadEvent } from '../events/types.ts';
import { kmBetween, nearestOn, type Point } from '../network/geo.ts';
import { isSameJunction, NUMBERED_A_ROADS, parseDirection, parsePlace } from '../network/place.ts';
import type { Stretch } from '../network/types.ts';
import type { RoadIndex } from '../traffic/roads.ts';
import type { PlannedShut } from './types.ts';

/** "M6 Southbound Jct 6 to Jct 5 carriageway closure" -> { road: 'M6', directions: ['southbound'], from: 'J6', to: 'J5', slip: false }. */
export interface ClosurePlace { road: string; directions: string[]; from: string; to: string | null; slip: boolean }

export type Placed = { stretches: string[] } | { unplaced: 'not on the network' | 'no direction' | 'unread' | 'on a slip road' };

/** How near a closure's line must come to a stretch to be on it. */
const NEAR_KM = 0.05;
const MOST_STEPS = 60;

/** National Highways writes the A1(M) as "A1M" too, in half of its titles ("A1M Jct 59 Northbound Exit Slip Road Carriageway Closure"). */
const A_ROAD_M = String.raw`A\d+ ?(?:\(M\)|M)`;
const ROAD = String.raw`(M\d+(?: Toll)?|${A_ROAD_M}|${NUMBERED_A_ROADS.join('|')})`;
const START = new RegExp(`^\\s*${ROAD}(?![\\w(])`, 'i');
/** Any road at the start, motorway or not: one that is not in the network is said to be so. */
const ANY_ROAD = new RegExp(String.raw`^\s*(M\d+(?: Toll)?|${A_ROAD_M}|A\d+)(?![\w(])`, 'i');
/** The next road named after the first: what follows is about that road, not this one. */
const ANOTHER_ROAD = new RegExp(String.raw`\b(?:M\d+|${A_ROAD_M}|A\d+)(?![\w(])`, 'i');
const EVERY_ROAD = new RegExp(String.raw`\b(?:M\d+(?: Toll)?|${A_ROAD_M}|A\d+)(?![\w(])`, 'gi');

/** "m6", "M6 TOLL", "A1M" and "A1(M)" as the network writes them. */
const roadName = (text: string): string => text.toUpperCase().replace('TOLL', 'Toll').replace(/^(A\d+) ?\(?M\)?$/, '$1(M)');
const JUNCTION = /\b(?:Jct|J)\s*(\d+[a-z]?)\b(?:\s+to\s+(?:Jct\s*|J)?(\d+[a-z]?)\b)?/i;
/**
 * A compass word is a direction only with "bound", or paired with one ("North and Southbound", "East & Westbound"):
 * alone it is a place ("East Reading", "West Quadrant") and must not paint a carriageway by guess.
 */
const DIRECTION =
  /\b(north|south|east|west)(?:bound\b|(?=\s*(?:and|&|\/)\s*(?:north|south|east|west)\s?bound\b))|\b(anti-?\s?clockwise|clockwise)\b/gi;
/** Wording of a closure off the main carriageway, or within a junction between its slips. */
const SLIP = /\b(slips?|exit|entry|link|dedicated lane)\b/i;

/** "Anti-Clockwise", "Anticlockwise", "East" (of "East and Westbound") -> the network's direction words. */
function directionWord(match: RegExpExecArray): string {
  if (match[1]) return `${match[1].toLowerCase()}bound`;
  return match[2]!.toLowerCase().replace(/\s/g, '').startsWith('anti') ? 'anti-clockwise' : 'clockwise';
}

/**
 * Where a closure is, from National Highways' title for it. Null unless it begins with a road that has numbered junctions and
 * names a junction. Directions are read only up to the next road named, so "dedicated lane to M62 eastbound" does
 * not add the M62's. A title naming no direction gives none: the caller must not guess.
 */
export function readClosurePlace(description: string): ClosurePlace | null {
  const road = START.exec(description);
  if (!road) return null;
  const rest = description.slice(road[0].length);
  const another = ANOTHER_ROAD.exec(rest);
  const own = another ? rest.slice(0, another.index) : rest;
  const junction = JUNCTION.exec(own);
  if (!junction) return null;
  return {
    road: roadName(road[1]!),
    directions: ownDirections(description),
    from: `J${junction[1]!.toUpperCase()}`,
    to: junction[2] ? `J${junction[2].toUpperCase()}` : null,
    slip: SLIP.test(description),
  };
}

/** The directions a title names for its first road, read up to the next road it names. */
function ownDirections(title: string): string[] {
  const road = ANY_ROAD.exec(title);
  if (!road) return [];
  const rest = title.slice(road[0].length);
  const own = rest.slice(0, ANOTHER_ROAD.exec(rest)?.index ?? rest.length);
  return [...new Set([...own.matchAll(DIRECTION)].map(directionWord))];
}

/** A whole carriageway shut between junctions: the only closure that is drawn. */
export const isMainline = (e: RoadEvent): boolean => e.management === 'carriagewayClosures' && !SLIP.test(e.title);

/**
 * The roads a closure is on, as far as its words say, for one that has no stretch. A text that begins with a road is about that
 * one ("A66 eastbound between M6 and A6"); any other about all it names ("roundabout at A45/M42 J6").
 */
export function roadsOf(e: RoadEvent): string[] {
  const own = (text: string): string[] => {
    const first = ANY_ROAD.exec(text)?.[1];
    return (first === undefined ? [...text.matchAll(EVERY_ROAD)].map(m => m[0]) : [first]).map(roadName);
  };
  return [...new Set([e.title, ...e.place.split('; ')].flatMap(own))];
}

/** Part of the road only, however National Highways files it: most of its "other" records are these. */
const PART_OF_ROAD = /\blanes?\b|\bhard ?shoulder\b|\bL\d\b/i;

/** Whether a closure may shut a road or a slip road: also one of an unknown type, or filed under "other" with words that say it. */
export const mayShutRoad = (e: RoadEvent): boolean =>
  e.management === 'laneClosures' ? false
    : e.management === 'other' ? /clos/i.test(e.title) && !PART_OF_ROAD.test(e.title) : true;

/** Stretches of one road and direction from junction `from` to junction `to`, in travel order; null if they do not join. */
function walk(roads: RoadIndex, first: Stretch, to: string): Stretch[] | null {
  const run = [first];
  for (let s: Stretch | null = first; run.length <= MOST_STEPS; ) {
    if (s.to === to) return run;
    s = roads.after(s.id);
    if (!s || run.includes(s)) return null;
    run.push(s);
  }
  return null;
}

/** The stretches a title names on one carriageway: a slip's is the stretch ending at its junction. */
function byTitle(p: ClosurePlace, direction: string, roads: RoadIndex, onRoad: Stretch[]): Stretch[] {
  const own = onRoad.filter(s => s.direction === direction);
  const exact = own.filter(s => (p.slip ? s.to : s.from) === p.from);
  const starting = exact.length > 0 ? exact : own.filter(s => isSameJunction(p.road, p.slip ? s.to : s.from, p.from));
  if (p.slip || p.to === null) return starting;
  const run = roads.run(p.road, p.from, p.to);
  return run?.[0]?.direction === direction ? run : starting.map(s => walk(roads, s, p.to!)).find(r => r !== null) ?? [];
}

/** Degrees that are well over a kilometre anywhere in England: 1.1 km of latitude or more, 1.2 of longitude. */
const KM_LAT = 0.01;
const KM_LON = 0.02;

/** False when the point is clearly too far from the segment: a cheap look before measuring. */
const mayBeNear = (p: Point, a: Point, b: Point, km: number): boolean =>
  p[0] >= Math.min(a[0], b[0]) - km * KM_LAT && p[0] <= Math.max(a[0], b[0]) + km * KM_LAT
  && p[1] >= Math.min(a[1], b[1]) - km * KM_LON && p[1] <= Math.max(a[1], b[1]) + km * KM_LON;

/** The stretches of `own` that the points of the line come this near. */
function byLine(line: Point[], own: Stretch[], km = NEAR_KM): string[] {
  return own.filter(s => line.some(p => s.line.some((a, i) =>
    i > 0 && mayBeNear(p, s.line[i - 1]!, a, km) && nearestOn(p, s.line[i - 1]!, a).km <= km)))
    .map(s => s.id);
}

/**
 * A closure set on signs says where in the words of a sign: "M25 anti-clockwise between J9 and J8". Anything else
 * (within a junction, an exit, a link road) is not on a stretch, and its line would only touch the ones beside it.
 */
export function placeOnSigns(e: RoadEvent, roads: RoadIndex): Placed {
  const read = e.place.split('; ').flatMap(text => parsePlace(text) ?? []);
  if (read.length === 0) return { unplaced: 'unread' };
  const stretches = read.map(p => `${p.road}/${p.direction}/${p.from}-${p.to}`).filter(id => roads.byId.has(id));
  return stretches.length > 0 ? { stretches: [...new Set(stretches)] } : { unplaced: 'not on the network' };
}

/** "M25 Clockwise Jct 11 exit slip road lane 1 closure", but not "Jct 10 lane 1 closure and exit slip road". */
const SLIP_ONLY = /^(?!.*\b(?:lanes?(?: \d)?|carriageway)\b.*(?:\band\b|&).*\bslip).*\bslips?\b/i;

/** The points of `line` well inside a stretch: one that ends where the next begins does not count for that one. */
const inside = (line: Point[], s: Stretch): Point[] =>
  line.filter(p => [s.line[0]!, s.line.at(-1)!].every(end => kmBetween(p, end) > NEAR_KM));

/**
 * The stretches a speed limit is on, by its place in the words of a sign. Planned ones between places that we call
 * otherwise go by their line second, on the road and direction the place names. Never within a junction or on a slip.
 */
export function placeLimit(e: RoadEvent, roads: RoadIndex): Placed {
  if (e.source === 'speed-limits-planned' && SLIP_ONLY.test(e.title)) return { unplaced: 'on a slip road' };
  const bySigns = placeOnSigns(e, roads);
  if ('stretches' in bySigns) return bySigns;
  const all = [...roads.byId.values()];
  const places = e.place.split('; ');
  if (e.source === 'speed-limits-planned') {
    const named = places.filter(place => / between /.test(place)).flatMap(place => parseDirection(place) ?? []);
    const own = all.filter(s => named.some(n => n.road === s.road && n.direction === s.direction));
    const stretches = own.filter(s => byLine(inside((e.lines ?? []).flat(), s), [s]).length > 0).map(s => s.id);
    if (stretches.length > 0) return { stretches };
  }
  const known = new Set(all.map(s => s.road));
  const elsewhere = places.every(place => {
    const road = ANY_ROAD.exec(place)?.[1];
    return road !== undefined && !known.has(road);
  });
  return elsewhere ? { unplaced: 'not on the network' } : bySigns;
}

/**
 * The stretches a closure is on. Its title first (road, direction and junctions); its line points second, but only
 * on the road and direction the title names. One direction named, that carriageway; both, both; none, unplaced.
 */
export function placeClosure(e: RoadEvent, roads: RoadIndex): Placed {
  if (e.source === 'closures-unplanned') return placeOnSigns(e, roads);
  const all = [...roads.byId.values()];
  const named = ANY_ROAD.exec(e.title)?.[1];
  if (named === undefined) return { unplaced: 'unread' };
  const road = roadName(named);
  const onRoad = all.filter(s => s.road === road);
  if (onRoad.length === 0) return { unplaced: 'not on the network' };

  const p = readClosurePlace(e.title);
  const directions = p?.directions ?? ownDirections(e.title);
  if (directions.length === 0) return { unplaced: 'no direction' };

  if (p) {
    const stretches = directions.flatMap(d => byTitle(p, d, roads, onRoad)).map(s => s.id);
    if (stretches.length > 0) return { stretches };
  }
  const stretches = directions.flatMap(d => byLine(e.line, onRoad.filter(s => s.direction === d)));
  return stretches.length > 0 ? { stretches } : { unplaced: p ? 'not on the network' : 'unread' };
}

/** A closure without a stretch may shut what is this near to it. */
const AROUND_KM = 1;

/**
 * What a closure may shut, for the emergency diversions: its stretches. For one without, on each motorway that it is on by its
 * words, the stretches near its points, both ways; the whole road when none is near. `?` when its words name no road at all.
 */
export function shutBy(e: RoadEvent, placed: Placed, roads: RoadIndex): PlannedShut {
  if ('stretches' in placed) return { stretches: placed.stretches, roads: [] };
  const named = roadsOf(e);
  if (named.length === 0) return { stretches: [], roads: ['?'] };
  const shut: PlannedShut = { stretches: [], roads: [] };
  // Emergency routes are for motorways: an A road's closure says nothing about them.
  for (const road of named.filter(r => /^M|\(M\)$/.test(r))) {
    const near = byLine(e.line, [...roads.byId.values()].filter(s => s.road === road), AROUND_KM);
    if (near.length > 0) shut.stretches.push(...near);
    else shut.roads.push(road);
  }
  return shut;
}

/** The point halfway along a line, by distance. */
function middle(line: Point[]): Point {
  const lengths = line.slice(1).map((b, i) => kmBetween(line[i]!, b));
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i]!) {
      const share = lengths[i] === 0 ? 0 : left / lengths[i]!;
      const [a, b] = [line[i]!, line[i + 1]!];
      return [a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1])];
    }
    left -= lengths[i]!;
  }
  return line[0]!;
}

/** Index of the weather point nearest each stretch's middle point. */
export function nearestPoints(roads: RoadIndex, points: [lat: number, lon: number][]): Map<string, number> {
  const nearest = new Map<string, number>();
  for (const s of roads.byId.values()) {
    const m = middle(s.line);
    let best = { i: 0, km: Infinity };
    points.forEach((p, i) => {
      const km = kmBetween(m, p);
      if (km < best.km) best = { i, km };
    });
    nearest.set(s.id, best.i);
  }
  return nearest;
}
