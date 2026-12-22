import { packHour } from '../src/history/replay.ts';
import type { AreasFile, DaysFile, Picture, ReplayHour, WeekFile } from '../src/history/types.ts';
import type { IssuesFile } from '../src/issues/types.ts';
import { filesWith, trafficFor, type Changes } from './recording.ts';
import { LIT } from './visit.ts';

/*
 * A made-up afternoon, in the files of the history jobs: 15 December 2026, the day of the capture, from 15:00 to 18:00. Nothing is
 * known from 16:20 to 16:40. The roads are those of the capture, until they clear at 17:00.
 */
const DATE = '2026-12-15';
const at = (time: string): string => `${DATE}T${time}:00.000Z`;
const HOURS = [15, 16, 17];
const HOUR_MS = 3_600_000;
/** What `LIT` says, and from when. The last is after the roads have cleared. */
export const SAID = { before: 'QUEUE, AHEAD', after: 'FOG', clear: 'ROAD CLEAR' };
const MOMENTS: [time: string, changes: Changes, clear: boolean][] = [
  ['15:00', { [LIT]: ['QUEUE', 'AHEAD'] }, false],
  ['15:30', { [LIT]: ['FOG'] }, false],
  ['16:00', { [LIT]: ['FOG'] }, false],
  ['17:00', { [LIT]: ['ROAD CLEAR'] }, true],
];

function picture(when: string, changes: Changes, o: { clear?: boolean; issues?: IssuesFile | null } = {}): { picture: Picture; facts: unknown } {
  const files = filesWith(changes, new Date(when));
  const read = { basedOn: when, readAt: when };
  const traffic = o.clear ? { ...read, stretches: [], holdUps: [], unread: 0, unplaced: 0 } : { ...trafficFor(files), ...read };
  return { picture: { at: when, signsFile: files.latest.signsFile, lit: files.latest.lit, traffic, issues: o.issues ?? null }, facts: files.facts };
}

const hourFile = (start: string, pictures: Picture[], known: ReplayHour['known'], recorded = false): [name: string, file: ReplayHour] =>
  [`replay/${start.slice(0, 10)}/${start.slice(11, 13)}.json`, packHour({ hour: start, rules: 'made up', recorded, pictures, known })];

/** Files by name, for `Site.history`. */
export function afternoon(): Record<string, unknown> {
  const made = MOMENTS.map(([time, changes, clear]) => picture(at(time), changes, { clear }));
  const quarters = Array.from({ length: 96 }, (_, i) => (i < 60 || i >= 72 ? null : i >= 68 ? 0 : 40));
  const days: DaysFile = { first: at('15:00'), last: at('18:00'), days: { [DATE]: quarters } };
  return {
    'days.json': days,
    ...Object.fromEntries(made.map(({ picture: p, facts }) => [p.signsFile, facts])),
    ...Object.fromEntries(HOURS.map(hour => hourFile(
      at(`${hour}:00`), made.map(m => m.picture).filter(p => new Date(p.at).getUTCHours() === hour),
      hour === 16 ? [[at('16:00'), at('16:20')], [at('16:40'), at('17:00')]] : [[at(`${hour}:00`), at(`${hour + 1}:00`)]],
    ))),
  };
}

/**
 * Two days in which every 5 minutes a tenth of the bands come or go and 4 signs in 10 say something else. On 18 December 2026
 * it was 28 of 512 bands, 66 at most, and 370 of 1,000 signs, most of them journey times. For the speed check.
 */
export function busyDays(issues: IssuesFile): Record<string, unknown> {
  const [first, hours] = [Date.parse(at('00:00')), 48];
  const iso = (ms: number): string => new Date(ms).toISOString();
  const { picture: whole, facts } = picture(at('00:00'), {}, { issues });
  const turned = (step: number): Picture => ({
    ...whole,
    lit: whole.lit.map((sign, i) => (i % 10 < 4 ? { ...sign, lines: [...sign.lines, String(step % 10)] } : sign)),
    traffic: { ...whole.traffic, stretches: whole.traffic.stretches.filter((_, i) => i % 20 !== step % 20) },
  });
  const states = Array.from({ length: 12 }, (_, step) => turned(step));
  const files = Array.from({ length: hours }, (_, hour) => {
    const start = first + hour * HOUR_MS;
    const pictures = Array.from({ length: 12 }, (_, i) => ({ ...states[i]!, at: iso(start + i * 300_000) }));
    return hourFile(iso(start), pictures, [[iso(start), iso(start + HOUR_MS)]], true);
  });
  const quarters = Array.from({ length: 96 }, () => 40);
  const days: DaysFile = { first: iso(first), last: iso(first + hours * HOUR_MS), days: { [DATE]: quarters, '2026-12-16': quarters } };
  return { 'days.json': days, [whole.signsFile]: facts, ...Object.fromEntries(files) };
}

const WORST = 'M25/anti-clockwise/J13-J12';
export const QUEUES = { worst: WORST, longest: at('15:30') };

/** Figures of 18 days: 30 stretches, the worst queued half of every known hour from 15:00 on. Sunday night is not known. */
export function figures(): { 'areas.json': AreasFile; 'week.json': WeekFile } {
  const ids = [WORST, 'M4/eastbound/J3-J2', ...Array.from({ length: 28 }, (_, i) => `M6/northbound/J${i + 1}-J${i + 2}`)];
  const week = (of: (hour: number, slot: number) => number): number[] => Array.from({ length: 168 }, (_, slot) => of(slot % 24, slot));
  const about = { generatedAt: new Date().toISOString(), since: DATE, days: 18 };
  return {
    'areas.json': {
      ...about, perWeek: true, recorded: true,
      areas: ids.map((stretch, i) => ({
        stretch, queuedMinutes: 900 - i * 20, slowMinutes: 75, timesQueued: 6.5, longestMinutes: 130, longestStart: at('15:30'), closedDays: i % 3,
      })),
    },
    'week.json': {
      ...about, notUsual: [], countedDays: week(() => 5), knownMinutes: week((_, slot) => (slot >= 164 ? 0 : 120)),
      stretches: Object.fromEntries(ids.map(id => [id, { minutes: week(hour => (hour >= 15 ? 60 : 0)), usualDays: week(() => 1) }])),
    },
  };
}
