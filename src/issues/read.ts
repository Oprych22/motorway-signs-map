import { OVERRUN_MS, overdue, type Environment } from '../events/registry.ts';
import type { Freshness, RoadEvent, SourceName } from '../events/types.ts';
import { simplify } from '../network/geo.ts';
import type { RoadIndex } from '../traffic/roads.ts';
import { isShownFlood, isWarning, type Outline } from './floods.ts';
import { isMainline, mayShutRoad } from './place.ts';
import { type Places, rememberPlaces } from './places.ts';
import type {
  InForceRule, Issue, IssueSource, IssuesFile, SourceState, SpeedLimit, StretchIssues, Weather, WeatherPoint,
} from './types.ts';
import { badWeather, WEATHER_WORDS } from './weather.ts';

/** "Coming up" is what starts within this. */
export const COMING_UP_MS = 12 * 3_600_000;
const HOUR_MS = 3_600_000;
/** A planned closure may be why signs say closed from this long before its start: the hour, and the age this file can have. */
const NEARLY_MS = 1.5 * HOUR_MS;
/** Warnings mark stretches this near their area; alerts only those passing through it. */
const WARNING_METRES = 500;
/** Flood areas are drawn at this simplification, to 5 decimals (about 1 m). */
const OUTLINE_KM = 0.1;

/**
 * Which closures draw as closed. Settled by the evening capture of 2026-12-17 (spec 8a).
 * Settled: NH marks a closure `active` once the road is closed, 1 to 2 hours after its published start.
 */
export const IN_FORCE_RULE: InForceRule = 'active';

const SOURCE_NAMES: Record<IssueSource, SourceName[]> = {
  closures: ['closures-planned', 'closures-unplanned'],
  weather: ['weather'],
  floods: ['floods'],
};

const WEATHER_ORDER: Weather[] = ['snow', 'ice', 'fog', 'gusts', 'rain'];

const ms = (iso: string | null): number | null => (iso === null ? null : Date.parse(iso));

/** A closure's issue words: the closed carriageway, a slip road, lane closures, or roadworks (narrow lanes, speed limits). */
function closureWhat(e: RoadEvent): { kind: Issue['kind']; what: string } {
  if (isMainline(e)) return { kind: 'closed', what: 'Closed' };
  if (e.management === 'carriagewayClosures') return { kind: 'roadworks', what: 'Slip road closed' };
  if (e.management === 'laneClosures') return { kind: 'roadworks', what: 'Lane closures' };
  return { kind: 'roadworks', what: 'Roadworks' };
}

/** How bad, to keep the worst hour of a kind: more wind, snow and rain; less visibility and warmth. */
function severity(w: Weather, h: WeatherPoint['hours'][number]): number {
  switch (w) {
    case 'snow': return h.snowCm ?? 0;
    case 'ice': return -(h.tempC ?? 0);
    case 'fog': return -(h.visibilityM ?? Infinity);
    case 'gusts': return h.gustMph ?? 0;
    case 'rain': return h.rainMm ?? 0;
  }
}

/** "Gusts up to 55 mph, forecast" */
function weatherDetail(w: Weather, value: string): string {
  switch (w) {
    case 'snow': return `Snow up to ${value} an hour, forecast`;
    case 'ice': return `Rain or sleet at ${value}, forecast`;
    case 'fog': return `Visibility down to ${value}, forecast`;
    case 'gusts': return `Gusts up to ${value}, forecast`;
    case 'rain': return `Rain up to ${value}, forecast`;
  }
}

/** The weather at one point: the hour holding `now`, and each kind of bad weather starting within 12 hours. */
function weatherAt(point: WeatherPoint, now: number): { now: Issue[]; comingUp: Issue[] } {
  const issue = (w: Weather, value: string, start: number, end: number): Issue => ({
    source: 'weather', id: `weather-${w}`, kind: 'weather', what: WEATHER_WORDS[w], detail: weatherDetail(w, value),
    start: new Date(start).toISOString(), end: new Date(end).toISOString(), confirmed: true, weather: w,
  });
  const current: Issue[] = [];
  const later = new Map<Weather, { start: number; end: number; worst: number; value: string }>();
  for (const h of point.hours) {
    const start = Date.parse(h.at);
    const bad = badWeather(h);
    if (!bad) continue;
    if (start <= now && now < start + HOUR_MS) current.push(issue(bad.weather, bad.value, start, start + HOUR_MS));
    else if (start > now && start - now <= COMING_UP_MS) {
      const seen = later.get(bad.weather);
      const worst = severity(bad.weather, h);
      if (!seen) later.set(bad.weather, { start, end: start + HOUR_MS, worst, value: bad.value });
      else later.set(bad.weather, { ...seen, end: start + HOUR_MS, ...(worst > seen.worst ? { worst, value: bad.value } : {}) });
    }
  }
  const comingUp = [...later].map(([w, c]) => issue(w, c.value, c.start, c.end));
  return { now: current, comingUp };
}

/** Each sign on the way reports the same closure: one line for all, from when the first was set. */
function addNow(now: Issue[], issue: Issue): void {
  const same = issue.id.startsWith('signs/')
    ? now.findIndex(n => n.id.startsWith('signs/') && n.what === issue.what && n.detail === issue.detail) : -1;
  if (same < 0) now.push(issue);
  else if ((issue.start ?? '') < (now[same]!.start ?? '')) now[same] = issue;
}

/**
 * Whether a planned closure may be why the signs say closed: in its window or nearly, whatever its status; while National
 * Highways calls it active, also past its end; and for 3 hours after the end, as they overrun. Many are `suspended` in the
 * middle of their window (18 on the evening of 2026-12-17), which does not say that the road is open. One that the feed dropped
 * before its end (works that finish early) counts for 3 hours from then: the signs may still be lit.
 */
function mayBeShut(e: RoadEvent, now: number): boolean {
  if (e.source !== 'closures-planned' || !mayShutRoad(e)) return false;
  const [start, end] = [ms(e.start), ms(e.end)];
  // Active past its end until it went: the end says nothing.
  if (e.goneAt !== undefined) return now - Math.min(Date.parse(e.goneAt), e.status === 'active' ? Infinity : end ?? Infinity) <= OVERRUN_MS;
  return e.status === 'active' || ((start === null || start - now <= NEARLY_MS) && (end === null || now - end <= OVERRUN_MS));
}

const round5 = (n: number) => Number(n.toFixed(5));

/**
 * Everything the other sources say about the network now and in the next 12 hours, per stretch. Pure: the store,
 * the weather answer and the outlines are read by the caller. `onUnplaced` hears of each closure in force or coming
 * up that could not be placed. `places` is given by a caller that reads many moments, to place each event once.
 */
export function readIssues(i: {
  closures: RoadEvent[]; floods: RoadEvent[]; weather: WeatherPoint[] | null; outlines: Map<string, Outline | null>;
  fresh: Map<SourceName, Freshness>; roads: RoadIndex; points: Map<string, number>; now: Date; env: Environment;
  rule: InForceRule; closuresReplayOf?: string; onUnplaced?: (e: RoadEvent, reason: string) => void;
  places?: Places;
  /** From `readLimits`. The past is read without: replay does not show them. */
  limits?: Map<string, SpeedLimit[]>;
}): IssuesFile {
  const places = i.places ?? rememberPlaces(i.roads);
  const now = i.now.getTime();
  const byStretch = new Map<string, StretchIssues>();
  const at = (id: string): StretchIssues => {
    let s = byStretch.get(id);
    if (!s) byStretch.set(id, (s = { id, now: [], comingUp: [], worst: null, symbol: null }));
    return s;
  };
  let unplaced = 0;
  const shut = { stretches: new Set<string>(), roads: new Set<string>() };

  for (const e of i.closures) {
    if (mayBeShut(e, now)) {
      const by = places.shutBy(e);
      for (const id of by.stretches) shut.stretches.add(id);
      for (const road of by.roads) shut.roads.add(road);
    }
    if (e.goneAt !== undefined) continue; // only remembered
    const [start, end] = [ms(e.start), ms(e.end)];
    if (end !== null && end <= now) continue;
    const started = start !== null && start <= now;
    const active = e.status === 'active';
    const dueNow = e.status === 'planned' && started;
    const comingUp = (e.status === 'planned' || e.status === 'suspended') && start !== null && start > now && start - now <= COMING_UP_MS;
    if (!active && !dueNow && !comingUp) continue;

    const placed = places.place(e);
    if (!('stretches' in placed)) {
      unplaced++;
      i.onUnplaced?.(e, placed.unplaced);
      continue;
    }
    const { kind, what } = closureWhat(e);
    const issue: Issue = {
      source: 'closures', id: e.id, kind, what, detail: e.title, start: e.start, end: e.end, confirmed: active,
    };
    const drawn = kind === 'closed' && (active || (dueNow && i.rule === 'planned-in-window'));
    for (const id of placed.stretches) {
      const s = at(id);
      if (comingUp) s.comingUp.push(issue);
      else addNow(s.now, issue);
      if (drawn) s.worst = 'closed';
    }
  }

  if (i.weather) {
    for (const [id, index] of i.points) {
      const point = i.weather[index];
      if (!point) continue;
      const w = weatherAt(point, now);
      if (w.now.length === 0 && w.comingUp.length === 0) continue;
      const s = at(id);
      s.now.push(...w.now);
      s.comingUp.push(...w.comingUp);
    }
  }

  const floods: IssuesFile['floods'] = [];
  for (const e of i.floods) {
    if (!isShownFlood(e)) continue;
    const warning = isWarning(e);
    const outline = i.outlines.get(e.id) ?? null;
    floods.push({
      id: e.id, title: e.title, place: e.place, warning,
      outline: warning && outline
        ? outline.map(ring => simplify(ring, OUTLINE_KM).map(([lat, lon]): [number, number] => [round5(lon), round5(lat)]))
        : null,
      placed: outline !== null,
    });
    if (!outline) continue;
    for (const id of places.touching(e.id, outline, warning ? WARNING_METRES : 0)) {
      at(id).now.push({
        source: 'floods', id: e.id, kind: 'flood', what: e.title, detail: e.place, start: e.start, end: null, confirmed: true,
      });
    }
  }

  for (const [id, limits] of i.limits ?? []) if (byStretch.get(id)?.worst !== 'closed') at(id).limits = limits;

  const order: Record<Issue['kind'], number> = { closed: 0, roadworks: 1, weather: 2, flood: 3 };
  const counts: IssuesFile['counts'] = { closed: 0, floods: 0, weather: {} };
  const stretches = [...byStretch.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const s of stretches) {
    s.now.sort((a, b) => order[a.kind] - order[b.kind]);
    s.comingUp.sort((a, b) => (ms(a.start) ?? 0) - (ms(b.start) ?? 0));
    const weather = WEATHER_ORDER.find(w => s.now.some(x => x.weather === w)) ?? null;
    const flooded = s.now.some(x => x.kind === 'flood');
    s.symbol = weather ?? (flooded ? 'flood' : null);
    if (s.worst === 'closed') counts.closed++;
    if (flooded) counts.floods++;
    if (weather) counts.weather[weather] = (counts.weather[weather] ?? 0) + 1;
  }

  const state = (source: IssueSource): SourceState => {
    const names = SOURCE_NAMES[source];
    const times = names.map(n => i.fresh.get(n)?.okAt);
    const readAt = times.some(t => t === undefined) ? null : times.sort()[0]!;
    return { readAt, late: overdue(i.now, names, i.fresh, i.env).length > 0 };
  };

  return {
    generatedAt: i.now.toISOString(),
    sources: {
      closures: { ...state('closures'), ...(i.closuresReplayOf ? { replayOf: i.closuresReplayOf } : {}) },
      weather: state('weather'),
      floods: state('floods'),
    },
    stretches,
    floods,
    counts,
    unplaced,
    plannedShut: { stretches: [...shut.stretches].sort(), roads: [...shut.roads].sort() },
    ...(i.limits ? {
      limitsReadAt: {
        signs: i.fresh.get('speed-limits-unplanned')?.okAt ?? null,
        roadworks: i.fresh.get('speed-limits-planned')?.okAt ?? null,
      },
    } : {}),
  };
}
