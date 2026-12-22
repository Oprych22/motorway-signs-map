import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import type { RoadEvent } from '../../src/events/types.ts';
import { isShownFlood, isWarning, type Outline, type OutlineCache, outlineOf, readOutline, stretchesTouching } from '../../src/issues/floods.ts';
import type { Point } from '../../src/network/geo.ts';
import { ShapeError } from '../../src/signs/parse.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const area = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/flood-area.json.gz', import.meta.url))).toString('utf8')) as unknown;

const flood = (over: Partial<RoadEvent>): RoadEvent => ({
  source: 'floods', id: 'X', kind: 'flood', title: 'Flood alert', place: 'Somewhere', status: 'Flood alert',
  start: null, end: null, line: [], level: 3, ...over,
});

describe('readOutline', () => {
  test('the real area, a MultiPolygon of two, gives one outer ring for each', () => {
    const outline = readOutline(area);
    expect(outline).toHaveLength(2);
    expect(outline[0]!.length).toBeGreaterThanOrEqual(4);
    // [lat, lon]: the Severn Vyrnwy confluence is at about 52.75 N, 2.93 W.
    expect(outline[0]![0]![0]).toBeCloseTo(52.75, 1);
    expect(outline[0]![0]![1]).toBeCloseTo(-2.93, 1);
  });

  test('a bare Polygon, a Feature and a FeatureCollection all read', () => {
    const polygon = { type: 'Polygon', coordinates: [[[-1, 52], [-0.9, 52], [-0.9, 52.1], [-1, 52]], [[-0.95, 52.01], [-0.94, 52.01], [-0.95, 52.02]]] };
    const ring = [[52, -1], [52, -0.9], [52.1, -0.9], [52, -1]];
    expect(readOutline(polygon)).toEqual([ring]);
    expect(readOutline({ type: 'Feature', geometry: polygon })).toEqual([ring]);
    expect(readOutline({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: polygon }] })).toEqual([ring]);
  });

  test.each<[string, unknown]>([
    ['nothing', null],
    ['a web page', '<html>'],
    ['no rings', { type: 'Polygon', coordinates: [] }],
    ['a point', { type: 'Point', coordinates: [-1, 52] }],
  ])('%s is a ShapeError', (_name, bad) => {
    expect(() => readOutline(bad)).toThrow(ShapeError);
  });
});

describe('stretchesTouching', () => {
  // A square around a point on the M6 between J19 and J20, and one beside the road.
  const line = roads.byId.get('M6/northbound/J19-J20')!.line;
  const mid = Math.floor(line.length / 2);
  const [a, b] = [line[mid - 1]!, line[mid + 1]!];
  const kmPerLon = 111.195 * Math.cos((a[0] * Math.PI) / 180);
  const [east, north] = [(b[1] - a[1]) * kmPerLon, (b[0] - a[0]) * 111.195];
  const length = Math.hypot(east, north);
  /** Km across the road (to the right of travel) and along it, from the middle point. */
  const at = (across: number, along: number): Point => {
    const [e, n] = [(east * along + north * across) / length, (north * along - east * across) / length];
    return [line[mid]![0] + n / 111.195, line[mid]![1] + e / kmPerLon];
  };
  const square = (across: number, half: number): Outline => [[
    at(across - half, -half), at(across + half, -half), at(across + half, half), at(across - half, half), at(across - half, -half),
  ]];

  test('a square across the road touches its stretches at 0 m', () => {
    const touched = stretchesTouching(square(0, 0.1), roads, 0);
    expect(touched).toContain('M6/northbound/J19-J20');
    expect(touched.every(id => id.startsWith('M6/'))).toBe(true);
  });

  test('a square 300 m off the road touches it within 500 m, not at 0 m', () => {
    // Its near edge is 300 m from the road; the far carriageway is further off still.
    const beside = square(0.4, 0.1);
    expect(stretchesTouching(beside, roads, 0)).toEqual([]);
    expect(stretchesTouching(beside, roads, 500)).toContain('M6/northbound/J19-J20');
  });

  test('a square wholly inside a stretch\'s bend still counts when the road passes through it', () => {
    expect(stretchesTouching(square(0, 0.02), roads, 0)).toContain('M6/northbound/J19-J20');
  });

  test('the real area takes well under a second', () => {
    const started = performance.now();
    stretchesTouching(readOutline(area), roads, 500);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('which floods show', () => {
  test.each<[string, Partial<RoadEvent>, boolean, boolean]>([
    ['a severe warning', { level: 1, title: 'Severe flood warning' }, true, true],
    ['a warning', { level: 2, title: 'Flood warning' }, true, true],
    ['an alert', { level: 3, title: 'Flood alert' }, true, false],
    ['no longer in force', { level: 4, title: 'Warning no longer in force' }, false, false],
    ['a warning with no level, by its words', { level: null, title: 'flood WARNING' }, true, true],
    ['no longer in force with no level', { level: null, title: 'Warning no longer in force' }, false, false],
  ])('%s', (_name, over, shown, warning) => {
    expect(isShownFlood(flood(over))).toBe(shown);
    expect(isWarning(flood(over))).toBe(warning);
  });
});

describe('outlineOf', () => {
  const memory = (): OutlineCache & { store: Map<string, unknown> } => {
    const store = new Map<string, unknown>();
    return {
      store,
      get: async id => (store.get(id) as Awaited<ReturnType<OutlineCache['get']>>) ?? null,
      put: async (id, value) => { store.set(id, value); },
    };
  };
  const polygon = { type: 'Polygon', coordinates: [[[-1, 52], [-0.9, 52], [-0.9, 52.1], [-1, 52]]] };
  const t = (iso: string) => new Date(iso);

  test('fetched once, then read from the cache', async () => {
    const cache = memory();
    let fetched = 0;
    const fetchOutline = async () => { fetched++; return polygon; };
    expect(await outlineOf('A', cache, fetchOutline, t('2026-12-17T20:00:00Z'))).toHaveLength(1);
    expect(await outlineOf('A', cache, fetchOutline, t('2026-12-18T20:00:00Z'))).toHaveLength(1);
    expect(fetched).toBe(1);
  });

  test('fetched again after 30 days', async () => {
    const cache = memory();
    let fetched = 0;
    const fetchOutline = async () => { fetched++; return polygon; };
    await outlineOf('A', cache, fetchOutline, t('2026-12-01T00:00:00Z'));
    await outlineOf('A', cache, fetchOutline, t('2026-12-31T00:00:01Z'));
    expect(fetched).toBe(2);
  });

  test('a failure is kept, gives null and is not tried again within the hour', async () => {
    const cache = memory();
    let fetched = 0;
    const failing = async () => { fetched++; throw new Error('EA is down'); };
    expect(await outlineOf('A', cache, failing, t('2026-12-17T20:00:00Z'))).toBeNull();
    expect(await outlineOf('A', cache, failing, t('2026-12-17T20:59:00Z'))).toBeNull();
    expect(fetched).toBe(1);
    expect(await outlineOf('A', cache, async () => polygon, t('2026-12-17T21:01:00Z'))).toHaveLength(1);
  });

  test('an answer that is no outline counts as a failure', async () => {
    const cache = memory();
    expect(await outlineOf('A', cache, async () => '<html>', t('2026-12-17T20:00:00Z'))).toBeNull();
    expect(cache.store.get('A')).toEqual({ failedAt: '2026-12-17T20:00:00.000Z' });
  });

  test('an old outline whose refetch fails is still used, and kept', async () => {
    const cache = memory();
    await outlineOf('A', cache, async () => polygon, t('2026-11-01T00:00:00Z'));
    let fetched = 0;
    const failing = async () => { fetched++; throw new Error('down'); };
    expect(await outlineOf('A', cache, failing, t('2026-12-17T20:00:00Z'))).toHaveLength(1);
    expect(cache.store.get('A')).toMatchObject({ fetchedAt: '2026-11-01T00:00:00.000Z', failedAt: '2026-12-17T20:00:00.000Z' });
    expect(await outlineOf('A', cache, failing, t('2026-12-17T20:30:00Z'))).toHaveLength(1);
    expect(fetched).toBe(1);
  });

  test('told not to fetch, a missing outline is null and nothing is written, so a later run fetches it', async () => {
    const cache = memory();
    let asked = 0;
    expect(await outlineOf('A', cache, async () => { asked += 1; return polygon; }, t('2026-12-17T20:00:00Z'), () => false)).toBeNull();
    expect(asked).toBe(0);
    expect(cache.store.size).toBe(0);
  });
});
