import { asked } from './closures.ts';
import { nhPages } from './nh.ts';
import type { SnapshotSource } from './source.ts';

const LIMITS = 'https://api.data.nationalhighways.co.uk/sma/v1.0/speedManagedAreas';
/** On 2026-12-19 some had been on for over 7 hours; a day of them was 483 records, one page. */
const UNPLANNED_HOURS = 24;

/** As for closures: what is set on signs "ends" 15 minutes after its start, so the question has to reach back. */
function unplannedSince(now: Date): string {
  const from = asked(now.getTime() - UNPLANNED_HOURS * 3_600_000);
  return `${LIMITS}?speedRestrictionType=unplanned&startDateTime=${from}&endDateTime=${asked(now.getTime())}`;
}

/**
 * National Highways' temporary speed limits of one type, 1 page each on 2026-12-19. Never more than 3 and no retries:
 * closures and limits share 3 calls in any minute (turns.ts).
 */
export function limitsSource(o: {
  type: 'planned' | 'unplanned';
  getKey: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => Date;
}): SnapshotSource {
  const { type, now = () => new Date(), ...access } = o;
  return nhPages({
    ...access,
    start: type === 'planned' ? `${LIMITS}?speedRestrictionType=planned` : () => unplannedSince(now()),
    maxPages: 3,
    retries: 0,
  });
}
