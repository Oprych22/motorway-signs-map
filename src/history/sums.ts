import { nextDate, ukParts } from '../uk.ts';
import { HOUR_MS, type Span } from './hour.ts';
import type { AreasFile, StretchSums, WeekFile } from './types.ts';

/** The list covers this many days, or all there are until then. */
export const PERIOD_DAYS = 28;
/** Eight of each weekday. */
export const USUAL_DAYS = 56;
/** From this many days on figures are per week. */
const WEEK = 7;
/** Hours in a week. */
export const SLOTS = 168;
/** An hour with fewer known minutes does not count for "usual". */
export const ENOUGH_KNOWN = 45;
/** A queue shorter than this is not a "time queued", and does not make an hour one that queued. */
export const QUEUED_MS = 10 * 60_000;
/** Queues closer together than this are one. */
export const JOIN_MS = 15 * 60_000;

export interface Sums {
  /** The first UK date in the period of which anything is known. */
  since: string;
  /** Dates in the period of which anything is known. */
  days: number;
  knownMinutes: number[];
  /** How many days count for "usual", at most 8 for each hour. */
  countedDays: number[];
  /** Sorted by id; only those with something to say. */
  stretches: StretchSums[];
}

/** Bank holidays and 21 December to 3 January are not like other days. */
export function isUsualDay(date: string, bankHolidays: Set<string>): boolean {
  const day = date.slice(5);
  return day > '01-03' && day < '12-21' && !bankHolidays.has(date);
}

const week = (): number[] => Array<number>(SLOTS).fill(0);
export const minutesOf = (ms: number): number => Math.round(ms / 60_000);
const add = <K>(map: Map<K, number>, key: K, by: number): void => { map.set(key, (map.get(key) ?? 0) + by); };

/** The UK date of a moment and its hour of the week. The clocks change on the hour, so a UTC hour lies in one UK hour. */
function ukHours(): (ms: number) => { date: string; slot: number } {
  const seen = new Map<number, { date: string; slot: number }>();
  return ms => {
    const hour = Math.floor(ms / HOUR_MS);
    let found = seen.get(hour);
    if (!found) {
      const p = ukParts(new Date(hour * HOUR_MS));
      found = { date: p.date, slot: p.weekday * 24 + p.hour };
      seen.set(hour, found);
    }
    return found;
  };
}

interface Time { start: number; end: number; queued: number }

/** Queues joined over short breaks, but not over a break in an hour that is not known in full: it may have been longer, or none. */
function timesQueued(queues: { start: number; end: number }[], knownInFull: (hour: number) => boolean): Time[] {
  const times: Time[] = [];
  for (const { start, end } of [...queues].sort((a, b) => a.start - b.start)) {
    const last = times.at(-1);
    const joins = last && (start <= last.end || (start - last.end < JOIN_MS
      && knownInFull(Math.floor(last.end / HOUR_MS)) && knownInFull(Math.floor((start - 1) / HOUR_MS))));
    if (joins) {
      last.end = Math.max(last.end, end);
      last.queued += end - start;
    } else {
      times.push({ start, end, queued: end - start });
    }
  }
  return times.filter(t => t.queued >= QUEUED_MS);
}

/**
 * The sums of the nightly queries, in code: what the SQL is checked against. `today` is a UK date and is left out.
 * The spans are cut at each UTC hour, as the history job writes them.
 */
export function sumsInCode(i: {
  spans: Span[]; coverage: { hour: string; known_minutes: number }[]; bankHolidays: Set<string>; today: string;
}): Sums {
  const uk = ukHours();
  const inLast = (days: number) => (date: string): boolean => date >= nextDate(i.today, -days) && date < i.today;
  const [inPeriod, inUsual] = [inLast(PERIOD_DAYS), inLast(USUAL_DAYS)];

  const knownByHour = new Map<number, number>();
  const knownByDay = new Map<string, number>();
  const knownMinutes = week();
  const dates = new Set<string>();
  for (const { hour, known_minutes: known } of i.coverage) {
    const at = Date.parse(hour);
    const { date, slot } = uk(at);
    knownByHour.set(at / HOUR_MS, known);
    // The hour that comes twice in October is one hour of one day.
    if (inUsual(date) && isUsualDay(date, i.bankHolidays)) add(knownByDay, `${date} ${slot}`, known);
    if (!inPeriod(date) || known === 0) continue;
    dates.add(date);
    knownMinutes[slot]! += known;
  }
  const countedDays = week();
  const counted = new Set<string>();
  for (const [key, known] of knownByDay) {
    if (known < ENOUGH_KNOWN) continue;
    counted.add(key);
    countedDays[Number(key.slice(11))]! += 1;
  }

  const byStretch = Map.groupBy(i.spans, s => s.stretch);
  const stretches = [...byStretch].flatMap(([stretch, spans]): StretchSums[] => {
    let [queued, slow] = [0, 0];
    const bySlot = week();
    const byDay = new Map<string, number>();
    const closed = new Set<string>();
    const queues: { start: number; end: number }[] = [];
    for (const span of spans) {
      const [start, end] = [Date.parse(span.start), Date.parse(span.end)];
      const { date, slot } = uk(start);
      const key = `${date} ${slot}`;
      if (span.state === 'queue' && counted.has(key)) add(byDay, key, end - start);
      if (!inPeriod(date)) continue;
      if (span.state === 'closed') closed.add(date);
      if (span.state === 'slow') slow += end - start;
      if (span.state !== 'queue') continue;
      queued += end - start;
      bySlot[slot]! += end - start;
      queues.push({ start, end });
    }
    const usualDays = week();
    for (const [key, ms] of byDay) if (ms >= QUEUED_MS) usualDays[Number(key.slice(11))]! += 1;
    if (queued + slow + closed.size === 0 && usualDays.every(n => n === 0)) return [];
    const times = timesQueued(queues, hour => (knownByHour.get(hour) ?? 0) >= 60);
    const longest = times.reduce<Time | null>((best, t) => (best && best.queued >= t.queued ? best : t), null);
    return [{
      stretch, queuedMinutes: minutesOf(queued), slowMinutes: minutesOf(slow), timesQueued: times.length,
      longestMinutes: minutesOf(longest?.queued ?? 0), longestStart: longest ? new Date(longest.start).toISOString() : null,
      closedDays: closed.size, minutes: bySlot.map(minutesOf), usualDays,
    }];
  });
  return {
    since: [...dates].sort()[0] ?? i.today, days: dates.size, knownMinutes, countedDays,
    stretches: stretches.sort((a, b) => (a.stretch < b.stretch ? -1 : 1)),
  };
}

export function areasFile(s: Sums, now: Date, recorded = false): AreasFile {
  const perWeek = s.days >= WEEK;
  const scaled = (n: number): number => (perWeek ? (n * WEEK) / s.days : n);
  return {
    generatedAt: now.toISOString(), since: s.since, days: s.days, perWeek, recorded,
    areas: s.stretches.map(x => ({
      stretch: x.stretch, queuedMinutes: Math.round(scaled(x.queuedMinutes)), slowMinutes: Math.round(scaled(x.slowMinutes)),
      timesQueued: Math.round(scaled(x.timesQueued) * 10) / 10, longestMinutes: x.longestMinutes, longestStart: x.longestStart, closedDays: x.closedDays,
    })).filter(a => a.queuedMinutes > 0).sort((a, b) => b.queuedMinutes - a.queuedMinutes || (a.stretch < b.stretch ? -1 : 1)),
  };
}

export function weekFile(s: Sums, bankHolidays: Set<string>, now: Date): WeekFile {
  const today = ukParts(now).date;
  return {
    generatedAt: now.toISOString(), since: s.since, days: s.days,
    notUsual: Array.from({ length: 366 }, (_, n) => nextDate(today, n)).filter(date => !isUsualDay(date, bankHolidays)),
    countedDays: s.countedDays, knownMinutes: s.knownMinutes,
    stretches: Object.fromEntries(s.stretches
      .filter(x => [...x.minutes, ...x.usualDays].some(n => n > 0))
      .map(x => [x.stretch, { minutes: x.minutes, usualDays: x.usualDays }])),
  };
}
