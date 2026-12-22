import type { FeatureCollection, Point } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import type { Roadwork, RoadworkKind } from '../../../src/roadworks/types.ts';
import { workId } from '../roadworks.ts';
import { drawImage, roundedBox } from './image.ts';
import { MARKER_SIZE, nearest } from './signs.ts';
import type { Theme } from './style.ts';

/** They are drawn from here; the files are asked for a little before. */
export const ROADWORKS_FROM = 12;
export const LOAD_WORKS_FROM = 11.5;

const SOURCE = 'roadworks';
const HERE = 'roadworks-here';
const CHOSEN = 'roadworks-chosen';

interface Properties { id: string; kind: RoadworkKind; rank: number }

/** What stops drivers most gets its room first. */
const RANK: Record<RoadworkKind, number> = { closed: 0, lights: 1, 'stop-go': 2, lane: 3 };

export function workPoints(works: Roadwork[]): FeatureCollection<Point, Properties> {
  return {
    type: 'FeatureCollection',
    features: works.map(work => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [work.lon, work.lat] },
      properties: { id: workId(work), kind: work.kind, rank: RANK[work.kind] },
    })),
  };
}

/**
 * The drawings in a 12 by 12 box, as SVG paths; index.html has the same ones beside the switch. First what is in ink, then what
 * is cut out of it: a no-entry disc; three lights; a disc on a pole; two lanes, one of them ending in a bar.
 */
export const WORK_GLYPHS: Record<RoadworkKind, [ink: string, cut: string]> = {
  closed: ['M6 0.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0 -11Z', 'M2.6 4.9H9.4V7.1H2.6Z'],
  lights: ['M3 0.5H9V11.5H3Z', 'M6 1.3a1.3 1.3 0 1 0 0 2.6a1.3 1.3 0 1 0 0 -2.6ZM6 4.7a1.3 1.3 0 1 0 0 2.6a1.3 1.3 0 1 0 0 -2.6ZM6 8.1a1.3 1.3 0 1 0 0 2.6a1.3 1.3 0 1 0 0 -2.6Z'],
  'stop-go': ['M6 0.5a3.9 3.9 0 1 0 0 7.8a3.9 3.9 0 1 0 0 -7.8ZM5.2 7.5H6.8V11.8H5.2Z', 'M4 3.7H8V5.1H4Z'],
  lane: ['M1.2 1.5H6.2V3.5H4.7V11.5H2.7V3.5H1.2ZM8.3 0.5H10.3V11.5H8.3Z', ''],
};
const BOX = 12;

/** The quiet ink of what stands beside the road (map/features.ts): there to be found, and not news. */
const COLOURS = {
  day: { ink: '#555B66', paper: '#FBFAF5' },
  night: { ink: '#A6B0BE', paper: '#18222F' },
} as const;

function paint(g: CanvasRenderingContext2D, kind: RoadworkKind, { ink, paper }: { ink: string; paper: string }): void {
  const [solid, cut] = WORK_GLYPHS[kind];
  g.lineWidth = 2;
  g.lineJoin = 'round';
  g.strokeStyle = paper;
  g.stroke(new Path2D(solid));
  g.fillStyle = ink;
  g.fill(new Path2D(solid));
  g.fillStyle = paper;
  g.fill(new Path2D(cut));
}

const FRAME = 4;
/** Room for the paper around the drawing. */
const EDGE = 1;

function addImages(map: Map, theme: Theme): void {
  for (const kind of Object.keys(WORK_GLYPHS) as RoadworkKind[]) {
    drawImage(map, `work-${kind}`, BOX + 2 * EDGE, BOX + 2 * EDGE, g => {
      g.translate(EDGE, EDGE);
      paint(g, kind, COLOURS[theme]);
    });
    // The same black on white around the open one as around a sign.
    drawImage(map, `work-chosen-${kind}`, BOX + 2 * FRAME, BOX + 2 * FRAME, g => {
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

const image = (name: string): ExpressionSpecification => ['concat', name, ['get', 'kind']];

/** Empty until `updateRoadworks`. Added before everything else beside the road, so that it is the last to get room. */
export function addRoadworks(map: Map, before: string, theme: Theme): void {
  if (map.getSource(SOURCE)) return;
  addImages(map, theme);
  map.addSource(SOURCE, { type: 'geojson', data: workPoints([]), maxzoom: 13, tolerance: 0 });
  const common = { type: 'symbol', source: SOURCE } as const;
  map.addLayer({
    ...common, id: HERE, minzoom: ROADWORKS_FROM,
    layout: {
      'icon-image': image('work-'), 'icon-size': MARKER_SIZE, 'symbol-sort-key': ['get', 'rank'],
      'icon-padding': 1, 'icon-overlap': ['step', ['zoom'], 'never', 15, 'always'],
    },
  }, before);
  // The open one also where there was no room for it, and with the switch off.
  map.addLayer({
    ...common, id: CHOSEN, filter: ['==', ['get', 'id'], ''],
    layout: { 'icon-image': image('work-chosen-'), 'icon-size': MARKER_SIZE, 'icon-overlap': 'always', 'icon-ignore-placement': true },
  }, before);
}

/** The sources that have their points: a new style has a new, empty one. */
const filled = new WeakMap<GeoJSONSource, Roadwork[]>();

/** `on`: the switch; `chosen`: the one that is open. Cheap to call again with the same list. */
export function updateRoadworks(map: Map, works: Roadwork[], on: boolean, chosen: string | undefined): void {
  const source = map.getSource<GeoJSONSource>(SOURCE);
  if (!source) return;
  if (filled.get(source) !== works) {
    filled.set(source, works);
    void source.setData(workPoints(works));
  }
  const visibility = on ? 'visible' : 'none';
  if ((map.getLayoutProperty(HERE, 'visibility') ?? 'visible') !== visibility) map.setLayoutProperty(HERE, 'visibility', visibility);
  map.setFilter(CHOSEN, ['==', ['get', 'id'], chosen ?? '']);
}

/** The one drawn at most `reach` pixels from a point on the screen, and its middle; the nearest, if there are several. */
export function workAt(map: Map, point: { x: number; y: number }, reach: number): { id: string; x: number; y: number } | undefined {
  if (!map.getLayer(HERE)) return undefined;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: [HERE] });
  return nearest(point, found.map(({ geometry, properties }) => {
    const { x, y } = map.project((geometry as Point).coordinates as [number, number]);
    return { id: (properties as Properties).id, x, y };
  }));
}
