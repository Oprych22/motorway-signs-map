import { isNamedAfter } from '../network/place.ts';
import type { Stretch } from '../network/types.ts';
import type { RoadIndex } from './roads.ts';
import type { JourneyTime } from './types.ts';

/** Below this average a stretch counts as slow. Stage 4 replaces it with "slower than usual for this hour". */
export const SLOW_MPH = 40;
const MOST_KM = 60;
/** Signs give whole minutes; under this, the rounding alone moves the speed by more than 10%. */
export const MIN_MINUTES = 5;
const MILES_PER_KM = 0.621371;

/** One part of the road a journey-time sign times: from where the sign stands (or the last target) to the end of the last stretch. */
export interface TimedPart { stretches: string[]; km: number; minutes: number; mph: number; at: string; sign: string }

/** Whether a stretch ends at the target: its junction on this road, or a road it is named after. */
function endsAt(s: Stretch, to: string): boolean {
  if (/^J\d+[A-Z]?$/.test(to)) return s.to === to;
  if (/ J\d/.test(to)) {
    const [road, junction] = to.split(' ');
    return road === s.road && s.to === junction;
  }
  return !/^J/.test(s.to) && to.split('/').some(road => isNamedAfter(s.to, road));
}

/** The parts of the road a journey-time sign times, each with its own speed. */
export function timedParts(
  sign: { id: string; setAt: string }, at: { stretch: Stretch; km: number }, times: JourneyTime[], roads: RoadIndex,
): TimedPart[] {
  const parts: TimedPart[] = [];
  let s: Stretch | null = at.stretch;
  let km = at.stretch.km - at.km;
  let walked: string[] = [at.stretch.id];
  let last = { km: 0, minutes: 0 };
  for (const time of times) {
    while (s && !endsAt(s, time.to) && km < MOST_KM) {
      s = roads.after(s.id);
      if (s) {
        walked.push(s.id);
        km += s.km;
      }
    }
    if (!s || km >= MOST_KM) break;
    const total = time.miles !== undefined ? time.miles / MILES_PER_KM : km;
    const part = { km: total - last.km, minutes: time.minutes - last.minutes };
    if (part.km > 0 && part.minutes >= MIN_MINUTES) {
      parts.push({
        stretches: walked, km: part.km, minutes: part.minutes,
        mph: Math.round((part.km * MILES_PER_KM) / (part.minutes / 60)), at: sign.setAt, sign: sign.id,
      });
    }
    last = { km: total, minutes: time.minutes };
    walked = [];
    s = roads.after(s.id);
    if (s) {
      walked.push(s.id);
      km += s.km;
    }
  }
  return parts;
}

/** Per stretch, the shortest part covering it (newest `at` on a tie). */
export function speedsByStretch(parts: TimedPart[]): Map<string, { mph: number; at: string }> {
  const best = new Map<string, TimedPart>();
  for (const part of parts) {
    for (const id of part.stretches) {
      const was = best.get(id);
      if (!was || part.km < was.km || (part.km === was.km && part.at > was.at)) best.set(id, part);
    }
  }
  return new Map([...best].map(([id, p]) => [id, { mph: p.mph, at: p.at }]));
}
