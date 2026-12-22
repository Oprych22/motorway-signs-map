import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import type { Environment } from '../events/registry.ts';
import type { EventStore, Freshness, RoadEvent, SourceName } from '../events/types.ts';
import points from '../sources/weather-points.json' with { type: 'json' };
import { rawKey } from '../store/raw.ts';
import { unpackCapture } from '../store/capture.ts';
import type { RoadIndex } from '../traffic/roads.ts';
import { isShownFlood, type Outline, type OutlineCache, outlineOf } from './floods.ts';
import { readLimits } from './limits.ts';
import { nearestPoints } from './place.ts';
import { IN_FORCE_RULE, readIssues } from './read.ts';
import type { IssuesFile, WeatherPoint } from './types.ts';
import { readWeather } from './weather.ts';

export const ISSUES = 'live/issues.json';
const WEATHER_PREFIX = 'raw/weather/';
const DAY_MS = 86_400_000;
const FRESH_NAMES: SourceName[] = [
  'closures-planned', 'closures-unplanned', 'weather', 'floods', 'speed-limits-planned', 'speed-limits-unplanned',
];

/** `raw/weather/2026/12/17/`: the folder of one UTC day. */
const dayPrefix = (at: Date) => rawKey(at, WEATHER_PREFIX).replace(/[^/]+$/, '');

/** The newest raw weather answer: lists raw/weather/<today>/ then <yesterday>/; null when neither has one. */
export async function newestWeather(s3: S3Client, bucket: string, now: Date): Promise<unknown[] | null> {
  for (const day of [now, new Date(now.getTime() - DAY_MS)]) {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: dayPrefix(day) }));
    const key = (listed.Contents ?? []).flatMap(c => (c.Key?.endsWith('.json.gz') ? [c.Key] : [])).sort().at(-1);
    if (key === undefined) continue;
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return unpackCapture(await object.Body!.transformToByteArray()).pages;
  }
  return null;
}

/** Nearest weather point per stretch: the same for a network, so worked out once. */
const nearestFor = new WeakMap<RoadIndex, Map<string, number>>();
export function nearest(roads: RoadIndex): Map<string, number> {
  let found = nearestFor.get(roads);
  if (!found) nearestFor.set(roads, (found = nearestPoints(roads, points as [number, number][])));
  return found;
}

/** Flood areas read or fetched at once. */
const AT_ONCE = 8;
/** New flood areas fetched from the Environment Agency in one run, at most (each can take its 10 s timeout). */
const NEW_OUTLINES_A_RUN = 10;
/** No new fetch with less than this left of the Lambda's time: the run must still write its file. */
const SPARE_MS = 20_000;

/** `work` on every item, at most `atOnce` at a time. */
export async function inTurns<T>(items: T[], atOnce: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await work(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
}

/**
 * One run of the issues reader: read the whole current store, the newest weather and the flood outlines, and
 * write `live/issues.json`. A store error throws (SQS tries again); a weather answer that cannot be read or a flood
 * area that cannot be had does not stop the run. No version guard: every run reads everything, so the last write
 * is as good as any.
 */
export async function runIssues(d: {
  events: Pick<EventStore, 'readEvents' | 'readFreshness'>; weather(): Promise<unknown[] | null>;
  outlines: OutlineCache; fetchOutline(id: string): Promise<unknown>;
  /** The Lambda's time left; without it, as much as wanted. */
  timeLeftMs?: () => number;
  write(body: IssuesFile): Promise<void>; roads: RoadIndex; now: () => Date; env: Environment;
  closuresReplayOf?: string; log(line: object): void;
}): Promise<{ stretches: number; closed: number; unplaced: number }> {
  const now = d.now();
  const [planned, unplanned, floods, plannedLimits, limitsOnSigns] = await Promise.all(
    (['closures-planned', 'closures-unplanned', 'floods', 'speed-limits-planned', 'speed-limits-unplanned'] as const)
      .map(async s => [...(await d.events.readEvents(s)).values()]),
  );
  const fresh = new Map<SourceName, Freshness>();
  for (const name of FRESH_NAMES) {
    const f = await d.events.readFreshness(name);
    if (f) fresh.set(name, f);
  }

  let weather: WeatherPoint[] | null = null;
  const pages = await d.weather();
  if (pages) {
    try {
      weather = readWeather(pages);
    } catch (e) {
      d.log({ weather: e instanceof Error ? e.message : String(e) });
    }
  }

  // A surge of floods must not take the run past its time: a few at once, a few new areas a run, none when short of time.
  // Those left are "not drawn" until a later run (every 5 minutes) has them.
  const outlines = new Map<string, Outline | null>();
  let fetches = 0;
  const mayFetch = (): boolean => {
    if (fetches >= NEW_OUTLINES_A_RUN || (d.timeLeftMs?.() ?? Infinity) < SPARE_MS) return false;
    fetches += 1;
    return true;
  };
  const shown = floods!.filter(isShownFlood);
  await inTurns(shown, AT_ONCE, async flood => {
    outlines.set(flood.id, await outlineOf(flood.id, d.outlines, id => d.fetchOutline(id), now, mayFetch));
  });

  const { limits, notPlaced } = readLimits({ limits: [...plannedLimits!, ...limitsOnSigns!], fresh, roads: d.roads, now, env: d.env });
  if (Object.keys(notPlaced).length > 0) d.log({ limits: limits.size, notPlaced });

  // Many records share one description (a closure in several sections): logged once each, with how many.
  const unplaced = new Map<string, { unplaced: string; reason: string; records: number }>();
  const file = readIssues({
    closures: [...planned!, ...unplanned!], floods: floods!, weather, outlines, fresh, roads: d.roads,
    points: nearest(d.roads), now, env: d.env, rule: IN_FORCE_RULE, limits,
    ...(d.closuresReplayOf ? { closuresReplayOf: d.closuresReplayOf } : {}),
    onUnplaced: (e: RoadEvent, reason) => {
      const key = `${reason}|${e.title}`;
      const seen = unplaced.get(key);
      unplaced.set(key, { unplaced: e.title, reason, records: (seen?.records ?? 0) + 1 });
    },
  });
  for (const line of unplaced.values()) d.log(line);
  await d.write(file);
  return { stretches: file.stretches.length, closed: file.counts.closed, unplaced: file.unplaced };
}
