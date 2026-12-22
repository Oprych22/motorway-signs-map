/**
 * Writes data/stretches.json from data/network.json.gz: one line for each stretch, in the direction of travel, for
 * the page to paint trouble on by stretch id. Simplified to 10 m, so it is small enough to load after the map.
 *
 * Usage: npx tsx scripts/build-stretches.ts (again after every new network)
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { FeatureCollection, LineString } from 'geojson';
import { simplify } from '../src/network/geo.ts';

export { simplify };
import type { Network } from '../src/network/types.ts';
import { loadNetwork } from '../src/traffic/roads.ts';

const TOLERANCE_KM = 0.01;

const round = (n: number): number => Number(n.toFixed(5));

export function stretchLines(network: Network): FeatureCollection<LineString, { id: string }> {
  return {
    type: 'FeatureCollection',
    features: [...network.stretches].sort((a, b) => (a.id < b.id ? -1 : 1)).map(s => ({
      type: 'Feature',
      properties: { id: s.id },
      geometry: { type: 'LineString', coordinates: simplify(s.line, TOLERANCE_KM).map(([lat, lon]) => [round(lon), round(lat)]) },
    })),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const network = loadNetwork(new URL('../data/network.json.gz', import.meta.url));
  const file = new URL('../data/stretches.json', import.meta.url);
  writeFileSync(file, JSON.stringify(stretchLines(network)));
  console.log(`${network.stretches.length} stretches written to data/stretches.json`);
}
