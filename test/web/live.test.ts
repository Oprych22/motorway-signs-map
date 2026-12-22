import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LatestFile, SignFacts } from '../../src/live/files.ts';
import type { Age } from '../../web/src/age.ts';
import { startLive, type LiveState } from '../../web/src/live.ts';

const START = Date.parse('2026-12-16T12:00:00.000Z');
const MINUTE = 60_000;

/** The server. Its clock runs on its own, apart from the device's. */
const server = {
  slow: 0,
  latest: null as unknown,
  files: {} as Record<string, unknown>,
  headers: {} as Record<string, string>,
  ahead: 0,
  asked: [] as string[],
  cache: [] as (RequestCache | undefined)[],
};

const facts = (id: string, over: Partial<SignFacts> = {}): SignFacts => ({
  id, road: 'M5', direction: 'northBound', place: `M5 ${id}`, lat: 52, lon: -2, size: '2x12 Characters', ...over,
});
const lit = (id: string, ...lines: string[]): LatestFile['lit'][number] => ({
  id, type: 'instructionOrMessage', lines, setAt: '2026-12-16T11:00:00.00Z',
});
const now = (): string => new Date(Date.now() + server.ahead).toISOString();
const latest = (signs: LatestFile['lit'], over: Partial<LatestFile> = {}): LatestFile => ({
  checkedAt: now(), changedAt: now(), recorded: false, signsFile: 'signs-aaa.json', lit: signs, ...over,
});

const page = Object.assign(new EventTarget(), { hidden: false });
const device = { onLine: true };
let states: { state: LiveState; changed: string[] }[];
let ages: Age[];
let live: { stop(): void; now(): Date } | undefined;

const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const asked = (name: string): number => server.asked.filter(url => url === `/live/${name}`).length;
const last = () => states.at(-1)!;

async function start(): Promise<void> {
  live = startLive({
    base: '/live/',
    onState: (state, changed) => states.push({ state, changed: [...changed].sort() }),
    onAge: age => ages.push(age),
  });
  await settle();
}

async function show(hidden: boolean): Promise<void> {
  page.hidden = hidden;
  page.dispatchEvent(new Event('visibilitychange'));
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  states = [];
  ages = [];
  page.hidden = false;
  device.onLine = true;
  server.ahead = 0; // `latest` below reads it
  Object.assign(server, {
    slow: 0,
    latest: latest([lit('a', 'QUEUE')]),
    files: { 'signs-aaa.json': [facts('a'), facts('b'), facts('c')] },
    headers: {}, asked: [], cache: [],
  });
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', device);
  vi.stubGlobal('window', new EventTarget());
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    server.asked.push(url);
    server.cache.push(init?.cache);
    const headers = { Date: new Date(Date.now() + server.ahead).toUTCString(), ...server.headers };
    const name = url.replace('/live/', '');
    const content = name === 'latest.json' ? server.latest : server.files[name];
    if (server.slow > 0) {
      await new Promise<void>((done, failed) => {
        setTimeout(done, server.slow);
        init?.signal?.addEventListener('abort', () => failed(new DOMException('stopped', 'AbortError')));
      });
    }
    if (content === undefined) return new Response('<!doctype html>', { status: 404, headers });
    return new Response(typeof content === 'string' ? content : JSON.stringify(content), { headers });
  });
});

afterEach(() => {
  live?.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the signs', () => {
  it('joins the two files: every sign, with what the lit ones say', async () => {
    await start();
    const { state, changed } = last();
    expect([...state.signs.keys()]).toEqual(['a', 'b', 'c']);
    expect(state.signs.get('a')).toEqual({ ...facts('a'), lit: true, type: 'instructionOrMessage', lines: ['QUEUE'], setAt: '2026-12-16T11:00:00.00Z' });
    expect(state.signs.get('b')).toEqual({ ...facts('b'), lit: false, type: null, lines: [], setAt: null });
    expect(state).toMatchObject({ checkedAt: '2026-12-16T12:00:00.000Z', recorded: false });
    expect(changed).toEqual(['a', 'b', 'c']);
  });

  it('names exactly the signs that were lit, went dark or changed', async () => {
    server.files['signs-aaa.json'] = ['a', 'b', 'c', 'd', 'e'].map(id => facts(id));
    server.latest = latest([lit('a', 'QUEUE'), lit('b', 'FOG'), lit('c', 'ICE')]);
    await start();
    server.latest = latest([lit('a', 'QUEUE'), lit('b', 'FOG', 'SLOW'), lit('d', 'SNOW')]);
    await pass(30_000);
    expect(last().changed).toEqual(['b', 'c', 'd']);
    await pass(30_000);
    expect(last().changed).toEqual([]);
  });

  it('counts signs that are new, moved or gone as changed', async () => {
    await start();
    server.files['signs-bbb.json'] = [facts('a'), facts('b', { lat: 53 }), facts('d')];
    server.latest = latest([lit('a', 'QUEUE')], { signsFile: 'signs-bbb.json' });
    await pass(30_000);
    expect(last().changed).toEqual(['b', 'c', 'd']);
    expect([...last().state.signs.keys()]).toEqual(['a', 'b', 'd']);
  });
});

describe('the traffic', () => {
  const traffic = (basedOn: string) => ({ basedOn, readAt: basedOn, stretches: [], holdUps: [], unread: 0, unplaced: 0 });

  it('comes with the signs, read in the same check past the browser cache, with the time the signs changed', async () => {
    server.files['traffic.json'] = traffic('2026-12-16T11:59:00Z');
    await start();
    expect(last().state.traffic).toEqual(traffic('2026-12-16T11:59:00Z'));
    expect(last().state.changedAt).toBe('2026-12-16T12:00:00.000Z');
    expect(asked('traffic.json')).toBe(1);
    expect(server.cache[server.asked.indexOf('/live/traffic.json')]).toBe('no-store');
  });

  it('is null until there is one; the signs come all the same', async () => {
    await start();
    expect(last().state.traffic).toBeNull();
    expect(last().state.signs.size).toBe(3);
  });

  it('keeps the last good one when the next is missing or of the wrong shape', async () => {
    server.files['traffic.json'] = traffic('2026-12-16T11:59:00Z');
    await start();
    delete server.files['traffic.json'];
    await pass(30_000);
    expect(last().state.traffic).toEqual(traffic('2026-12-16T11:59:00Z'));
    server.files['traffic.json'] = { basedOn: 7 };
    await pass(30_000);
    expect(last().state.traffic).toEqual(traffic('2026-12-16T11:59:00Z'));
  });
});

describe('the issues', () => {
  const issues = (generatedAt: string) => ({
    generatedAt,
    sources: { closures: { readAt: generatedAt, late: false }, weather: { readAt: generatedAt, late: false }, floods: { readAt: generatedAt, late: false } },
    stretches: [], floods: [], counts: { closed: 0, floods: 0, weather: {} }, unplaced: 0,
  });

  it('come with the signs, in the same check, past the browser cache', async () => {
    server.files['issues.json'] = issues('2026-12-16T11:55:00Z');
    await start();
    expect(last().state.issues).toEqual(issues('2026-12-16T11:55:00Z'));
    expect(asked('issues.json')).toBe(1);
    expect(server.cache[server.asked.indexOf('/live/issues.json')]).toBe('no-store');
  });

  it('are null until there are some, and the signs come all the same', async () => {
    await start();
    expect(last().state.issues).toBeNull();
    expect(last().state.signs.size).toBe(3);
  });

  it('keep the last good file when the next is missing or of the wrong shape', async () => {
    server.files['issues.json'] = issues('2026-12-16T11:55:00Z');
    await start();
    delete server.files['issues.json'];
    await pass(30_000);
    expect(last().state.issues?.generatedAt).toBe('2026-12-16T11:55:00Z');
    server.files['issues.json'] = { generatedAt: 7 };
    await pass(30_000);
    expect(last().state.issues?.generatedAt).toBe('2026-12-16T11:55:00Z');
  });

  it('a file 21 minutes old is refused: nothing from it is shown as now', async () => {
    server.files['issues.json'] = issues('2026-12-16T11:39:00Z');
    await start();
    expect(last().state.issues).toBeNull();
  });

  it('a good file that is not followed by a newer one is dropped once it is over 20 minutes old', async () => {
    server.files['issues.json'] = issues('2026-12-16T11:55:00Z');
    await start();
    await pass(10 * MINUTE);
    expect(last().state.issues).not.toBeNull();
    await pass(6 * MINUTE);
    expect(last().state.issues).toBeNull();
  });
});

describe('when it asks', () => {
  it('asks at once and then every 30 seconds, past the browser cache', async () => {
    await start();
    expect(asked('latest.json')).toBe(1);
    await pass(90_000);
    expect(asked('latest.json')).toBe(4);
    expect(server.cache[0]).toBe('no-store');
  });

  it('does not ask while hidden, and asks at once on return', async () => {
    await start();
    await show(true);
    await pass(10 * MINUTE);
    expect(asked('latest.json')).toBe(1);
    await show(false);
    expect(asked('latest.json')).toBe(2);
    await pass(30_000);
    expect(asked('latest.json')).toBe(3);
  });

  it('asks once when the page opens in the background, and then waits', async () => {
    page.hidden = true;
    await start();
    await pass(5 * MINUTE);
    expect(asked('latest.json')).toBe(1);
  });

  it('asks at once when the connection returns', async () => {
    await start();
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(asked('latest.json')).toBe(2);
  });

  it('fetches the facts only when their name changes', async () => {
    await start();
    await pass(60_000);
    expect(asked('signs-aaa.json')).toBe(1);
  });

  it('gives up on an answer that does not come, and asks again', async () => {
    await start();
    server.slow = 10 * MINUTE;
    await pass(30_000);
    server.slow = 0;
    await pass(30_000);
    expect(states).toHaveLength(2);
  });

  it('asks no more after stop', async () => {
    await start();
    live!.stop();
    await pass(5 * MINUTE);
    await show(false);
    expect(asked('latest.json')).toBe(1);
  });
});

describe('when something fails', () => {
  it('keeps the last pair when the new facts do not load, and tries again', async () => {
    await start();
    const before = last().state;
    server.latest = latest([lit('a', 'NEW')], { signsFile: 'signs-bbb.json' });
    await pass(30_000);
    expect(states).toHaveLength(1);
    expect(last().state).toBe(before);
    server.files['signs-bbb.json'] = [facts('a')];
    await pass(30_000);
    expect(last().state.signs.get('a')!.lines).toEqual(['NEW']);
  });

  it.each([
    ['text that is not JSON', '<!doctype html>'],
    ['nothing', null],
    ['no list of lit signs', { ...latest([]), lit: undefined }],
    ['lines that are not a list', { ...latest([]), lit: [{ ...lit('a'), lines: 'QUEUE' }] }],
    ['no time', { ...latest([]), checkedAt: 'soon' }],
    ['a signs file somewhere else', { ...latest([]), signsFile: '../secret.json' }],
  ])('takes %s for a failure', async (_, broken) => {
    await start();
    server.latest = broken;
    await pass(30_000);
    expect(states).toHaveLength(1);
    server.latest = latest([]);
    await pass(30_000);
    expect(states).toHaveLength(2);
  });

  it('takes facts of the wrong shape for a failure', async () => {
    server.files['signs-aaa.json'] = [{ id: 'a' }];
    await start();
    expect(states).toHaveLength(0);
  });

  it('says so when the signs never loaded', async () => {
    server.latest = undefined;
    await start();
    expect(ages.map(age => age.text)).toEqual(['Loading the signs', 'The signs could not be loaded. Trying again every 30 seconds']);
    expect(ages.every(age => age.state === 'none')).toBe(true);
  });
});

describe('the age', () => {
  it('grows while checks fail', async () => {
    await start();
    expect(ages.at(-1)).toEqual({ text: 'Updated just now', state: 'fresh' });
    server.latest = undefined;
    await pass(2 * MINUTE + 10_000);
    expect(ages.at(-1)!.text).toBe('Updated 2 min ago');
    await pass(4 * MINUTE);
    expect(ages.at(-1)!.state).toBe('late');
  });

  it('is late the moment a page wakes after hours, until a check succeeds', async () => {
    await start();
    await show(true);
    vi.setSystemTime(Date.now() + 3 * 60 * MINUTE); // asleep: no timer ran
    ages.length = 0;
    server.slow = 1000;
    server.latest = latest([lit('a', 'QUEUE')]);
    await show(false);
    expect(ages.at(-1)).toEqual({ text: 'Updated 3 hours ago. These signs may be out of date', state: 'late' });
    await pass(1000);
    expect(ages.at(-1)!.state).toBe('fresh');
  });

  it('is late too when the device slept with the page open, before anything is asked', async () => {
    await start();
    vi.setSystemTime(Date.now() + 3 * 60 * MINUTE);
    ages.length = 0;
    server.latest = undefined;
    await pass(10_000);
    expect(ages.map(age => age.state)).toEqual(['late']);
  });

  it.each([-3, 3])('does not mind a device clock that is %i hours out', async hours => {
    server.ahead = hours * 60 * MINUTE;
    server.latest = latest([], { checkedAt: new Date(Date.now() + server.ahead - 2 * MINUTE).toISOString() });
    await start();
    expect(ages.at(-1)).toEqual({ text: 'Updated 2 min ago', state: 'fresh' });
  });

  it('is not made younger by a device clock that is set back', async () => {
    await start();
    server.latest = undefined;
    await pass(3 * MINUTE);
    vi.setSystemTime(Date.now() - 60 * MINUTE);
    await pass(10_000);
    expect(ages.at(-1)!.text).toBe('Updated 3 min ago');
  });

  it('counts the time an answer lay in a cache on the way', async () => {
    server.latest = latest([], { checkedAt: new Date(START - 2 * MINUTE).toISOString() });
    server.headers = { Date: new Date(START - 2 * MINUTE).toUTCString(), Age: '120' };
    await start();
    expect(ages.at(-1)!.text).toBe('Updated 2 min ago');
  });

  it('keeps the signs offline, and says it is offline', async () => {
    await start();
    device.onLine = false;
    window.dispatchEvent(new Event('offline'));
    expect(ages.at(-1)).toEqual({ text: 'Offline. Updated just now', state: 'offline' });
    expect(states).toHaveLength(1);
  });

  it('is told only when it changes', async () => {
    await start();
    await pass(30_000);
    expect(ages.map(age => age.text)).toEqual(['Loading the signs', 'Updated just now']);
  });

  it("knows the server's time, whatever the device's clock says", async () => {
    server.ahead = 3 * 60 * MINUTE;
    await start();
    await pass(10_000);
    expect(live!.now().toISOString()).toBe('2026-12-16T15:00:10.000Z');
  });
});
