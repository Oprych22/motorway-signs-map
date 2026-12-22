import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { write } from '../../scripts/build-features.ts';
import type { FeaturesFile } from '../../src/features/types.ts';
import { nearestOn } from '../../src/network/geo.ts';
import { loadNetwork } from '../../src/traffic/roads.ts';

const content = readFileSync(new URL('../../data/road-features.json', import.meta.url), 'utf8');
const file = JSON.parse(content) as FeaturesFile;
const KB = 1000;
const YEAR = 365 * 86_400_000;

test('it is written by the script, not by hand', () => {
  expect(write(file)).toBe(content);
});

test('it is small: the page reads it whole', () => {
  // 68 KB on 2026-12-19. The spec allows 200.
  expect(gzipSync(content).length).toBeLessThan(100 * KB);
});

test('National Highways was asked less than a year ago', () => {
  expect(Date.now() - Date.parse(file.read), 'RUNBOOK.md, "Road features", says how to read it again').toBeLessThan(YEAR);
});

test('most of what the motorways have is there', () => {
  expect(file.refuge.length).toBeGreaterThan(400);
  expect(file.phone.length).toBeGreaterThan(4500);
});

test('five decimals, a place for each, and all within 50 m of a motorway', () => {
  const lines = loadNetwork(new URL('../../data/network.json.gz', import.meta.url)).stretches.map(s => s.line);
  const near = (lat: number, lon: number): boolean => lines.some(line => line.some((b, i) => {
    const a = line[i - 1];
    if (!a || lat < Math.min(a[0], b[0]) - 0.001 || lat > Math.max(a[0], b[0]) + 0.001 || lon < Math.min(a[1], b[1]) - 0.002 || lon > Math.max(a[1], b[1]) + 0.002) return false;
    return nearestOn([lat, lon], a, b).km < 0.051;
  }));
  const wrong = [...file.refuge, ...file.phone].filter(([lat, lon, place]) =>
    Number(lat.toFixed(5)) !== lat || Number(lon.toFixed(5)) !== lon || !file.places[place] || !near(lat, lon));
  expect(wrong).toEqual([]);
});

test('a refuge area names phones that are there, and no phone belongs to two', () => {
  const paired = file.refuge.flatMap(([, , , , ...phones]) => phones);
  expect(paired.length).toBeGreaterThan(150);
  expect(new Set(paired).size).toBe(paired.length);
  expect(paired.every(i => file.phone[i])).toBe(true);
});

test('the link given as an example opens something', () => {
  for (const path of ['DESIGN.md', 'web/src/link.ts']) {
    const [, lat, lon] = /`(?:#feature=)?phone\/([\d.]+)\/(-?[\d.]+)`/.exec(readFileSync(path, 'utf8'))!;
    expect(file.phone.some(one => one[0] === Number(lat) && one[1] === Number(lon)), path).toBe(true);
  }
});

test('no two of a kind at one spot, as a link names them by it', () => {
  for (const kind of ['refuge', 'phone'] as const) {
    const spots = file[kind].map(([lat, lon]) => `${lat},${lon}`);
    expect(new Set(spots).size).toBe(spots.length);
  }
});
