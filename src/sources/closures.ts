import { nhPages } from './nh.ts';
import type { SnapshotSource } from './source.ts';

const CLOSURES = 'https://api.data.nationalhighways.co.uk/roads/v2.0/closures';
/** On 2026-12-19 some were still active after 10 hours; a day of them was 237 records, one page. */
const UNPLANNED_HOURS = 24;

/** The way National Highways writes times in a question: UTC (seen in winter only), without a zone. */
export const asked = (at: number): string => new Date(at).toISOString().slice(0, 19);

/**
 * Closures set on signs all have an end 15 minutes after their start, so without a window reaching back the answer
 * is nearly always empty, whatever is closed.
 */
function unplannedSince(now: Date): string {
  const from = asked(now.getTime() - UNPLANNED_HOURS * 3_600_000);
  return `${CLOSURES}?closureType=unplanned&startDateTime=${from}&endDateTime=${asked(now.getTime())}`;
}

/**
 * National Highways closures of one type. Planned ones were 2 pages on 2026-12-15, unplanned ones 1.
 * Never more than 3 and no retries: closures and limits share 3 calls in any minute (turns.ts).
 */
export function closuresSource(o: {
  type: 'planned' | 'unplanned';
  getKey: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => Date;
}): SnapshotSource {
  const { type, now = () => new Date(), ...access } = o;
  return nhPages({
    ...access,
    start: type === 'planned' ? `${CLOSURES}?closureType=planned` : () => unplannedSince(now()),
    maxPages: 3,
    retries: 0,
  });
}
