import type { RunResult } from './collect.ts';

export const NAMESPACE = 'MotorwaySigns';

const londonClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const DAY_STARTS = 6 * 60;
const DAY_ENDS = 22 * 60;

/** Minutes since midnight on a clock in the UK, summer time included. */
function ukMinuteOfDay(at: Date): number {
  const [hour, minute] = londonClock.format(at).split(':').map(Number) as [number, number];
  return hour * 60 + minute;
}

/** 06:00 to 21:59 on a clock in the UK. */
export function isUkDaytime(at: Date): boolean {
  const minute = ukMinuteOfDay(at);
  return minute >= DAY_STARTS && minute < DAY_ENDS;
}

/** How much of the time since the last change was today, in the daytime: a quiet night is normal. */
function daytimeStaleMinutes(minutesSinceChange: number, at: Date): number {
  return isUkDaytime(at) ? Math.min(minutesSinceChange, ukMinuteOfDay(at) - DAY_STARTS) : 0;
}

/**
 * A log line CloudWatch turns into metrics by itself (embedded metric format). Staging and
 * production share the account, so the environment is what keeps their numbers apart.
 */
export function metricLine(r: RunResult, at: Date, environment: string): string {
  return JSON.stringify({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{
        Namespace: NAMESPACE,
        Dimensions: [['Environment']],
        Metrics: [
          { Name: 'SignCount', Unit: 'Count' },
          { Name: 'ChangedSigns', Unit: 'Count' },
          { Name: 'DaytimeStaleMinutes', Unit: 'None' },
        ],
      }],
    },
    Environment: environment,
    outcome: r.outcome,
    SignCount: r.signCount,
    ChangedSigns: r.changed,
    DaytimeStaleMinutes: daytimeStaleMinutes(r.minutesSinceChange, at),
  });
}

/** The traffic reader's line: how many lit signs it could not read, and how many with trouble it could not place. */
export function readerMetricLine(
  r: { outcome: string; unread: number; unplaced: number }, at: Date, environment: string,
): string {
  return JSON.stringify({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{
        Namespace: NAMESPACE,
        Dimensions: [['Environment']],
        Metrics: [{ Name: 'UnreadMessages', Unit: 'Count' }, { Name: 'UnplacedSigns', Unit: 'Count' }],
      }],
    },
    Environment: environment,
    outcome: r.outcome,
    UnreadMessages: r.unread,
    UnplacedSigns: r.unplaced,
  });
}

/** The issues reader's line: closed stretches, and closures in force or coming up that could not be placed. */
export function issuesMetricLine(r: { closed: number; unplaced: number }, at: Date, environment: string): string {
  return JSON.stringify({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{
        Namespace: NAMESPACE,
        Dimensions: [['Environment']],
        Metrics: [{ Name: 'IssuesUnplaced', Unit: 'Count' }, { Name: 'IssuesClosed', Unit: 'Count' }],
      }],
    },
    Environment: environment,
    IssuesUnplaced: r.unplaced,
    IssuesClosed: r.closed,
  });
}

/** The history job's line: hours written. An alarm watches for its absence. */
export function historyMetricLine(r: { hours: number }, at: Date, environment: string): string {
  return JSON.stringify({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{ Namespace: NAMESPACE, Dimensions: [['Environment']], Metrics: [{ Name: 'HistoryHours', Unit: 'Count' }] }],
    },
    Environment: environment,
    HistoryHours: r.hours,
  });
}

/** The nightly job's line: how many stretches it had figures for. */
export function nightlyMetricLine(r: { stretches: number }, at: Date, environment: string): string {
  return JSON.stringify({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{ Namespace: NAMESPACE, Dimensions: [['Environment']], Metrics: [{ Name: 'HistoryStretches', Unit: 'Count' }] }],
    },
    Environment: environment,
    HistoryStretches: r.stretches,
  });
}

/**
 * The roadworks publisher's line. How long Street Manager has been silent is only counted by day, and only once it has
 * sent something: before the subscription there is nothing to miss.
 */
export function roadworksMetricLine(r: { works: number; written: number; heardAt: string | null }, at: Date, environment: string): string {
  const silent = r.heardAt === null ? 0 : daytimeStaleMinutes((at.getTime() - Date.parse(r.heardAt)) / 60_000, at);
  return JSON.stringify({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{
        Namespace: NAMESPACE,
        Dimensions: [['Environment']],
        Metrics: [{ Name: 'RoadworksShown', Unit: 'Count' }, { Name: 'RoadworksSilentMinutes', Unit: 'None' }],
      }],
    },
    Environment: environment,
    RoadworksShown: r.works,
    RoadworksSilentMinutes: Math.round(silent),
    written: r.written,
  });
}
