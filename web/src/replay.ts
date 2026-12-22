import { pictureAt } from '../../src/history/replay.ts';
import type { DaysFile, ReplayHour } from '../../src/history/types.ts'; // types only
import type { SignFacts } from '../../src/live/files.ts'; // types only
import { changes, isText, join, readFacts, type LiveSign, type LiveState } from './live.ts';

/** What the page is told of the moment shown. */
export interface Moment {
  at: Date;
  playing: boolean;
  /** A file is on its way; until then the moment before stays. */
  loading: boolean;
  /** Why it is not the moment that was asked for. */
  note: string | null;
}

export interface ReplaySource {
  /** `step`: a step from the moment shown, which goes over a gap and not back from it. */
  seek(at: Date, step?: boolean): void;
  play(): void;
  pause(): void;
  stop(): void;
  now(): Date;
  playing(): boolean;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Playing runs an hour in 3 seconds: National Highways publishes about every 5 minutes, and nothing is made up between. */
const TICK = 250;
const STEP = 5 * MINUTE;
const NEXT_HOUR_FROM = 40 * MINUTE;
const HOURS_KEPT = 3;
const GIVE_UP_AFTER = 20_000;
const FAILED = 'This hour could not be loaded';

const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const longDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' });
const parts = (at: Date): Record<string, string> => Object.fromEntries(formatter.formatToParts(at).map(p => [p.type, p.value]));
/** `Fri 18 Dec`, in UK time. */
export const dayText = (at: Date): string => { const p = parts(at); return `${p['weekday']} ${p['day']} ${p['month']}`; };
export const timeText = (at: Date): string => { const p = parts(at); return `${p['hour']}:${p['minute']}`; };

/** `Fri 18 Dec, 17:42`, in UK time. */
export const momentText = (at: Date): string => `${dayText(at)}, ${timeText(at)}`;

function gapText(from: number, to: number): string {
  const [a, b] = [new Date(from), new Date(to)];
  const say = dayText(a) === dayText(b) ? timeText : momentText;
  return `Nothing is known from ${say(a)} to ${say(b)}`;
}

const isTime = (value: unknown): value is string => isText(value) && !Number.isNaN(Date.parse(value));

function readDays(content: unknown): DaysFile {
  const file = (content ?? {}) as Partial<DaysFile>;
  const good = isTime(file.first) && isTime(file.last) && typeof file.days === 'object' && file.days !== null &&
    Object.values(file.days).every(quarters => Array.isArray(quarters));
  if (!good) throw new Error('days.json does not have the shape it should');
  return file as DaysFile;
}

function readHour(content: unknown): ReplayHour {
  const file = (content ?? {}) as Partial<ReplayHour>;
  const start = file.start;
  const good = isTime(file.hour) && typeof file.recorded === 'boolean' && Array.isArray(file.steps) && file.steps.every(step => isTime(step?.at)) &&
    Array.isArray(file.known) && file.known.every(piece => isTime(piece?.[0]) && isTime(piece[1])) &&
    (start === null || (isTime(start?.at) && isText(start.signsFile) && Array.isArray(start.lit) && Array.isArray(start.traffic?.stretches)));
  if (!good) throw new Error('The hour file does not have the shape it should');
  return file as ReplayHour;
}

async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, signal && { signal });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

/** How far the history reaches; null where there is none, or when it cannot be read. */
export async function loadDays(base: string): Promise<DaysFile | null> {
  const stop = new AbortController();
  const giveUp = setTimeout(() => stop.abort(), GIVE_UP_AFTER);
  try {
    return readDays(await getJson(`${base}days.json`, stop.signal));
  } catch (error) {
    console.warn('The days of the history could not be read.', error);
    return null;
  } finally {
    clearTimeout(giveUp);
  }
}

interface Hour { file: ReplayHour; facts: Map<string, SignFacts[]> }
interface Place { moment: number; hour: Hour; note: string | null }
type Piece = { from: number; to: number; hour: Hour };

/** Loads hours, the last few kept. `hour` is null where the days say that nothing is known. */
function hourStore(base: string, days: DaysFile) {
  const kept = new Map<number, { hour: Promise<Hour>; done: boolean; stop: AbortController }>();
  const facts = new Map<string, SignFacts[]>();

  async function load(start: number, signal: AbortSignal): Promise<Hour> {
    const iso = new Date(start).toISOString();
    const file = readHour(await getJson(`${base}replay/${iso.slice(0, 10)}/${iso.slice(11, 13)}.json`, signal));
    const named = new Set([file.start?.signsFile, ...file.steps.map(step => step.signsFile)].filter(isText));
    const found = new Map<string, SignFacts[]>();
    for (const name of named) {
      const signs = facts.get(name) ?? readFacts(await getJson(base + name, signal));
      facts.set(name, signs);
      found.set(name, signs);
    }
    while (facts.size > HOURS_KEPT) facts.delete(facts.keys().next().value!);
    return { file, facts: found };
  }

  const isKnown = (start: number): boolean => {
    const iso = new Date(start).toISOString();
    const first = Number(iso.slice(11, 13)) * 4;
    return (days.days[iso.slice(0, 10)] ?? []).slice(first, first + 4).some(quarter => quarter !== null);
  };

  function hour(start: number): Promise<Hour | null> {
    if (!isKnown(start)) return Promise.resolve(null);
    const entry = kept.get(start) ?? (() => {
      const stop = new AbortController();
      const giveUp = setTimeout(() => stop.abort(), GIVE_UP_AFTER);
      const made = { hour: load(start, stop.signal), done: false, stop };
      made.hour.then(() => { made.done = true; }, () => {
        if (kept.get(start) === made) kept.delete(start); // the next time asks again
      }).finally(() => clearTimeout(giveUp));
      return made;
    })();
    // Used last, kept longest.
    kept.delete(start);
    kept.set(start, entry);
    for (const [old, { stop }] of kept) {
      if (kept.size <= HOURS_KEPT) break;
      stop.abort();
      kept.delete(old);
    }
    return entry.hour;
  }

  return {
    hour,
    isKnown,
    isReady: (start: number): boolean => !isKnown(start) || kept.get(start)?.done === true,
    /** Stops what is still on its way, but for one hour. */
    drop(but?: number): void {
      for (const [start, { done, stop }] of kept) {
        if (done || start === but) continue;
        stop.abort();
        kept.delete(start);
      }
    },
  };
}

const hourOf = (moment: number): number => Math.floor(moment / HOUR) * HOUR;
const piecesOf = (hour: Hour): Piece[] => hour.file.known.map(([from, to]) => ({ from: Date.parse(from), to: Date.parse(to), hour }));

/**
 * The map at a past moment, from the hour files. `onState` hears each picture as `startLive` would tell it, the first with
 * every sign as changed; `onMoment` hears every move. Nothing live is ever asked for.
 */
export function startReplay(o: {
  base: string; at: Date; days: DaysFile;
  onState(s: LiveState, changed: Set<string>): void; onMoment(m: Moment): void;
}): ReplaySource {
  const [first, last] = [Date.parse(o.days.first), Date.parse(o.days.last)];
  const store = hourStore(o.base, o.days);
  let moment = o.at.getTime();
  let playing = false;
  let loading = false;
  let note: string | null = null;
  let shown: { at: string; signs: Map<string, LiveSign> } | undefined;
  /** Counts what was asked: only the answer to the last one counts. */
  let turn = 0;
  let waiting = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const tell = (): void => o.onMoment({ at: new Date(moment), playing, loading, note });

  async function pieceAfter(at: number): Promise<Piece | undefined> {
    for (let start = hourOf(at); start <= last; start += HOUR) {
      const hour = await store.hour(start);
      const found = hour && piecesOf(hour).find(piece => piece.from > at);
      if (found) return found;
    }
    return undefined;
  }
  async function pieceBefore(at: number): Promise<Piece | undefined> {
    for (let start = hourOf(at); start >= hourOf(first); start -= HOUR) {
      const hour = await store.hour(start);
      const found = hour && piecesOf(hour).filter(piece => piece.to <= at).at(-1);
      if (found) return found;
    }
    return undefined;
  }

  /** The moment asked for, or the nearest of which something is known; playing only goes on, and a step goes its own way. */
  async function placeOf(asked: number, forward: boolean, step: boolean): Promise<Place> {
    const at = Math.min(Math.max(asked, first), last);
    // A link holds whole minutes, so less than one off is what was asked for.
    const edge = first - asked >= MINUTE ? `The history starts on ${longDay.format(new Date(first))} at ${timeText(new Date(first))}`
      : asked - last >= MINUTE ? `The history reaches to ${momentText(new Date(last))}` : null;
    const hour = await store.hour(hourOf(at));
    if (hour && piecesOf(hour).some(piece => piece.from <= at && at <= piece.to)) return { moment: at, hour, note: edge };
    const next = await pieceAfter(at);
    if (next && (forward || next.from - at < MINUTE)) return { moment: next.from, hour: next.hour, note: edge };
    const before = await pieceBefore(at);
    if (step && before?.to === at) return { moment: at, hour: before.hour, note: edge };
    const nextIsNear = step ? at > moment : next !== undefined && before !== undefined && next.from - at < at - before.to;
    const near = nextIsNear ? next ?? before : before ?? next;
    if (!near) throw new Error('The history holds nothing near this moment');
    return { moment: near === next ? near.from : near.to, hour: near.hour, note: edge ?? (before && next ? gapText(before.to, next.from) : null) };
  }

  function show({ file, facts }: Hour): void {
    const picture = pictureAt(file, new Date(moment).toISOString()) ?? file.start;
    if (!picture || picture.at === shown?.at) return;
    const signs = join(facts.get(picture.signsFile) ?? [], picture.lit);
    const changed = changes(shown?.signs ?? new Map<string, LiveSign>(), signs);
    shown = { at: picture.at, signs };
    // The traffic was read from these very signs, so it is never behind them.
    o.onState({
      signs, checkedAt: picture.at, changedAt: picture.traffic.basedOn, recorded: file.recorded, traffic: picture.traffic, issues: picture.issues,
    }, changed);
  }

  async function go(asked: number, forward: boolean, step = false): Promise<void> {
    const mine = ++turn;
    waiting = true;
    const at = hourOf(Math.min(Math.max(asked, first), last));
    if (!store.isReady(at)) {
      loading = true;
      note = null;
      tell();
    }
    try {
      const place = await placeOf(asked, forward, step);
      if (mine !== turn) return;
      ({ moment, note } = place);
      show(place.hour);
      if (moment >= last) halt();
      else if (playing) ahead();
    } catch (error) {
      if (mine !== turn) return;
      console.warn('The past could not be read.', error);
      note = FAILED;
      halt();
    }
    waiting = false;
    loading = false;
    tell();
  }

  /** The next hour that is known, asked for in time. */
  function ahead(): void {
    if (moment - hourOf(moment) < NEXT_HOUR_FROM) return;
    let next = hourOf(moment) + HOUR;
    while (next <= last && !store.isKnown(next)) next += HOUR;
    if (next <= last) store.hour(next).catch(() => undefined); // playing on to it asks again, and says so
  }

  function halt(): void {
    playing = false;
    clearInterval(timer);
  }
  function pause(): void {
    if (stopped || !playing) return;
    halt();
    tell();
  }
  const hide = (): void => { if (document.hidden) pause(); };
  document.addEventListener('visibilitychange', hide);
  void go(moment, false);

  return {
    now: () => new Date(moment),
    playing: () => playing,
    pause,
    seek(at, step = false) {
      if (stopped) return;
      store.drop(hourOf(at.getTime()));
      void go(at.getTime(), false, step);
    },
    play() {
      if (stopped || playing) return;
      if (moment < last) {
        playing = true;
        ahead();
        timer = setInterval(() => { if (!waiting) void go(moment + STEP, true); }, TICK);
      }
      tell();
    },
    stop() {
      stopped = true;
      turn += 1;
      halt();
      store.drop();
      document.removeEventListener('visibilitychange', hide);
    },
  };
}
