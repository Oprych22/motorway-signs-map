import type { Sign } from '../signs/types.ts';
import { compareJunctions, isOnOther, readRoads, type Carriageway, type RoadMap } from './carriageways.ts';
import { bearing, kmBetween, turn, type Point } from './geo.ts';
import { push } from './graph.ts';
import { findNext } from './next.ts';
import { isJunction, isNamedAfter, OPPOSITE } from './place.ts';
import type { Extract, Network, Stretch } from './types.ts';

/** Shorter than this, a motorway's end is at its last junction. */
const SHORTEST_END_KM = 0.2;

/** Neighbours by number may differ by this much; a larger step means a number that belongs to another road. */
const MOST_LEFT_OUT = 5;

/** A stretch while it is still a list of map nodes. */
export interface Traced {
  carriageway: Carriageway;
  from: string;
  to: string;
  km: number;
  nodes: number[];
  /** Other points where the road comes to the same junction, when it splits in two before it. */
  otherEnds?: number[];
  direction?: string;
}

/** Build every junction-to-junction stretch. The same extract and signs always give the same network. */
export function buildNetwork(extract: Extract, signs: Sign[]): Network {
  const map = readRoads(extract, signs);
  const traced = map.carriageways.map(carriageway => {
    let all = traceJunctions(carriageway);
    let kept = keepPlausible(map, all);
    if (unmarkStrangers(map, carriageway, all, kept)) {
      all = traceJunctions(carriageway);
      kept = keepPlausible(map, all);
    }
    return { carriageway, all, kept };
  });

  const byId = new Map<string, Traced & { direction: string }>();
  for (const road of new Set(map.carriageways.map(c => c.road))) {
    const onRoad = traced.filter(t => t.carriageway.road === road);
    const directionOf = nameDirections(map, road, onRoad.flatMap(t => t.kept));
    for (const { carriageway, all, kept } of onRoad) {
      for (const t of [...kept, ...traceEnds(map, carriageway, all, directionOf), ...traceUnnumbered(map, carriageway)]) {
        const direction = t.direction ?? directionOf(t);
        const id = `${road}/${direction}/${t.from}-${t.to}`;
        const other = byId.get(id);
        // The same stretch on a side road beside the main line: the main line has more road to it.
        if (!other || other.carriageway.graph.out.size < carriageway.graph.out.size) byId.set(id, { ...t, direction });
      }
    }
  }
  const next = findNext(map, byId);
  const stretches = [...byId].map(([id, t]): Stretch => ({
    id, road: t.carriageway.road, direction: t.direction, from: t.from, to: t.to,
    km: Math.round(t.km * 100) / 100,
    line: t.nodes.map(n => map.points.get(n)!.map(x => Math.round(x * 1e5) / 1e5) as Point), // to 1 m
    next: next.get(id)!,
  }));
  return { osmDate: extract.osmDate, stretches: stretches.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

/** Follow the road from each number to the next different ones. */
function traceJunctions(carriageway: Carriageway): Traced[] {
  const { graph, marks } = carriageway;
  const pairs = new Map<string, { start: number; end: number; km: number; nodes: number[]; otherEnds: number[] }[]>();
  const followed = new Map<number, Set<number>>();
  for (const [start, numbers] of marks) {
    for (const from of numbers) {
      const isOther = (node: number) => marks.get(node)?.some(j => j !== from && !numbers.includes(j)) ?? false;
      const walk = graph.walk(start, { stop: isOther });
      followed.set(start, new Set([...(followed.get(start) ?? []), ...walk.nodes.filter(n => n !== start)]));
      const seen = new Map<string, number[]>();
      for (const end of walk.nodes) {
        if (end === start || !isOther(end)) continue;
        for (const to of marks.get(end)!) {
          if (to === from) continue;
          const otherEnds = seen.get(to);
          if (otherEnds) {
            otherEnds.push(end);
            continue;
          }
          seen.set(to, []);
          push(pairs, `${from} ${to}`, { start, end, km: walk.km(end), nodes: walk.path(end), otherEnds: seen.get(to)! });
        }
      }
    }
  }
  const arrivals = new Set([...pairs.values()].flat().map(f => f.end));
  return [...pairs].map(([key, found]) => {
    const [from, to] = key.split(' ') as [string, string];
    // A number may stand at several exits of one junction. Start where the stretch before ends, or else
    // at the first exit.
    const first = found.filter(f => !found.some(o => o.start !== f.start && followed.get(o.start)!.has(f.start)));
    const [best] = (first.length ? first : found).sort((a, b) =>
      Number(arrivals.has(b.start)) - Number(arrivals.has(a.start)) || a.km - b.km || a.start - b.start);
    return { carriageway, from, to, km: best!.km, nodes: best!.nodes, otherEnds: best!.otherEnds };
  });
}

/** Keep a stretch that signs name in either direction, or whose junctions are neighbours by number. */
function keepPlausible(map: RoadMap, traced: Traced[]): Traced[] {
  const isNamed = ({ carriageway: { road }, from, to }: Traced) => map.signs.get(road)?.named
    .some(n => (n.from === from && n.to === to) || (n.from === to && n.to === from)) ?? false;
  const kept = traced.filter(t => {
    const { carriageway: { road, marks }, from, to } = t;
    if (isNamed(t)) return true;
    const order = junctionOrder(map, road);
    const [low, high] = [order.indexOf(from), order.indexOf(to)].sort((a, b) => a - b) as [number, number];
    // Numbers are left out here and there, but never many in a row.
    if (Math.abs(parseInt(to.slice(1)) - parseInt(from.slice(1))) > MOST_LEFT_OUT) return false;
    // J18 and J18A are one place with two exits, which may come in either order. If the one in between is
    // on this carriageway, the trace has shown that it is not on the way.
    return order.slice(low + 1, high).every(j =>
      [from, to].some(end => parseInt(end.slice(1)) === parseInt(j.slice(1))) && [...marks.values()].flat().includes(j));
  });
  // Where one place has two numbers, such as the M4's 8/9, the same road has two names. Signs choose.
  const isSameRoad = (a: Traced, b: Traced) => a.nodes[0] === b.nodes[0] && a.nodes.at(-1) === b.nodes.at(-1);
  return kept.filter(t => isNamed(t) || !kept.some(o => o !== t && isSameRoad(o, t) && isNamed(o)));
}

function junctionOrder(map: RoadMap, road: string): string[] {
  const own = map.carriageways.filter(c => c.road === road && c.main);
  return [...new Set(own.flatMap(c => [...c.marks.values()].flat()))].sort(compareJunctions);
}

/**
 * Near a meeting of roads, a road may carry a number that belongs to the other one, such as the A14's J31
 * at the end of the M11. Such a number fits none of its neighbours and no sign names it.
 */
function unmarkStrangers(map: RoadMap, { road, marks }: Carriageway, all: Traced[], kept: Traced[]): boolean {
  const touches = (list: Traced[], j: string) => list.some(t => t.from === j || t.to === j);
  const nearElsewhere = (node: number, j: string) => map.carriageways.some(c => c.road !== road
    && [...c.marks].some(([n, list]) => list.includes(j) && kmBetween(map.points.get(n)!, map.points.get(node)!) < 3));
  let found = false;
  for (const [node, numbers] of [...marks]) {
    const own = numbers.filter(j => !touches(all, j) || touches(kept, j) || map.signs.get(road)?.junctions.has(j)
      || (kept.length === 0 && !nearElsewhere(node, j)));
    if (own.length === numbers.length) continue;
    found = true;
    if (own.length) marks.set(node, own);
    else marks.delete(node);
  }
  return found;
}

const digits = (junction: string): number => Number(/\d+/.exec(junction)?.[0]);

/**
 * How to name the direction of a stretch of one road. All that lead to higher numbers share a word, which
 * comes from the signs, or from the compass where signs name none of them.
 */
function nameDirections(map: RoadMap, road: string, onRoad: Traced[]): (t: Traced) => string {
  const order = junctionOrder(map, road);
  /** 1 towards higher numbers, -1 towards lower ones. From J27 round to J1 on a ring is also up. */
  const step = (t: Traced): number => {
    const d = order.indexOf(t.to) - order.indexOf(t.from);
    return Math.abs(d) > 10 && Math.abs(d) > order.length / 2 ? -Math.sign(d) : Math.sign(d);
  };
  const sure = (t: Traced) => digits(t.from) !== digits(t.to);

  const words = onRoad.filter(sure).flatMap(t =>
    signWords(map, t).map(word => (step(t) > 0 ? word : OPPOSITE[word]!)));
  const up = mostCommon(words) ?? byCompass(map, road, onRoad.map(t => [t, step(t)]));

  return t => {
    const said = signWords(map, t);
    let way = isJunctionPair(t) ? step(t) : 0;
    // J18 may come before or after J18A, and an end has no number: go by the rest of the carriageway.
    if (!isJunctionPair(t) || !sure(t)) {
      const others = onRoad.filter(o => sure(o) && o !== t);
      const beside = others.filter(o => o.nodes.at(-1) === t.nodes[0] || o.nodes[0] === t.nodes.at(-1));
      way = Math.sign((beside.length ? beside : others.filter(o => o.carriageway === t.carriageway)).reduce((sum, o) => sum + step(o), 0)) || way;
    }
    const usual = way === 0 ? byCompass(map, road, [[t, 1]]) : way > 0 ? up : OPPOSITE[up]!;
    // Signs decide for their own stretch: a few roads change their word on the way.
    return said.length === 0 || said.includes(usual) ? usual : mostCommon(said)!;
  };
}

const isJunctionPair = (t: Traced): boolean => [t.from, t.to].every(end => /^[JT]\d/.test(end));

function signWords(map: RoadMap, t: Traced): string[] {
  const signs = map.signs.get(t.carriageway.road);
  const words = (signs?.named ?? []).filter(n => n.from === t.from && n.to === t.to).map(n => n.direction);
  // A spur's sign gives the words, and the compass tells which of the two sides it stands on.
  const spurs = (signs?.spurs ?? []).filter(n => [n.from, n.to].includes(t.from) && [n.from, n.to].includes(t.to));
  const heading = bearing(map.points.get(t.nodes[0]!)!, map.points.get(t.nodes.at(-1)!)!);
  return [...words, ...spurs.filter(n => n.direction in COMPASS)
    .map(n => (turn(heading, COMPASS[n.direction]!) < 90 ? n.direction : OPPOSITE[n.direction]!))];
}
const COMPASS: Record<string, number> = { northbound: 0, eastbound: 90, southbound: 180, westbound: 270 };

function mostCommon(words: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
}

/** The word for travel along these stretches, each with 1, or -1 to count it the other way round. */
function byCompass(map: RoadMap, road: string, steps: [t: Traced, step: number][]): string {
  let [north, east] = [0, 0];
  for (const [t, step] of steps) {
    const angle = (bearing(map.points.get(t.nodes[0]!)!, map.points.get(t.nodes.at(-1)!)!) * Math.PI) / 180;
    north += step * t.km * Math.cos(angle);
    east += step * t.km * Math.sin(angle);
  }
  // Both directions of a road use the same pair of words, and signs may show which.
  const signs = map.signs.get(road);
  const words = signs?.named.length ? signs.named.map(n => n.direction) : signs?.words ?? [];
  const said = mostCommon(words.flatMap(word => /^(north|south|east|west)/.exec(word)?.[1] ?? []));
  const upright = said ? said === 'north' || said === 'south' : Math.abs(north) >= Math.abs(east);
  if (upright) return north >= 0 ? 'northbound' : 'southbound';
  return east >= 0 ? 'eastbound' : 'westbound';
}

/**
 * The road before the first junction and after the last one, for each place where the road begins or
 * ends. It is named as signs name it, or else after the motorway it joins. An end that nothing names is
 * left out.
 */
function traceEnds(
  map: RoadMap, carriageway: Carriageway, all: Traced[], directionOf: (t: Traced) => string,
): Traced[] {
  const { graph, marks } = carriageway;
  const isOther = (junction: string) => (node: number) => marks.get(node)?.some(j => j !== junction) ?? false;
  const numbers = [...new Set([...marks.values()].flat())];
  return numbers.flatMap(junction => [true, false].flatMap((backwards): Traced[] => {
    if (all.some(t => (backwards ? t.to : t.from) === junction)) return [];
    const found = new Map<string, Traced>();
    for (const [node] of [...marks].filter(([, at]) => at.includes(junction))) {
      const walk = graph.walk(node, { stop: isOther(junction), backwards });
      if (walk.nodes.some(n => n !== node && isOther(junction)(n))) continue;
      for (const end of walk.nodes.filter(n => !(backwards ? graph.into : graph.out).get(n)?.length)) {
        if (walk.km(end) < SHORTEST_END_KM) continue;
        const t: Traced = { carriageway, from: junction, to: junction, km: walk.km(end), nodes: walk.path(end) };
        t[backwards ? 'from' : 'to'] = '';
        t.direction = directionOf(t);
        const name = endName(map, t, end, backwards);
        if (!name) continue;
        t[backwards ? 'from' : 'to'] = name;
        const other = found.get(name);
        // After the last junction, start where the stretch before ends: at its first exit, so the furthest away.
        const better = !other || (backwards ? t.km < other.km : t.km > other.km) || (t.km === other.km && t.nodes[0]! < other.nodes[0]!);
        if (better) found.set(name, t);
      }
    }
    return [...found.values()];
  }));
}

/** A piece without any number, kept only where it leads from one other motorway to a second one. */
function traceUnnumbered(map: RoadMap, carriageway: Carriageway): Traced[] {
  const { road, graph, marks } = carriageway;
  if (marks.size) return [];
  // The same road may go on past the end of this piece; then it is a side road.
  const isEnd = (node: number, side: 'into' | 'out') =>
    map.carriageways.every(c => c.road !== road || !c.graph[side].get(node)?.length);
  return graph.nodes().filter(n => isEnd(n, 'into')).sort((a, b) => a - b).flatMap(start => {
    const from = touchedRoad(map, road, start, true);
    const walk = graph.walk(start);
    return walk.nodes.filter(n => n !== start && isEnd(n, 'out')).flatMap((end): Traced[] => {
      const to = touchedRoad(map, road, end, false);
      return from && to && from !== to ? [{ carriageway, from, to, km: walk.km(end), nodes: walk.path(end) }] : [];
    });
  });
}

/**
 * What signs call this end: a road, or a number that the map does not have, such as the M67's J4 at its
 * last roundabout. Where the road ends in two places, only a name with the motorway that it joins counts.
 */
function endName(map: RoadMap, t: Traced, end: number, backwards: boolean): string | undefined {
  const { road } = t.carriageway;
  const touched = touchedRoad(map, road, end, backwards);
  const order = new Set(junctionOrder(map, road));
  const names = (map.signs.get(road)?.named ?? []).flatMap(n => {
    const [known, name] = backwards ? [n.to, n.from] : [n.from, n.to];
    return n.direction === t.direction && known === (backwards ? t.to : t.from) && !order.has(name) ? [name] : [];
  });
  const joined = touched ? names.filter(n => isNamedAfter(n, touched)) : [];
  return mostCommon(joined) ?? (names.length && new Set(names).size === 1 && !joined.length && (isJunction(names[0]!) || !touched)
    ? names[0] : touched);
}

/** The nearest other motorway at a road's end, over links only. */
function touchedRoad(map: RoadMap, road: string, end: number, backwards: boolean): string | undefined {
  const walk = map.links.walk(end, { limit: 3, backwards, mayTurnBack: true, stop: n => isOnOther(map, n, road) });
  for (const node of walk.nodes) {
    const other = [map.roundabouts, map.roadsAt].flatMap(at => [...(at.get(node) ?? [])].filter(r => r !== road).sort())[0];
    if (other) return other;
  }
  return undefined;
}
