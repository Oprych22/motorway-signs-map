import type { Feature as Drawn, FeatureCollection, Point } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import type { Feature, Features } from '../features.ts';
import { drawImage, roundedBox } from './image.ts';
import { symbolOffset } from './issues.ts';
import { MARKER_SIZE, OFFSET, markerAt, nearest } from './signs.ts';
import type { Theme } from './style.ts';

/** They are drawn from here; the file is asked for a little before. */
export const FEATURES_FROM = 12;
export const LOAD_FROM = 11;

const SOURCE = 'features';
const BESIDE = 'features-beside';
const CHOSEN = 'features-chosen';
const BINS = 16;

interface Properties { id: string; kind: Feature['kind']; side: number; bin: number }

/** One point for each; refuge areas first, so that they win where there is room for only one. */
export function featurePoints(features: Iterable<Feature>): FeatureCollection<Point, Properties> {
  return {
    type: 'FeatureCollection',
    features: [...features].map(({ id, kind, lat, lon, side }): Drawn<Point, Properties> => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      // An expression cannot build an offset from two numbers, so it gets one of 16 (as the weather symbols do).
      properties: { id, kind, side, bin: Math.round(side / (360 / BINS)) % BINS },
    })),
  };
}

/**
 * The drawings, as SVG paths in a 12 by 12 box; index.html has the same ones beside the switch. The bay of a refuge area
 * as a plan shows it, its open side on the road; a handset.
 */
export const GLYPHS: Record<Feature['kind'], string> = {
  refuge: 'M0.5 9.5L3 3.5H9L11.5 9.5Z',
  phone: 'M2.6 3.2C1.4 4.6 4.6 10.2 7.6 10.2L9.6 8.4L7.9 6.9L6.8 7.5C6 7.1 5 5.6 4.9 4.8L5.8 3.9L4.8 1.9Z',
};
const BOX = 12;

/** Muted ink on paper: there to be found, and quieter than anything that is news. */
const COLOURS = {
  day: { ink: '#555B66', paper: '#FBFAF5' },
  night: { ink: '#A6B0BE', paper: '#18222F' },
} as const;

function paint(g: CanvasRenderingContext2D, kind: Feature['kind'], { ink, paper }: { ink: string; paper: string }): void {
  const glyph = new Path2D(GLYPHS[kind]);
  if (kind === 'refuge') {
    g.lineWidth = 1.5;
    g.strokeStyle = paper;
    g.stroke(glyph);
  } else {
    g.fillStyle = ink;
    roundedBox(g, 0, 0, BOX, BOX, 2);
    g.fill();
    g.fillStyle = paper;
    roundedBox(g, 0.8, 0.8, BOX - 1.6, BOX - 1.6, 1.4);
    g.fill();
  }
  g.fillStyle = ink;
  g.fill(glyph);
}

/** Around the one that is open: the same black on white as around a sign. */
const FRAME = 4;

function addImages(map: Map, theme: Theme): void {
  for (const kind of Object.keys(GLYPHS) as Feature['kind'][]) {
    drawImage(map, `feature-${kind}`, BOX, BOX, g => paint(g, kind, COLOURS[theme]));
    drawImage(map, `feature-chosen-${kind}`, BOX + 2 * FRAME, BOX + 2 * FRAME, g => {
      for (const [colour, inset] of [['#FFFFFF', 0], ['#1B1E24', 1], ['#FFFFFF', 3]] as const) {
        g.fillStyle = colour;
        roundedBox(g, inset, inset, BOX + 2 * (FRAME - inset), BOX + 2 * (FRAME - inset), 2.5);
        g.fill();
      }
      g.translate(FRAME, FRAME);
      paint(g, kind, COLOURS.day);
    });
  }
}

/** In the signs' row beside the road; a little farther out, as these are taller and the bands would lie over them. */
const ASIDE = OFFSET + 3;

/** Screen pixels from its place to the middle of its symbol. */
export function symbolAt(zoom: number, side: number): [x: number, y: number] {
  const [x, y] = markerAt(zoom, side);
  return [(x * ASIDE) / OFFSET, (y * ASIDE) / OFFSET];
}

const isRefuge: ExpressionSpecification = ['==', ['get', 'kind'], 'refuge'];
/** The bay turns with the road; a handset stays upright, so it is moved instead. */
const layout = (image: string) => ({
  'icon-image': ['concat', image, ['get', 'kind']] as unknown as ExpressionSpecification,
  'icon-rotate': ['case', isRefuge, ['get', 'side'], 0] as unknown as ExpressionSpecification,
  'icon-offset': ['case', isRefuge, ['literal', [0, -ASIDE]], ['match', ['get', 'bin'],
    ...Array.from({ length: BINS }, (_, bin) => [bin, ['literal', symbolOffset(bin, ASIDE)]]).flat(),
    ['literal', [0, 0]]]] as unknown as ExpressionSpecification,
  'icon-size': MARKER_SIZE,
});

/**
 * Empty until `updateFeatures`. Added before all other symbols on every new style, under `before`: what is lowest gets its room last, so a
 * phone never takes the place of a sign, a junction or a name.
 */
export function addFeatures(map: Map, before: string, theme: Theme): void {
  if (map.getSource(SOURCE)) return;
  addImages(map, theme);
  map.addSource(SOURCE, { type: 'geojson', data: featurePoints([]), maxzoom: 13, tolerance: 0 });
  const common = { type: 'symbol', source: SOURCE } as const;
  map.addLayer({
    ...common, id: BESIDE, minzoom: FEATURES_FROM,
    // From zoom 15 all of them. Farther out the phone in a refuge area would lie on top of it.
    layout: { ...layout('feature-'), 'icon-padding': 1, 'icon-overlap': ['step', ['zoom'], 'never', 15, 'always'] },
  }, before);
  // The open one also where there was no room for it, and with the switch off.
  map.addLayer({
    ...common, id: CHOSEN, filter: ['==', ['get', 'id'], ''],
    layout: { ...layout('feature-chosen-'), 'icon-overlap': 'always', 'icon-ignore-placement': true },
  }, before);
}

/** The sources that have their points: a new style has a new, empty one. */
const filled = new WeakMap<GeoJSONSource, Features>();

/** `on`: the switch; `chosen`: the one that is open. Cheap to call again with the same. */
export function updateFeatures(map: Map, features: Features | undefined, on: boolean, chosen: string | undefined): void {
  const source = map.getSource<GeoJSONSource>(SOURCE);
  if (!source) return;
  if (features && filled.get(source) !== features) {
    filled.set(source, features);
    void source.setData(featurePoints(features.drawn));
  }
  const visibility = on ? 'visible' : 'none';
  if ((map.getLayoutProperty(BESIDE, 'visibility') ?? 'visible') !== visibility) map.setLayoutProperty(BESIDE, 'visibility', visibility);
  map.setFilter(CHOSEN, ['==', ['get', 'id'], chosen ?? '']);
}

/** The one drawn at most `reach` pixels from a point on the screen, and its middle; the nearest, if there are several. */
export function featureAt(map: Map, point: { x: number; y: number }, reach: number): { id: string; x: number; y: number } | undefined {
  if (!map.getLayer(BESIDE)) return undefined;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: [BESIDE] });
  return nearest(
    point,
    found.map(({ geometry, properties }) => {
      const { id, side } = properties as Properties;
      const { x, y } = map.project((geometry as Point).coordinates as [number, number]);
      const [right, down] = symbolAt(map.getZoom(), side);
      return { id, x: x + right, y: y + down };
    }),
  );
}
