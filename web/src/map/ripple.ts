import type { Map } from 'maplibre-gl';
import type { HoldUp, TrafficFile } from '../../../src/traffic/types.ts'; // types only
import { frameSigns } from './signs.ts';
import { fadeBands, type Lines } from './traffic.ts';

/** The hold-up a stretch id belongs to, or null. */
export function holdUpOf(traffic: TrafficFile, stretchId: string): HoldUp | null {
  return traffic.holdUps.find(holdUp => holdUp.stretches.includes(stretchId)) ?? null;
}

/**
 * What a `#holdup=` link opens: the hold-up its stretch is in; the stretch, if it is in none, as one that has cleared;
 * nothing, if no such stretch exists. Until the traffic is read, and the stretch lines too when it is in no hold-up,
 * that cannot be told. `lines` null: they will not come (no map), so a well-formed id is believed.
 */
export type HoldUpLink = { kind: 'ripple'; holdUp: HoldUp } | { kind: 'cleared' } | { kind: 'unknown' } | { kind: 'waiting' };

export function readHoldUp(traffic: TrafficFile | null | undefined, stretchId: string, lines: Lines | null | undefined): HoldUpLink {
  if (!traffic) return { kind: 'waiting' };
  const holdUp = holdUpOf(traffic, stretchId);
  if (holdUp) return { kind: 'ripple', holdUp };
  if (lines === null) return { kind: 'cleared' };
  if (!lines) return { kind: 'waiting' };
  return lines.has(stretchId) ? { kind: 'cleared' } : { kind: 'unknown' };
}

type Where = globalThis.Map<string, { lat: number; lon: number }>;

/** Where the hold-up starts, as [lat, lon]: its first stretch's start, else the middle of the signs on it or naming it. */
export function rippleStart(holdUp: HoldUp, lines: Lines | undefined, where: Where): [lat: number, lon: number] | null {
  const start = lines?.get(holdUp.stretches[0] ?? '')?.[0];
  if (start) return [start[1], start[0]];
  for (const ids of [holdUp.local, holdUp.naming]) {
    const found = ids.flatMap(id => where.get(id) ?? []);
    if (found.length === 0) continue;
    const mean = (pick: (at: { lat: number; lon: number }) => number): number => found.reduce((sum, at) => sum + pick(at), 0) / found.length;
    return [mean(at => at.lat), mean(at => at.lon)];
  }
  return null;
}

/** The box, [[west, south], [east, north]], around the hold-up's stretches and every sign that names it or stands on it. */
export function rippleBounds(holdUp: HoldUp, lines: Lines | undefined, where: Where): [[number, number], [number, number]] | null {
  const points: [number, number][] = holdUp.stretches.flatMap(id => lines?.get(id) ?? []);
  if (points.length === 0) return null;
  for (const id of [...holdUp.naming, ...holdUp.local]) {
    const at = where.get(id);
    if (at) points.push([at.lon, at.lat]);
  }
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  return [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
}

/**
 * Fades the bands and signs that are not part of `holdUp`, and frames the signs that name it or stand on it; null
 * brings everything back. Safe to call before the bands or signs are on the map, and again after a new style.
 */
export function setRipple(map: Map, holdUp: HoldUp | null): void {
  fadeBands(map, holdUp?.stretches ?? null);
  frameSigns(map, holdUp ? [...new Set([...holdUp.naming, ...holdUp.local])] : null);
}
