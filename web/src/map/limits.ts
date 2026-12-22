import type { Feature, FeatureCollection, Point } from 'geojson';
import type { Map } from 'maplibre-gl';
import type { IssuesFile } from '../../../src/issues/types.ts'; // types only
import type { TrafficFile } from '../../../src/traffic/types.ts'; // types only
import { limitsOf } from '../limits.ts';
import { putData } from './draw.ts';
import { along, binOf, leftOf, offsetByBin } from './issues.ts';
import type { Theme } from './style.ts';
import type { Lines } from './traffic.ts';

export interface LimitProperties { id: string; mph: number; bin: number }

/** Close in: farther out the numbers would stand too close together, and they say nothing about the country. */
export const LIMITS_FROM = 12;
/** A pair of numbers for this much road, so that one is nearly always in view. */
const KM_A_PAIR = 3;
const KM_PER_DEGREE = 111.195;
const LIMITS = 'limits';
/** The ink of the place names on their land, from style.ts. Not imported: the browser tests read this file in Node. */
const COLOURS = { day: { ink: '#1B1E24', land: '#F3F0E6' }, night: { ink: '#E8ECF2', land: '#1A2433' } } as const;
/** From the road to the middle of the number, in letter heights: outside the sign markers, and it grows as they do. */
const DISTANCE = 2.4;

const kmOf = (line: [number, number][]): number => line.slice(1).reduce((sum, [lon, lat], i) => {
  const [fromLon, fromLat] = line[i]!;
  return sum + KM_PER_DEGREE * Math.hypot((lon - fromLon) * Math.cos((lat * Math.PI) / 180), lat - fromLat);
}, 0);

/** The middle of a stretch belongs to its weather symbol: a number this near it, as a share of the stretch, moves aside. */
const MIDDLE = 0.06;

/** `share` of the way along a stretch, moved off its middle to the nearer side that is still within the limit's part. */
function offTheMiddle(share: number, from: number, to: number): number {
  if (Math.abs(share - 0.5) >= MIDDLE) return Math.min(1, share);
  const sides = share < 0.5 ? [0.5 - MIDDLE, 0.5 + MIDDLE] : [0.5 + MIDDLE, 0.5 - MIDDLE];
  return sides.find(s => s >= from && s <= to) ?? share;
}

/**
 * The number beside the parts of a stretch that have a mandatory limit, left of travel: a pair for every 3 km, one on a
 * part too short for two. Advisory ones are on the card only, as a bare number cannot say which it is. None where the
 * signs say that the road is closed.
 */
export function limitFeatures(
  issues: IssuesFile | null, traffic: TrafficFile | null, lines: Lines,
): FeatureCollection<Point, LimitProperties> {
  const closed = new Set(traffic?.stretches.filter(s => s.trouble === 'closed').map(s => s.id));
  const features: Feature<Point, LimitProperties>[] = [];
  for (const stretch of issues?.stretches ?? []) {
    const { id } = stretch;
    const limit = limitsOf(stretch).mandatory;
    const line = lines.get(id);
    if (!limit || closed.has(id) || !line || line.length < 2) continue;
    const whole = kmOf(line);
    for (const { fromKm, toKm } of limit.parts) {
      const numbers = Math.max(1, Math.round((2 * (toKm - fromKm)) / KM_A_PAIR));
      for (let i = 0; i < numbers; i++) {
        const { at, heading } = along(line, offTheMiddle((fromKm + ((i + 0.5) / numbers) * (toKm - fromKm)) / whole, fromKm / whole, toKm / whole));
        features.push({
          type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties: { id, mph: limit.mph, bin: binOf(leftOf(heading)) },
        });
      }
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Plain numbers in the ink of the place names: no red ring and no plate, as they are not the sign. Under the layer
 * `before` and added before the signs, so that names, junctions and signs get their room first. Added on every new style.
 */
export function addLimits(map: Map, before: string, theme: Theme): void {
  if (map.getSource(LIMITS)) return;
  map.addSource(LIMITS, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0 });
  map.addLayer({
    id: LIMITS, type: 'symbol', source: LIMITS, minzoom: LIMITS_FROM,
    layout: {
      'text-field': ['to-string', ['get', 'mph']],
      'text-font': ['Overpass SemiBold'],
      'text-size': ['interpolate', ['linear'], ['zoom'], LIMITS_FROM, 13, 17, 17],
      'text-offset': offsetByBin(DISTANCE),
    },
    paint: { 'text-color': COLOURS[theme].ink, 'text-halo-color': COLOURS[theme].land, 'text-halo-width': 1.5 },
  }, before);
}

export function updateLimits(map: Map, issues: IssuesFile | null, traffic: TrafficFile | null, lines: Lines): void {
  void putData(map, LIMITS, limitFeatures(issues, traffic, lines));
}

/** The stretch of the number within `reach` pixels of `point`. */
export function limitAt(map: Map, point: { x: number; y: number }, reach: number): string | undefined {
  if (!map.getLayer(LIMITS)) return undefined;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: [LIMITS] });
  return (found[0]?.properties as LimitProperties | undefined)?.id;
}
