import type { Feature, FeatureCollection, LineString } from 'geojson';
import type { ExpressionSpecification, Map } from 'maplibre-gl';
import type { IssuesFile } from '../../../src/issues/types.ts'; // types only
import type { TrafficFile, Trouble } from '../../../src/traffic/types.ts'; // types only
import { drawImage } from './image.ts';
import { meltTo } from './melt.ts';
import type { Theme } from './style.ts';

/** Stretch id to its line, [lon, lat] in the direction of travel. */
export type Lines = globalThis.Map<string, [lon: number, lat: number][]>;

export interface BandProperties { id: string; trouble: Trouble; stale: boolean }

/** Traffic read from signs more than this older than the signs on show is drawn grey: never newer than it is. */
export const STALE_MS = 5 * 60_000;

const KM_PER_DEGREE = 111.195;
function km([lonA, latA]: [number, number], [lonB, latB]: [number, number]): number {
  const east = (lonB - lonA) * KM_PER_DEGREE * Math.cos((((latA + latB) / 2) * Math.PI) / 180);
  return Math.hypot(east, (latB - latA) * KM_PER_DEGREE);
}

/** The part of a line from `fromKm` to its end. */
export function sliceFrom(line: [number, number][], fromKm: number): [number, number][] {
  if (fromKm <= 0) return line;
  let walked = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const step = km(a, b);
    if (walked + step > fromKm) {
      const share = (fromKm - walked) / step;
      return [[a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1])], ...line.slice(i)];
    }
    walked += step;
  }
  const end = line.at(-1)!;
  return [end, end];
}

/**
 * One feature for each stretch with trouble whose line the page has: the worst of what the signs say and a closure in
 * force from National Highways (look A: "a closed road is a closed road"). A closure takes the whole stretch, and is
 * grey when the closures are late; the signs' bands are grey when the traffic is (`stale`).
 */
export function bandFeatures(
  traffic: TrafficFile | null, issues: IssuesFile | null, lines: Lines, stale: boolean,
): FeatureCollection<LineString, BandProperties> {
  const closed = new Set(issues?.stretches.filter(s => s.worst === 'closed').map(s => s.id) ?? []);
  const closuresLate = issues?.sources.closures.late ?? false;
  const features: Feature<LineString, BandProperties>[] = [];
  const add = (id: string, line: [number, number][], trouble: Trouble, grey: boolean) =>
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: { id, trouble, stale: grey } });
  for (const s of traffic?.stretches ?? []) {
    const line = lines.get(s.id);
    if (!s.trouble || !line || closed.has(s.id)) continue;
    add(s.id, sliceFrom(line, s.fromKm), s.trouble, stale);
  }
  for (const id of closed) {
    const line = lines.get(id);
    if (line) add(id, line, 'closed', closuresLate);
  }
  return { type: 'FeatureCollection', features };
}

export function isStale(traffic: TrafficFile, changedAt: string): boolean {
  return Date.parse(changedAt) - Date.parse(traffic.basedOn) > STALE_MS;
}

const SOURCE = 'traffic';
/**
 * Alert red, the colour kept for trouble, and the grey of traffic too old to trust. By night the red is lighter, as the
 * motorway blue is: #C8102E is only 2.7:1 on night land. Contrast in DESIGN.md.
 */
const COLOURS = {
  day: { alert: '#C8102E', stale: '#6E747A' },
  night: { alert: '#E8394F', stale: '#8A939D' },
} as const;

/**
 * Band width in pixels by zoom (Michael's pick on the home preview, 2026-12-17: "I NEED to see where the traffic is").
 * Zoomed out, to ON_ROAD_UNTIL, the red lies on the motorway itself, wider than the road, over both carriageways, which are
 * too close to tell apart there; from 9.5 it is beside its own carriageway. Dash and gap in band widths.
 */
const WIDTHS: [number, number][] = [[5, 4], [8, 5.5], [9.5, 4.5], [11, 5], [14, 7.5], [17, 11]];
const DASH = [3, 1.5];
const ON_ROAD_UNTIL = 8.5;

/** Half the motorway and its casing, from style.ts's WIDTHS, by zoom: the band starts this far from the middle. */
const ROAD_EDGE: [number, number][] = [[4.5, 1.25], [7, 1.8], [9, 2.4], [11, 2.8], [13, 3.2], [15, 5.3], [17, 9]];
const GAP = 1;

const byZoom = (stops: readonly (readonly [number, number])[]): ExpressionSpecification =>
  ['interpolate', ['linear'], ['zoom'], ...stops.flat()] as unknown as ExpressionSpecification;

function widthAt(zoom: number): number {
  const stops = WIDTHS;
  const after = stops.findIndex(([z]) => z >= zoom);
  if (after <= 0) return after === 0 ? stops[0]![1] : stops[stops.length - 1]![1];
  const [z0, w0] = stops[after - 1]!;
  const [z1, w1] = stops[after]!;
  return w0 + ((zoom - z0) / (z1 - z0)) * (w1 - w0);
}

/**
 * On the road far out; from there left of travel, beside the road and never on it, on the hard-shoulder side like the
 * markers. A negative offset is left of the line's direction.
 */
function offset(): ExpressionSpecification {
  const beside = ROAD_EDGE.filter(([zoom]) => zoom > ON_ROAD_UNTIL + 0.5).map(([zoom, edge]) => [zoom, -(edge + GAP + widthAt(zoom) / 2)] as const);
  return byZoom([[ROAD_EDGE[0]![0], 0], [ON_ROAD_UNTIL, 0], ...beside]);
}

/** Stripes across the band, for closed (red) and for stale traffic (grey). */
function addHatches(map: Map, theme: Theme): void {
  const { alert, stale } = COLOURS[theme];
  for (const [name, colour] of [['hatch-closed', alert], ['hatch-stale', stale]] as const) {
    drawImage(map, name, 8, 8, g => {
      g.strokeStyle = colour;
      g.lineWidth = 3.5;
      g.beginPath();
      for (const x of [-8, 0, 8]) {
        g.moveTo(x, 8);
        g.lineTo(x + 8, 0);
      }
      g.stroke();
    });
  }
}

/** How much of a band is drawn while it comes or goes. */
const SHOWN: ExpressionSpecification = ['coalesce', ['feature-state', 'shown'], 1];

const is = (trouble: Trouble): ExpressionSpecification => ['all', ['==', ['get', 'trouble'], trouble], ['!', ['get', 'stale']]];

/** The bands, under the signs: added before them on every new style. `before` is the layer they go under. */
export function addBands(map: Map, before: string, theme: Theme): void {
  if (map.getSource(SOURCE)) return;
  addHatches(map, theme);
  const ALERT = COLOURS[theme].alert;
  map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0.2, promoteId: 'key' });
  const common = {
    type: 'line',
    source: SOURCE,
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
  } as const;
  const width = byZoom(WIDTHS);
  const aside = offset();
  map.addLayer({ ...common, id: 'bands-queue', filter: is('queue'), paint: { 'line-color': ALERT, 'line-width': width, 'line-offset': aside, 'line-opacity': SHOWN } }, before);
  map.addLayer({
    ...common, id: 'bands-slow', filter: is('slow'),
    paint: { 'line-color': ALERT, 'line-width': width, 'line-offset': aside, 'line-opacity': SHOWN, 'line-dasharray': DASH },
  }, before);
  map.addLayer({ ...common, id: 'bands-closed', filter: is('closed'), paint: { 'line-pattern': 'hatch-closed', 'line-width': width, 'line-offset': aside, 'line-opacity': SHOWN } }, before);
  map.addLayer({ ...common, id: 'bands-stale', filter: ['get', 'stale'], paint: { 'line-pattern': 'hatch-stale', 'line-width': width, 'line-offset': aside, 'line-opacity': SHOWN } }, before);
}

/** `melt`: what changed comes and goes softly instead of at once. */
export function updateBands(map: Map, { features }: FeatureCollection<LineString, BandProperties>, melt = false): void {
  meltTo(map, SOURCE, features, melt);
}

export const BAND_LAYERS = ['bands-queue', 'bands-slow', 'bands-closed', 'bands-stale'];

/** How much of a band is left when another hold-up is shown. */
export const FADED = 0.2;

/** Fades every band but those of `bright`; null shows them all. */
export function fadeBands(map: Map, bright: string[] | null): void {
  const opacity: ExpressionSpecification = bright ? ['*', SHOWN, ['case', ['in', ['get', 'id'], ['literal', bright]], 1, FADED]] : SHOWN;
  for (const id of BAND_LAYERS) if (map.getLayer(id)) map.setPaintProperty(id, 'line-opacity', opacity);
}

const RANK: Record<Trouble, number> = { closed: 3, queue: 2, slow: 1 };

/** The stretch of the worst band of `found`; the first of equals. */
export function pickBand(found: Pick<BandProperties, 'id' | 'trouble'>[]): string | undefined {
  let best: (typeof found)[number] | undefined;
  for (const band of found) if (!best || RANK[band.trouble] > RANK[best.trouble]) best = band;
  return best?.id;
}

/** The stretch of a band within `reach` pixels of `point`. */
export function bandAt(map: Map, point: { x: number; y: number }, reach: number): string | undefined {
  const layers = BAND_LAYERS.filter(id => map.getLayer(id));
  if (layers.length === 0) return undefined;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers });
  return pickBand(found.filter(({ state }) => state['shown'] !== 0).map(({ properties }) => properties as BandProperties));
}

/** Reads `data/stretches.json` into lines by id. */
export function readLines(content: unknown): Lines {
  const file = content as FeatureCollection<LineString, { id: string }>;
  if (file?.type !== 'FeatureCollection' || !Array.isArray(file.features)) throw new Error('stretches.json does not have the shape it should');
  return new globalThis.Map(file.features.map(f => [f.properties.id, f.geometry.coordinates as [number, number][]]));
}
