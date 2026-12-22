import type { Map } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { putData } from '../../web/src/map/draw.ts';

const collection = (...names: string[]) => ({
  type: 'FeatureCollection' as const,
  features: names.map(name => ({ type: 'Feature' as const, properties: { name }, geometry: { type: 'Point' as const, coordinates: [0, 0] } })),
});

describe('putData', () => {
  const source = () => ({ setData: vi.fn() });
  const mapOf = (sources: Record<string, unknown>) => ({ getSource: (id: string) => sources[id] }) as unknown as Map;

  it('hands the map what looks different, and not the same again', () => {
    const bands = source();
    const map = mapOf({ bands });
    void putData(map, 'bands', collection('a'));
    void putData(map, 'bands', collection('a'));
    expect(bands.setData).toHaveBeenCalledTimes(1);
    void putData(map, 'bands', collection('a', 'b'));
    expect(bands.setData).toHaveBeenLastCalledWith(collection('a', 'b'));
    void putData(map, 'bands', collection('a'));
    expect(bands.setData).toHaveBeenCalledTimes(3);
  });

  it('fills the source of a new style, though the data is the same', () => {
    const sources = { bands: source() };
    const map = mapOf(sources);
    void putData(map, 'bands', collection('a'));
    sources.bands = source();
    void putData(map, 'bands', collection('a'));
    expect(sources.bands.setData).toHaveBeenCalledTimes(1);
  });

  it('keeps two sources apart, and waits for one that is not there', () => {
    const [bands, floods] = [source(), source()];
    void putData(mapOf({ bands, floods }), 'bands', collection('a'));
    void putData(mapOf({ bands, floods }), 'floods', collection('a'));
    expect(floods.setData).toHaveBeenCalledTimes(1);
    expect(() => putData(mapOf({}), 'bands', collection('a'))).not.toThrow();
  });
});
