export type Point = [lat: number, lon: number];

const KM_PER_DEGREE = 111.195;
const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Kilometres east and north from `a` to `b`. Flat-earth sums are exact enough over the length of a road. */
function offset(a: Point, b: Point): [east: number, north: number] {
  return [(b[1] - a[1]) * KM_PER_DEGREE * Math.cos(radians((a[0] + b[0]) / 2)), (b[0] - a[0]) * KM_PER_DEGREE];
}

export function kmBetween(a: Point, b: Point): number {
  return Math.hypot(...offset(a, b));
}

/** Compass bearing from `a` to `b` in degrees, 0 is north. */
export function bearing(a: Point, b: Point): number {
  const [east, north] = offset(a, b);
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

/** The angle between two bearings, 0 to 180. */
export function turn(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The point of the segment `a` to `b` nearest to `p`. */
export function nearestOn(p: Point, a: Point, b: Point): { km: number; at: Point } {
  const [bx, by] = offset(a, b);
  const [px, py] = offset(a, p);
  const length = bx * bx + by * by;
  const share = length === 0 ? 0 : Math.min(1, Math.max(0, (px * bx + py * by) / length));
  const at: Point = [a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1])];
  return { km: kmBetween(p, at), at };
}

/** Douglas-Peucker: the fewest points whose line stays within `km` of the original. */
export function simplify(line: Point[], km: number): Point[] {
  if (line.length < 3) return line;
  const first = line[0]!;
  const last = line.at(-1)!;
  let far = { i: 0, km: 0 };
  for (let i = 1; i < line.length - 1; i++) {
    const off = nearestOn(line[i]!, first, last).km;
    if (off > far.km) far = { i, km: off };
  }
  if (far.km <= km) return [first, last];
  return [...simplify(line.slice(0, far.i + 1), km).slice(0, -1), ...simplify(line.slice(far.i), km)];
}
