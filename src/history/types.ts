import type { IssuesFile } from '../issues/types.ts';
import type { LatestFile } from '../live/files.ts';
import type { StretchTraffic, TrafficFile } from '../traffic/types.ts';

/** Everything the map shows at one moment. Signs and stretches are sorted by id. */
export interface Picture {
  at: string;
  /** `signs-1a2b3c4d5e6f.json`: what does not change from minute to minute. */
  signsFile: string;
  lit: LatestFile['lit'];
  traffic: TrafficFile;
  issues: IssuesFile | null;
}

export interface Changed<T> { set: T[]; gone: string[] }

/** What changed at one moment; a part that stayed the same is left out. */
export interface Step {
  at: string;
  signsFile?: string;
  lit?: Changed<LatestFile['lit'][number]>;
  traffic?: Omit<TrafficFile, 'stretches'> & { stretches: Changed<StretchTraffic> };
  issues?: IssuesFile | null;
}

/** `history/replay/2026-12-18/17.json`: one UTC hour that can be read without any other. */
export interface ReplayHour {
  /** ISO, the start of the hour. */
  hour: string;
  /** Version of the reading rules it was made with. */
  rules: string;
  /** True when the signs were a replayed capture, not the live feed. */
  recorded: boolean;
  /** Null when nothing is known of the hour. */
  start: Picture | null;
  steps: Step[];
  /** The parts of the hour in which the signs were being looked at. */
  known: [from: string, to: string][];
}

/** `history/days.json`: how far the history reaches, and the most stretches queueing at once in each quarter of an hour. */
export interface DaysFile {
  first: string;
  last: string;
  /** By UTC date, 96 quarters; null where nothing is known. */
  days: Record<string, (number | null)[]>;
}

export interface StretchSums {
  stretch: string;
  queuedMinutes: number;
  slowMinutes: number;
  timesQueued: number;
  /** Minutes queued in the longest time queued, short breaks not counted, so never more than `queuedMinutes`. */
  longestMinutes: number;
  longestStart: string | null;
  closedDays: number;
  /** 168 numbers, Monday 00:00 first, UK time: minutes queued in the period. */
  minutes: number[];
  /** The same hours: on how many of the counted days it queued 10 minutes or more. */
  usualDays: number[];
}

/** `history/areas.json`: the ranking. Minutes and times are per week when `perWeek`; the longest and the closed days never are. */
export interface AreasFile {
  generatedAt: string;
  since: string;
  days: number;
  perWeek: boolean;
  /** Made from recorded signs: the page has to say so. */
  recorded: boolean;
  areas: Omit<StretchSums, 'minutes' | 'usualDays'>[];
}

/** `history/week.json`: the week grids. A stretch that is not in it did not queue. */
export interface WeekFile {
  generatedAt: string;
  since: string;
  days: number;
  /** Dates from today to a year on for which "usual" says nothing. */
  notUsual: string[];
  countedDays: number[];
  knownMinutes: number[];
  stretches: Record<string, { minutes: number[]; usualDays: number[] }>;
}
