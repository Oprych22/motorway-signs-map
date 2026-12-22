/**
 * Chooses where to ask for the weather: places of signs, spread evenly, so that every sign has a
 * forecast from nearby. Writes src/sources/weather-points.json from the signs fixture.
 *
 *   npx tsx scripts/pick-weather-points.ts
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parsePages } from '../src/signs/parse.ts';
import type { Sign } from '../src/signs/types.ts';
import { loadFixture } from '../test/fixtures/load.ts';

type Point = [lat: number, lon: number];

/** Gives 95 points. Open-Meteo counts each point as a call, and allows 10,000 a day. */
export const SPACING_KM = 20;

const EARTH_RADIUS_KM = 6371;

export function distanceKm([lat1, lon1]: readonly [number, number], [lat2, lon2]: readonly [number, number]): number {
  const rad = Math.PI / 180;
  const h = Math.sin((lat2 - lat1) * rad / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/**
 * Goes through the signs from south to north and takes each one that has no point within
 * `spacingKm` yet. So points are at least that far apart, and every sign is at most that far from one.
 */
export function pickPoints(signs: Sign[], spacingKm: number): Point[] {
  const places = signs.map((s): Point => [s.lat, s.lon]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const picked: Point[] = [];
  for (const place of places) {
    if (picked.every(p => distanceKm(p, place) >= spacingKm)) picked.push(place);
  }
  return picked;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const points = pickPoints(parsePages(loadFixture()), SPACING_KM);
  const file = new URL('../src/sources/weather-points.json', import.meta.url);
  writeFileSync(file, `[\n${points.map(p => `  ${JSON.stringify(p)}`).join(',\n')}\n]\n`);
  console.log(`Wrote ${points.length} points, ${SPACING_KM} km apart or more`);
}
