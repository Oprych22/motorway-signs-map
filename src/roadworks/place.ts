import type { Point } from '../network/geo.ts';

/*
 * British National Grid to latitude and longitude, after Ordnance Survey's "A guide to coordinate systems in Great
 * Britain": back through the projection on the Airy ellipsoid, then the seven-parameter shift to WGS84. Good to about 5 m.
 */
const RAD = Math.PI / 180;
const AIRY = { a: 6_377_563.396, b: 6_356_256.909 };
const WGS84 = { a: 6_378_137, b: 6_356_752.314_245 };
const F0 = 0.999_601_271_7;
const LAT0 = 49 * RAD;
const LON0 = -2 * RAD;
const N0 = -100_000;
const E0 = 400_000;

const eccentricity = ({ a, b }: typeof AIRY): number => 1 - (b * b) / (a * a);

function arc(lat: number): number {
  const { a, b } = AIRY;
  const n = (a - b) / (a + b);
  const [d, s] = [lat - LAT0, lat + LAT0];
  return b * F0 * (
    (1 + n + 1.25 * n ** 2 + 1.25 * n ** 3) * d
    - (3 * n + 3 * n ** 2 + (21 / 8) * n ** 3) * Math.sin(d) * Math.cos(s)
    + ((15 / 8) * n ** 2 + (15 / 8) * n ** 3) * Math.sin(2 * d) * Math.cos(2 * s)
    - (35 / 24) * n ** 3 * Math.sin(3 * d) * Math.cos(3 * s));
}

function unproject(e: number, n: number): [lat: number, lon: number] {
  const { a } = AIRY;
  const e2 = eccentricity(AIRY);
  let lat = LAT0;
  do lat += (n - N0 - arc(lat)) / (a * F0); while (Math.abs(n - N0 - arc(lat)) >= 0.000_01);
  const nu = a * F0 / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const rho = a * F0 * (1 - e2) / (1 - e2 * Math.sin(lat) ** 2) ** 1.5;
  const eta2 = nu / rho - 1;
  const t = Math.tan(lat);
  const sec = 1 / Math.cos(lat);
  const d = e - E0;
  return [
    lat - (t / (2 * rho * nu)) * d ** 2 + (t / (24 * rho * nu ** 3)) * (5 + 3 * t ** 2 + eta2 - 9 * t ** 2 * eta2) * d ** 4
      - (t / (720 * rho * nu ** 5)) * (61 + 90 * t ** 2 + 45 * t ** 4) * d ** 6,
    LON0 + (sec / nu) * d - (sec / (6 * nu ** 3)) * (nu / rho + 2 * t ** 2) * d ** 3
      + (sec / (120 * nu ** 5)) * (5 + 28 * t ** 2 + 24 * t ** 4) * d ** 5
      - (sec / (5040 * nu ** 7)) * (61 + 662 * t ** 2 + 1320 * t ** 4 + 720 * t ** 6) * d ** 7,
  ];
}

const round = (degrees: number): number => Math.round(degrees * 1e5) / 1e5;

/** Metres east and north on the National Grid to degrees, to five decimals (a metre). */
export function fromGrid(east: number, north: number): Point {
  const [lat, lon] = unproject(east, north);
  const e2 = eccentricity(AIRY);
  const nu = AIRY.a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const [x, y, z] = [nu * Math.cos(lat) * Math.cos(lon), nu * Math.cos(lat) * Math.sin(lon), (1 - e2) * nu * Math.sin(lat)];
  const s = 1 - 20.4894e-6;
  const [rx, ry, rz] = [0.1502, 0.2470, 0.8421].map(seconds => (seconds / 3600) * RAD) as [number, number, number];
  const X = 446.448 + s * x - rz * y + ry * z;
  const Y = -125.157 + rz * x + s * y - rx * z;
  const Z = 542.060 - ry * x + rx * y + s * z;
  const E2 = eccentricity(WGS84);
  const p = Math.hypot(X, Y);
  let to = Math.atan2(Z, p * (1 - E2));
  for (let i = 0; i < 6; i++) to = Math.atan2(Z + E2 * (WGS84.a / Math.sqrt(1 - E2 * Math.sin(to) ** 2)) * Math.sin(to), p);
  return [round(to / RAD), round(Math.atan2(Y, X) / RAD)];
}

type Metres = [east: number, north: number];

/** Halfway along a line. */
function halfway(line: Metres[]): Metres {
  const lengths = line.slice(1).map((to, i) => Math.hypot(to[0] - line[i]![0], to[1] - line[i]![1]));
  let left = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (length > 0 && left <= length) {
      const [a, b] = [line[i]!, line[i + 1]!];
      return [a[0] + (b[0] - a[0]) * (left / length), a[1] + (b[1] - a[1]) * (left / length)];
    }
    left -= length;
  }
  return line[0]!;
}

/** The middle of the box around an area: good enough for a mark on a street. */
function boxMiddle(ring: Metres[]): Metres {
  const middle = (values: number[]): number => (Math.min(...values) + Math.max(...values)) / 2;
  return [middle(ring.map(at => at[0])), middle(ring.map(at => at[1]))];
}

/** Where to put the mark for `POINT(…)`, `LINESTRING(…)` or `POLYGON((…))`; null when it is none of these, or not in Great Britain. */
export function placeOf(shape: string): Point | null {
  const [, kind, inside] = /^\s*(POINT|LINESTRING|POLYGON)\s*\((.*)\)\s*$/is.exec(shape) ?? [];
  if (!kind || !inside) return null;
  // Of an area only the outer edge, which comes first.
  const outer = inside.replace(/^\s*\(/, '').split(')')[0]!;
  const points = outer.split(',').map(pair => pair.trim().split(/\s+/).map(Number)) as Metres[];
  if (points.some(at => at.length < 2 || !at.slice(0, 2).every(Number.isFinite))) return null;
  const [east, north] = kind.toUpperCase() === 'POINT' ? points[0]! : kind.toUpperCase() === 'POLYGON' ? boxMiddle(points) : halfway(points);
  if (east <= 0 || east >= 700_000 || north <= 0 || north >= 1_300_000) return null;
  return fromGrid(east, north);
}
