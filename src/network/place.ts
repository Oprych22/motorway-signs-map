/** A roads with junction numbers like a motorway's, which their signs use. The same list is in tools/roads/extract.py. */
export const NUMBERED_A_ROADS: readonly string[] = ['A14'];

const ROAD = String.raw`(M\d+(?: Toll)?|A\d+\(M\)|(?:${NUMBERED_A_ROADS.join('|')})(?![\w(]))`;
/** Junctions in parts with a letter each that are one place: signs name any, and each carriageway of the map has only some. */
const ONE_JUNCTION: Record<string, readonly string[]> = { A14: ['J24', 'J24A', 'J24B'] };

/** Whether two numbers on `road` are the same junction. */
export const isSameJunction = (road: string, a: string, b: string): boolean =>
  a === b || (ONE_JUNCTION[road]?.includes(a) === true && ONE_JUNCTION[road].includes(b));

const WORD = String.raw`((?:north|south|east|west)bound|(?:anti-)?clockwise)\b`;
const PLACE = new RegExp(`^${ROAD}( spur(?: \\(.+?\\))?)? ${WORD}.*? between (.+?) and (.+)$`);
const DIRECTION = new RegExp(`^${ROAD}(?! Toll| spur)\\b.*? ${WORD}`);
const BETWEEN = new RegExp(`^${ROAD} .*\\bbetween .+ and `);

/** `J29a` and `J9 after services` give `J29A` and `J9`; any other end (`M6 Toll`) stays as written. */
function readEnd(text: string): string {
  const junction = /^J(\d+[A-Z]?)\b/i.exec(text);
  return junction ? `J${junction[1]!.toUpperCase()}` : text.trim();
}

/** True for `J41`, false for an end named after a road. */
export const isJunction = (end: string): boolean => /^J\d+[A-Z]?$/.test(end);

/** Whether an end is named after this road: `M1/A14` is, for the M1. */
export const isNamedAfter = (end: string, road: string): boolean => end.split(/[^A-Z0-9()]+/).includes(road);

export const OPPOSITE: Record<string, string> = {
  northbound: 'southbound', southbound: 'northbound', eastbound: 'westbound', westbound: 'eastbound',
  clockwise: 'anti-clockwise', 'anti-clockwise': 'clockwise',
};

export interface Place {
  road: string;
  direction: string;
  from: string;
  to: string;
  /** On a side road, where signs do not always name the ends in the direction of travel. */
  isSpur?: boolean;
}

/**
 * Read where a sign stands from National Highways' description. Null unless it is on a motorway's
 * main carriageway between two places.
 */
export function parsePlace(place: string): Place | null {
  const found = PLACE.exec(place);
  if (!found) return null;
  const [, road, spur, direction, from, to] = found;
  // A spur's sign writes `M23 J9`, with the road before the junction.
  const [a, b] = [from!, to!].map(end => readEnd(end.startsWith(`${road} J`) ? end.slice(road!.length + 1) : end));
  return { road: road!, direction: direction!, from: a!, to: b!, ...(spur ? { isSpur: true } : {}) };
}

/** A text about a place between two others that `parsePlace` should read, but cannot. */
export const isUnreadPlace = (place: string): boolean => BETWEEN.test(place) && !parsePlace(place);

/** The road and direction in any text that begins with a motorway, such as `M48 J1 westbound access from A403`. */
export function parseDirection(place: string): { road: string; direction: string } | null {
  const found = DIRECTION.exec(place);
  return found && { road: found[1]!, direction: found[2]! };
}
