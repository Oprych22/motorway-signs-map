import type { WeekFile } from '../../src/history/types.ts'; // types only
import type { Trouble } from '../../src/traffic/types.ts'; // types only
import { ukParts } from '../../src/uk.ts';

const SLOTS = 168;
/** Fewer days than this say nothing about what is usual. */
const ENOUGH_DAYS = 4;
const TOO_OLD_MS = 3 * 24 * 3_600_000;
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const isWeek = (value: unknown): boolean => Array.isArray(value) && value.length === SLOTS && value.every(Number.isFinite);
const isTime = (value: unknown): boolean => typeof value === 'string' && !Number.isNaN(Date.parse(value));

export function readWeek(content: unknown): WeekFile {
  const file = (content ?? {}) as Partial<WeekFile>;
  const good = isTime(file.generatedAt) && isWeek(file.knownMinutes) && isWeek(file.countedDays) && Array.isArray(file.notUsual) &&
    typeof file.stretches === 'object' && file.stretches !== null && Object.values(file.stretches).every(s => isWeek(s?.minutes) && isWeek(s.usualDays));
  if (!good) throw new Error('week.json does not have the shape it should');
  return file as WeekFile;
}

/**
 * Whether what a stretch does now is what it does at this hour of the week, with the count behind it; null when there is
 * nothing to say. Slow traffic is not queueing, as in the counts. Only for what is true now: not for old traffic.
 */
export function usualLine(week: WeekFile, stretch: string, trouble: Trouble | null, now: Date): string | null {
  const { date, weekday, hour } = ukParts(now);
  if (trouble === 'closed' || week.notUsual.includes(date) || now.getTime() - Date.parse(week.generatedAt) > TOO_OLD_MS) return null;
  const slot = weekday * 24 + hour;
  const counted = week.countedDays[slot] ?? 0;
  const queued = week.stretches[stretch]?.usualDays[slot] ?? 0;
  if (counted < ENOUGH_DAYS) return null;
  const day = DAYS[weekday]!;
  const at = `at ${String(hour).padStart(2, '0')}:00`;
  const count = `queued on ${queued} of the last ${counted}`;
  if (trouble === 'queue') return queued * 2 < counted ? `Busier than usual: ${count} ${day}s ${at}` : `Usual for a ${day} ${at}: ${count}`;
  return queued * 2 > counted ? `Quieter than usual: ${count} ${day}s ${at}` : null;
}
