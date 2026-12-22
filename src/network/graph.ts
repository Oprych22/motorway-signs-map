import { bearing, kmBetween, nearestOn, turn, type Point } from './geo.ts';

export interface Edge { from: number; to: number; km: number; /** Degrees, 0 is north. */ heading: number }

export function edgeBetween(points: Map<number, Point>, from: number, to: number): Edge {
  const [a, b] = [points.get(from)!, points.get(to)!];
  return { from, to, km: kmBetween(a, b), heading: bearing(a, b) };
}

/** The two carriageways of a motorway are closer together than this, the two sides of a slip road loop are not. */
const CARRIAGEWAYS_APART_KM = 0.045;
/** A turn at a roundabout or interchange is over within this distance. */
const TURN_ROUND_KM = 3;

/** Directed roads between map nodes. */
export class Graph {
  readonly out = new Map<number, Edge[]>();
  readonly into = new Map<number, Edge[]>();

  constructor(private readonly points: Map<number, Point>, edges: Iterable<Edge> = []) {
    for (const edge of edges) this.add(edge);
  }

  add(edge: Edge): void {
    if (this.out.get(edge.from)?.some(e => e.to === edge.to)) return;
    push(this.out, edge.from, edge);
    push(this.into, edge.to, edge);
  }

  has(node: number): boolean {
    return this.out.has(node) || this.into.has(node);
  }

  nodes(): number[] {
    return [...new Set([...this.out.keys(), ...this.into.keys()])];
  }

  edges(): Edge[] {
    return [...this.out.values()].flat();
  }

  /** The nodes of each part that hangs together. */
  pieces(): Set<number>[] {
    const pieces: Set<number>[] = [];
    for (const start of this.nodes()) {
      if (pieces.some(p => p.has(start))) continue;
      const piece = new Set([start]);
      // A set also visits what is added on the way.
      for (const node of piece) {
        for (const e of this.out.get(node) ?? []) piece.add(e.to);
        for (const e of this.into.get(node) ?? []) piece.add(e.from);
      }
      pieces.push(piece);
    }
    return pieces;
  }

  /** Put a new node on an edge. */
  split(edge: Edge, node: number): void {
    this.out.set(edge.from, this.out.get(edge.from)!.filter(e => e !== edge));
    this.into.set(edge.to, this.into.get(edge.to)!.filter(e => e !== edge));
    this.add(edgeBetween(this.points, edge.from, node));
    this.add(edgeBetween(this.points, node, edge.to));
  }

  /**
   * Everything reachable from `start` by the shortest way, nearest first. The walk does not go past a
   * node where `stop` is true, nor further than `limit` km, nor back along the other carriageway after a
   * roundabout: at its end a motorway's two directions often meet.
   */
  walk(start: number, o: { stop?: (node: number) => boolean; limit?: number; backwards?: boolean; mayTurnBack?: boolean } = {}): Walk {
    const km = new Map([[start, 0]]);
    const previous = new Map<number, Edge>();
    const done: number[] = [];
    const seen = new Set<number>();
    const queue = new Queue();
    queue.push(0, start);
    for (let item = queue.pop(); item; item = queue.pop()) {
      const [here, node] = item;
      if (seen.has(node)) continue;
      seen.add(node);
      done.push(node);
      if (node !== start && o.stop?.(node)) continue;
      for (const edge of (o.backwards ? this.into : this.out).get(node) ?? []) {
        const to = o.backwards ? edge.from : edge.to;
        const total = here + edge.km;
        if (total > (o.limit ?? Infinity) || total >= (km.get(to) ?? Infinity)) continue;
        if (!o.mayTurnBack && this.turnsBack(edge, node, km, previous, o.backwards ?? false)) continue;
        km.set(to, total);
        previous.set(to, edge);
        queue.push(total, to);
      }
    }
    return {
      nodes: done,
      km: node => km.get(node)!,
      path: node => {
        const path = [node];
        for (let e = previous.get(node); e; e = previous.get(path.at(-1)!)) path.push(o.backwards ? e.to : e.from);
        return o.backwards ? path : path.reverse();
      },
    };
  }

  /** Whether two pieces of road lie side by side like the two carriageways of a motorway. */
  areOpposite(a: Edge, b: Edge): boolean {
    return turn(a.heading, b.heading) > 150 && [b.from, b.to].some(n =>
      nearestOn(this.points.get(n)!, this.points.get(a.from)!, this.points.get(a.to)!).km < CARRIAGEWAYS_APART_KM);
  }

  /** Whether taking an edge from `node` runs beside the way that led here, in the opposite direction. */
  private turnsBack(
    edge: Edge, node: number, km: Map<number, number>, previous: Map<number, Edge>, backwards: boolean,
  ): boolean {
    const since = km.get(node)! - TURN_ROUND_KM;
    for (let at = node; km.get(at)! > since;) {
      const before = previous.get(at);
      if (!before) return false;
      if (this.areOpposite(before, edge)) return true;
      at = backwards ? before.to : before.from;
    }
    return false;
  }
}

export interface Walk {
  /** Nearest first. */
  nodes: number[];
  km(node: number): number;
  /** The nodes passed, in the direction of travel. */
  path(node: number): number[];
}

export function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** A binary heap ordered by distance, then by node so that ties never depend on the input order. */
class Queue {
  private readonly items: [km: number, node: number][] = [];

  private before(a: number, b: number): boolean {
    const [x, y] = [this.items[a]!, this.items[b]!];
    return x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]);
  }

  private swap(a: number, b: number): void {
    [this.items[a], this.items[b]] = [this.items[b]!, this.items[a]!];
  }

  push(km: number, node: number): void {
    let i = this.items.push([km, node]) - 1;
    while (i > 0 && this.before(i, (i - 1) >> 1)) {
      this.swap(i, (i - 1) >> 1);
      i = (i - 1) >> 1;
    }
  }

  pop(): [km: number, node: number] | undefined {
    if (this.items.length === 0) return undefined;
    this.swap(0, this.items.length - 1);
    const top = this.items.pop();
    for (let i = 0; ;) {
      const [left, right] = [2 * i + 1, 2 * i + 2];
      let least = i;
      if (left < this.items.length && this.before(left, least)) least = left;
      if (right < this.items.length && this.before(right, least)) least = right;
      if (least === i) return top;
      this.swap(i, least);
      i = least;
    }
  }
}
