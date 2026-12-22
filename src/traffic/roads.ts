import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { SignFacts } from '../live/files.ts';
import { kmBetween, nearestOn, type Point } from '../network/geo.ts';
import { isSameJunction, parsePlace, type Place } from '../network/place.ts';
import type { Network, Stretch } from '../network/types.ts';

const MOST_STEPS = 60;
/** A sign's words may skip junctions ("between J16 and J13"), but not more than this: beyond it the words are wrong. */
const MOST_SKIPPED = 4;
/** A sign stands beside its road. */
const BESIDE_KM = 0.2;

export function loadNetwork(file: string | URL): Network {
  return JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as Network;
}

export interface RoadIndex {
  byId: Map<string, Stretch>;
  /** The sign's stretch and how far along it (km from its start); null when not on a stretch. */
  place(sign: Pick<SignFacts, 'place' | 'lat' | 'lon'>): { stretch: Stretch; km: number } | null;
  /** The next stretch on the same road and direction, or null. */
  after(id: string): Stretch | null;
  /** Stretches from junction `from` to junction `to` on `road`, in travel order; the shorter of the two directions; null if neither. */
  run(road: string, from: string, to: string): Stretch[] | null;
}

/** The point on `line` nearest `p`: how far off, and its km from the start. */
function nearestAlong(line: Point[], p: Point): { off: number; km: number } {
  let best = { off: Infinity, km: 0 };
  let walked = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const near = nearestOn(p, a, b);
    if (near.km < best.off) best = { off: near.km, km: walked + kmBetween(a, near.at) };
    walked += kmBetween(a, b);
  }
  return best;
}

/** Km from the start of `line` to the point on it nearest `p`. */
export const kmAlong = (line: Point[], p: Point): number => nearestAlong(line, p).km;

export function indexRoads(network: Network): RoadIndex {
  const byId = new Map(network.stretches.map(s => [s.id, s]));
  const starting = Map.groupBy(network.stretches, s => `${s.road}/${s.from}`);
  const onRoad = Map.groupBy(network.stretches, s => s.road);

  const after = (id: string): Stretch | null => {
    const s = byId.get(id);
    if (!s) return null;
    return s.next.map(n => byId.get(n)!).find(n => n.road === s.road && n.direction === s.direction) ?? null;
  };

  const walk = (first: Stretch, to: string): Stretch[] | null => {
    const run = [first];
    for (let s: Stretch | null = first; run.length <= MOST_STEPS; ) {
      if (s.to === to) return run;
      s = after(s.id);
      if (!s || run.includes(s)) return null;
      run.push(s);
    }
    return null;
  };

  /** For words that skip junctions: of the stretches between the two places, the one the sign stands beside. */
  const between = (p: Place, at: Point): Stretch | null => {
    const first = starting.get(`${p.road}/${p.from}`)?.filter(s => s.direction === p.direction) ?? [];
    const run = first.map(s => walk(s, p.to)).find(r => r !== null && r.length <= MOST_SKIPPED);
    const nearest = run?.map(s => ({ s, off: nearestAlong(s.line, at).off })).sort((a, b) => a.off - b.off)[0];
    return nearest && nearest.off <= BESIDE_KM ? nearest.s : null;
  };

  const km = (run: Stretch[]): number => run.reduce((sum, s) => sum + s.km, 0);

  return {
    byId,
    after,
    run(road, from, to) {
      const shortest = (runs: (Stretch[] | null)[]) => runs.filter(r => r !== null).sort((a, b) => km(a) - km(b))[0] ?? null;
      const exact = shortest((starting.get(`${road}/${from}`) ?? []).map(s => walk(s, to)));
      if (exact || isSameJunction(road, from, to)) return exact;
      const own = onRoad.get(road) ?? [];
      const ends = [...new Set(own.map(s => s.to))].filter(j => isSameJunction(road, j, to));
      return shortest(own.filter(s => isSameJunction(road, s.from, from)).flatMap(s => ends.map(end => walk(s, end))));
    },
    place(sign) {
      const p = parsePlace(sign.place);
      if (!p) return null;
      const id = `${p.road}/${p.direction}/${p.from}-${p.to}`;
      const stretch = byId.get(id) ?? (p.isSpur ? byId.get(`${p.road}/${p.direction}/${p.to}-${p.from}`) : undefined)
        ?? between(p, [sign.lat, sign.lon]);
      if (!stretch) return null;
      return { stretch, km: Math.min(stretch.km, kmAlong(stretch.line, [sign.lat, sign.lon])) };
    },
  };
}
