import type { Environment } from '../events/registry.ts';
import type { RoadIndex } from '../traffic/roads.ts';
import type { LiveFiles } from '../traffic/run.ts';
import { HOUR_MS, readHour, type HourRead, type RawHour } from './hour.ts';
import type { DaysFile } from './types.ts';

export type { DaysFile };
export const DAYS = 'history/days.json';
const QUARTERS = 96;
/** More hours than this could run out of the Lambda's time. */
const MOST_HOURS = 6;
const TRIES = 5;

/** The UTC date and hour, as they stand in the keys. */
const nameOf = (hour: Date): { date: string; hh: string } => ({ date: hour.toISOString().slice(0, 10), hh: hour.toISOString().slice(11, 13) });

/** The hours an event asks for: from `from` up to, not with, `to`. Without either, this hour and the one before. */
export function hoursOf(event: { from?: string; to?: string }, now: Date): Date[] {
  if (event.from === undefined && event.to === undefined) {
    const hour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
    return [new Date(hour - HOUR_MS), new Date(hour)];
  }
  const [from, to] = [Date.parse(event.from ?? ''), Date.parse(event.to ?? '')];
  const count = (to - from) / HOUR_MS;
  if (from % HOUR_MS !== 0 || !Number.isInteger(count) || count < 1 || count > MOST_HOURS) {
    throw new Error(`from and to must be 1 to ${MOST_HOURS} whole hours apart: ${event.from} to ${event.to}`);
  }
  return Array.from({ length: count }, (_, i) => new Date(from + i * HOUR_MS));
}

/** The days with these hours put in; null when there is nothing to write down. */
function withHours(before: DaysFile | null, hours: { hour: Date; read: HourRead }[]): DaysFile | null {
  const days = { ...before?.days };
  let [first, last] = [before?.first, before?.last];
  for (const { hour, read } of hours) {
    const { date, hh } = nameOf(hour);
    const known = read.replay.known;
    if (known.length === 0 && !days[date]) continue;
    const quarters = [...(days[date] ?? Array<null>(QUARTERS).fill(null))];
    quarters.splice(Number(hh) * 4, 4, ...read.queued);
    days[date] = quarters;
    const [from, to] = [known[0]?.[0], known.at(-1)?.[1]];
    if (from !== undefined && (first === undefined || from < first)) first = from;
    if (to !== undefined && (last === undefined || to > last)) last = to;
  }
  return first === undefined || last === undefined ? null : { first, last, days };
}

/** Puts the hours into days.json over the version read; another run may be doing the same. */
async function writeDays(files: LiveFiles, hours: { hour: Date; read: HourRead }[]): Promise<void> {
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    const found = await files.readVersioned(DAYS);
    const next = withHours((found?.body ?? null) as DaysFile | null, hours);
    if (!next || await files.write(DAYS, next, 'public, max-age=60', found?.version ?? null)) return;
  }
  throw new Error(`${DAYS} changed under the history job ${TRIES} times`);
}

/**
 * Makes each hour again in full from its raw files and writes it over what was there: the replay file for the page,
 * the rows for Athena, then the days. Nothing is remembered between runs, so running an hour twice does no harm.
 */
export async function runHistory(d: {
  hours: Date[]; now: Date; read(hour: Date): Promise<RawHour>; files: LiveFiles; putRows(key: string, rows: object[]): Promise<void>;
  roads: RoadIndex; env: Environment; recorded: boolean; closuresReplayOf?: string;
}): Promise<{ hours: number; last: string | null }> {
  const done: { hour: Date; read: HourRead }[] = [];
  const written = new Set<string>();
  for (const hour of d.hours) {
    const read = readHour(await d.read(hour), {
      now: d.now, roads: d.roads, env: d.env, recorded: d.recorded, ...(d.closuresReplayOf ? { closuresReplayOf: d.closuresReplayOf } : {}),
    });
    const { date, hh } = nameOf(hour);
    for (const { file, signs } of read.facts) {
      if (written.has(file)) continue;
      await d.files.write(`history/${file}`, signs, 'public, max-age=31536000, immutable');
      written.add(file);
    }
    const recent = d.now.getTime() - hour.getTime() < 2 * HOUR_MS;
    await d.files.write(`history/replay/${date}/${hh}.json`, read.replay, `public, max-age=${recent ? 60 : 3600}`);
    await d.putRows(`history/spans/day=${date}/${hh}.json.gz`, read.spans);
    await d.putRows(`history/coverage/day=${date}/${hh}.json.gz`, [{ hour: hour.toISOString(), known_minutes: read.knownMinutes }]);
    done.push({ hour, read });
  }
  await writeDays(d.files, done);
  const last = done.flatMap(h => h.read.replay.known.map(([, to]) => to)).sort().at(-1) ?? null;
  return { hours: done.length, last };
}
