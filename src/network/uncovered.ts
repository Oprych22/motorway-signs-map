import { kmBetween, type Point } from './geo.ts';
import { edgeBetween, Graph, push, type Edge } from './graph.ts';
import type { Extract, Network } from './types.ts';

/** Below this, sharing road only comes from where one stretch ends and the next begins. */
const LEAST_SHARED_KM = 0.1;

/** The network keeps points to 1 m, so compare them like that, rounded in the same way. */
const key = (p: Point): string => p.map(x => Math.round(x * 1e5)).join();

export interface Uncovered { road: string; km: number; from: Point; to: Point }

/** Pieces of motorway in the extract that no stretch runs over, longest first. */
export function findUncovered(extract: Extract, network: Network): Uncovered[] {
  const points = new Map(Object.entries(extract.nodes).map(([id, point]) => [Number(id), point]));
  const onMap = new Set([...points.values()].map(key));
  const after = new Map<string, Set<string>>();
  for (const { line } of network.stretches) {
    for (let i = 1; i < line.length; i++) {
      after.set(key(line[i - 1]!), (after.get(key(line[i - 1]!)) ?? new Set()).add(key(line[i]!)));
    }
  }
  /** A stretch may have points of its own between two points of the map. */
  const isCovered = (from: string, to: string): boolean =>
    from === to || [...(after.get(from) ?? [])].some(p => p === to || (!onMap.has(p) && isCovered(p, to)));

  const left = new Map<string, Edge[]>();
  for (const way of extract.ways.filter(w => w.kind === 'motorway' && w.refs.length > 0)) {
    for (let i = 1; i < way.nodes.length; i++) {
      const pair = [way.nodes[i - 1]!, way.nodes[i]!] as const;
      for (const [from, to] of way.oneway ? [pair] : [pair, [pair[1], pair[0]] as const]) {
        if (!isCovered(key(points.get(from)!), key(points.get(to)!))) push(left, way.refs.join('/'), edgeBetween(points, from, to));
      }
    }
  }
  return [...left].flatMap(([road, edges]) => {
    const graph = new Graph(points, edges);
    return graph.pieces().map((piece): Uncovered => {
      const nodes = [...piece].sort((a, b) => a - b);
      const start = nodes.find(n => !graph.into.has(n)) ?? nodes[0]!;
      const end = graph.walk(start).nodes.at(-1)!;
      const km = nodes.flatMap(n => graph.out.get(n) ?? []).reduce((sum, e) => sum + e.km, 0);
      return { road, km, from: points.get(start)!, to: points.get(end)! };
    });
  }).sort((a, b) => b.km - a.km || (key(a.from) < key(b.from) ? -1 : 1));
}

/** Pairs of stretches that run over the same road for a while, such as where two motorways are one. */
export function findShared(network: Network): { ids: [string, string]; km: number }[] {
  const users = new Map<string, string[]>();
  const shared = new Map<string, { ids: [string, string]; km: number }>();
  for (const { id, line } of network.stretches) {
    for (let i = 1; i < line.length; i++) {
      const step = `${key(line[i - 1]!)} ${key(line[i]!)}`;
      for (const other of users.get(step) ?? []) {
        const pair = shared.get(`${other} ${id}`) ?? { ids: [other, id], km: 0 };
        pair.km += kmBetween(line[i - 1]!, line[i]!);
        shared.set(`${other} ${id}`, pair);
      }
      push(users, step, id);
    }
  }
  return [...shared.values()].filter(s => s.km >= LEAST_SHARED_KM);
}
