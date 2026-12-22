import { describe, expect, it } from 'vitest';
import { markerAt, nearest, signFeatures, type MapSign } from '../../web/src/map/signs.ts';

const sign = (id: string, lit = false): MapSign => ({ id, lat: 52.5, lon: -1.9, lit });

describe('signFeatures', () => {
  it('puts the marker to the left of travel', () => {
    const { features } = signFeatures([sign('north'), sign('east'), sign('west')], { north: 0, east: 90, west: 270 });
    expect(features.map(f => [f.properties.id, f.properties.side])).toEqual([
      ['north', 270],
      ['east', 0],
      ['west', 180],
    ]);
  });

  it('keeps a sign without a heading, with no side', () => {
    const { features } = signFeatures([sign('a')], {});
    expect(features).toEqual([
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-1.9, 52.5] }, properties: { id: 'a', lit: false, side: null } },
    ]);
  });

  it('sorts lit signs before blank ones, and leaves the list it was given alone', () => {
    const signs = [sign('a'), sign('b', true), sign('c'), sign('d', true)];
    const { features } = signFeatures(signs, {});
    expect(features.map(f => f.properties.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(signs.map(s => s.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('markerAt', () => {
  it('is where the marker stands, seen from the road', () => {
    expect(markerAt(12, 0)).toEqual([0, -14]); // above
    const [x, y] = markerAt(12, 270);
    expect(x).toBeCloseTo(-14);
    expect(y).toBeCloseTo(0);
  });

  it('is further out close up, and on the road for lights and unknown headings', () => {
    expect(markerAt(17, 0)[1]).toBeCloseTo(-14 * 1.6);
    expect(markerAt(15.5, 0)[1]).toBeCloseTo(-14 * 1.3);
    expect(markerAt(7.9, 90)).toEqual([0, 0]);
    expect(markerAt(12, null)).toEqual([0, 0]);
  });
});

describe('nearest', () => {
  const at = (id: string, x: number, y: number) => ({ id, x, y });

  it('picks the marker whose middle is closest to the finger', () => {
    expect(nearest({ x: 10, y: 10 }, [at('a', 30, 10), at('b', 14, 13), at('c', 0, 0)])).toEqual(at('b', 14, 13));
  });

  it('picks nothing from nothing', () => {
    expect(nearest({ x: 0, y: 0 }, [])).toBeUndefined();
  });
});
