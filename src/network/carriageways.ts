import { kmBetween, nearestOn, turn, type Point } from './geo.ts';
import { edgeBetween, Graph, push, type Edge } from './graph.ts';
import { isJunction, parseDirection, parsePlace, type Place } from './place.ts';
import type { Extract, ExtractWay } from './types.ts';
import type { Sign } from '../signs/types.ts';

/** How far a junction may be from the carriageway that lacks its number. */
const OTHER_SIDE_KM = 1.5;
/** How far a motorway's main line may run over ways that are mapped as links. */
const BRIDGE_KM = 3;
/** A road has gone on after an interchange when it gets at least this far. */
const GOES_ON_KM = 0.5;
/** The way round a roundabout, at most. */
const ROUNDABOUT_KM = 1.5;

/** The road from end to end in one direction, with the junctions on it. */
export interface Carriageway {
  road: string;
  /** False for a spur or side road, where the next junctions of the main line are not to be found. */
  main: boolean;
  graph: Graph;
  /** The junctions at a node, such as `J41`. */
  marks: Map<number, string[]>;
  /** Nodes marked from the other side of the road, where the exact start of the exit is not known. */
  borrowed: Set<number>;
}

/** What signs say about one road. */
export interface RoadSigns {
  junctions: Set<string>;
  named: Place[];
  /** Signs on its side roads. Their two ends may be in either order. */
  spurs: Place[];
  /** The direction in every sign that begins with this road. */
  words: string[];
}

export interface RoadMap {
  points: Map<number, Point>;
  /** The links of every interchange. */
  links: Graph;
  /** Nodes on a roundabout that is motorway, with the roads whose number it has. */
  roundabouts: Map<number, Set<string>>;
  /** The motorways through a node. */
  roadsAt: Map<number, Set<string>>;
  carriageways: Carriageway[];
  signs: Map<string, RoadSigns>;
}

/** Whether links have reached a motorway other than this one. On a roundabout a driver may still go on. */
export const isOnOther = (map: RoadMap, node: number, road: string): boolean =>
  !map.roundabouts.has(node) && [...(map.roadsAt.get(node) ?? [])].some(r => r !== road);

/** `J4`, `J4A`, `J5`, then names such as `T1`. */
export function compareJunctions(a: string, b: string): number {
  return number(a) - number(b) || (a < b ? -1 : a > b ? 1 : 0);
}
const number = (junction: string): number => Number(/\d+/.exec(junction)?.[0] ?? 0);

/** `7;8`, `8/9` and `6 & 5` are two junctions at one place. Toll junctions keep their `T`. */
function readNumbers(ref: string, road: string): string[] {
  return ref.toUpperCase().split(/[;/&,]/).map(r => r.trim())
    .filter(r => (road.endsWith('Toll') ? /^T?\d+[A-Z]?$/ : /^\d+[A-Z]?$/).test(r))
    .map(r => (r.startsWith('T') ? r : `J${r}`));
}

function* edgesOf(way: ExtractWay, points: Map<number, Point>): Generator<Edge> {
  for (let i = 1; i < way.nodes.length; i++) {
    const [from, to] = [way.nodes[i - 1]!, way.nodes[i]!];
    yield edgeBetween(points, from, to);
    if (!way.oneway) yield edgeBetween(points, to, from);
  }
}

function readSigns(signs: Sign[]): Map<string, RoadSigns> {
  const roads = new Map<string, RoadSigns>();
  const at = (name: string): RoadSigns => {
    const road = roads.get(name) ?? { junctions: new Set(), named: [], spurs: [], words: [] };
    roads.set(name, road);
    return road;
  };
  for (const sign of signs) {
    const said = parseDirection(sign.place);
    if (said) at(said.road).words.push(said.direction);
    const place = parsePlace(sign.place);
    if (!place) continue;
    const road = at(place.road);
    (place.isSpur ? road.spurs : road.named).push(place);
    if (place.isSpur) continue;
    for (const end of [place.from, place.to]) if (isJunction(end)) road.junctions.add(end);
  }
  return roads;
}

export function readRoads(extract: Extract, signs: Sign[]): RoadMap {
  const points = new Map(Object.entries(extract.nodes).map(([id, point]) => [Number(id), point]));
  // Sorted, so that nothing later depends on the order of the extract.
  const ways = [...extract.ways].sort((a, b) => a.id - b.id);
  // A motorway way without a number is a piece of an interchange, such as a roundabout, so it counts as a link.
  const links = new Graph(points, ways.filter(w => w.kind === 'link' || w.refs.length === 0).flatMap(w => [...edgesOf(w, points)]));
  const everything = new Graph(points, ways.flatMap(w => [...edgesOf(w, points)]));
  const roadsAt = new Map<number, Set<string>>();
  const byRoad = new Map<string, ExtractWay[]>();
  for (const way of ways.filter(w => w.kind === 'motorway')) {
    for (const ref of way.refs) push(byRoad, ref, way);
  }
  const junctions = { ...extract.junctions };
  const graphs = new Map<string, Graph>();
  const isOneway = (w: ExtractWay) => w.oneway && w.kind === 'motorway';
  const unnumbered = ways.filter(w => isOneway(w) && w.refs.length === 0);
  const circlesIn = (list: ExtractWay[]) =>
    findRoundabouts(new Graph(points, list.flatMap(w => [...edgesOf(w, points)])), everything);
  const onRoundabout = new Map([...circlesIn(unnumbered)].map(edge => [Number(edge.split(' ')[0]), new Set<string>()]));
  for (const road of [...byRoad.keys()].sort()) {
    const own = byRoad.get(road)!;
    const edges = own.flatMap(w => [...edgesOf(w, points)]);
    const key = (e: Edge) => `${e.from} ${e.to}`;
    // A roundabout with the road's number is an interchange as well. It joins the two carriageways.
    // Often only a part of it has the number.
    const roundabouts = circlesIn([...own.filter(isOneway), ...unnumbered]);
    for (const edge of edges.filter(e => roundabouts.has(key(e)))) {
      links.add(edge);
      for (const node of [edge.from, edge.to]) onRoundabout.set(node, (onRoundabout.get(node) ?? new Set()).add(road));
    }
    const open = edges.filter(e => !roundabouts.has(key(e)));
    // So is the short road from one of its roundabouts to the next.
    const inside = findShortcuts(new Graph(points, open), onRoundabout);
    for (const edge of open.filter(e => inside.has(key(e)))) links.add(edge);
    const graph = new Graph(points, open.filter(e => !inside.has(key(e))));
    graphs.set(road, graph);
    for (const round of new Graph(points, edges.filter(e => roundabouts.has(key(e)))).pieces()) {
      // The number of a roundabout may stand on any of its nodes. It holds for all the road that meets it.
      const numbers = [...new Set([...round].sort((a, b) => a - b).flatMap(n => junctions[n] ?? []))];
      if (numbers.length !== 1) continue;
      for (const node of round) if (graph.has(node)) junctions[node] = numbers[0]!;
    }
    for (const node of graph.nodes()) roadsAt.set(node, (roadsAt.get(node) ?? new Set()).add(road));
  }
  const map: RoadMap = { points, links, roundabouts: onRoundabout, roadsAt, carriageways: [], signs: readSigns(signs) };

  const ownLinks = new Map<string, Set<number>>();
  for (const way of ways.filter(w => w.kind === 'link')) {
    for (const ref of way.refs) {
      const nodes = ownLinks.get(ref) ?? new Set();
      ownLinks.set(ref, nodes);
      for (const node of way.nodes) nodes.add(node);
    }
  }
  for (const [road, graph] of graphs) {
    bridge(graph, everything, points, onRoundabout);
    map.carriageways.push(...markJunctions(
      map, road, graph, junctions, ownLinks.get(road) ?? new Set()));
  }
  return map;
}

/** The edges, as `from to`, of every short way round back to the same point. */
function findRoundabouts(graph: Graph, everything: Graph): Set<string> {
  const found = new Set<string>();
  // Every roundabout has a place where the road comes onto it or leaves it.
  const degree = (n: number) => (everything.into.get(n)?.length ?? 0) + (everything.out.get(n)?.length ?? 0);
  for (const start of graph.nodes().filter(n => degree(n) > 2)) {
    const walk = graph.walk(start, { limit: ROUNDABOUT_KM, mayTurnBack: true });
    const last = walk.nodes.find(n => n !== start && graph.out.get(n)?.some(e => e.to === start));
    if (last === undefined) continue;
    const round = [...walk.path(last), start];
    for (let i = 1; i < round.length; i++) found.add(`${round[i - 1]} ${round[i]}`);
  }
  return found;
}

/** The edges, as `from to`, of the road between two roundabouts that are close together. */
function findShortcuts(graph: Graph, onRoundabout: RoadMap['roundabouts']): Set<string> {
  const found = new Set<string>();
  for (const start of graph.nodes().filter(n => onRoundabout.has(n))) {
    const walk = graph.walk(start, { limit: GOES_ON_KM, stop: n => onRoundabout.has(n) });
    for (const end of walk.nodes.filter(n => n !== start && onRoundabout.has(n))) {
      walk.path(end).forEach((node, i, path) => { if (i > 0) found.add(`${path[i - 1]} ${node}`); });
    }
  }
  return found;
}

/**
 * At some interchanges the main line runs over a link, or for a moment over another motorway. Join the
 * two ends, unless that would be a U-turn onto the other carriageway.
 */
function bridge(
  graph: Graph, everything: Graph, points: Map<number, Point>, onRoundabout: RoadMap['roundabouts'],
): void {
  const ends = [...graph.into.keys()].filter(n => !graph.out.has(n));
  const into = new Set(graph.into.keys());
  for (const end of ends.sort((a, b) => a - b)) {
    // A roundabout may carry the road's number for a few metres. That is not yet the road going on.
    const goesOn = (n: number) => {
      const isFar = (m: number) => kmBetween(points.get(n)!, points.get(m)!) > GOES_ON_KM;
      return graph.has(n) && graph.walk(n, { stop: isFar }).nodes.some(isFar);
    };
    const walk = everything.walk(end, { limit: BRIDGE_KM, stop: goesOn });
    const start = walk.nodes.find(n => n !== end && goesOn(n) && !isOtherSide(graph, end, n));
    if (start === undefined) continue;
    // A spur that ends at a roundabout only joins a road that was there already.
    if (onRoundabout.has(end) && into.has(start)) continue;
    const path = walk.path(start);
    for (let i = 1; i < path.length; i++) {
      graph.add(edgeBetween(points, path[i - 1]!, path[i]!));
    }
  }
}

/** Whether the road from `start` runs back beside the road that led to `end`. */
function isOtherSide(graph: Graph, end: number, start: number): boolean {
  const before = new Set(graph.walk(end, { backwards: true, limit: BRIDGE_KM }).nodes);
  const after = new Set(graph.walk(start, { limit: BRIDGE_KM }).nodes);
  const edges = graph.edges();
  const back = edges.filter(e => after.has(e.from) && after.has(e.to));
  return edges.some(e => before.has(e.from) && before.has(e.to) && back.some(b => graph.areOpposite(e, b)));
}

/**
 * Split a road into its carriageways: all the road that leads to or from a junction. The largest comes
 * first; a side road only counts by itself when it is not part of a larger one.
 */
function separate(graph: Graph, marked: number[], points: Map<number, Point>): Graph[] {
  const found = marked.map(node => ({
    node, nodes: new Set([...graph.walk(node).nodes, ...graph.walk(node, { backwards: true }).nodes]),
  })).sort((a, b) => b.nodes.size - a.nodes.size || a.node - b.node);
  const edges = graph.edges();
  const taken = new Set<number>();
  const graphs: Graph[] = [];
  for (const { node, nodes } of found) {
    if (taken.has(node)) continue;
    for (const n of nodes) taken.add(n);
    graphs.push(new Graph(points, edges.filter(e => nodes.has(e.from) && nodes.has(e.to))));
  }
  // Roads without any number still matter as places that links lead to.
  const rest = edges.filter(e => !taken.has(e.from) || !taken.has(e.to));
  if (rest.length) graphs.push(new Graph(points, rest));
  return graphs;
}

function markJunctions(
  map: RoadMap, road: string, whole: Graph, junctions: Extract['junctions'], ownLinks: Set<number>,
): Carriageway[] {
  const { points, roadsAt } = map;
  const signed = map.signs.get(road)?.junctions ?? new Set<string>();
  const named = map.signs.get(road)?.named ?? [];
  const isNamed = (a: string, b: string) =>
    named.some(n => (n.from === a && n.to === b) || (n.from === b && n.to === a));
  // A node on a bridge between two parts of the road is not on one of its own ways.
  const numbersAt = (node: number) => (roadsAt.get(node)?.has(road) ? readNumbers(junctions[node] ?? '', road) : []);
  const isOnTheWay = (node: number) => whole.into.has(node) && whole.out.has(node);
  /**
   * Where this road begins or ends on another motorway, the number there is the other one's, unless
   * signs name a stretch of this road from it and the road has no such junction elsewhere.
   */
  const isForeign = (node: number, junction: string): boolean => {
    if (roadsAt.get(node)!.size === 1 || isOnTheWay(node)) return false;
    if (whole.nodes().some(n => isOnTheWay(n) && numbersAt(n).includes(junction))) return true;
    const backwards = !whole.out.has(node);
    const isOther = (n: number) => numbersAt(n).some(j => j !== junction);
    return !whole.walk(node, { stop: isOther, backwards }).nodes
      .some(n => numbersAt(n).some(j => isNamed(junction, j)));
  };

  const allMarks = new Map<number, string[]>();
  for (const node of whole.nodes()) {
    const own = numbersAt(node).filter(j => !isForeign(node, j));
    if (own.length) allMarks.set(node, own);
  }
  const carriageways = separate(whole, [...allMarks.keys()], points).map((graph): Carriageway => ({
    road, main: false, graph, marks: new Map([...allMarks].filter(([node]) => graph.has(node))), borrowed: new Set(),
  }));
  // A piece with one number is a spur off the main line, unless the whole road has no more than that.
  const hasOrder = ({ marks }: Carriageway) => new Set([...marks.values()].flat()).size > 1;
  const isShort = !carriageways.some(hasOrder);
  for (const c of carriageways) c.main = isShort || hasOrder(c);
  // The other side of a spur may lack a number that its first side has.
  const ordered = carriageways.filter(c => c.main);
  const sharesNumber = (a: Carriageway, b: Carriageway) => [...a.marks.values()].flat()
    .some(j => [...b.marks.values()].flat().includes(j));
  for (const c of carriageways) c.main ||= ordered.some(o => sharesNumber(c, o) && runsBeside(c.graph, o.graph));

  const sources = new Map<string, { node: number; heading: number | null }[]>();
  for (const { graph, marks } of carriageways.filter(c => c.main)) {
    for (const [node, numbers] of marks) {
      const edge = (graph.out.get(node) ?? graph.into.get(node))![0]!;
      for (const junction of numbers) push(sources, junction, { node, heading: edge.heading });
    }
  }
  // Some numbers are only on a side road beside the main line, mapped as a link with the road's number.
  // Links to the road carry that number as well, so only junctions known to be on this road count.
  for (const node of ownLinks) {
    if (roadsAt.has(node)) continue;
    for (const junction of readNumbers(junctions[node] ?? '', road)) {
      if (sources.has(junction) || signed.has(junction)) push(sources, junction, { node, heading: null });
    }
  }

  const order = [...new Set([...sources.keys(), ...signed])].sort(compareJunctions);
  const rank = new Map(order.map((j, i) => [j, i]));
  for (const carriageway of carriageways.filter(c => c.main)) {
    const present = new Set([...carriageway.marks.values()].flat());
    const skipped = skippedBySigns(map, carriageway, rank);
    for (const junction of order) {
      const from = sources.get(junction);
      if (present.has(junction) || skipped.has(junction) || !from) continue;
      const spot = nearestSpot(between(carriageway, junction) ?? carriageway.graph.edges(), from, points);
      if (!spot) continue;
      let node = [spot.edge.from, spot.edge.to].find(n => kmBetween(points.get(n)!, spot.at) < 0.001);
      if (node === undefined) {
        node = -1; // ids on the map are positive
        while (points.has(node)) node--;
        points.set(node, spot.at);
        carriageway.graph.split(spot.edge, node);
      }
      push(carriageway.marks, node, junction);
      carriageway.borrowed.add(node);
    }
  }
  carriageways.forEach(splitPairs);
  return carriageways;
}

/** Whether most of a road has the other road beside it, in the opposite direction. */
function runsBeside(graph: Graph, other: Graph): boolean {
  const km = (edges: Edge[]) => edges.reduce((sum, e) => sum + e.km, 0);
  const [own, others] = [graph.edges(), other.edges()];
  return km(own.filter(e => others.some(o => graph.areOpposite(o, e)))) > km(own) / 2;
}

/**
 * One exit may lead to two junctions by a side road: `7;8`, with exits for J7 and J8 still to come. The
 * stretch from J7 to J8 then ends at J8's own exit, so that stretches do not overlap.
 */
function splitPairs({ graph, marks }: Carriageway): void {
  for (const [node, pair] of [...marks].filter(([, numbers]) => numbers.length === 2)) {
    const isPast = (n: number) => marks.get(n)?.some(j => !pair.includes(j)) ?? false;
    const ahead = graph.walk(node, { stop: isPast }).nodes.filter(n => n !== node && marks.has(n));
    const past = ahead.find(isPast);
    if (past === undefined) continue;
    const [low, high] = [...pair].sort(compareJunctions) as [string, string];
    const [first, second] = compareJunctions(marks.get(past)![0]!, high) > 0 ? [low, high] : [high, low];
    if (ahead.some(n => !isPast(n) && marks.get(n)!.includes(second))) marks.set(node, [first]);
  }
}

/**
 * The road between the two numbers on either side of a junction. Where junctions are close together,
 * the nearest point of the carriageway may be past the next one; this keeps them in order.
 */
function between({ graph, marks }: Carriageway, junction: string): Edge[] | null {
  const numbers = [...new Set([...marks.values()].flat())].sort(compareJunctions);
  const above = numbers.findIndex(j => compareJunctions(j, junction) > 0);
  if (above <= 0) return null;
  const at = (j: string) => [...marks].filter(([, list]) => list.includes(j)).map(([node]) => node);
  const [low, high] = [at(numbers[above - 1]!), at(numbers[above]!)];
  let best: { km: number; path: number[] } | null = null;
  for (const [from, to] of [[low, high], [high, low]] as const) {
    for (const start of from) {
      const walk = graph.walk(start, { stop: n => marks.has(n) });
      const end = walk.nodes.find(n => n !== start && to.includes(n));
      if (end !== undefined && (!best || walk.km(end) < best.km)) best = { km: walk.km(end), path: walk.path(end) };
    }
  }
  if (!best) return null;
  const { path } = best;
  return path.slice(1).map((node, i) => graph.out.get(path[i]!)!.find(e => e.to === node)!);
}

/** The nearest point of a carriageway to one of the places where the number is tagged. */
function nearestSpot(
  edges: Edge[], sources: { node: number; heading: number | null }[], points: Map<number, Point>,
): { edge: Edge; at: Point } | null {
  let best: { km: number; edge: Edge; at: Point } | null = null;
  for (const source of sources) {
    const p = points.get(source.node)!;
    for (const edge of edges) {
      const [a, b] = [points.get(edge.from)!, points.get(edge.to)!];
      if (Math.abs(a[0] - p[0]) > 0.05 && Math.abs(b[0] - p[0]) > 0.05) continue; // far away, skip the sums
      const spot = nearestOn(p, a, b);
      if (spot.km > OTHER_SIDE_KM) continue;
      // The other carriageway runs the other way; anything else is a branch of the same one.
      if (source.heading !== null && turn(source.heading, edge.heading) < 90) continue;
      const nearer = !best || spot.km < best.km - 1e-9
        || (Math.abs(spot.km - best.km) <= 1e-9 && (edge.from - best.edge.from || edge.to - best.edge.to) < 0);
      if (nearer) best = { ...spot, edge };
    }
  }
  return best;
}

/**
 * Junctions that signs in this direction pass over: they name J1 to J3, and never J2. There is no way
 * on or off there in this direction, so the number must not be brought over from the other side.
 */
function skippedBySigns(map: RoadMap, c: Carriageway, rank: Map<string, number>): Set<string> {
  const rising = risingOrFalling(c, rank);
  const named = (map.signs.get(c.road)?.named ?? [])
    .map(n => [rank.get(n.from), rank.get(n.to)] as const)
    .filter((n): n is [number, number] => n[0] !== undefined && n[1] !== undefined && Math.sign(n[1] - n[0]) === rising);
  const used = new Set(named.flat());
  return new Set([...rank].filter(([, r]) =>
    !used.has(r) && named.some(([a, b]) => Math.min(a, b) < r && r < Math.max(a, b))).map(([j]) => j));
}

/** 1 when the junction numbers go up in the direction of travel, -1 when they go down. */
function risingOrFalling(c: Carriageway, rank: Map<string, number>): number {
  let sum = 0;
  for (const [node, [junction]] of c.marks) {
    const walk = c.graph.walk(node, { stop: n => c.marks.has(n) && c.marks.get(n)![0] !== junction });
    const next = walk.nodes.find(n => n !== node && c.marks.has(n) && c.marks.get(n)![0] !== junction);
    if (next !== undefined) sum += Math.sign(rank.get(c.marks.get(next)![0]!)! - rank.get(junction!)!);
  }
  return Math.sign(sum);
}
