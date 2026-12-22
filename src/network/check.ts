import type { Sign } from '../signs/types.ts';
import { kmBetween, type Point } from './geo.ts';
import { isJunction, isUnreadPlace, parsePlace, type Place } from './place.ts';
import type { Network, Stretch } from './types.ts';

const LONGEST_KM = 35;
const REVERSE_SHARE = 0.25;
const REVERSE_KM = 2;

interface Check { named: number; covered: number; gaps: string[]; suspicious: string[]; unread: string[] }

const idOf = (p: Place): string => `${p.road}/${p.direction}/${p.from}-${p.to}`;

/** Compare the network with what signs say exists, and look for stretches that cannot be right. */
export function checkNetwork(network: Network, signs: Sign[]): Check {
  const byId = new Map(network.stretches.map(s => [s.id, s]));
  const named = new Map<string, Named>();
  for (const sign of signs) {
    const place = parsePlace(sign.place);
    if (place && isJunction(place.from) && isJunction(place.to)) {
      const turned = { ...place, from: place.to, to: place.from };
      const want = place.isSpur && byId.has(idOf(turned)) ? turned : place;
      named.set(idOf(want), want);
    }
  }
  const missing = [...named].filter(([id]) => !byId.has(id));
  return {
    named: named.size,
    covered: named.size - missing.length,
    gaps: missing.map(([id, place]) => `${id}: ${whyMissing(network, place)}`).sort(),
    suspicious: network.stretches.flatMap(s => {
      const why = whySuspicious(network, s);
      return why ? [`${s.id}: ${why}`] : [];
    }).sort(),
    unread: [...new Set(signs.map(s => s.place).filter(isUnreadPlace))].sort(),
  };
}

type Named = Pick<Stretch, 'road' | 'direction' | 'from' | 'to'>;

const reverseOf = (network: Network, s: Named): Stretch | undefined =>
  network.stretches.find(o => o.road === s.road && o.from === s.to && o.to === s.from);

function whyMissing(network: Network, want: Named): string {
  const sameWay = network.stretches.filter(s => s.road === want.road && s.direction === want.direction);
  const between = junctionsBetween(sameWay, want);
  if (between) return `split on the map at ${between.join(', ')}`;
  const atOnePoint = sameWay.some(s => s.to === want.from && sameWay.some(o =>
    o.from === want.to && s.line.length > 0 && String(o.line[0]) === String(s.line.at(-1))));
  if (atOnePoint) return `${want.from} and ${want.to} are one point on the map in this direction`;
  if (reverseOf(network, want)) return 'only the opposite direction exists';
  const absent = [want.from, want.to].filter(j => !sameWay.some(s => s.from === j || s.to === j));
  if (absent.length) return `${absent.join(' and ')} not on the map in this direction`;
  return 'both junctions are on the map, but no road was traced from one to the other';
}

/** The junctions passed when up to four stretches in a row lead from one end to the other. */
function junctionsBetween(sameWay: Stretch[], want: Named): string[] | null {
  let paths: string[][] = [[want.from]];
  for (let step = 0; step < 4; step++) {
    paths = paths.flatMap(path => sameWay.filter(s => s.from === path.at(-1)).map(s => [...path, s.to]));
    const done = paths.find(path => path.at(-1) === want.to);
    if (done) return done.slice(1, -1);
  }
  return null;
}

function whySuspicious(network: Network, s: Stretch): string | null {
  if (s.km > LONGEST_KM) return `${s.km} km is longer than ${LONGEST_KM} km`;
  const reverse = reverseOf(network, s);
  if (!reverse) return null;
  const difference = Math.abs(s.km - reverse.km);
  const tooFar = difference > REVERSE_KM && difference > REVERSE_SHARE * Math.min(s.km, reverse.km);
  return tooFar ? `${s.km} km, but ${reverse.km} km the other way${exitsApart(s, reverse)}` : null;
}

/** The usual reason: a stretch runs from exit to exit, and the exits of the two directions lie apart. */
function exitsApart(s: Stretch, reverse: Stretch): string {
  const [start, end, backStart, backEnd] = [s.line[0], s.line.at(-1), reverse.line[0], reverse.line.at(-1)];
  if (!start || !end || !backStart || !backEnd) return '';
  const apart = (a: Point, b: Point) => kmBetween(a, b).toFixed(1);
  return `; the two directions' exits are ${apart(start, backEnd)} km apart at ${s.from} and ${apart(end, backStart)} km at ${s.to}`;
}
