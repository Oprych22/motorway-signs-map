import type { Feature, LineString } from 'geojson';
import type { GeoJSONSource, Map } from 'maplibre-gl';
import { putData } from './draw.ts';
import type { BandProperties } from './traffic.ts'; // types only

export type Band = Feature<LineString, BandProperties>;
type Keyed = Feature<LineString, BandProperties & { key: string }>;

/** One step of playing (replay.ts's TICK), so that each change has just ended when the next begins. */
export const MELT_MS = 250;

interface Melting {
  /** What the source holds: the bands of now, and those on their way out. */
  held: Keyed[];
  now: Set<string>;
  /** How much of a band is drawn, 0 to 1. Kept for good: without a state a band is whole, also one that has just gone. */
  levels: globalThis.Map<string, number>;
  running: boolean;
}

/** By source: a new style has new ones, and starts afresh. */
const melting = new WeakMap<GeoJSONSource, Melting>();

/** A band that looks different is another band: a queue melts into slow traffic. */
const keyed = (band: Band): Keyed => {
  const { id, trouble, stale } = band.properties;
  const key = [id, trouble, stale, band.geometry.coordinates[0]!.join()].join('|');
  return { ...band, properties: { ...band.properties, key } };
};

/**
 * Shows these bands. With `melt`, those that are new come in and those that are gone go out over MELT_MS, and what stays
 * does not move. Nothing is made up between two pictures: for a moment both can be seen. The layers of the source must
 * draw at the feature state `shown`, and its `promoteId` must be `key`.
 */
export function meltTo(map: Map, id: string, bands: Band[], melt: boolean): void {
  const source = map.getSource<GeoJSONSource>(id);
  if (!source) return;
  const before = melting.get(source);
  const m: Melting = before ?? { held: [], now: new Set(), levels: new globalThis.Map<string, number>(), running: false };
  melting.set(source, m);
  const smooth = melt && before !== undefined;
  const level = (key: string, to: number): void => {
    if (m.levels.get(key) === to) return;
    m.levels.set(key, to);
    map.setFeatureState({ source: id, id: key }, { shown: to });
  };

  const next = bands.map(keyed);
  const isHeld = new Set(m.held.map(({ properties }) => properties.key));
  m.now = new Set(next.map(({ properties }) => properties.key));
  const leaving = m.held.filter(({ properties: { key } }) => !m.now.has(key) && (m.levels.get(key) ?? 1) > 0);
  if (smooth) {
    for (const key of m.now) if (!isHeld.has(key)) level(key, 0); // before the map has it, or it would flash
    m.held = [...leaving, ...next];
  } else {
    for (const { properties } of leaving) level(properties.key, 0);
    for (const key of m.now) level(key, 1);
    m.held = next;
  }
  const given = putData(map, id, { type: 'FeatureCollection', features: m.held });

  const unfinished = (): string[] =>
    m.held.map(({ properties }) => properties.key).filter(key => (m.levels.get(key) ?? 1) !== (m.now.has(key) ? 1 : 0));
  if (m.running || unfinished().length === 0) return;
  m.running = true;
  let last = 0;
  const frame = (): void => {
    const keys = melting.get(source) === m && map.getSource(id) === source ? unfinished() : [];
    if (keys.length === 0) {
      m.running = false;
      return;
    }
    const at = performance.now();
    const step = (at - last) / MELT_MS;
    last = at;
    for (const key of keys) {
      const from = m.levels.get(key) ?? 1;
      level(key, m.now.has(key) ? Math.min(1, from + step) : Math.max(0, from - step));
    }
    requestAnimationFrame(frame);
  };
  // The map cuts the new bands first; what goes waits for what comes.
  const start = (): void => {
    last = performance.now();
    requestAnimationFrame(frame);
  };
  given.then(start, start);
}
