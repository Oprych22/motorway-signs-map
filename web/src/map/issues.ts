import type { Feature, FeatureCollection, Point, Polygon } from 'geojson';
import type { ExpressionSpecification, Map } from 'maplibre-gl';
import type { IssuesFile, Weather } from '../../../src/issues/types.ts'; // types only
import { putData } from './draw.ts';
import { drawImage } from './image.ts';
import type { Theme } from './style.ts';
import { addSymbolImages, LEADER, SYMBOL } from './symbols.ts';
import type { Lines } from './traffic.ts';

export interface SymbolProperties {
  id: string;
  symbol: Weather | 'flood';
  late: boolean;
  /** Compass direction from the road to the symbol: left of travel, as the sign markers. */
  side: number;
  /** `side` in sixteenths of a turn, for the offset: an expression cannot build an offset from two numbers. */
  bin: number;
}

/** Symbols and flood areas are drawn from this zoom; far out the red must stay readable. */
export const ISSUES_FROM = 8;
const SYMBOLS = 'issues-symbols';
const FLOODS = 'issues-floods';
/** Screen pixels from the middle of the carriageway to where the leader starts. */
const ROAD_GAP = 5;
/** From the road to the middle of a symbol, in screen pixels. */
export const SYMBOL_DISTANCE = ROAD_GAP + LEADER + SYMBOL / 2;
const BINS = 16;

const KM_PER_DEGREE = 111.195;

/** The point at `part` of a line (0.5: halfway), by distance, and the compass heading of travel there. */
export function along(line: [number, number][], part: number): { at: [number, number]; heading: number } {
  const steps = line.slice(1).map((b, i) => {
    const a = line[i]!;
    const east = (b[0] - a[0]) * KM_PER_DEGREE * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
    const north = (b[1] - a[1]) * KM_PER_DEGREE;
    return { a, b, km: Math.hypot(east, north), heading: ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360 };
  });
  let left = steps.reduce((sum, s) => sum + s.km, 0) * part;
  for (const s of steps) {
    if (left <= s.km) {
      const share = s.km === 0 ? 0 : left / s.km;
      return { at: [s.a[0] + share * (s.b[0] - s.a[0]), s.a[1] + share * (s.b[1] - s.a[1])], heading: s.heading };
    }
    left -= s.km;
  }
  return { at: line[0]!, heading: steps[0]?.heading ?? 0 };
}

/** Left of travel, as a compass direction, and which sixteenth of a turn that is. */
export const leftOf = (heading: number): number => Math.round((heading + 270) % 360);
export const binOf = (side: number): number => Math.round(side / (360 / BINS)) % BINS;

/** One point a stretch with a symbol, at the middle of its line; grey when its source is late. */
export function symbolFeatures(issues: IssuesFile | null, lines: Lines): FeatureCollection<Point, SymbolProperties> {
  const features: Feature<Point, SymbolProperties>[] = [];
  for (const s of issues?.stretches ?? []) {
    const line = lines.get(s.id);
    if (!s.symbol || !line || line.length < 2) continue;
    const { at, heading } = along(line, 0.5);
    const side = leftOf(heading);
    const late = s.symbol === 'flood' ? issues!.sources.floods.late : issues!.sources.weather.late;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: at },
      properties: { id: s.id, symbol: s.symbol, late, side, bin: binOf(side) },
    });
  }
  return { type: 'FeatureCollection', features };
}

/** Screen pixels `distance` away towards the `bin`th sixteenth of the compass; north is up the screen. */
export function symbolOffset(bin: number, distance: number): [x: number, y: number] {
  const angle = (bin * 2 * Math.PI) / BINS;
  return [Math.sin(angle) * distance, -Math.cos(angle) * distance];
}

/** For a layer's offset: `distance` towards the `bin` of each feature. */
export const offsetByBin = (distance: number): ExpressionSpecification => ['match', ['get', 'bin'],
  ...Array.from({ length: BINS }, (_, bin) => [bin, ['literal', symbolOffset(bin, distance)]]).flat(),
  ['literal', [0, 0]]] as unknown as ExpressionSpecification;

/** Flood warnings with an outline: a polygon for each ring. Alerts draw no area. */
export function floodFeatures(issues: IssuesFile | null): FeatureCollection<Polygon, { id: string; warning: boolean }> {
  const features = (issues?.floods ?? []).flatMap(f => (f.warning && f.outline ? f.outline : []).map(
    (ring): Feature<Polygon, { id: string; warning: boolean }> => ({
      type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { id: f.id, warning: true },
    })));
  return { type: 'FeatureCollection', features };
}

/** Water: a pale hatch with a thin outline, measured in DESIGN.md. */
const WATER = {
  day: { hatch: '#5B8DBE', ground: '#DCE8F2', outline: '#3E6F9E' },
  night: { hatch: '#5B8DBE', ground: '#24364C', outline: '#7FA6CF' },
} as const;

const empty = (): FeatureCollection => ({ type: 'FeatureCollection', features: [] });

/**
 * Flood areas under the roads (before `roadLayer`), symbols over the bands and under the signs (before `before`).
 * Added on every new style, after the bands.
 */
export function addIssues(map: Map, before: string, theme: Theme, roadLayer = 'road-casing'): void {
  if (map.getSource(SYMBOLS)) return;
  addSymbolImages(map, theme);
  const w = WATER[theme];
  drawImage(map, 'hatch-water', 8, 8, g => {
    g.fillStyle = w.ground;
    g.fillRect(0, 0, 8, 8);
    g.strokeStyle = w.hatch;
    g.lineWidth = 1;
    g.beginPath();
    for (const x of [-8, 0, 8]) {
      g.moveTo(x, 8);
      g.lineTo(x + 8, 0);
    }
    g.stroke();
  });
  map.addSource(FLOODS, { type: 'geojson', data: empty(), tolerance: 0.5 });
  map.addSource(SYMBOLS, { type: 'geojson', data: empty(), tolerance: 0 });
  const under = map.getLayer(roadLayer) ? roadLayer : before;
  map.addLayer({ id: 'issues-flood-areas', type: 'fill', source: FLOODS, minzoom: ISSUES_FROM, paint: { 'fill-pattern': 'hatch-water', 'fill-opacity': 0.75 } }, under);
  map.addLayer({ id: 'issues-flood-lines', type: 'line', source: FLOODS, minzoom: ISSUES_FROM, paint: { 'line-color': w.outline, 'line-width': 1 } }, under);

  map.addLayer({
    id: 'issues-leaders', type: 'symbol', source: SYMBOLS, minzoom: ISSUES_FROM,
    layout: {
      'icon-image': 'symbol-leader',
      'icon-rotate': ['get', 'side'],
      'icon-rotation-alignment': 'viewport',
      'icon-offset': ['literal', [0, -(ROAD_GAP + LEADER / 2)]],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  }, before);
  map.addLayer({
    id: 'issues-symbols', type: 'symbol', source: SYMBOLS, minzoom: ISSUES_FROM,
    layout: {
      'icon-image': ['concat', 'symbol-', ['get', 'symbol'], ['case', ['get', 'late'], '-late', '']],
      'icon-offset': offsetByBin(SYMBOL_DISTANCE),
      // At most one a stretch, so all are shown: with the sign markers everywhere on a motorway, a contest for room
      // would hide nearly all of them. They take no room from the road numbers or the signs either.
      'icon-overlap': 'always',
      'icon-ignore-placement': true,
    },
  }, before);
}

export function updateIssues(map: Map, issues: IssuesFile | null, lines: Lines): void {
  void putData(map, SYMBOLS, symbolFeatures(issues, lines));
  void putData(map, FLOODS, floodFeatures(issues));
}

/** The stretch of the symbol within `reach` pixels of `point`. */
export function symbolAt(map: Map, point: { x: number; y: number }, reach: number): string | undefined {
  if (!map.getLayer('issues-symbols')) return undefined;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: ['issues-symbols'] });
  return (found[0]?.properties as SymbolProperties | undefined)?.id;
}
