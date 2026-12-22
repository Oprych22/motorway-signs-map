import type { RoadEvent } from '../events/types.ts';
import { nearestOn, type Point } from '../network/geo.ts';
import type { Stretch } from '../network/types.ts';
import { at } from '../shape.ts';
import { ShapeError } from '../signs/parse.ts';
import type { RoadIndex } from '../traffic/roads.ts';

/** Outer rings as [lat, lon], from EA GeoJSON. Holes are left out: a road in a hole of a flood area is still near it. */
export type Outline = [lat: number, lon: number][][];

const KM_PER_DEGREE = 111.195;
const DAY_MS = 86_400_000;
const REFETCH_MS = 30 * DAY_MS;
const RETRY_MS = 3_600_000;

/** The polygons in any GeoJSON wrapping the EA uses: FeatureCollection, Feature or a bare geometry. */
function polygons(geojson: unknown): unknown[] {
  const type = at(geojson, 'type');
  if (type === 'FeatureCollection') {
    const features = at(geojson, 'features');
    return Array.isArray(features) ? (features as unknown[]).flatMap(polygons) : [];
  }
  if (type === 'Feature') return polygons(at(geojson, 'geometry'));
  const coordinates = at(geojson, 'coordinates');
  if (!Array.isArray(coordinates)) return [];
  if (type === 'Polygon') return [coordinates];
  if (type === 'MultiPolygon') return coordinates as unknown[];
  return [];
}

const isPosition = (p: unknown): p is [number, number] =>
  Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number';

/** Outer rings as [lat, lon]; throws ShapeError when there is no ring. */
export function readOutline(geojson: unknown): Outline {
  const rings = polygons(geojson).flatMap((polygon): Point[][] => {
    const outer = at(polygon, 0);
    if (!Array.isArray(outer) || outer.length < 4 || !outer.every(isPosition)) return [];
    return [outer.map(([lon, lat]): Point => [lat, lon])];
  });
  if (rings.length === 0) throw new ShapeError('The flood area has no outline');
  return rings;
}

const SHOWN = /^(severe flood warning|flood warning|flood alert)$/i;

/** Alerts, warnings and severe warnings; not "Warning no longer in force". By level, or by the words when there is none. */
export const isShownFlood = (e: RoadEvent): boolean =>
  typeof e.level === 'number' ? e.level >= 1 && e.level <= 3 : SHOWN.test(e.title.trim());

/** Warnings and severe warnings: small, specific areas, drawn on the map. */
export const isWarning = (e: RoadEvent): boolean =>
  typeof e.level === 'number' ? e.level === 1 || e.level === 2 : /^(severe )?flood warning$/i.test(e.title.trim());

interface Box { south: number; west: number; north: number; east: number }

function boxOf(points: Point[], km: number): Box {
  const lats = points.map(p => p[0]);
  const lons = points.map(p => p[1]);
  const south = Math.min(...lats);
  const north = Math.max(...lats);
  const dLat = km / KM_PER_DEGREE;
  const dLon = km / (KM_PER_DEGREE * Math.cos(((south + north) / 2) * (Math.PI / 180)));
  return { south: south - dLat, north: north + dLat, west: Math.min(...lons) - dLon, east: Math.max(...lons) + dLon };
}

const overlap = (a: Box, b: Box): boolean => a.south <= b.north && b.south <= a.north && a.west <= b.east && b.west <= a.east;

/** Ray casting, in degrees: exact enough for whether a road point is inside a flood area. */
function inside(p: Point, ring: Point[]): boolean {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ai, bi] = [ring[i]!, ring[j]!];
    if ((ai[0] > p[0]) !== (bi[0] > p[0]) && p[1] < ((bi[1] - ai[1]) * (p[0] - ai[0])) / (bi[0] - ai[0]) + ai[1]) within = !within;
  }
  return within;
}

const side = (a: Point, b: Point, c: Point): number => Math.sign((b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]));

/** Km between two segments: 0 when they cross. */
function segmentsKm(a: Point, b: Point, c: Point, d: Point): number {
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  return Math.min(nearestOn(a, c, d).km, nearestOn(b, c, d).km, nearestOn(c, a, b).km, nearestOn(d, a, b).km);
}

function touches(s: Stretch, ring: Point[], km: number): boolean {
  if (s.line.some(p => inside(p, ring))) return true;
  for (let i = 1; i < s.line.length; i++) {
    const [a, b] = [s.line[i - 1]!, s.line[i]!];
    const near = boxOf([a, b], km);
    for (let j = 1; j < ring.length; j++) {
      const [c, d] = [ring[j - 1]!, ring[j]!];
      if (Math.max(c[0], d[0]) < near.south || Math.min(c[0], d[0]) > near.north) continue;
      if (Math.max(c[1], d[1]) < near.west || Math.min(c[1], d[1]) > near.east) continue;
      if (segmentsKm(a, b, c, d) <= km) return true;
    }
  }
  return false;
}

/**
 * Stretches a flood touches: passing through the outline, or within `metres` of it (warnings 500, alerts 0). Only
 * stretches whose box meets the outline's box, grown by `metres`, are measured.
 */
export function stretchesTouching(outline: Outline, roads: RoadIndex, metres: number): string[] {
  const km = metres / 1000;
  const touched = new Set<string>();
  for (const ring of outline) {
    const box = boxOf(ring, km);
    for (const s of roads.byId.values()) {
      if (touched.has(s.id) || !overlap(box, boxOf(s.line, 0))) continue;
      if (touches(s, ring, km)) touched.add(s.id);
    }
  }
  return [...touched].sort();
}

/** A cached outline (with when its last refetch failed, if one did), or a failed first fetch. */
export type Cached = { outline: Outline; fetchedAt: string; failedAt?: string } | { failedAt: string };

export interface OutlineCache {
  get(id: string): Promise<Cached | null>;
  put(id: string, value: Cached): Promise<void>;
}

const age = (iso: string | undefined, now: Date): number => (iso === undefined ? Infinity : now.getTime() - Date.parse(iso));

/**
 * A flood area's outline, from the cache. Fetched when missing, older than 30 days, or failed over 1 hour ago, so a
 * failure is tried again on a later run, not on every run in a burst. A failed first fetch is cached and gives null;
 * a failed refetch keeps the old outline. `mayFetch` is asked just before a fetch: false leaves it to a later run.
 */
export async function outlineOf(
  id: string, cache: OutlineCache, fetchOutline: (id: string) => Promise<unknown>, now: Date, mayFetch: () => boolean = () => true,
): Promise<Outline | null> {
  const cached = await cache.get(id);
  const old = cached && 'outline' in cached ? cached : null;
  if (old && age(old.fetchedAt, now) < REFETCH_MS) return old.outline;
  if (cached && age(cached.failedAt, now) < RETRY_MS) return old?.outline ?? null;
  // Out of this run's fetches: nothing is written, so a later run fetches it.
  if (!mayFetch()) return old?.outline ?? null;
  try {
    const outline = readOutline(await fetchOutline(id));
    await cache.put(id, { outline, fetchedAt: now.toISOString() });
    return outline;
  } catch {
    const failedAt = now.toISOString();
    await cache.put(id, old ? { ...old, failedAt } : { failedAt });
    return old?.outline ?? null;
  }
}
