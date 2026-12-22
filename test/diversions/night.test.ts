import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { closedRun, mayShow, runKey, type Roads } from '../../src/diversions/decide.ts';
import type { Route } from '../../src/diversions/types.ts';
import { collectSource } from '../../src/events/collect.ts';
import { SOURCES } from '../../src/events/registry.ts';
import type { EventStore, Freshness, RoadEvent, SourceName } from '../../src/events/types.ts';
import { readIssues } from '../../src/issues/read.ts';
import { rememberPlaces } from '../../src/issues/places.ts';
import type { Capture } from '../../src/store/capture.ts';
import { readTraffic } from '../../src/traffic/read.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';

/**
 * The night of 18 December 2026 as production had it: five answers with the planned closures, cut to those that touch the
 * roads below, and the signs that named each closed road at the moment asked.
 */
interface Night {
  captures: Capture[];
  signs: { at: string; lit: Parameters<typeof readTraffic>[0]['lit']; facts: Parameters<typeof readTraffic>[1] }[];
}
const night = JSON.parse(brotliDecompressSync(readFileSync(new URL('../fixtures/night-2026-12-18.json.br', import.meta.url))).toString('utf8')) as Night;
const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const places = rememberPlaces(roads);
const data = (name: string) => JSON.parse(readFileSync(new URL(`../../data/${name}`, import.meta.url), 'utf8')) as unknown;
const { routes } = data('diversions.json') as { routes: Record<string, string> };

/** What the store holds after the last answer before `at`. */
async function storeAt(at: Date): Promise<RoadEvent[]> {
  const held = new Map<string, RoadEvent>();
  const events: EventStore = {
    readEvents: async () => new Map(held),
    apply: async (_source, { put, removed }) => {
      for (const e of put) held.set(e.id, e);
      for (const id of removed) held.delete(id);
    },
    writeFreshness: async () => {},
    readFreshness: async () => null,
  };
  const definition = { ...SOURCES['closures-planned'].definition, minEvents: 1 };
  for (const { fetchedAt, pages } of night.captures.filter(c => Date.parse(c.fetchedAt) <= at.getTime())) {
    await collectSource({ definition, source: { fetchPages: async () => pages }, saveRaw: async () => '', events, now: () => new Date(fetchedAt) });
  }
  return [...held.values()];
}

async function roadsAt(time: string): Promise<Roads> {
  const now = new Date(time);
  const lit = night.signs.filter(s => s.at === time);
  const fresh = new Map((['closures-planned', 'closures-unplanned', 'weather', 'floods'] as const)
    .map((source): [SourceName, Freshness] => [source, { source, okAt: time, eventCount: 1 }]));
  return {
    traffic: readTraffic(
      { checkedAt: time, changedAt: time, recorded: false, signsFile: '', lit: lit.flatMap(s => s.lit) }, lit.flatMap(s => s.facts), roads, now,
    ),
    issues: readIssues({
      closures: await storeAt(now), floods: [], weather: null, outlines: new Map(), fresh, roads, points: new Map(), now,
      env: 'production', rule: 'active', places,
    }),
  };
}

describe('the night of 18 December 2026', () => {
  test.each([
    ['M180/eastbound/J4-J5', '2026-12-18T15:40:00Z'],
    ['M42/northbound/J3-J3A', '2026-12-18T17:30:00Z'], // its planned link road closure starts at 21:00
    ['M6/northbound/J5-J6', '2026-12-18T22:45:00Z'], // whatever the A46 at the M6's other end does
    ['M6/southbound/J34-J33', '2026-12-19T03:40:00Z'],
  ])('a route for %s at %s', async (id, at) => {
    const given = await roadsAt(at);
    const run = closedRun(id, given);
    expect(run).toEqual([id]);
    const route = data(`diversions/${routes[runKey(run!)]}`) as Route;
    expect(mayShow(route, run!, given)).toBe(true);
  });

  test.each([
    ['A1(M)/northbound/J58-J59', '2026-12-18T20:45:00Z'],
    ['M54/eastbound/J3-J2', '2026-12-18T22:45:00Z'],
  ])('none for %s at %s: its closure was planned', async (id, at) => {
    const given = await roadsAt(at);
    expect(given.traffic!.stretches.find(s => s.id === id)?.closedBy?.length).toBeGreaterThan(1);
    expect(routes[runKey([id])] !== undefined && existsSync(new URL(`../../data/diversions/${routes[runKey([id])]}`, import.meta.url))).toBe(true);
    expect(closedRun(id, given)).toBeNull();
    expect(closedRun(id, { ...given, issues: { ...given.issues!, plannedShut: { stretches: [], roads: [] } } })).toEqual([id]);
  });

  test('works that finished early are remembered, and not on the map', async () => {
    const title = 'M62 westbound Jct 30 entry slip road closure';
    const { issues } = await roadsAt('2026-12-19T03:40:00Z');
    const last = night.captures.at(-1)!;
    expect(SOURCES['closures-planned'].definition.parse!(last.pages).filter(e => e.title === title && e.status === 'active')).toEqual([]);
    expect(issues!.plannedShut!.stretches).toContain('M62/westbound/J31-J30');
    expect(issues!.stretches.flatMap(s => s.now).filter(i => i.detail === title && i.confirmed)).toEqual([]);
  });
});
