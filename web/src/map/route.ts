import type { FeatureCollection, LineString } from 'geojson';
import type { Map } from 'maplibre-gl';
import type { Route } from '../../../src/diversions/types.ts'; // types only
import { putData } from './draw.ts';
import type { Theme } from './style.ts';

const SOURCE = 'diversion';
/** Ink on paper: red is for trouble and amber for light. Contrast in DESIGN.md. */
const COLOURS = {
  day: { ink: '#1B1E24', paper: '#FBFAF5' },
  night: { ink: '#E8ECF2', paper: '#121A26' },
} as const;

/** The emergency route, dashed on a paper edge: over the roads, under the bands, the signs and the names. Added on every new style. */
export function addRoute(map: Map, before: string, theme: Theme): void {
  if (map.getSource(SOURCE)) return;
  const { ink, paper } = COLOURS[theme];
  map.addSource(SOURCE, { type: 'geojson', data: routeFeatures(null), tolerance: 0.2 });
  const common = { type: 'line', source: SOURCE, layout: { 'line-cap': 'butt', 'line-join': 'round' } } as const;
  map.addLayer({ ...common, id: 'diversion-edge', paint: { 'line-color': paper, 'line-width': 7 } }, before);
  map.addLayer({ ...common, id: 'diversion', paint: { 'line-color': ink, 'line-width': 4, 'line-dasharray': [2, 1] } }, before);
}

export function routeFeatures(route: Route | null): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: (route?.lines ?? []).map(coordinates => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } })),
  };
}

/** Draws `route`, or takes it away. */
export function updateRoute(map: Map, route: Route | null): void {
  void putData(map, SOURCE, routeFeatures(route));
}
