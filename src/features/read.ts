import { bearing, kmBetween, nearestOn, type Point } from '../network/geo.ts';
import { OPPOSITE, parseDirection, parsePlace } from '../network/place.ts';
import type { Network, Stretch } from '../network/types.ts';
import { at, text } from '../shape.ts';
import type { FeatureKind, FeaturesFile, PhoneRow, RefugeRow } from './types.ts';

/** National Highways' word for each kind, as asked for and as found in the records. */
export const TYPES: Record<FeatureKind, string> = { refuge: 'emergencyArea', phone: 'emergencyTelephone' };
export const KINDS = Object.keys(TYPES) as FeatureKind[];

/** How near a motorway something must be to be on it. */
export const NEAR_KM = 0.05;
/** A phone this near a refuge area is part of it: close in their symbols would lie on each other. */
export const AT_REFUGE_KM = 0.02;

/** One record, read but not placed yet. */
export interface Found {
  at: Point;
  road: string;
  direction: string;
  place: string;
  /** On the main carriageway: not on a slip road, a roundabout or a link. */
  main: boolean;
  /** The letter of its marker post, `M25/5708B`, is that of the other carriageway. */
  doubted: boolean;
}

export type Dropped = 'unread' | 'out of service' | 'not on our roads' | 'other direction';
export type Counts = { records: number; kept: number; spots: number } & Partial<Record<Dropped, number>>;

/** Never seen yet. "In service and off network" is what every phone says. */
const OUT_OF_SERVICE = /\b(?:out of|not in|no longer in) (?:service|use)\b/i;

const DIRECTIONS: Record<string, string> = {
  northBound: 'northbound', southBound: 'southbound', eastBound: 'eastbound', westBound: 'westbound',
  clockwise: 'clockwise', anticlockwise: 'anti-clockwise',
};

/** The middle of what is drawn: a refuge area is a short line, the others are a point. */
function position(location: unknown): Point | undefined {
  const point = at(location, 'locPointLocation', 'pointByCoordinates', 'pointCoordinates');
  const line = text(at(location, 'locLinearLocation', 'gmlLineString', 'locGmlLineString', 'posList'));
  const numbers = line?.trim().split(/\s+/).map(Number) ?? [at(point, 'latitude'), at(point, 'longitude')];
  const middle = 2 * Math.floor(numbers.length / 4);
  const [lat, lon] = [numbers[middle], numbers[middle + 1]];
  return typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : undefined;
}

/** One record in our words; or why it is left out. */
export function readRecord(record: unknown, kind: FeatureKind): Found | Dropped {
  const location = at(record, 'locationReference');
  const where = at(location, 'locPointLocation') ?? at(location, 'locLinearLocation');
  const onRoad = at(location, 'locPointLocation', 'pointAlongLinearElement', 0)
    ?? at(location, 'locSingleRoadLinearLocation', 'linearWithinLinearElement', 0);
  const spot = position(location);
  const place = text(at(where, 'supplementaryPositionalDescription', 'locationDescription'))?.replace(/\s+/g, ' ').trim();
  const road = text(at(onRoad, 'linearElement', 'locLinearElementByCode', 'roadName'))?.replace('TOLL', 'Toll');
  const direction = DIRECTIONS[text(at(onRoad, 'directionAtPoint') ?? at(onRoad, 'directionOnLinearSection')) ?? ''];
  if (!spot || !place || !road || !direction || at(record, 'type') !== TYPES[kind]) return 'unread';

  if (at(record, 'validity', 'validityStatus') !== 'active' || OUT_OF_SERVICE.test(text(at(record, 'typeDescription')) ?? '')) return 'out of service';
  // The words are right where the two disagree: the spur to Gatwick goes east and west, its fields north and south.
  const said = parsePlace(place) ?? parseDirection(place);
  const type = text(at(onRoad, 'linearElement', 'locLinearElementByCode', 'linearElementByCodeExtensionG', 'linearElementType'));
  const carriageway = /^([ab])Carriageway$/.exec(type ?? '')?.[1]?.toUpperCase();
  const letter = /\/\d+([AB])\d*\b/.exec(text(at(record, 'description')) ?? '')?.[1];
  return {
    at: spot, road: said?.road ?? road, direction: said?.direction ?? direction, place,
    main: carriageway !== undefined, doubted: carriageway !== undefined && letter !== undefined && letter !== carriageway,
  };
}

/** Degrees that are well over NEAR_KM anywhere in England. */
const NEAR_LAT = 0.001;
const NEAR_LON = 0.002;

interface Spot { km: number; at: Point; heading: number }

/** The point of these stretches nearest to `p`, if within NEAR_KM, and the way the traffic goes there. */
function nearestRoad(p: Point, stretches: Stretch[]): Spot | undefined {
  let best: Spot | undefined;
  for (const { line } of stretches) {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      if (p[0] < Math.min(a[0], b[0]) - NEAR_LAT || p[0] > Math.max(a[0], b[0]) + NEAR_LAT) continue;
      if (p[1] < Math.min(a[1], b[1]) - NEAR_LON || p[1] > Math.max(a[1], b[1]) + NEAR_LON) continue;
      const near = nearestOn(p, a, b);
      if (near.km <= (best?.km ?? NEAR_KM)) best = { ...near, heading: bearing(a, b) };
    }
  }
  return best;
}

/** Five decimals are about a metre. */
const round = (n: number): number => Number(n.toFixed(5));

/** Everything of one kind in the downloaded pages. */
export function recordsIn(pages: unknown[]): unknown[] {
  return pages.flatMap(page => {
    const groups = at(page, 'D2Payload', 'limitOrFeature');
    if (!Array.isArray(groups)) throw new Error('A page has no list of limits or features');
    return groups.flatMap((group: unknown) => {
      const records = at(group, 'limitOrFeatureRecord');
      return Array.isArray(records) ? (records as unknown[]) : [];
    });
  });
}

/**
 * What is within 50 m of our motorways, on the carriageway it is said to be on. A refuge area or a phone of the main
 * carriageway is put at the point of the road beside it: the page draws it left of there, as it does the signs. One on a
 * slip road keeps its own place. Where the marker post names the other carriageway and that is the nearer one, the words are
 * wrong: it is left out, as a phone on the wrong side of a motorway is worse than none.
 */
export function buildFeatures(pages: Record<FeatureKind, unknown[]>, network: Network, read: string): { file: FeaturesFile; counts: Record<FeatureKind, Counts> } {
  const carriageways = Map.groupBy(network.stretches, s => `${s.road}/${s.direction}`);
  const kept: Record<FeatureKind, { at: Point; side: number; place: string; many: number; carriageway: string }[]> = { refuge: [], phone: [] };
  const counts = {} as Record<FeatureKind, Counts>;
  for (const kind of KINDS) {
    const records = recordsIn(pages[kind]);
    const count: Counts = (counts[kind] = { records: records.length, kept: 0, spots: 0 });
    const drop = (why: Dropped): void => void (count[why] = (count[why] ?? 0) + 1);
    const spots = new Map<string, (typeof kept)[FeatureKind][number]>();
    for (const record of records) {
      const found = readRecord(record, kind);
      if (typeof found === 'string') {
        drop(found);
        continue;
      }
      const road = nearestRoad(found.at, carriageways.get(`${found.road}/${found.direction}`) ?? []);
      if (!road) {
        drop(nearestRoad(found.at, network.stretches) ? 'other direction' : 'not on our roads');
        continue;
      }
      const other = found.doubted && nearestRoad(found.at, carriageways.get(`${found.road}/${OPPOSITE[found.direction]}`) ?? []);
      if (other && other.km < road.km) {
        drop('other direction');
        continue;
      }
      count.kept += 1;
      const spot = found.main ? road.at : found.at;
      const here: Point = [round(spot[0]), round(spot[1])];
      // The phones of a tunnel are all listed at its mouth.
      const same = spots.get(here.join());
      // Two refuge areas at one spot are one, listed twice.
      if (same) same.many += kind === 'phone' ? 1 : 0;
      else spots.set(here.join(), { at: here, side: Math.round((road.heading + 270) % 360) % 360, place: found.place, many: 1, carriageway: `${found.road}/${found.direction}/${found.main}` });
    }
    kept[kind] = [...spots.values()].sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : a.at[0] - b.at[0] || a.at[1] - b.at[1]));
    count.spots = kept[kind].length;
  }

  const places = [...new Set(KINDS.flatMap(kind => kept[kind].map(one => one.place)))].sort();
  const number = new Map(places.map((place, i) => [place, i]));
  const phonesAt = new Map<number, number[]>();
  kept.phone.forEach((phone, i) => {
    let best = { km: AT_REFUGE_KM, refuge: -1 };
    kept.refuge.forEach(({ at, carriageway }, refuge) => {
      const km = carriageway === phone.carriageway ? kmBetween(at, phone.at) : Infinity;
      if (km < best.km) best = { km, refuge };
    });
    if (best.refuge >= 0) phonesAt.set(best.refuge, [...(phonesAt.get(best.refuge) ?? []), i]);
  });
  const refuge = kept.refuge.map(({ at: [lat, lon], place, side }, i): RefugeRow => [lat, lon, number.get(place)!, side, ...(phonesAt.get(i) ?? [])]);
  const phone = kept.phone.map(({ at: [lat, lon], place, side, many }): PhoneRow =>
    (many > 1 ? [lat, lon, number.get(place)!, side, many] : [lat, lon, number.get(place)!, side]));
  return { file: { read, places, refuge, phone }, counts };
}
