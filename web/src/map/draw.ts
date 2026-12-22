import type { FeatureCollection } from 'geojson';
import type { GeoJSONSource, Map } from 'maplibre-gl';

/** What each source was last given. A new style has new sources, so they begin empty here too. */
const given = new WeakMap<GeoJSONSource, string>();

/**
 * Gives a source its features, unless it has the very same: the map cuts and draws all of them again each time, and most
 * new pictures of the roads differ only in their times. Resolves when the map has taken them in.
 */
export function putData(map: Map, id: string, features: FeatureCollection): Promise<void> {
  const source = map.getSource<GeoJSONSource>(id);
  if (!source) return Promise.resolve();
  const content = JSON.stringify(features);
  if (given.get(source) === content) return Promise.resolve();
  given.set(source, content);
  return source.setData(features);
}
