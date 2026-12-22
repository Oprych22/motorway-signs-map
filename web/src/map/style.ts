import type { DataDrivenPropertyValueSpecification, ExpressionSpecification, Map, StyleSpecification, SymbolLayerSpecification } from 'maplibre-gl';
import junctionsUrl from '../../../data/junctions.json?url';
import { drawImage, roundedBox } from './image.ts';

export type Theme = 'day' | 'night';

/** From `pal()` in the approved prototype. */
const PALETTE = {
  day: {
    sea: '#CFE2E8',
    england: '#F3F0E6',
    elsewhere: '#E7E3D6',
    coast: '#9FB8C2',
    motorway: '#1F4E9C',
    trunk: '#2E7D4F',
    trunkNear: '#4E9A6C',
    primary: '#B07A4A',
    secondary: '#B3A78C',
    casing: '#FFFFFF',
    ink: '#1B1E24',
  },
  night: {
    sea: '#0D1520',
    england: '#1A2433',
    elsewhere: '#151E2A',
    coast: '#2E3D52',
    motorway: '#6F9BE6',
    trunk: '#5FB98A',
    trunkNear: '#4F9D77',
    primary: '#9C8466',
    secondary: '#5F6978',
    casing: '#0D1520',
    ink: '#E8ECF2',
  },
} as const;

/** Road number plates and junction boxes are painted metal: the same by day and by night. */
const PLATES = {
  motorway: { fill: '#1F4E9C', edge: '#FFFFFF' },
  trunk: { fill: '#2E7D4F', edge: '#FFFFFF' },
  primary: { fill: '#FFFFFF', edge: '#1B1E24' },
  junction: { fill: '#1B1E24', edge: '#FFFFFF' },
} as const;

const FONT = ['Overpass SemiBold'];

const isMotorway: ExpressionSpecification = ['==', ['get', 'k'], 'motorway'];
const isCity: ExpressionSpecification = ['==', ['get', 'k'], 'city'];
const isLink: ExpressionSpecification = ['==', ['get', 'link'], true];

/** Something different for each kind of road; `secondary` is a B road. Slip roads apart when given. */
function byKind<T extends string | number>(motorway: T, trunk: T, primary: T, secondary: T, link?: T): ExpressionSpecification {
  const kind = ['match', ['get', 'k'], 'motorway', motorway, 'trunk', trunk, 'secondary', secondary, primary] as unknown as ExpressionSpecification;
  return link === undefined ? kind : ['case', isLink, link, kind];
}

/**
 * The names a road atlas would print first. The tiles only say "city", which makes the City of London
 * and Ripon the equals of London and Leeds.
 */
const NAME_ORDER = [
  'match',
  ['get', 'name'],
  ['London', 'Birmingham', 'Manchester', 'Leeds', 'Newcastle upon Tyne'],
  0,
  ['Liverpool', 'Sheffield', 'Bristol', 'Nottingham', 'Leicester', 'Southampton', 'Plymouth', 'Norwich', 'Hull', 'Exeter', 'Carlisle', 'York'],
  1,
  ['match', ['get', 'k'], 'city', 2, 3],
] as unknown as ExpressionSpecification;

/** Road widths in pixels: [zoom, motorway, trunk, primary, secondary, slip road, casing on each side]. B roads begin at zoom 11. */
const WIDTHS: [number, number, number, number, number, number, number][] = [
  [4.5, 1.5, 0.6, 0.5, 0.4, 0.5, 0.5],
  [7, 2.2, 1, 0.6, 0.4, 0.6, 0.7],
  [9, 3, 1.6, 1, 0.7, 0.8, 0.9],
  [11, 3.6, 2.4, 1.6, 1.1, 1.2, 1],
  [13, 4.4, 3.4, 2.4, 1.8, 2.2, 1],
  [15, 8, 7, 5.5, 4.2, 5, 1.3],
  [17, 15, 13, 11, 8.5, 10, 1.5],
];

function width(cased: boolean): DataDrivenPropertyValueSpecification<number> {
  const stops = WIDTHS.flatMap(([zoom, motorway, trunk, primary, secondary, link, casing]) => {
    const extra = cased ? 2 * casing : 0;
    return [zoom, byKind(motorway + extra, trunk + extra, primary + extra, secondary + extra, link + extra)];
  });
  return ['interpolate', ['linear'], ['zoom'], ...stops] as unknown as ExpressionSpecification;
}

export const SOURCES = { roads: 'map', junctions: 'junctions' } as const;
export const roadsAddress = (tilesUrl: string): string => `pmtiles://${tilesUrl}`;
export const junctionsAddress = (tilesUrl: string): string => new URL(junctionsUrl, tilesUrl).href;

/**
 * The road atlas. `tilesUrl` is the full address of the PMTiles file. Few layers on purpose: every
 * layer costs time in every frame, so roads of all kinds share two, and one key puts motorways on top.
 */
export function mapStyle(theme: Theme, tilesUrl: string): StyleSpecification {
  const c = PALETTE[theme];
  const roadOrder = byKind(4, 3, 2, 0, 1);
  const roadLayout = { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': roadOrder } as const;
  const places = {
    type: 'symbol',
    source: 'map',
    'source-layer': 'places',
    layout: {
      'symbol-sort-key': NAME_ORDER,
      'text-field': ['get', 'name'],
      'text-font': FONT,
      'text-size': [
        'interpolate',
        ['linear'],
        ['zoom'],
        5,
        ['match', ['get', 'k'], 'city', 12, 11],
        9,
        ['match', ['get', 'k'], 'city', 17, 12.5],
        13,
        ['match', ['get', 'k'], 'city', 22, 16],
      ],
      'text-padding': 4,
    },
    paint: { 'text-color': c.ink, 'text-halo-color': c.england, 'text-halo-width': 1.5 },
  } satisfies Omit<SymbolLayerSpecification, 'id'>;
  const hasNumber: ExpressionSpecification = ['all', ['has', 'ref'], ['!=', ['get', 'link'], true]];
  const numberLayout = {
    'symbol-placement': 'line',
    'text-rotation-alignment': 'viewport',
    'icon-rotation-alignment': 'viewport',
    'text-field': ['get', 'ref'],
    'text-font': FONT,
    'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10.5, 12, 12.5],
    'icon-image': byKind('plate-motorway', 'plate-trunk', 'plate-primary', 'plate-primary'),
    'icon-text-fit': 'both',
  } satisfies SymbolLayerSpecification['layout'];
  return {
    version: 8,
    glyphs: new URL('/fonts/', tilesUrl).href + '{fontstack}/{range}.pbf',
    sources: {
      [SOURCES.roads]: { type: 'vector', url: roadsAddress(tilesUrl) },
      // The tiles hold a point for each direction; this file holds each junction once.
      [SOURCES.junctions]: { type: 'geojson', data: junctionsAddress(tilesUrl), maxzoom: 12 },
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': c.sea } },
      {
        id: 'land',
        type: 'fill',
        source: 'map',
        'source-layer': 'land',
        paint: { 'fill-color': ['case', ['==', ['get', 'england'], true], c.england, c.elsewhere], 'fill-antialias': false },
      },
      { id: 'coast', type: 'line', source: 'map', 'source-layer': 'land', paint: { 'line-color': c.coast, 'line-width': 1 } },
      {
        id: 'road-casing',
        type: 'line',
        source: 'map',
        'source-layer': 'roads',
        layout: roadLayout,
        paint: { 'line-color': c.casing, 'line-width': width(true) },
      },
      {
        id: 'roads',
        type: 'line',
        source: 'map',
        'source-layer': 'roads',
        layout: roadLayout,
        // Close in, a trunk road is nearly as wide as a motorway, so its green softens a little from zoom 13 to 16.
        paint: {
          'line-color': ['interpolate', ['linear'], ['zoom'],
            13, byKind(c.motorway, c.trunk, c.primary, c.secondary), 16, byKind(c.motorway, c.trunkNear, c.primary, c.secondary)] as unknown as ExpressionSpecification,
          'line-width': width(false),
        },
      },
      // From here on the last layer gets its room first: cities, motorway numbers, junctions, towns, other road numbers.
      {
        id: 'road-numbers',
        type: 'symbol',
        source: 'map',
        'source-layer': 'roads',
        minzoom: 9.5,
        filter: ['all', hasNumber, ['!', isMotorway], ['step', ['zoom'], ['==', ['get', 'k'], 'trunk'], 11.5, ['!=', ['get', 'k'], 'secondary'], 13, true]],
        layout: { ...numberLayout, 'symbol-spacing': 360, 'symbol-sort-key': byKind(0, 1, 2, 3), 'text-padding': 12 },
        paint: { 'text-color': byKind('#FFFFFF', '#FFFFFF', '#1B1E24', '#1B1E24') },
      },
      { id: 'towns', ...places, minzoom: 9, filter: ['!', isCity] },
      {
        id: 'junctions',
        type: 'symbol',
        source: 'junctions',
        minzoom: 9,
        layout: {
          'text-field': ['get', 'ref'],
          'text-font': FONT,
          'text-size': ['interpolate', ['linear'], ['zoom'], 9, 10.5, 13, 13.5],
          'icon-image': 'plate-junction',
          'icon-text-fit': 'both',
        },
        paint: { 'text-color': '#FFFFFF' },
      },
      {
        id: 'motorway-numbers',
        type: 'symbol',
        source: 'map',
        'source-layer': 'roads',
        minzoom: 7,
        filter: ['all', hasNumber, isMotorway],
        // Closer together far out, where a motorway crosses the screen quickly; from zoom 10 the junctions need the room.
        layout: { ...numberLayout, 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 9, 250, 10, 400], 'text-padding': 4 },
        paint: { 'text-color': '#FFFFFF' },
      },
      { id: 'cities', ...places, filter: isCity },
    ],
  };
}

/** The layer that signs go under: road numbers, junctions and town names get their room first. */
export const BELOW_LABELS = 'road-numbers';

/** The plates behind road and junction numbers; the map stretches them to fit the text. */
export function addPlates(map: Map): void {
  for (const [name, { fill, edge }] of Object.entries(PLATES)) {
    const square = name === 'junction';
    drawImage(
      map,
      `plate-${name}`,
      20,
      20,
      g => {
        roundedBox(g, 0.5, 0.5, 19, 19, square ? 1 : 3.5);
        g.fillStyle = fill;
        g.fill();
        g.lineWidth = 1;
        g.strokeStyle = edge;
        g.stroke();
      },
      { x: [6, 14], y: [6, 14], content: [4, 3, 16, 16] },
    );
  }
}
