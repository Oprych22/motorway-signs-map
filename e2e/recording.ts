import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseClosures } from '../src/events/parse/closures.ts';
import { parseFloods } from '../src/events/parse/floods.ts';
import { parseLimits } from '../src/events/parse/limits.ts';
import { readOutline } from '../src/issues/floods.ts';
import { readLimits } from '../src/issues/limits.ts';
import { nearestPoints } from '../src/issues/place.ts';
import { IN_FORCE_RULE, readIssues } from '../src/issues/read.ts';
import type { Issue, IssuesFile, SpeedLimit, StretchIssues, Weather } from '../src/issues/types.ts';
import { readWeather } from '../src/issues/weather.ts';
import { liveFiles, type LatestFile, type SignFacts } from '../src/live/files.ts';
import { parsePages } from '../src/signs/parse.ts';
import type { Sign } from '../src/signs/types.ts';
import { readTraffic } from '../src/traffic/read.ts';
import { shiftClosures } from '../src/sources/shift-closures.ts';
import { shiftLimits } from '../src/sources/shift-limits.ts';
import points from '../src/sources/weather-points.json' with { type: 'json' };
import { indexRoads, loadNetwork, type RoadIndex } from '../src/traffic/roads.ts';
import type { TrafficFile } from '../src/traffic/types.ts';

const capture = new URL('../test/fixtures/signs-2026-12-15.json.gz', import.meta.url);

/** The signs of the saved capture, the same that staging replays. */
export const signs: readonly Sign[] = parsePages(JSON.parse(gunzipSync(readFileSync(capture)).toString('utf8')) as unknown[]);

/** New words for some signs. An empty list makes one go dark, and null takes it out of the feed. */
export type Changes = Record<string, string[] | null>;

/** The two live files as the collector would write them now, with the capture's words or others. */
export function filesWith(changes: Changes, at = new Date()): { latest: LatestFile; facts: SignFacts[] } {
  const now = at.toISOString();
  const said = signs.flatMap(sign => {
    const lines = changes[sign.id];
    if (lines === null) return [];
    return [lines === undefined ? sign : { ...sign, lines, type: 'instructionOrMessage', setAt: now }];
  });
  return liveFiles(said, { checkedAt: now, changedAt: now, recorded: true });
}

export function signById(id: string): Sign {
  const sign = signs.find(one => one.id === id);
  if (!sign) throw new Error(`${id} is not in the capture`);
  return sign;
}

let roads: RoadIndex | undefined;
const network = (): RoadIndex => (roads ??= indexRoads(loadNetwork(new URL('../data/network.json.gz', import.meta.url))));

/** The evening the saved weather is fresh for, with overnight closures in force. */
export const EVENING = new Date('2026-12-17T22:10:00Z');

/**
 * What the issues reader would write at `at` from the saved closures (moved onto that night, as staging's replay
 * moves them), floods, weather and speed limits.
 */
export function savedIssues(at = EVENING): IssuesFile {
  const fixture = (name: string) => new URL(`../test/fixtures/${name}`, import.meta.url);
  const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(fixture(name))).toString('utf8')) as unknown;
  const closures = gz('closures-2026-12-15.json.gz') as { planned: unknown[]; unplanned: unknown[] };
  const capturedAt = new Date('2026-12-15T14:55:00Z');
  const saved = gz('speed-limits-2026-12-19.json.gz') as { fetchedAt: string; planned: unknown[]; unplannedFetchedAt: string; unplanned: unknown[] };
  const justRead = (source: 'speed-limits-planned' | 'speed-limits-unplanned') => [source, { source, okAt: at.toISOString(), eventCount: 1 }] as const;
  const { limits } = readLimits({
    limits: [
      ...parseLimits('speed-limits-planned')(shiftLimits(saved.planned, new Date(saved.fetchedAt), at)),
      ...parseLimits('speed-limits-unplanned')(shiftLimits(saved.unplanned, new Date(saved.unplannedFetchedAt), at)),
    ],
    fresh: new Map([justRead('speed-limits-planned'), justRead('speed-limits-unplanned')]), roads: network(), now: at, env: 'staging',
  });
  return readIssues({
    closures: [
      ...parseClosures('closures-planned')(shiftClosures(closures.planned, capturedAt, at)),
      ...parseClosures('closures-unplanned')(shiftClosures(closures.unplanned, capturedAt, at)),
    ],
    floods: parseFloods([JSON.parse(readFileSync(fixture('floods.json'), 'utf8'))]),
    weather: readWeather((gz('weather.json.gz') as { pages: unknown[] }).pages),
    outlines: new Map([['031WAF114', readOutline(gz('flood-area.json.gz'))]]),
    fresh: new Map(), roads: network(), points: nearestPoints(network(), points as [number, number][]), now: at, env: 'staging',
    rule: IN_FORCE_RULE, closuresReplayOf: '2026-12-15', limits,
  });
}

/**
 * The only signs that name the hold-ups at M6 J18 in the capture. They had been left on for 6 and 21 days, so the
 * reader rightly says nothing of them; the tests need two hold-ups side by side, so here they count as just set.
 * So does the only sign that names a closure, M4 J11-J12: beside signs that a test sets today it would be a week old.
 */
const JUST_SET = new Set(['M56/8269A', 'M602/6052B', 'M4/2300A']);

/** What the traffic reader makes of the live files, read `behindMs` before the signs last changed. */
export function trafficFor({ latest, facts }: ReturnType<typeof filesWith>, behindMs = 0): TrafficFile {
  const newest = latest.lit.map(sign => sign.setAt).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
  const lit = latest.lit.map(sign => (newest !== undefined && JUST_SET.has(sign.id) ? { ...sign, setAt: newest } : sign));
  const traffic = readTraffic({ ...latest, lit }, facts, network(), new Date());
  return { ...traffic, basedOn: new Date(Date.parse(traffic.basedOn) - behindMs).toISOString() };
}

/**
 * The stretch lines the page draws on, by id, as `readLines` in web/src/map/traffic.ts reads them. Read here, not with
 * it: this file is also checked without the browser's types, and that one brings the map's.
 */
export const stretchLines = new Map(
  (JSON.parse(readFileSync(new URL('../data/stretches.json', import.meta.url), 'utf8')) as {
    features: { properties: { id: string }; geometry: { coordinates: [lon: number, lat: number][] } }[];
  }).features.map(f => [f.properties.id, f.geometry.coordinates]),
);

const WEATHER_WORDS: Record<Weather, [what: string, detail: string]> = {
  snow: ['Snow', 'Snow up to 1.5 cm an hour, forecast'],
  ice: ['Ice risk', 'Rain or sleet at -1 °C, forecast'],
  fog: ['Fog', 'Visibility down to 150 m, forecast'],
  gusts: ['Strong gusts', 'Gusts up to 55 mph, forecast'],
  rain: ['Heavy rain', 'Rain up to 6 mm an hour, forecast'],
};

/**
 * The saved issues, fresh at `now` (every source read 5 minutes before), with made-up bad weather on `weather` and a
 * flood warning over `flooded`: the saved evening had neither on the motorways. `limits` adds speed limits.
 */
export function issuesWith(now: Date, o: { weather?: [stretch: string, kind: Weather][]; flooded?: string[]; limits?: [stretch: string, limits: SpeedLimit[]][] } = {}): IssuesFile {
  const base = savedIssues();
  const readAt = new Date(now.getTime() - 5 * 60_000).toISOString();
  const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
  const byId = new Map(base.stretches.map(s => [s.id, { ...s, now: [...s.now] }]));
  const at = (id: string): StretchIssues => {
    let s = byId.get(id);
    if (!s) byId.set(id, (s = { id, now: [], comingUp: [], worst: null, symbol: null }));
    return s;
  };
  for (const [id, w] of o.weather ?? []) {
    const issue: Issue = {
      source: 'weather', id: `weather-${w}`, kind: 'weather', what: WEATHER_WORDS[w][0], detail: WEATHER_WORDS[w][1],
      start: hour.toISOString(), end: new Date(hour.getTime() + 3_600_000).toISOString(), confirmed: true, weather: w,
    };
    const s = at(id);
    s.now.push(issue);
    s.symbol = w;
  }
  for (const [id, limits] of o.limits ?? []) at(id).limits = limits;
  const floods: IssuesFile['floods'] = [...base.floods];
  if (o.flooded?.length) {
    const points = o.flooded.flatMap(id => stretchLines.get(id) ?? []);
    const [lons, lats] = [points.map(p => p[0]), points.map(p => p[1])];
    const [w, e, sth, n] = [Math.min(...lons) - 0.01, Math.max(...lons) + 0.01, Math.min(...lats) - 0.01, Math.max(...lats) + 0.01];
    floods.push({ id: 'TEST-FLOOD', title: 'Flood warning', place: 'River Test at Testford', warning: true, outline: [[[w, sth], [e, sth], [e, n], [w, n], [w, sth]]], placed: true });
    for (const id of o.flooded) {
      const s = at(id);
      s.now.push({ source: 'floods', id: 'TEST-FLOOD', kind: 'flood', what: 'Flood warning', detail: 'River Test at Testford', start: readAt, end: null, confirmed: true });
      s.symbol ??= 'flood';
    }
  }
  return {
    ...base,
    generatedAt: now.toISOString(),
    sources: {
      closures: { readAt, late: false, replayOf: '2026-12-15' },
      weather: { readAt, late: false },
      floods: { readAt, late: false },
    },
    stretches: [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    floods,
    limitsReadAt: { signs: readAt, roadworks: readAt },
  };
}
