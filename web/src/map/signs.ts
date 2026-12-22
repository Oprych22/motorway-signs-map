import type { Feature, FeatureCollection, Point } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, Map, SymbolLayerSpecification } from 'maplibre-gl';
import { drawImage, roundedBox } from './image.ts';

export interface MapSign {
  id: string;
  lat: number;
  lon: number;
  lit: boolean;
}

/** `side` is the compass direction from the road to the marker; null when the road's heading is unknown. */
export interface SignProperties {
  id: string;
  lit: boolean;
  side: number | null;
}

/** Traffic keeps left, and so do the markers: on the hard shoulder side of their own carriageway. */
const sideOf = (heading: number | undefined): number | null => (heading === undefined ? null : (heading + 270) % 360);

/** One point for every sign. Lit ones come first, so they win where there is room for only one. */
export function signFeatures(signs: MapSign[], bearings: Record<string, number>): FeatureCollection<Point, SignProperties> {
  const feature = (sign: MapSign): Feature<Point, SignProperties> => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [sign.lon, sign.lat] },
    properties: { id: sign.id, lit: sign.lit, side: sideOf(bearings[sign.id]) },
  });
  return {
    type: 'FeatureCollection',
    features: [...signs.filter(sign => sign.lit), ...signs.filter(sign => !sign.lit)].map(feature),
  };
}

const SOURCE = 'signs';
/** Lights for the whole country up to this zoom, markers beside the road from it. */
export const MARKERS_FROM = 8;
/** Pixels from the middle of the carriageway to the middle of the marker, until close up. */
export const OFFSET = 14;

/** Markers grow with the road, and their distance to it too: signs are placed to about 3 m, which is 8 pixels at zoom 17. */
const GROW = { from: 14, to: 17, size: 1.6 };

const HOUSING = '#111111';
const AMBER = '#FFB21E';
/** A rim, so the dark housing still shows on the night map. */
const RIM = '#8A939D';

const FACES = [
  ['lit', AMBER],
  ['blank', HOUSING],
] as const;

function paintLight(g: CanvasRenderingContext2D, face: string): void {
  g.fillStyle = HOUSING;
  roundedBox(g, 0, 0, 9, 9, 2);
  g.fill();
  g.fillStyle = face;
  g.beginPath();
  g.arc(4.5, 4.5, 2.8, 0, 7);
  g.fill();
}

/** Long side along the road. The map turns the image so that its top points away from the road. */
function paintMarker(g: CanvasRenderingContext2D, face: string): void {
  g.fillStyle = RIM;
  g.fillRect(0, 0, 14, 8);
  g.fillStyle = HOUSING;
  g.fillRect(1, 1, 12, 6);
  g.fillStyle = face;
  g.fillRect(2.5, 2.5, 9, 3);
}

function addImages(map: Map): void {
  drawImage(map, 'light', 9, 9, g => paintLight(g, AMBER));
  for (const [name, face] of FACES) drawImage(map, `marker-${name}`, 14, 8, g => paintMarker(g, face));
}

const lit: ExpressionSpecification = ['get', 'lit'];

const ASIDE: Record<'rotate' | 'offset', ExpressionSpecification> = {
  rotate: ['coalesce', ['get', 'side'], 0],
  offset: ['case', ['==', ['get', 'side'], null], ['literal', [0, 0]], ['literal', [0, -OFFSET]]],
};
export const MARKER_SIZE: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], GROW.from, 1, GROW.to, GROW.size];

/** Put the signs on a map whose style has loaded, under the layer `before`. */
export function addSigns(map: Map, features: FeatureCollection, before?: string): void {
  addImages(map);
  // Zoom 13 pins a sign to about half a metre; closer zooms reuse it, as they do the road tiles.
  map.addSource(SOURCE, { type: 'geojson', data: features, maxzoom: 13, tolerance: 0 });
  map.addLayer(
    {
      id: 'sign-lights',
      type: 'symbol',
      source: SOURCE,
      maxzoom: MARKERS_FROM,
      filter: lit,
      layout: { 'icon-image': 'light', 'icon-padding': 1, 'icon-size': ['interpolate', ['linear'], ['zoom'], 4.5, 0.7, 8, 1.1] },
    },
    before,
  );
  map.addLayer(
    {
      id: 'sign-markers',
      type: 'symbol',
      source: SOURCE,
      minzoom: MARKERS_FROM,
      layout: {
        'icon-image': ['case', lit, 'marker-lit', 'marker-blank'],
        'icon-rotate': ASIDE.rotate,
        'icon-offset': ASIDE.offset,
        'icon-size': MARKER_SIZE,
        'icon-padding': 1,
        // Far out there is no room for all of them; close up every sign must be there.
        'icon-overlap': ['step', ['zoom'], 'never', 13, 'always'],
      },
    },
    before,
  );
}

/** Whether the signs and both their layers are on the map. */
export function hasSigns(map: Map): boolean {
  return [map.getSource(SOURCE), map.getLayer('sign-lights'), map.getLayer('sign-markers')].every(part => part !== undefined);
}

export function updateSigns(map: Map, features: FeatureCollection): void {
  void map.getSource<GeoJSONSource>(SOURCE)?.setData(features);
}

const CHOSEN = 'chosen-sign';
/** Around the chosen sign: black on white shows on the day map, on the night map and on every road. */
const FRAME = 5;

function addChosenImages(map: Map): void {
  const framed = (name: string, width: number, height: number, radius: number, paint: (g: CanvasRenderingContext2D) => void): void =>
    drawImage(map, name, width + 2 * FRAME, height + 2 * FRAME, g => {
      for (const [colour, inset] of [['#FFFFFF', 0], ['#1B1E24', 1], ['#FFFFFF', 3.5]] as const) {
        g.fillStyle = colour;
        roundedBox(g, inset, inset, width + 2 * (FRAME - inset), height + 2 * (FRAME - inset), radius);
        g.fill();
      }
      g.translate(FRAME, FRAME);
      paint(g);
    });
  for (const [name, face] of FACES) {
    framed(`chosen-light-${name}`, 9, 9, 3, g => paintLight(g, face));
    framed(`chosen-marker-${name}`, 14, 8, 2, g => paintMarker(g, face));
  }
}

/**
 * Draws the chosen sign once more in a frame, above everything: it must be found also where others hide it, and
 * when it is blank and the map shows lit ones only. No sign, no frame.
 */
export function showChosen(map: Map, sign: MapSign | undefined, bearings: Record<string, number>): void {
  const data = signFeatures(sign ? [sign] : [], bearings);
  const source = map.getSource<GeoJSONSource>(CHOSEN);
  if (source && map.getLayer(CHOSEN)) {
    void source.setData(data);
    return;
  }
  addChosenImages(map);
  if (!source) map.addSource(CHOSEN, { type: 'geojson', data, maxzoom: 13, tolerance: 0 });
  map.addLayer({ id: CHOSEN, type: 'symbol', source: CHOSEN, layout: chosenLayout() });
}

/** A sign in its frame: a light far out, a marker beside the road from MARKERS_FROM. */
function chosenLayout(): SymbolLayerSpecification['layout'] & object {
  return {
    'icon-image': [
      'step', ['zoom'],
      ['case', lit, 'chosen-light-lit', 'chosen-light-blank'],
      MARKERS_FROM, ['case', lit, 'chosen-marker-lit', 'chosen-marker-blank'],
    ],
    'icon-rotate': ['step', ['zoom'], 0, MARKERS_FROM, ASIDE.rotate],
    'icon-offset': ['step', ['zoom'], ['literal', [0, 0]], MARKERS_FROM, ASIDE.offset],
    'icon-size': MARKER_SIZE,
    'icon-overlap': 'always',
    'icon-ignore-placement': true, // it takes no road number's room
  };
}

const FRAMED = 'framed-signs';
/** How much of a sign is left when a hold-up it does not name is shown. */
const FADED = 0.2;

/**
 * Frames the signs of `ids`, as the chosen one is, and fades the rest; null brings them all back. Does nothing until the
 * signs are on the map: call it again when they are.
 */
export function frameSigns(map: Map, ids: string[] | null): void {
  if (!hasSigns(map)) return;
  const bright: ExpressionSpecification = ['in', ['get', 'id'], ['literal', ids ?? []]];
  const opacity: ExpressionSpecification | number = ids ? ['case', bright, 1, FADED] : 1;
  for (const id of ['sign-lights', 'sign-markers']) map.setPaintProperty(id, 'icon-opacity', opacity);
  if (!map.getLayer(FRAMED)) {
    addChosenImages(map);
    map.addLayer(
      {
        id: FRAMED,
        type: 'symbol',
        source: SOURCE,
        filter: bright,
        layout: { ...chosenLayout(), 'icon-overlap': 'always' },
      },
      map.getLayer(CHOSEN) ? CHOSEN : undefined,
    );
  } else map.setFilter(FRAMED, bright);
  map.setLayoutProperty(FRAMED, 'visibility', ids ? 'visible' : 'none');
}

/** Screen pixels from a sign's place on the road to the middle of its marker. */
export function markerAt(zoom: number, side: number | null): [x: number, y: number] {
  if (zoom < MARKERS_FROM || side === null) return [0, 0];
  const grown = Math.min(1, Math.max(0, (zoom - GROW.from) / (GROW.to - GROW.from)));
  const far = OFFSET * (1 + grown * (GROW.size - 1));
  const angle = (side * Math.PI) / 180;
  return [Math.sin(angle) * far, -Math.cos(angle) * far];
}

interface Spot {
  x: number;
  y: number;
}
type Marker = Spot & { id: string };

export function nearest(to: Spot, markers: Marker[]): Marker | undefined {
  const far = ({ x, y }: Spot): number => Math.hypot(x - to.x, y - to.y);
  return markers.reduce<Marker | undefined>((best, marker) => (best && far(best) <= far(marker) ? best : marker), undefined);
}

/** The sign drawn at most `reach` pixels from a point on the screen, and the middle of its marker; the nearest, if there are several. */
export function signAt(map: Map, point: Spot, reach: number): Marker | undefined {
  const layers = ['sign-lights', 'sign-markers'].filter(id => map.getLayer(id));
  if (layers.length === 0) return undefined;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers });
  return nearest(
    point,
    found.map(({ geometry, properties }) => {
      const { id, side = null } = properties as SignProperties;
      const { x, y } = map.project((geometry as Point).coordinates as [number, number]);
      const [right, down] = markerAt(map.getZoom(), side);
      return { id, x: x + right, y: y + down };
    }),
  );
}
