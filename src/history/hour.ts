import { SOURCES, type Environment } from '../events/registry.ts';
import type { Freshness, RoadEvent } from '../events/types.ts';
import type { Outline } from '../issues/floods.ts';
import { rememberPlaces } from '../issues/places.ts';
import { IN_FORCE_RULE, readIssues } from '../issues/read.ts';
import { nearest } from '../issues/run.ts';
import type { IssuesFile, WeatherPoint } from '../issues/types.ts';
import { readWeather } from '../issues/weather.ts';
import { liveFiles, type LatestFile, type SignFacts } from '../live/files.ts';
import type { Sign } from '../signs/types.ts';
import { readMessage } from '../traffic/kinds.ts';
import { readTraffic } from '../traffic/read.ts';
import type { RoadIndex } from '../traffic/roads.ts';
import type { Kind, TrafficFile, Trouble } from '../traffic/types.ts';
import { packHour } from './replay.ts';
import type { Picture, ReplayHour } from './types.ts';

/**
 * Version of the reading rules, written into every hour file. Raise it to the day's date when a rule changes what is
 * read from a sign or a closure, then make the past again (RUNBOOK).
 */
export const RULES = '2026-12-22';

export const HOUR_MS = 3_600_000;
const QUARTER_MS = HOUR_MS / 4;
/** The collector looks every minute; from this long after its last good look nothing is known. */
export const GOOD_FOR_MS = 5 * 60_000;

/** The sources that replay shows. */
export const SHOWN_SOURCES = ['closures-planned', 'closures-unplanned', 'floods', 'weather'] as const;
export type ShownSource = (typeof SHOWN_SOURCES)[number];

/** Everything kept about one UTC hour, oldest first in every list. */
export interface RawHour {
  hour: Date;
  /** The newest snapshot before the hour, then those in it. */
  signs: { at: Date; signs: Sign[] }[];
  /** In the hour and the 5 minutes before it. */
  checks: Date[];
  /** The newest answer before the hour, then those in it. */
  sources: Partial<Record<ShownSource, { at: Date; pages: unknown[] }[]>>;
  outlines: Map<string, Outline | null>;
}

/** One stretch in one state, cut at the hour and where nothing is known: a row for Athena. */
export interface Span {
  stretch: string;
  state: Trouble;
  source: 'signs' | 'closures';
  cause: Kind | 'speed' | 'closures';
  start: string;
  end: string;
}

export interface HourRead {
  replay: ReplayHour;
  facts: { file: string; signs: SignFacts[] }[];
  spans: Span[];
  knownMinutes: number;
  /** The most stretches queueing at once in each quarter; null where nothing is known. */
  queued: (number | null)[];
}

type Piece = [from: number, to: number];

/** The times in which the signs were being looked at, joined into pieces and cut to [from, to]. */
function knownPieces(looks: number[], from: number, to: number): Piece[] {
  const pieces: Piece[] = [];
  for (const look of looks.sort((a, b) => a - b)) {
    const [start, end] = [Math.max(look, from), Math.min(look + GOOD_FOR_MS, to)];
    if (end <= start) continue;
    const last = pieces.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else pieces.push([start, end]);
  }
  return pieces;
}

/** The newest at or before `at`. */
const newest = <T extends { at: Date }>(list: T[], at: number): T | undefined => list.findLast(x => x.at.getTime() <= at);

/** What gives each troubled stretch its state: the first sign, by id, that reports it, or only journey times. */
function causes(traffic: TrafficFile, lit: LatestFile['lit']): Map<string, { state: Trouble; cause: Span['cause'] }> {
  const lines = new Map(lit.map(s => [s.id, s.lines]));
  return new Map(traffic.stretches.flatMap(s => {
    if (!s.trouble) return [];
    const reading = [...s.here, ...s.named].sort().map(id => readMessage(lines.get(id) ?? [])).find(r => r.trouble === s.trouble);
    return [[s.id, { state: s.trouble, cause: reading?.kind ?? 'speed' }] as const];
  }));
}

/** Joins what holds from moment to moment into spans; `end` closes those open when a known piece ends. */
function spanMaker(source: Span['source']) {
  const spans: Span[] = [];
  const open = new Map<string, Span>();
  const close = (at: number, keep: (s: Span) => boolean = () => false): void => {
    for (const [id, s] of open) {
      if (keep(s)) continue;
      s.end = new Date(at).toISOString();
      if (s.end > s.start) spans.push(s);
      open.delete(id);
    }
  };
  return {
    spans,
    end: (at: number): void => close(at),
    now(at: number, states: Map<string, { state: Trouble; cause: Span['cause'] }>): void {
      close(at, s => states.get(s.stretch)?.state === s.state && states.get(s.stretch)?.cause === s.cause);
      for (const [stretch, state] of states) {
        if (!open.has(stretch)) open.set(stretch, { stretch, ...state, source, start: new Date(at).toISOString(), end: '' });
      }
    },
  };
}

/** The answers of one source that can be read, as live: what live refuses leaves the last good one standing. */
function readable<T>(answers: { at: Date; pages: unknown[] }[] | undefined, read: (pages: unknown[]) => T): { at: Date; read: T }[] {
  return (answers ?? []).flatMap(({ at, pages }) => {
    try {
      return [{ at, read: read(pages) }];
    } catch {
      return [];
    }
  });
}

const eventsOf = (name: Exclude<ShownSource, 'weather'>) => (pages: unknown[]): RoadEvent[] => {
  const { check, parse, minEvents } = SOURCES[name].definition;
  check?.(pages);
  const events = parse!(pages);
  if (events.length < minEvents) throw new Error(`Only ${events.length} events`);
  // A repeated id is one event, the later one; in the order of the live store.
  return [...new Map(events.map(e => [e.id, e])).values()].sort((a, b) => (a.id < b.id ? -1 : 1));
};

/** One hour, read with the code of the live map. Pure: the same hour read twice gives the same. */
export function readHour(
  raw: RawHour, o: { now: Date; roads: RoadIndex; env: Environment; recorded: boolean; closuresReplayOf?: string },
): HourRead {
  const from = raw.hour.getTime();
  const to = Math.min(from + HOUR_MS, o.now.getTime());
  const first = raw.signs[0]?.at.getTime() ?? Infinity;
  const looks = [...raw.checks, ...raw.signs.map(s => s.at)].map(d => d.getTime());
  // Looks from before the first snapshot show nothing.
  const pieces = knownPieces(looks, Math.max(from, first), to);

  const events = {
    'closures-planned': readable(raw.sources['closures-planned'], eventsOf('closures-planned')),
    'closures-unplanned': readable(raw.sources['closures-unplanned'], eventsOf('closures-unplanned')),
    floods: readable(raw.sources.floods, eventsOf('floods')),
  };
  const weather = readable(raw.sources.weather, readWeather);
  const places = rememberPlaces(o.roads);
  const nearestPoint = nearest(o.roads);
  const issuesAt = (at: number): IssuesFile => {
    const by = (name: keyof typeof events): RoadEvent[] => newest(events[name], at)?.read ?? [];
    const forecasts: WeatherPoint[] | null = newest(weather, at)?.read ?? null;
    const fresh = new Map(SHOWN_SOURCES.flatMap(source => {
      const found = source === 'weather' ? newest(weather, at) : newest(events[source], at);
      const freshness: Freshness | null = found ? { source, okAt: found.at.toISOString(), eventCount: 0 } : null;
      return freshness ? [[source, freshness] as const] : [];
    }));
    return readIssues({
      closures: [...by('closures-planned'), ...by('closures-unplanned')], floods: by('floods'), weather: forecasts,
      outlines: raw.outlines, fresh, roads: o.roads, points: nearestPoint, now: new Date(at), env: o.env, rule: IN_FORCE_RULE, places,
      ...(o.closuresReplayOf ? { closuresReplayOf: o.closuresReplayOf } : {}),
    });
  };

  const facts = new Map<string, SignFacts[]>();
  const read = new Map<number, Omit<Picture, 'at' | 'issues'> & { states: ReturnType<typeof causes>; queues: number }>();
  const signsAt = (at: number) => {
    const snapshot = newest(raw.signs, at)!;
    const key = snapshot.at.getTime();
    let found = read.get(key);
    if (!found) {
      const iso = snapshot.at.toISOString();
      const { latest, facts: signs } = liveFiles(snapshot.signs, { checkedAt: iso, changedAt: iso, recorded: o.recorded });
      const traffic = readTraffic(latest, signs, o.roads, snapshot.at);
      facts.set(latest.signsFile, signs);
      found = {
        signsFile: latest.signsFile, lit: latest.lit, traffic, states: causes(traffic, latest.lit),
        queues: traffic.stretches.filter(s => s.trouble === 'queue').length,
      };
      read.set(key, found);
    }
    return found;
  };

  const bySigns = spanMaker('signs');
  const byClosures = spanMaker('closures');
  const pictures: Picture[] = [];
  const queued: (number | null)[] = [null, null, null, null];
  for (const [start, end] of pieces) {
    const quarters = [0, 1, 2, 3].map(i => from + i * QUARTER_MS);
    const snapshots = raw.signs.map(s => s.at.getTime());
    const moments = [...new Set([start, ...[...quarters, ...snapshots].filter(t => t > start && t < end)])].sort((a, b) => a - b);
    let issues = issuesAt(start);
    for (const [i, at] of moments.entries()) {
      if (at !== start && quarters.includes(at)) issues = issuesAt(at);
      const { signsFile, lit, traffic, states, queues } = signsAt(at);
      pictures.push({ at: new Date(at).toISOString(), signsFile, lit, traffic, issues });
      bySigns.now(at, states);
      byClosures.now(at, new Map(issues.stretches.filter(s => s.worst === 'closed').map(s => [s.id, { state: 'closed', cause: 'closures' }])));
      // A moment lasts until the next one, and quarters are moments themselves, so it lies in one quarter.
      const quarter = Math.floor((at - from) / QUARTER_MS);
      if ((moments[i + 1] ?? end) > at) queued[quarter] = Math.max(queued[quarter] ?? 0, queues);
    }
    bySigns.end(end);
    byClosures.end(end);
  }

  const order = (a: Span, b: Span): number => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.stretch < b.stretch ? -1 : 1);
  return {
    replay: packHour({
      hour: raw.hour.toISOString(), rules: RULES, recorded: o.recorded, pictures,
      known: pieces.map(([a, b]) => [new Date(a).toISOString(), new Date(b).toISOString()]),
    }),
    facts: [...facts].map(([file, signs]) => ({ file, signs })),
    spans: [...bySigns.spans, ...byClosures.spans].sort(order),
    knownMinutes: Math.round(pieces.reduce((sum, [a, b]) => sum + b - a, 0) / 60_000),
    queued,
  };
}
