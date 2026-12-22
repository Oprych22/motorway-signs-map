/** What stands beside the motorways and never changes from one minute to the next. */
export type FeatureKind = 'refuge' | 'phone';

/**
 * One place: latitude, longitude, the number of its words in `places`, and the compass direction from the road
 * to it (left of travel, as the sign markers). `many`: how many phones are listed at that very spot, when more than one.
 * `phones`: the numbers in `phone` of those that stand at a refuge area.
 */
export type RefugeRow = [lat: number, lon: number, place: number, side: number, ...phones: number[]];
export type PhoneRow = [lat: number, lon: number, place: number, side: number, many?: number];

/** data/road-features.json, made by scripts/build-features.ts. */
export interface FeaturesFile {
  /** The day it was read from National Highways: `2026-12-19`. */
  read: string;
  /** National Highways' words for where things are: "M6 northbound between J37 and J38". */
  places: string[];
  refuge: RefugeRow[];
  phone: PhoneRow[];
}
