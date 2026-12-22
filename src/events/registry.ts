import { checkWeather } from '../sources/weather.ts';
import { parseClosures } from './parse/closures.ts';
import { parseFloods } from './parse/floods.ts';
import { parseHolidays } from './parse/holidays.ts';
import { parseLimits } from './parse/limits.ts';
import { parseTfl } from './parse/tfl.ts';
import { parseWarnings } from './parse/warnings.ts';
import type { Freshness, SourceDefinition, SourceName } from './types.ts';

/** Planned closures overrun: this long after the end, signs that say closed may still mean it. */
export const OVERRUN_MS = 3 * 3_600_000;

export type Environment = 'staging' | 'production';

interface Timing {
  /** An EventBridge Scheduler expression, in UTC. */
  schedule: string;
  /** Without a good answer for longer than this, the source is late. Leaves room for a few failed runs. */
  overdueAfterMinutes: number;
}

interface RegisteredSource {
  definition: SourceDefinition;
  timing: Timing;
  /** Only where staging runs at another pace. */
  stagingTiming?: Timing;
}

/**
 * Every source besides the signs. Those of National Highways share 3 calls in any minute (src/sources/turns.ts), so no two
 * of them run in one, or they would wait for each other: unplanned closures in the odd minutes, unplanned speed limits in
 * the even ones but :30 and :44, which are for the planned lists.
 */
export const SOURCES: Record<SourceName, RegisteredSource> = {
  'closures-unplanned': {
    definition: { name: 'closures-unplanned', minEvents: 0, parse: parseClosures('closures-unplanned') },
    timing: { schedule: 'cron(1/2 * * * ? *)', overdueAfterMinutes: 15 },
  },
  'closures-planned': {
    definition: { name: 'closures-planned', minEvents: 50, parse: parseClosures('closures-planned'), keepGoneMs: OVERRUN_MS },
    timing: { schedule: 'cron(30 * * * ? *)', overdueAfterMinutes: 150 },
  },
  'speed-limits-unplanned': {
    definition: { name: 'speed-limits-unplanned', minEvents: 0, parse: parseLimits('speed-limits-unplanned') },
    timing: {
      schedule: 'cron(0,2,4,6,8,10,12,14,16,18,20,22,24,26,28,32,34,36,38,40,42,46,48,50,52,54,56,58 * * * ? *)',
      overdueAfterMinutes: 15,
    },
  },
  'speed-limits-planned': {
    // 41 in force on 2026-12-19. Most stay for months, so nearly none means that the feed has changed.
    definition: { name: 'speed-limits-planned', minEvents: 5, parse: parseLimits('speed-limits-planned') },
    timing: { schedule: 'cron(44 * * * ? *)', overdueAfterMinutes: 150 },
  },
  weather: {
    definition: { name: 'weather', minEvents: 0, check: checkWeather, parse: null },
    // Not on the hour: Open-Meteo is so busy then that calls ran past their 10 s and staging's weather went late
    // (2026-12-16, 15:00 and 18:00 UTC); at other minutes it answers in under a second.
    timing: { schedule: 'cron(7/30 * * * ? *)', overdueAfterMinutes: 100 },
    // Open-Meteo counts every point as a call towards a daily limit, so staging asks less often.
    stagingTiming: { schedule: 'cron(7 0/3 * * ? *)', overdueAfterMinutes: 400 },
  },
  warnings: {
    definition: { name: 'warnings', minEvents: 0, parse: parseWarnings },
    timing: { schedule: 'cron(0/10 * * * ? *)', overdueAfterMinutes: 45 },
  },
  floods: {
    definition: { name: 'floods', minEvents: 0, parse: parseFloods },
    timing: { schedule: 'cron(0/15 * * * ? *)', overdueAfterMinutes: 60 },
  },
  tfl: {
    definition: { name: 'tfl', minEvents: 1, parse: parseTfl },
    timing: { schedule: 'cron(0/5 * * * ? *)', overdueAfterMinutes: 30 },
  },
  holidays: {
    definition: { name: 'holidays', minEvents: 8, parse: parseHolidays },
    timing: { schedule: 'cron(0 4 * * ? *)', overdueAfterMinutes: 50 * 60 },
  },
};

export const SOURCE_NAMES = Object.keys(SOURCES) as SourceName[];

export const isSourceName = (name: string): name is SourceName => Object.hasOwn(SOURCES, name);

export function timing(name: SourceName, env: Environment): Timing {
  const { timing: normal, stagingTiming } = SOURCES[name];
  return env === 'staging' ? stagingTiming ?? normal : normal;
}

/** The wanted sources that have been without a good answer for too long, or never had one. */
export function overdue(
  now: Date, wanted: SourceName[], fresh: Map<SourceName, Freshness>, env: Environment,
): SourceName[] {
  return wanted.filter(name => {
    const okAt = fresh.get(name)?.okAt;
    if (okAt === undefined) return true;
    const minutes = (now.getTime() - Date.parse(okAt)) / 60_000;
    // Written so that a time that cannot be read counts as late.
    return !(minutes <= timing(name, env).overdueAfterMinutes);
  });
}
