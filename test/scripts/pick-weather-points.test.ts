import { expect, test } from 'vitest';
import { distanceKm, pickPoints, SPACING_KM } from '../../scripts/pick-weather-points.ts';
import { parsePages } from '../../src/signs/parse.ts';
import points from '../../src/sources/weather-points.json';
import { loadFixture } from '../fixtures/load.ts';

const signs = parsePages(loadFixture());

test('distanceKm: a degree is 111.2 km north, and half that east at 60 degrees', () => {
  expect(distanceKm([52, -1], [53, -1])).toBeCloseTo(111.2, 1);
  expect(distanceKm([60, -1], [60, 0])).toBeCloseTo(55.6, 1);
});

test('gives the same points whatever the order of the signs', () => {
  const picked = pickPoints(signs, 30);
  expect(pickPoints([...signs].reverse(), 30)).toEqual(picked);
  expect(pickPoints([...signs].sort((a, b) => a.lon - b.lon), 30)).toEqual(picked);
});

test.each([10, SPACING_KM, 60])('at %d km, points are apart and every sign is near one', km => {
  const picked = pickPoints(signs, km);
  picked.forEach((a, i) => {
    for (const b of picked.slice(i + 1)) expect(distanceKm(a, b)).toBeGreaterThanOrEqual(km);
  });
  const furthest = Math.max(...signs.map(s => Math.min(...picked.map(p => distanceKm([s.lat, s.lon], p)))));
  expect(furthest).toBeLessThanOrEqual(km);
});

test('the committed points are 80 to 120 and come from the script', () => {
  expect(points.length).toBeGreaterThanOrEqual(80);
  expect(points.length).toBeLessThanOrEqual(120);
  expect(points).toEqual(pickPoints(signs, SPACING_KM));
});
