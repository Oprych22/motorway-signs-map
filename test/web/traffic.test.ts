import { describe, expect, it } from 'vitest';
import { bandFeatures, isStale, pickBand, sliceFrom, STALE_MS, type Lines } from '../../web/src/map/traffic.ts';
import type { StretchTraffic, TrafficFile } from '../../src/traffic/types.ts';
import type { IssuesFile } from '../../src/issues/types.ts';

/** About 1.1 km a step, going north. */
const line: [number, number][] = [[-1, 52], [-1, 52.01], [-1, 52.02]];
const KM = 1.11195;

describe('sliceFrom', () => {
  it('at 0 is the whole line', () => {
    expect(sliceFrom(line, 0)).toEqual(line);
  });

  it('at its length or past it is the last point twice', () => {
    expect(sliceFrom(line, 2 * KM)).toEqual([line[2], line[2]]);
    expect(sliceFrom(line, 99)).toEqual([line[2], line[2]]);
  });

  it('half-way along a segment starts at a point in between', () => {
    const part = sliceFrom(line, 1.5 * KM);
    expect(part).toHaveLength(2);
    expect(part[0]![0]).toBeCloseTo(-1, 6);
    expect(part[0]![1]).toBeCloseTo(52.015, 4);
    expect(part[1]).toEqual(line[2]);
  });
});

const stretch = (id: string, over: Partial<StretchTraffic> = {}): StretchTraffic => ({
  id, trouble: 'queue', fromKm: 0, here: [], named: [], since: null, other: [], ...over,
});
const traffic = (stretches: StretchTraffic[], basedOn = '2026-12-15T15:00:00Z'): TrafficFile => ({
  basedOn, readAt: basedOn, stretches, holdUps: [], unread: 0, unplaced: 0,
});
const lines: Lines = new Map([['a', line], ['b', line], ['c', line]]);

describe('bandFeatures', () => {
  it('one feature for each stretch with trouble and a line, from where the trouble starts', () => {
    const f = bandFeatures(traffic([
      stretch('a', { fromKm: 1.5 * KM }),
      stretch('b', { trouble: null, speed: { mph: 60, at: 'x' } }),
      stretch('c', { trouble: 'closed' }),
      stretch('not-on-the-page'),
    ]), null, lines, false);
    expect(f.features.map(x => x.properties)).toEqual([
      { id: 'a', trouble: 'queue', stale: false },
      { id: 'c', trouble: 'closed', stale: false },
    ]);
    expect(f.features[0]!.geometry.coordinates).toHaveLength(2);
  });

  it('marks every feature stale when the traffic is', () => {
    expect(bandFeatures(traffic([stretch('a')]), null, lines, true).features[0]!.properties.stale).toBe(true);
  });

  const issues = (closed: string[], late = false): IssuesFile => ({
    generatedAt: '2026-12-17T22:10:00Z',
    sources: { closures: { readAt: 'x', late }, weather: { readAt: 'x', late: false }, floods: { readAt: 'x', late: false } },
    stretches: closed.map(id => ({ id, now: [], comingUp: [], worst: 'closed' as const, symbol: null })),
    floods: [], counts: { closed: closed.length, floods: 0, weather: {} }, unplaced: 0,
  });

  it('a closure beats the signs\' queue on the same stretch: one closed band, the whole stretch', () => {
    const f = bandFeatures(traffic([stretch('a', { fromKm: 1.5 * KM })]), issues(['a']), lines, false);
    expect(f.features.map(x => x.properties)).toEqual([{ id: 'a', trouble: 'closed', stale: false }]);
    expect(f.features[0]!.geometry.coordinates).toEqual(line);
  });

  it('a closure alone draws closed from km 0, grey when closures are late', () => {
    expect(bandFeatures(traffic([]), issues(['b']), lines, false).features.map(x => x.properties))
      .toEqual([{ id: 'b', trouble: 'closed', stale: false }]);
    expect(bandFeatures(traffic([]), issues(['b'], true), lines, false).features.map(x => x.properties))
      .toEqual([{ id: 'b', trouble: 'closed', stale: true }]);
  });

  it('closures from the issues are not greyed by late signs, and the signs\' bands are not by late closures', () => {
    const f = bandFeatures(traffic([stretch('a')]), issues(['b'], true), lines, true);
    expect(f.features.map(x => x.properties)).toEqual([
      { id: 'a', trouble: 'queue', stale: true },
      { id: 'b', trouble: 'closed', stale: true },
    ]);
    const g = bandFeatures(traffic([stretch('a')]), issues(['b'], true), lines, false);
    expect(g.features.map(x => x.properties)).toEqual([
      { id: 'a', trouble: 'queue', stale: false },
      { id: 'b', trouble: 'closed', stale: true },
    ]);
  });

  it('no issues file, or no traffic file, still draws what the other has', () => {
    expect(bandFeatures(traffic([stretch('a')]), null, lines, false).features).toHaveLength(1);
    expect(bandFeatures(null, issues(['c']), lines, false).features).toHaveLength(1);
  });
});

describe('isStale', () => {
  const at = (ms: number) => new Date(Date.parse('2026-12-15T15:00:00Z') + ms).toISOString();
  it('is not at 5 minutes behind the signs', () => {
    expect(isStale(traffic([]), at(STALE_MS))).toBe(false);
  });
  it('is at 5 minutes and 1 second behind', () => {
    expect(isStale(traffic([]), at(STALE_MS + 1000))).toBe(true);
  });
});

describe('pickBand', () => {
  const band = (id: string, trouble: 'queue' | 'slow' | 'closed') => ({ id, trouble, stale: false });

  it('takes the worst trouble under the finger: far out both carriageways lie there', () => {
    expect(pickBand([band('M25/clockwise/J5-J6', 'slow'), band('M25/anti-clockwise/J6-J5', 'queue')])).toBe('M25/anti-clockwise/J6-J5');
    expect(pickBand([band('a/b/c', 'queue'), band('d/e/f', 'closed'), band('g/h/i', 'queue')])).toBe('d/e/f');
  });

  it('the first of equals, and nothing from nothing', () => {
    expect(pickBand([band('a/b/c', 'slow'), band('d/e/f', 'slow')])).toBe('a/b/c');
    expect(pickBand([])).toBeUndefined();
  });
});
