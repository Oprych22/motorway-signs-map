import type { Map } from 'maplibre-gl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { meltTo, MELT_MS, type Band } from '../../web/src/map/melt.ts';

const band = (id: string, trouble: 'queue' | 'slow' = 'queue', from = 52): Band => ({
  type: 'Feature', geometry: { type: 'LineString', coordinates: [[-1, from], [-1, 53]] }, properties: { id, trouble, stale: false },
});

/** A map with one source that remembers what it was given. */
function fakeMap() {
  const states: Record<string, number> = {};
  let keys: string[] = [];
  const source = {
    setData: vi.fn((data: { features: { properties: { key: string } }[] }) => {
      keys = data.features.map(f => f.properties.key);
      return Promise.resolve();
    }),
  };
  const map = {
    getSource: () => source,
    setFeatureState: ({ id }: { id: string }, { shown }: { shown: number }) => { states[id] = shown; },
  };
  /** What can be seen: a band without a state is whole. */
  const seen = (): Record<string, number> => Object.fromEntries(keys.map(key => [key.split('|').slice(0, 2).join(' '), states[key] ?? 1]));
  return { map: map as unknown as Map, source, seen, renew: () => { map.getSource = () => ({ ...source }); } };
}

let now = 0;
let frames: ((at: number) => void)[] = [];
async function run(ms: number): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  for (const end = now + ms; now < end;) {
    now += 10;
    for (const frame of frames.splice(0)) frame(now);
  }
}
beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (f: (at: number) => void) => frames.push(f));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('meltTo', () => {
  it('without melting shows the new bands whole and no others', () => {
    const { map, seen } = fakeMap();
    meltTo(map, 'traffic', [band('a')], false);
    meltTo(map, 'traffic', [band('b')], false);
    expect(seen()).toEqual({ 'b queue': 1 });
    expect(frames).toHaveLength(0);
  });

  it('brings in what is new, takes out what is gone, and leaves the rest alone', async () => {
    const { map, seen } = fakeMap();
    meltTo(map, 'traffic', [band('a'), band('b')], false);
    meltTo(map, 'traffic', [band('b'), band('c')], true);
    expect(seen()).toEqual({ 'a queue': 1, 'b queue': 1, 'c queue': 0 });
    await run(MELT_MS / 2);
    const half = seen();
    expect(half['a queue']).toBeGreaterThan(0.3);
    expect(half['a queue']).toBeLessThan(0.7);
    expect(half['c queue']).toBeCloseTo(1 - half['a queue']!, 5);
    expect(half['b queue']).toBe(1);
    await run(MELT_MS);
    expect(seen()).toEqual({ 'a queue': 0, 'b queue': 1, 'c queue': 1 });
    expect(frames).toHaveLength(0); // and then it rests
  });

  it('a band that changes from queue to slow melts from one into the other', async () => {
    const { map, seen } = fakeMap();
    meltTo(map, 'traffic', [band('a')], false);
    meltTo(map, 'traffic', [band('a', 'slow')], true);
    await run(2 * MELT_MS);
    expect(seen()).toEqual({ 'a queue': 0, 'a slow': 1 });
  });

  it('a step before the last has ended goes on from where it is, and back again is whole', async () => {
    const { map, seen } = fakeMap();
    meltTo(map, 'traffic', [band('a')], false);
    meltTo(map, 'traffic', [], true);
    await run(MELT_MS / 2);
    const left = seen()['a queue']!;
    meltTo(map, 'traffic', [band('a')], true);
    expect(seen()['a queue']).toBe(left);
    await run(2 * MELT_MS);
    expect(seen()).toEqual({ 'a queue': 1 });
  });

  it('drops a band that has gone at the next step', async () => {
    const { map, seen } = fakeMap();
    meltTo(map, 'traffic', [band('a')], false);
    meltTo(map, 'traffic', [band('b')], true);
    await run(2 * MELT_MS);
    meltTo(map, 'traffic', [band('b'), band('c')], true);
    expect(Object.keys(seen())).toEqual(['b queue', 'c queue']);
  });

  it('without melting ends a melting that goes on: back to live leaves nothing of the past', async () => {
    const { map, seen } = fakeMap();
    meltTo(map, 'traffic', [band('a')], false);
    meltTo(map, 'traffic', [band('b')], true);
    await run(MELT_MS / 2);
    meltTo(map, 'traffic', [band('a')], false);
    expect(seen()).toEqual({ 'a queue': 1 });
    await run(MELT_MS);
    expect(seen()).toEqual({ 'a queue': 1 });
  });

  it('the same bands again are not given to the map', () => {
    const { map, source } = fakeMap();
    meltTo(map, 'traffic', [band('a')], false);
    meltTo(map, 'traffic', [band('a')], true);
    expect(source.setData).toHaveBeenCalledTimes(1);
  });

  it('on a new style everything is whole at once', () => {
    const { map, source, seen, renew } = fakeMap();
    meltTo(map, 'traffic', [band('a')], false);
    renew();
    meltTo(map, 'traffic', [band('b')], true);
    expect(source.setData).toHaveBeenCalledTimes(2);
    expect(seen()).toEqual({ 'b queue': 1 });
  });
});
