import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import type { EventStore, Freshness, RoadEvent, SourceName } from '../../src/events/types.ts';
import type { OutlineCache } from '../../src/issues/floods.ts';
import { runIssues } from '../../src/issues/run.ts';
import type { IssuesFile } from '../../src/issues/types.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const weather = (JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/weather.json.gz', import.meta.url))).toString('utf8')) as { pages: unknown[] }).pages;
const NOW = new Date('2026-12-17T22:10:00Z');

const closure: RoadEvent = {
  source: 'closures-planned', id: 'c1', kind: 'closure', title: 'M6 Southbound Jct 6 to Jct 5 carriageway closure', place: '',
  status: 'active', start: '2026-12-17T21:00:00Z', end: '2026-12-18T06:00:00Z', line: [], management: 'carriagewayClosures',
};
const aRoad: RoadEvent = { ...closure, id: 'c2', title: 'A30 eastbound Innis Down to Callywith carriageway closure' };
const flood: RoadEvent = {
  source: 'floods', id: 'F1', kind: 'flood', title: 'Flood warning', place: 'River Somewhere', status: 'Flood warning',
  start: '2026-12-17T20:00:00.000Z', end: null, line: [], level: 2,
};

function setUp(over: { events?: Partial<Record<SourceName, RoadEvent[]>>; failing?: boolean } = {}) {
  const events: Pick<EventStore, 'readEvents' | 'readFreshness'> = {
    async readEvents(source) {
      if (over.failing) throw new Error('DynamoDB is down');
      return new Map((over.events?.[source] ?? []).map(e => [e.id, e]));
    },
    async readFreshness(source): Promise<Freshness> { return { source, okAt: NOW.toISOString(), eventCount: 1 }; },
  };
  const cache = new Map<string, unknown>();
  const outlines: OutlineCache = {
    get: async id => (cache.get(id) as Awaited<ReturnType<OutlineCache['get']>>) ?? null,
    put: async (id, v) => { cache.set(id, v); },
  };
  const written: IssuesFile[] = [];
  const logged: object[] = [];
  return { events, outlines, cache, written, logged };
}

const run = (s: ReturnType<typeof setUp>, over: Partial<Parameters<typeof runIssues>[0]> = {}) => runIssues({
  events: s.events, weather: async () => weather, outlines: s.outlines,
  fetchOutline: async () => { throw new Error('not asked for'); },
  write: async body => { s.written.push(body); }, roads, now: () => NOW, env: 'staging',
  log: line => { s.logged.push(line); }, ...over,
});

describe('runIssues', () => {
  test('one write a run, at the run\'s time, with the closure on its stretch', async () => {
    const s = setUp({ events: { 'closures-planned': [closure] } });
    expect(await run(s, { closuresReplayOf: '2026-12-15' })).toEqual({ stretches: expect.any(Number), closed: 1, unplaced: 0 });
    expect(s.written).toHaveLength(1);
    expect(s.written[0]!.generatedAt).toBe(NOW.toISOString());
    expect(s.written[0]!.sources.closures.replayOf).toBe('2026-12-15');
    expect(s.written[0]!.stretches.find(x => x.id === 'M6/southbound/J6-J5')?.worst).toBe('closed');
  });

  test('no weather answer: no weather issues, and no throw', async () => {
    const s = setUp();
    await run(s, { weather: async () => null });
    expect(s.written[0]!.counts.weather).toEqual({});
  });

  test('a weather answer of the wrong shape is logged and read as none', async () => {
    const s = setUp();
    await run(s, { weather: async () => [{ reason: 'Oops' }] });
    expect(s.written).toHaveLength(1);
    expect(s.logged).toContainEqual(expect.objectContaining({ weather: expect.stringMatching(/not a list/) }));
  });

  test('a flood outline that fails to fetch is cached as failed, and the run still writes', async () => {
    const s = setUp({ events: { floods: [flood] } });
    await run(s, { fetchOutline: async () => { throw new Error('EA is down'); } });
    expect(s.cache.get('F1')).toEqual({ failedAt: NOW.toISOString() });
    expect(s.written[0]!.floods).toEqual([expect.objectContaining({ id: 'F1', outline: null })]);
  });

  test('each unplaced closure is logged once a run, by its description and reason', async () => {
    const s = setUp({ events: { 'closures-planned': [aRoad, { ...aRoad, id: 'c3' }] } });
    expect((await run(s)).unplaced).toBe(2);
    expect(s.logged.filter(l => 'unplaced' in l)).toEqual([{ unplaced: aRoad.title, reason: 'not on the network', records: 2 }]);
  });

  test('speed limits are on their stretches, and those left out are one line in the log', async () => {
    const limit: RoadEvent = {
      source: 'speed-limits-unplanned', id: 'signs/a', kind: 'speedLimit', title: '', place: 'M6 northbound between J4 and J4A', status: 'active',
      start: '2026-12-17T21:00:00Z', end: null, line: [], lines: [roads.byId.get('M6/northbound/J4-J4A')!.line], km: 6, mph: 40, advisory: false,
    };
    const within = { ...limit, id: 'signs/b', place: 'M6 northbound within J6' };
    const s = setUp({ events: { 'speed-limits-unplanned': [limit, within], 'speed-limits-planned': [{ ...within, source: 'speed-limits-planned' }] } });
    expect((await run(s)).unplaced).toBe(0);
    expect(s.written[0]!.stretches.find(x => x.id === 'M6/northbound/J4-J4A')?.limits).toMatchObject([{ mph: 40 }]);
    expect(s.written[0]!.limitsReadAt).toEqual({ signs: NOW.toISOString(), roadworks: NOW.toISOString() });
    expect(s.logged).toEqual([{ limits: 1, notPlaced: { unread: 2 } }]);
  });

  test('the store failing makes the run throw, so SQS tries again', async () => {
    const s = setUp({ failing: true });
    await expect(run(s)).rejects.toThrow('DynamoDB is down');
    expect(s.written).toHaveLength(0);
  });

  test('a surge of new flood areas: at most 8 asked at once and 10 a run; the rest wait for later runs', async () => {
    const floods = Array.from({ length: 30 }, (_, i) => ({ ...flood, id: `F${i}` }));
    const s = setUp({ events: { floods } });
    let [open, most, asked] = [0, 0, 0];
    const fetchOutline = async (): Promise<unknown> => {
      asked += 1;
      most = Math.max(most, (open += 1));
      await new Promise(done => setTimeout(done, 5));
      open -= 1;
      return { type: 'Polygon', coordinates: [[[-2.44, 53.31], [-2.42, 53.31], [-2.42, 53.33], [-2.44, 53.33], [-2.44, 53.31]]] };
    };
    await run(s, { fetchOutline });
    expect(asked).toBe(10);
    expect(most).toBeLessThanOrEqual(8);
    expect(s.written[0]!.floods.filter(f => f.placed)).toHaveLength(10);
    expect(s.written[0]!.floods.filter(f => !f.placed)).toHaveLength(20);
    // Not marked as failed: the next run fetches the next 10.
    expect([...s.cache.keys()]).toHaveLength(10);
    await run(s, { fetchOutline });
    expect(asked).toBe(20);
  });

  test('no new flood areas are fetched once the run is short of time', async () => {
    const s = setUp({ events: { floods: [flood] } });
    let asked = 0;
    await run(s, { fetchOutline: async () => { asked += 1; return {}; }, timeLeftMs: () => 10_000 });
    expect(asked).toBe(0);
    expect(s.written[0]!.floods).toEqual([expect.objectContaining({ id: 'F1', placed: false })]);
  });
});
