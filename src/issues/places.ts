import type { RoadEvent } from '../events/types.ts';
import type { RoadIndex } from '../traffic/roads.ts';
import { type Outline, stretchesTouching } from './floods.ts';
import { placeClosure, type Placed, shutBy } from './place.ts';
import type { PlannedShut } from './types.ts';

/** Where closures and floods are on the roads. */
export interface Places {
  place(e: RoadEvent): Placed;
  shutBy(e: RoadEvent): PlannedShut;
  touching(id: string, outline: Outline, metres: number): string[];
}

/**
 * Remembers each answer: the same closures and floods stand in answer after answer, and measuring them against
 * every road is most of the work. A closure is known by its source, the words and the line it is placed by, not by its id.
 */
export function rememberPlaces(roads: RoadIndex): Places {
  const placed = new Map<string, Placed>();
  const touched = new Map<string, string[]>();
  const once = <T>(known: Map<string, T>, key: string, make: () => T): T => {
    const found = known.get(key) ?? make();
    known.set(key, found);
    return found;
  };
  const shut = new Map<string, PlannedShut>();
  const keyOf = (e: RoadEvent): string => JSON.stringify([e.source, e.title, e.place, e.line]);
  const place = (e: RoadEvent): Placed => once(placed, keyOf(e), () => placeClosure(e, roads));
  return {
    place,
    shutBy: e => once(shut, keyOf(e), () => shutBy(e, place(e), roads)),
    touching: (id, outline, metres) =>
      once(touched, JSON.stringify([id, metres, outline]), () => stretchesTouching(outline, roads, metres)),
  };
}
