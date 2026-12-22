import { describe, expect, it } from 'vitest';
import type { IssuesFile, StretchIssues } from '../../src/issues/types.ts';
import { floodFeatures, symbolFeatures, symbolOffset } from '../../web/src/map/issues.ts';
import type { Lines } from '../../web/src/map/traffic.ts';

/** Northbound, then eastbound: about 1.1 km a step. */
const north: [number, number][] = [[-1, 52], [-1, 52.01], [-1, 52.02]];
const east: [number, number][] = [[-1, 52], [-0.99, 52], [-0.98, 52]];
const lines: Lines = new Map([['a', north], ['b', east], ['c', north]]);

const stretch = (id: string, over: Partial<StretchIssues> = {}): StretchIssues => ({ id, now: [], comingUp: [], worst: null, symbol: null, ...over });
const file = (stretches: StretchIssues[], over: Partial<IssuesFile> = {}): IssuesFile => ({
  generatedAt: '2026-12-17T22:10:00Z',
  sources: { closures: { readAt: 'x', late: false }, weather: { readAt: 'x', late: false }, floods: { readAt: 'x', late: false } },
  stretches, floods: [], counts: { closed: 0, floods: 0, weather: {} }, unplaced: 0, ...over,
});

describe('symbolFeatures', () => {
  it('one point a stretch with a symbol, at the middle of its line, left of travel', () => {
    const f = symbolFeatures(file([stretch('a', { symbol: 'gusts' }), stretch('b', { symbol: 'flood' }), stretch('c'), stretch('gone', { symbol: 'fog' })]), lines);
    expect(f.features.map(x => x.properties)).toEqual([
      { id: 'a', symbol: 'gusts', late: false, side: 270, bin: 12 },
      { id: 'b', symbol: 'flood', late: false, side: 0, bin: 0 },
    ]);
    const [lon, lat] = f.features[0]!.geometry.coordinates as [number, number];
    expect(lon).toBeCloseTo(-1, 9);
    expect(lat).toBeCloseTo(52.01, 9);
  });

  it('a late source\'s symbols are late', () => {
    const f = symbolFeatures(file([stretch('a', { symbol: 'gusts' }), stretch('b', { symbol: 'flood' })], {
      sources: { closures: { readAt: 'x', late: false }, weather: { readAt: 'x', late: true }, floods: { readAt: 'x', late: false } },
    }), lines);
    expect(f.features.map(x => x.properties.late)).toEqual([true, false]);
  });

  it('nothing from no file', () => {
    expect(symbolFeatures(null, lines).features).toEqual([]);
  });
});

describe('symbolOffset', () => {
  it('points away from the road on the side it is set: north is up the screen', () => {
    expect(symbolOffset(0, 10)).toEqual([0, -10]);
    const [x, y] = symbolOffset(4, 10);
    expect(x).toBeCloseTo(10, 6);
    expect(y).toBeCloseTo(0, 6);
  });
});

describe('floodFeatures', () => {
  const outline: [number, number][][] = [[[-1, 52], [-0.9, 52], [-0.9, 52.1], [-1, 52]]];
  it('warnings with an outline only, one polygon a ring', () => {
    const f = floodFeatures(file([], {
      floods: [
        { id: 'W', title: 'Flood warning', place: 'P', warning: true, outline, placed: true },
        { id: 'A', title: 'Flood alert', place: 'P', warning: false, outline, placed: true },
        { id: 'N', title: 'Flood warning', place: 'P', warning: true, outline: null, placed: true },
      ],
    }));
    expect(f.features).toEqual([{ type: 'Feature', geometry: { type: 'Polygon', coordinates: outline }, properties: { id: 'W', warning: true } }]);
  });

  it('nothing from no file', () => {
    expect(floodFeatures(null).features).toEqual([]);
  });
});
