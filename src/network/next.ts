import { kmBetween } from './geo.ts';
import { push } from './graph.ts';
import { isOnOther, type Carriageway, type RoadMap } from './carriageways.ts';
import { isNamedAfter, OPPOSITE } from './place.ts';
import type { Traced } from './trace.ts';

type Named = Traced & { direction: string };

/** A linked stretch starts at most this far from the end of the one before. */
const FURTHEST_START_KM = 3;
/** The exits of a junction lie within this distance of the point where the stretch ends. */
const EXITS_KM = 2;
/** With less than this to go, joining a stretch means joining the one after it. */
const NEARLY_OVER_KM = 0.5;

/** For each stretch, the ids of those a driver can go on to: the same road, and other motorways over links only. */
export function findNext(map: RoadMap, stretches: Map<string, Named>): Map<string, string[]> {
  const byCarriageway = new Map<Carriageway, [id: string, t: Named][]>();
  const byRoad = new Map<string, [id: string, t: Named][]>();
  for (const entry of stretches) {
    push(byCarriageway, entry[1].carriageway, entry);
    push(byRoad, entry[1].carriageway.road, entry);
  }
  const carriagewaysAt = new Map<number, Carriageway[]>();
  for (const c of map.carriageways) {
    for (const node of c.graph.nodes()) push(carriagewaysAt, node, c);
  }

  /** The stretches that follow this one on its own road. */
  const onSameRoad = (t: Named): [string, Named][] => {
    const end = t.nodes.at(-1)!;
    const names = new Set([t.to, ...(t.carriageway.marks.get(end) ?? [])]);
    // Signs may change the direction word on the way, so where the road simply goes on the word does not count.
    return (byRoad.get(t.carriageway.road) ?? []).filter(([, o]) =>
      o !== t && (o.nodes[0] === end || (o.carriageway === t.carriageway && names.has(o.from) && o.direction === t.direction))
      && o.to !== t.from && isNear(t, o));
  };
  const isNear = (t: Named, o: Named): boolean =>
    kmBetween(map.points.get(t.nodes.at(-1)!)!, map.points.get(o.nodes[0]!)!) <= FURTHEST_START_KM;

  /**
   * Where you are after joining a road at a node: on the stretch there, or on the one after it when the
   * one there is nearly over or starts too far back. Not on a stretch that ends at the road just left.
   */
  const joined = (t: Named, c: Carriageway, node: number): string[] => {
    const here = byCarriageway.get(c) ?? [];
    const walk = c.graph.walk(node);
    for (const n of walk.nodes) {
      const on = here.filter(([, o]) => o.nodes.includes(n) && o.nodes.at(-1) !== n);
      if (on.length === 0) continue;
      const found = on.flatMap(([id, o]) => {
        const left = kmAlong(map, o.nodes.slice(o.nodes.indexOf(n)));
        const isNearlyOver = left < NEARLY_OVER_KM && left < o.km / 2;
        if (isNear(t, o) && !isNearlyOver) return [[id, o] as const];
        const after = onSameRoad(o).filter(([, p]) => isNear(t, p));
        return after.length ? after : [[id, o] as const];
      });
      return found.filter(([, o]) => isNear(t, o) && !isNamedAfter(o.to, t.carriageway.road)).map(([id]) => id);
    }
    return [];
  };

  /** Links also join a spur to the main line of its own road, but never lead to the other carriageway. */
  const isTurnRound = (t: Named, o: Named): boolean =>
    o.carriageway.road === t.carriageway.road && o.direction === OPPOSITE[t.direction];

  /** A spur of the same road and junction that starts where these links lead, such as at a roundabout. */
  const spursAt = (t: Named, node: number): string[] => (byRoad.get(t.carriageway.road) ?? [])
    .filter(([, o]) => o.nodes[0] === node && o.from === t.to && o.to !== t.from && !isTurnRound(t, o))
    .map(([id]) => id);

  const next = new Map<string, string[]>();
  for (const [id, t] of stretches) {
    const found = new Set(onSameRoad(t).map(([other]) => other));
    for (const exit of exitsOf(map, t, found.size === 0)) {
      const walk = map.links.walk(exit, { mayTurnBack: true, stop: n => isOnOther(map, n, t.carriageway.road) });
      for (const node of walk.nodes) {
        spursAt(t, node).forEach(o => found.add(o));
        for (const c of carriagewaysAt.get(node) ?? []) {
          if (!c.graph.out.has(node) || c === t.carriageway) continue;
          joined(t, c, node).filter(o => !isTurnRound(t, stretches.get(o)!)).forEach(o => found.add(o));
        }
      }
    }
    next.set(id, [...found].sort());
  }
  // The links near the very end of a motorway are also in reach of the stretch before. Go by the end.
  for (const [id, t] of stretches) {
    const viaEnd = onSameRoad(t).filter(([, o]) => isEnd(o)).flatMap(([end]) => next.get(end)!);
    next.set(id, next.get(id)!.filter(o => stretches.get(o)!.carriageway.road === t.carriageway.road || !viaEnd.includes(o)));
  }
  return next;
}

/** Whether this is the last piece of a motorway, after its last junction. */
const isEnd = ({ carriageway, nodes }: Traced): boolean => !carriageway.marks.has(nodes.at(-1)!);

/**
 * The nodes where links may leave the road at the end of a stretch. An exit between two junctions belongs
 * to the nearer one: it may come before the point that has the number, or after it. When the road goes on
 * past its last junction without a stretch of its own, every exit there belongs to this one.
 */
function exitsOf(map: RoadMap, t: Traced, isLast: boolean): number[] {
  const { carriageway: { road }, nodes, to } = t;
  const [start, end] = [nodes[0]!, nodes.at(-1)!];
  // Where a road forks, each branch may be in a carriageway of its own.
  const through = (node: number) => map.carriageways.filter(c => c.road === road && c.graph.has(node));
  const notAt = ({ marks }: Carriageway, names: string[]) => (node: number) =>
    marks.get(node)?.some(j => !names.includes(j)) ?? false;
  // A motorway may split in two at its end, so look along all of it after the last junction. The exits at
  // that junction belong to the stretch before.
  if (isEnd(t)) {
    return through(start).flatMap(c =>
      c.graph.walk(start, { stop: notAt(c, t.carriageway.marks.get(start) ?? []) }).nodes.slice(1));
  }
  const names = [to, ...t.carriageway.marks.get(end)!];
  const after = [end, ...(t.otherEnds ?? [])].flatMap(e => through(e).flatMap(c => {
    const isOther = notAt(c, names);
    const walk = c.graph.walk(e, { stop: isOther });
    const nearerToNext = new Set(walk.nodes.filter(n => n !== e && isOther(n)).flatMap(junction =>
      walk.path(junction).filter(n => walk.km(n) > walk.km(junction) / 2)));
    return walk.nodes.filter(n => (isLast || walk.km(n) <= EXITS_KM) && !nearerToNext.has(n));
  }));
  const before = nodes.filter((_, i) => kmAlong(map, nodes.slice(i)) < Math.min(EXITS_KM, t.km / 2));
  return [...new Set([...after, ...before])];
}

const kmAlong = (map: RoadMap, nodes: number[]): number =>
  nodes.reduce((km, n, i) => km + (i ? kmBetween(map.points.get(nodes[i - 1]!)!, map.points.get(n)!) : 0), 0);
