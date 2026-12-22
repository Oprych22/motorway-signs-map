import { kmBetween, type Point } from './geo.ts';
import { push } from './graph.ts';
import { isNamedAfter } from './place.ts';
import type { Extract, Network, Stretch } from './types.ts';

/** The longest way from one motorway to another at one interchange. */
const LONGEST_KM = 8;
/** Of that, at most this much may be numbered motorway that is in no stretch. More is a journey on that road. */
const NUMBERED_KM = 3;

/** A few metres of a roundabout may have the number of a motorway that runs over it. */
const SHARED_KM = 0.1;

/** A turn from one motorway to another that can be driven, and that the network does not know. */
export interface Movement { from: string; to: string; leavesAt: Point; km: number; startsAway: number }

/** The network keeps points to 1 m, so nodes are compared like that. */
const key = (p: Point): string => p.map(x => Math.round(x * 1e5)).join();

/**
 * Drive every way off one motorway's stretches onto another's, and list the turns without a link. This
 * is a check on next.ts, so it reads the extract by itself and shares no road logic with the build.
 */
export function findMissingMovements(extract: Extract, network: Network): Movement[] {
  const at = new Map<string, Point>();
  const keys = new Map(Object.entries(extract.nodes).map(([id, p]) => [Number(id), key(p)]));
  for (const [id, p] of Object.entries(extract.nodes)) at.set(keys.get(Number(id))!, p);
  const roads = new Map<string, { to: string; km: number; isNumbered: boolean }[]>();
  for (const way of extract.ways) {
    const isNumbered = way.kind === 'motorway' && way.refs.length > 0;
    for (let i = 1; i < way.nodes.length; i++) {
      const [a, b] = [keys.get(way.nodes[i - 1]!)!, keys.get(way.nodes[i]!)!];
      if (a === b) continue;
      const km = kmBetween(at.get(a)!, at.get(b)!);
      push(roads, a, { to: b, km, isNumbered });
      if (!way.oneway) push(roads, b, { to: a, km, isNumbered });
    }
  }

  const byId = new Map(network.stretches.map(s => [s.id, s]));
  const steps = new Map<string, { to: string; stretch: Stretch }[]>();
  // By driving a stretch, one passes all its points but the first.
  const passing = new Map<string, Set<Stretch>>();
  for (const stretch of network.stretches) {
    const line = stretch.line.map(p => key(p));
    line.forEach((k, i) => {
      if (i === 0) return;
      passing.set(k, (passing.get(k) ?? new Set()).add(stretch));
      push(steps, line[i - 1]!, { to: k, stretch });
    });
  }
  /** The stretches over a piece of road. They may have points of their own half way along it. */
  const over = (from: string, to: string): Stretch[] => (steps.get(from) ?? []).flatMap(s =>
    (s.to === to ? [s.stretch] : at.has(s.to) ? [] : over(s.to, to).length ? [s.stretch, ...over(s.to, to)] : []));

  const onSameRoad = (s: Stretch) => s.next.map(id => byId.get(id)!).filter(o => o.road === s.road);
  const before = new Map<string, Stretch[]>();
  for (const s of network.stretches) for (const o of onSameRoad(s)) push(before, o.id, s);
  // An exit near a junction may belong to the stretch before it or after it, and so may a way onto a road.
  const isKnown = (off: Stretch[], on: Stretch[]) => {
    const targets = new Set(on.flatMap(s => [s, ...onSameRoad(s)]).map(s => s.id));
    return off.flatMap(s => [s, ...(before.get(s.id) ?? []), ...onSameRoad(s)]).some(s => s.next.some(id => targets.has(id)));
  };

  const found = new Map<string, Movement>();
  const note = (start: string, off: Stretch[], users: Stretch[], km: number) => {
    // Not a turn: a road that leads straight back, or going back to where this road begins.
    const on = users.filter(s => s.road !== off[0]!.road && !isNamedAfter(s.to, off[0]!.road));
    const from = off.find(s => !on.some(o => isNamedAfter(s.from, o.road)));
    if (!from || !on.length || isKnown(off, on)) return;
    const id = `${from.id} > ${on[0]!.id}`;
    if ((found.get(id)?.km ?? Infinity) <= km) return;
    const startsAway = kmBetween(from.line.at(-1)!, on[0]!.line[0]!);
    found.set(id, { from: from.id, to: on[0]!.id, leavesAt: at.get(start)!, km, startsAway });
  };
  for (const [start, here] of passing) {
    if (!at.has(start)) continue;
    for (const road of new Set([...here].map(s => s.road))) {
      const off = [...here].filter(s => s.road === road);
      const isOnwards = (s: Stretch) => off.some(o => o.road === s.road && o.direction === s.direction);
      const best = new Map([[start, { km: 0, numbered: 0, shared: 0 }]]);
      const queue = [start];
      for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
        const so = best.get(node)!;
        for (const edge of roads.get(node) ?? []) {
          const users = over(node, edge.to);
          if (users.some(isOnwards)) continue;
          if (users.length) note(start, off, users, so.km);
          // Another motorway may itself run over a roundabout; a driver can still go on round it.
          if (users.length && edge.isNumbered && so.shared + edge.km > SHARED_KM) continue;
          const km = so.km + edge.km;
          const numbered = so.numbered + (edge.isNumbered ? edge.km : 0);
          if (km > LONGEST_KM || numbered > NUMBERED_KM || km >= (best.get(edge.to)?.km ?? Infinity)) continue;
          best.set(edge.to, { km, numbered, shared: so.shared + (users.length && edge.isNumbered ? edge.km : 0) });
          queue.push(edge.to);
        }
      }
    }
  }
  return [...found.values()].sort((a, b) => (`${a.from} ${a.to}` < `${b.from} ${b.to}` ? -1 : 1));
}
