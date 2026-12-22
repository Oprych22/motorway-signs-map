import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaysFile, Picture, ReplayHour } from '../../src/history/types.ts';
import { packHour } from '../../src/history/replay.ts';
import type { LiveState } from '../../web/src/live.ts';
import { loadDays, momentText, startReplay, type Moment, type ReplaySource } from '../../web/src/replay.ts';

const DAY = '2026-12-18';
const at = (time: string): string => `${DAY}T${time}:00.000Z`;
const clock = (iso: string | Date): string => new Date(iso).toISOString().slice(11, 16);

const facts = ['a', 'b'].map(id => ({ id, road: 'M6', direction: 'southbound', place: `M6 ${id}`, lat: 52, lon: -2, size: null }));
/** One picture, whose sign `a` shows the time it was made. */
const picture = (time: string): Picture => ({
  at: at(time), signsFile: 'signs-aaaaaaaaaaaa.json', lit: [{ id: 'a', type: 'x', lines: [time], setAt: at(time) }],
  traffic: { basedOn: at(time), readAt: at(time), stretches: [], holdUps: [], unread: [], unplaced: [] } as unknown as Picture['traffic'], issues: null,
});
const hour = (hh: string, minutes: string[], known: [string, string][]): ReplayHour => packHour({
  hour: at(`${hh}:00`), rules: 'r', recorded: false, pictures: minutes.map(m => picture(`${hh}:${m}`)), known: known.map(([a, b]) => [at(a), at(b)]),
});
const FIVES = ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'];

/** 11:14 to 20:22: nothing known from 17:20 to 17:40, none of 14, and 19:00 to 19:30 missing at the start of its hour. */
const files: Record<string, unknown> = {};
function fill(): void {
  for (const key of Object.keys(files)) delete files[key];
  const put = (hh: string, minutes: string[], known: [string, string][]) => { files[`replay/${DAY}/${hh}.json`] = hour(hh, minutes, known); };
  put('11', ['14', '20', '40'], [['11:14', '12:00']]);
  for (const hh of ['12', '13', '15', '16', '18']) put(hh, FIVES, [[`${hh}:00`, `${Number(hh) + 1}:00`]]);
  put('17', ['00', '10', '40', '50'], [['17:00', '17:20'], ['17:40', '18:00']]);
  put('19', ['30', '45'], [['19:30', '20:00']]);
  put('20', ['00', '10', '20'], [['20:00', '20:22']]);
  files['signs-aaaaaaaaaaaa.json'] = facts;
}
const quarters = Array<number | null>(96).fill(null).map((_, i) => {
  const h = Math.floor(i / 4);
  return h < 11 || h === 14 || h > 20 || (h === 19 && i % 4 < 2) ? null : 1;
});
const days: DaysFile = { first: at('11:14'), last: at('20:22'), days: { [DAY]: quarters } };

const page = Object.assign(new EventTarget(), { hidden: false });
const slow: Record<string, number> = {};
let asked: string[];
let states: { state: LiveState; changed: string[] }[];
let moments: Moment[];
let replay: ReplaySource | undefined;

const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const shown = (): string | undefined => states.at(-1)?.state.signs.get('a')?.lines[0];
const moment = (): Moment => moments.at(-1)!;
async function start(time: string): Promise<ReplaySource> {
  replay = startReplay({
    base: '/history/', at: new Date(at(time)), days,
    onState: (state, changed) => states.push({ state, changed: [...changed].sort() }),
    onMoment: m => moments.push(m),
  });
  await pass(0);
  return replay;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-19T09:00:00Z') });
  fill();
  for (const key of Object.keys(slow)) delete slow[key];
  [asked, states, moments] = [[], [], []];
  page.hidden = false;
  vi.stubGlobal('document', page);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const name = url.replace('/history/', '');
    asked.push(url);
    await new Promise<void>((done, failed) => {
      if (slow[name]) setTimeout(done, slow[name]);
      else done();
      init?.signal?.addEventListener('abort', () => failed(new DOMException('stopped', 'AbortError')));
    });
    const content = files[name];
    return content === undefined ? new Response('<!doctype html>', { status: 404 }) : new Response(JSON.stringify(content));
  });
});
afterEach(() => {
  replay?.stop();
  replay = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a moment', () => {
  it('shows the newest picture at or before it, as live would', async () => {
    const r = await start('12:42');
    expect(shown()).toBe('12:40');
    expect(clock(r.now())).toBe('12:42');
    expect(moment()).toEqual({ at: new Date(at('12:42')), playing: false, loading: false, note: null });
    const { state, changed } = states[0]!;
    expect(state).toMatchObject({ checkedAt: at('12:40'), changedAt: at('12:40'), recorded: false, issues: null });
    expect(state.signs.get('b')).toMatchObject({ lit: false, place: 'M6 b' });
    expect(changed).toEqual(['a', 'b']);
  });

  it('tells what changed since the one before, and nothing when the picture is the same', async () => {
    const r = await start('12:42');
    r.seek(new Date(at('12:44')));
    await pass(0);
    expect(states).toHaveLength(1);
    expect(clock(moment().at)).toBe('12:44');
    r.seek(new Date(at('12:46')));
    await pass(0);
    expect(states[1]!.changed).toEqual(['a']);
  });

  it('before the first gives the first, and says where the history starts', async () => {
    await start('03:00');
    expect(shown()).toBe('11:14');
    expect(clock(moment().at)).toBe('11:14');
    expect(moment().note).toBe('The history starts on 18 December 2026 at 11:14');
  });

  it('after the last gives the last, and says so', async () => {
    const r = await start('23:30');
    expect(shown()).toBe('20:20');
    expect(clock(r.now())).toBe('20:22');
    expect(moment().note).toBe('The history reaches to Fri 18 Dec, 20:22');
  });

  it.each([
    ['17:25', '17:20', '17:10', 'Nothing is known from 17:20 to 17:40'],
    ['17:36', '17:40', '17:40', 'Nothing is known from 17:20 to 17:40'],
    ['14:50', '15:00', '15:00', 'Nothing is known from 14:00 to 15:00'],
    ['14:05', '14:00', '13:55', 'Nothing is known from 14:00 to 15:00'],
    ['19:10', '19:00', '18:55', 'Nothing is known from 19:00 to 19:30'],
  ])('%s, in a gap, goes to the nearest that is known and says so', async (asks, lands, sees, note) => {
    await start(asks);
    expect([clock(moment().at), shown(), moment().note]).toEqual([lands, sees, note]);
  });

  it('within the minute in which something becomes known is no gap: links hold minutes', async () => {
    files[`replay/${DAY}/17.json`] = { ...hour('17', ['41'], []), known: [[`${DAY}T17:40:40.000Z`, at('18:00')]], start: { ...picture('17:40'), at: `${DAY}T17:40:40.000Z` } };
    await start('17:40');
    expect(moment().note).toBeNull();
    expect(shown()).toBe('17:40');
  });

  it.each([
    ['17:20', '17:25', '17:40'], // Right, at the edge of the gap
    ['17:40', '17:35', '17:20'], // Left
    ['13:55', '14:00', '14:00'], // where something is known, only a step
    ['14:00', '14:05', '15:00'],
  ])('a step from %s to %s lands on %s: it goes over a gap, and says so', async (from, to, lands) => {
    const r = await start(from);
    r.seek(new Date(at(to)), true);
    await pass(0);
    expect(clock(moment().at)).toBe(lands);
    expect(moment().note === null).toBe(to === lands);
  });

  it('an hour of which nothing is known is not asked for', async () => {
    await start('14:50');
    expect(asked.some(url => url.includes('/14.json'))).toBe(false);
  });
});

describe('dragging', () => {
  it('the newest wait wins, whichever answers last', async () => {
    const r = await start('12:00');
    slow[`replay/${DAY}/13.json`] = 500;
    slow[`replay/${DAY}/15.json`] = 100;
    r.seek(new Date(at('13:30')));
    await pass(10);
    expect(moment()).toMatchObject({ loading: true });
    r.seek(new Date(at('15:30')));
    await pass(1_000);
    expect(shown()).toBe('15:30');
    expect(clock(moment().at)).toBe('15:30');
    expect(moment().loading).toBe(false);
    expect(states.map(s => s.state.signs.get('a')!.lines[0])).toEqual(['12:00', '15:30']);
  });

  it('keeps three hours, and asks again for an older one', async () => {
    const r = await start('12:00');
    const times = (hh: string): number => asked.filter(url => url.endsWith(`/${hh}.json`)).length;
    for (const time of ['13:00', '15:00', '13:30', '12:30']) { r.seek(new Date(at(time))); await pass(0); }
    expect([times('12'), times('13'), times('15')]).toEqual([1, 1, 1]);
    for (const time of ['16:00', '18:00', '13:00']) { r.seek(new Date(at(time))); await pass(0); }
    expect(times('13')).toBe(2);
  });

  it('an hour that is missing says so and leaves the picture and its time', async () => {
    const r = await start('12:42');
    delete files[`replay/${DAY}/16.json`];
    r.seek(new Date(at('16:10')));
    await pass(0);
    expect(shown()).toBe('12:40');
    expect(moment()).toMatchObject({ at: new Date(at('12:42')), loading: false, note: 'This hour could not be loaded' });
    files[`replay/${DAY}/16.json`] = hour('16', FIVES, [['16:00', '17:00']]);
    r.seek(new Date(at('16:10')));
    await pass(0);
    expect(shown()).toBe('16:10');
    expect(moment().note).toBeNull();
  });

  it.each([['of the wrong shape', { hour: 1 }], ['with signs that cannot be read', 'facts']])('a file %s is one that could not be loaded', async (_name, content) => {
    if (content === 'facts') files['signs-aaaaaaaaaaaa.json'] = [{ id: 'a' }];
    else files[`replay/${DAY}/12.json`] = content;
    await start('12:10');
    expect(states).toEqual([]);
    expect(moment().note).toBe('This hour could not be loaded');
  });
});

describe('playing', () => {
  it('runs an hour in three seconds, in steps that are there', async () => {
    const r = await start('12:00');
    r.play();
    expect(moment().playing).toBe(true);
    await pass(3_000);
    expect(clock(r.now())).toBe('13:00');
    expect(states.map(s => s.state.signs.get('a')!.lines[0])).toEqual([...FIVES.map(m => `12:${m}`), '13:00']);
    r.pause();
    await pass(3_000);
    expect(clock(r.now())).toBe('13:00');
    expect(moment().playing).toBe(false);
  });

  it('asks for the next hour from minute 40', async () => {
    const r = await start('12:30');
    const next = (): boolean => asked.some(url => url.endsWith('/13.json'));
    r.play();
    await pass(250);
    expect(next()).toBe(false);
    await pass(250);
    expect(clock(r.now())).toBe('12:40');
    expect(next()).toBe(true);
  });

  it('waits for an hour that is late, and says it is loading', async () => {
    const r = await start('12:50');
    slow[`replay/${DAY}/13.json`] = 2_000;
    r.play();
    await pass(1_000);
    expect(clock(r.now())).toBe('12:55');
    expect(moment()).toMatchObject({ playing: true, loading: true });
    await pass(1_500);
    expect(Number(clock(r.now()).slice(0, 2))).toBe(13);
    expect(moment().loading).toBe(false);
  });

  it('jumps over a gap, also a whole hour', async () => {
    const r = await start('17:20');
    r.play();
    await pass(250);
    expect(clock(r.now())).toBe('17:40');
    r.seek(new Date(at('13:55')));
    await pass(250);
    expect([clock(r.now()), moment().playing]).toEqual(['15:00', true]);
  });

  it('stops at the last moment, and has nowhere to go from there', async () => {
    const r = await start('20:10');
    r.play();
    await pass(2_000);
    expect([clock(r.now()), moment().playing]).toEqual(['20:22', false]);
    r.play();
    await pass(1_000);
    expect(moment().playing).toBe(false);
  });

  it('stops at an hour that cannot be loaded', async () => {
    const r = await start('12:50');
    delete files[`replay/${DAY}/13.json`];
    r.play();
    await pass(1_000);
    expect(clock(r.now())).toBe('12:55');
    expect(moment()).toMatchObject({ playing: false, loading: false, note: 'This hour could not be loaded' });
  });

  it('a tab that was hidden comes back where it was, and has asked for nothing live', async () => {
    const r = await start('12:00');
    r.play();
    await pass(500);
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(3_600_000);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(60_000);
    expect(clock(r.now())).toBe('12:10');
    expect(moment().playing).toBe(false);
    expect(asked.every(url => url.startsWith('/history/'))).toBe(true);
  });

  it('stopped, it says nothing any more, not even what was on its way', async () => {
    const r = await start('12:00');
    slow[`replay/${DAY}/13.json`] = 500;
    r.seek(new Date(at('13:30')));
    await pass(10);
    const before = [states.length, moments.length];
    r.stop();
    r.play();
    await pass(5_000);
    expect([states.length, moments.length]).toEqual(before);
  });
});

describe('words and days', () => {
  it('says a moment in UK time, summer too', () => {
    expect(momentText(new Date('2026-12-18T17:42:00Z'))).toBe('Fri 18 Dec, 17:42');
    expect(momentText(new Date('2027-06-30T23:30:00Z'))).toBe('Thu 1 Jul, 00:30');
  });

  it('a gap over midnight names the days', async () => {
    const other: DaysFile = { first: at('22:00'), last: '2026-12-19T02:00:00.000Z', days: {
      [DAY]: Array<number | null>(96).fill(null).fill(1, 88, 92), '2026-12-19': Array<number | null>(96).fill(null).fill(1, 4, 8),
    } };
    files[`replay/${DAY}/22.json`] = hour('22', ['00'], [['22:00', '23:00']]);
    files['replay/2026-12-19/01.json'] = { ...hour('01', [], []), hour: '2026-12-19T01:00:00.000Z', known: [['2026-12-19T01:00:00.000Z', '2026-12-19T02:00:00.000Z']], start: { ...picture('01:00'), at: '2026-12-19T01:00:00.000Z' } };
    replay = startReplay({ base: '/history/', at: new Date(at('23:10')), days: other, onState: () => undefined, onMoment: m => moments.push(m) });
    await pass(0);
    expect(moment().note).toBe('Nothing is known from Fri 18 Dec, 23:00 to Sat 19 Dec, 01:00');
  });

  it('the days load, and without a history there are none', async () => {
    files['days.json'] = days;
    expect(await loadDays('/history/')).toEqual(days);
    files['days.json'] = { first: 'x' };
    expect(await loadDays('/history/')).toBeNull();
    delete files['days.json'];
    expect(await loadDays('/history/')).toBeNull();
    vi.stubGlobal('fetch', async () => { throw new TypeError('no connection'); });
    expect(await loadDays('/history/')).toBeNull();
  });

  it('days that never come are given up after 20 seconds', async () => {
    files['days.json'] = days;
    slow['days.json'] = 60_000;
    let answer: DaysFile | null | undefined;
    void loadDays('/history/').then(found => { answer = found; });
    await pass(19_000);
    expect(answer).toBeUndefined();
    await pass(2_000);
    expect(answer).toBeNull();
  });
});
