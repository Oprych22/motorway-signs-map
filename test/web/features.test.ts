// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import type { GeoJSONSource, Map as RoadMap } from 'maplibre-gl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeaturesFile } from '../../src/features/types.ts';
import { findFeature, inWords, linkPlace, listSwitch, readFeatures, renderFeature, renderSmall, type Feature } from '../../web/src/features.ts';
import { FEATURES_FROM, GLYPHS, addFeatures, featureAt, featurePoints, updateFeatures } from '../../web/src/map/features.ts';

const file: FeaturesFile = {
  read: '2026-12-19',
  places: ['M6 northbound between J37 and J38', 'link road from M6 J8'],
  refuge: [[52.5, -1.9, 0, 270], [53.2, -1.4, 0, 90, 2]],
  phone: [[54.38193, -2.58234, 0, 85], [51.1, 0.2, 1, 180, 4], [53.2001, -1.4, 0, 90]],
};
const features = readFeatures(file);
const of = (id: string): Feature => features.byId.get(id)!;
const PHONE = 'phone/54.38193/-2.58234';

describe('readFeatures', () => {
  it('knows each by its kind and place', () => {
    expect([...features.byId.keys()]).toEqual(['refuge/52.5/-1.9', 'refuge/53.2/-1.4', PHONE, 'phone/51.1/0.2', 'phone/53.2001/-1.4']);
    expect(of(PHONE)).toEqual({ id: PHONE, kind: 'phone', lat: 54.38193, lon: -2.58234, place: 'M6 northbound between J37 and J38', side: 85, many: 1, phones: 0 });
    expect(of('phone/51.1/0.2').many).toBe(4);
  });

  it('a phone at a refuge area is part of it: one symbol, and its link opens that card', () => {
    expect(of('phone/53.2001/-1.4')).toBe(of('refuge/53.2/-1.4'));
    expect(of('refuge/53.2/-1.4').phones).toBe(1);
    expect(features.drawn.map(feature => feature.id)).toEqual(['refuge/52.5/-1.9', 'refuge/53.2/-1.4', PHONE, 'phone/51.1/0.2']);
  });

  it('finds the nearest of the same kind within 30 m of a link, as the data moves a little when it is read again', () => {
    expect(findFeature(features, PHONE)).toBe(of(PHONE));
    expect(findFeature(features, 'phone/54.38194/-2.58233')).toBe(of(PHONE));
    expect(findFeature(features, 'phone/54.38218/-2.58234')).toBe(of(PHONE)); // 28 m
    expect(findFeature(features, 'phone/54.38222/-2.58234')).toBeUndefined(); // 32 m
    expect(findFeature(features, 'refuge/54.38194/-2.58233')).toBeUndefined();
    expect(findFeature(features, 'phone/53.20011/-1.4')).toBe(of('refuge/53.2/-1.4'));
    expect(findFeature(features, undefined)).toBeUndefined();
    expect(linkPlace('phone/54.38222/-2.58234')).toEqual({ lat: 54.38222, lon: -2.58234 });
  });

  it('refuses a file of another shape', () => {
    expect(() => readFeatures({ message: 'no' })).toThrow('shape');
    expect(() => readFeatures(null)).toThrow('shape');
  });

  it('reads the real file', () => {
    const real = JSON.parse(readFileSync('data/road-features.json', 'utf8')) as FeaturesFile;
    const { byId, drawn } = readFeatures(real);
    expect(byId.size).toBe(real.refuge.length + real.phone.length);
    expect(drawn).toHaveLength(byId.size - real.refuge.flatMap(([, , , , ...phones]) => phones).length);
  });
});

describe('the card', () => {
  const card = (id: string): HTMLElement => {
    const el = document.createElement('div');
    renderFeature(el, of(id), file.read);
    return el;
  };
  const lines = (el: HTMLElement): string[] => [...el.children].map(part => part.textContent);

  it('of a phone never says that it works', () => {
    expect(lines(card(PHONE))).toEqual([
      'Emergency telephone', 'M6 northbound between J37 and J38', 'We cannot tell whether it works.', 'National Highways, read on 19 December 2026',
    ]);
    expect(card(PHONE).querySelector('.plate')!.textContent).toBe('M6');
  });

  it('of several at one spot says how many', () => {
    expect(lines(card('phone/51.1/0.2')).slice(0, 3)).toEqual(['4 emergency telephones', 'Link road from M6 J8', 'We cannot tell whether they work.']);
  });

  it('of a refuge area', () => {
    expect(lines(card('refuge/52.5/-1.9')).slice(0, 3)).toEqual(['Emergency refuge area', 'M6 northbound between J37 and J38', 'For emergencies only.']);
  });

  it('of a refuge area with a phone says so, and that nobody knows whether it works', () => {
    expect(lines(card('refuge/53.2/-1.4')).slice(0, 3)).toEqual([
      'Emergency refuge area and telephone', 'M6 northbound between J37 and J38',
      'For emergencies only. There is an emergency telephone here. We cannot tell whether it works.',
    ]);
    const el = document.createElement('div');
    renderFeature(el, { ...of('refuge/53.2/-1.4'), phones: 3 }, file.read);
    expect(lines(el)[0]).toBe('Emergency refuge area and telephones');
    expect(lines(el)[2]).toBe('For emergencies only. There are 3 emergency telephones here. We cannot tell whether they work.');
  });

  it('names and describes the panel, as index.html says', () => {
    expect([...card(PHONE).querySelectorAll('[id]')].map(el => el.id)).toEqual(['panel-heading', 'panel-place', 'panel-when']);
  });

  it('stays as it is when drawn again', () => {
    const el = card(PHONE);
    const before = el.firstChild;
    renderFeature(el, of(PHONE), file.read);
    expect(el.firstChild).toBe(before);
  });

  it('has a small one, and the same in words', () => {
    const el = document.createElement('div');
    renderSmall(el, of(PHONE));
    expect(el.textContent).toBe('Emergency telephoneM6 northbound between J37 and J38');
    expect(inWords(of(PHONE))).toBe('Emergency telephone: M6 northbound between J37 and J38');
  });
});

describe('the switch', () => {
  const page = new DOMParser().parseFromString(readFileSync('web/index.html', 'utf8'), 'text/html');
  let box: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = page.getElementById('features')!.outerHTML;
    box = document.getElementById('features')!;
  });
  const input = (): HTMLInputElement => box.querySelector('input')!;

  it('is on at first, hidden until the map is close, and says what it is for', () => {
    expect(listSwitch(box, 'features', () => undefined).on()).toBe(true);
    expect(box.hidden).toBe(true);
    expect(box.textContent.replace(/\s+/g, ' ').trim()).toBe('Refuge areas and phones');
  });

  it('tells of a change, and is as it was left on the next visit', () => {
    const changed = vi.fn();
    const first = listSwitch(box, 'features', changed);
    input().click();
    expect(first.on()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
    input().checked = true;
    expect(listSwitch(box, 'features', changed).on()).toBe(false);
  });

  it('does not go while it has the focus', () => {
    const made = listSwitch(box, 'features', () => undefined);
    made.show(true);
    expect(box.hidden).toBe(false);
    input().focus();
    made.show(false);
    expect(box.hidden).toBe(false);
    input().blur();
    made.show(false);
    expect(box.hidden).toBe(true);
  });

  it('is the key to the map: the same drawings', () => {
    expect([...box.querySelectorAll('path')].map(path => path.getAttribute('d'))).toEqual([GLYPHS.refuge, GLYPHS.phone]);
  });
});

describe('on the map', () => {
  interface Layer { id: string; minzoom?: number; filter: unknown[]; layout: Record<string, unknown> }
  function made() {
    const layers: Layer[] = [];
    const source = { setData: vi.fn() };
    const map = {
      getSource: () => (layers.length > 0 ? source : undefined),
      addSource: vi.fn(),
      hasImage: () => true,
      addLayer: (layer: Layer) => layers.push(layer),
      getLayer: (id: string) => layers.find(layer => layer.id === id),
      getLayoutProperty: (id: string, name: string) => layers.find(layer => layer.id === id)!.layout[name],
      setLayoutProperty: vi.fn((id: string, name: string, value: unknown) => void (layers.find(layer => layer.id === id)!.layout[name] = value)),
      setFilter: vi.fn((id: string, filter: unknown[]) => void (layers.find(layer => layer.id === id)!.filter = filter)),
      getZoom: () => 12,
      project: ([x, y]: [number, number]) => ({ x, y }),
      queryRenderedFeatures: vi.fn((): unknown[] => []),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    return { map, layers, source, road: map as unknown as RoadMap };
  }

  it('points carry what the symbols need, [lon, lat], and refuge areas come first', () => {
    const { features: points } = featurePoints(features.drawn);
    expect(points.map(point => point.properties)).toEqual([
      { id: 'refuge/52.5/-1.9', kind: 'refuge', side: 270, bin: 12 },
      { id: 'refuge/53.2/-1.4', kind: 'refuge', side: 90, bin: 4 },
      { id: PHONE, kind: 'phone', side: 85, bin: 4 },
      { id: 'phone/51.1/0.2', kind: 'phone', side: 180, bin: 8 },
    ]);
    expect(points[2]!.geometry.coordinates).toEqual([-2.58234, 54.38193]);
  });

  it('drawn from zoom 12, and added once', () => {
    const { layers, road } = made();
    addFeatures(road, 'road-numbers', 'day');
    expect(FEATURES_FROM).toBe(12);
    expect(layers.map(({ id, minzoom }) => [id, minzoom])).toEqual([['features-beside', 12], ['features-chosen', undefined]]);
    addFeatures(road, 'road-numbers', 'day');
    expect(layers).toHaveLength(2);
  });

  it('gets its points once for each style, and the switch hides all but the open one', () => {
    const { map, layers, source, road } = made();
    updateFeatures(road, features, true, undefined); // no style yet
    expect(source.setData).not.toHaveBeenCalled();
    addFeatures(road, 'road-numbers', 'day');
    updateFeatures(road, undefined, true, undefined);
    updateFeatures(road, features, true, undefined);
    updateFeatures(road, features, false, PHONE);
    expect(source.setData).toHaveBeenCalledTimes(1);
    expect((source.setData as unknown as { mock: { calls: Parameters<GeoJSONSource['setData']>[] } }).mock.calls[0]![0]).toEqual(featurePoints(features.drawn));
    expect(layers.map(layer => layer.layout['visibility'])).toEqual(['none', undefined]);
    expect(layers[1]!.filter).toEqual(['==', ['get', 'id'], PHONE]);
    updateFeatures(road, features, true, undefined);
    expect(layers.map(layer => layer.layout['visibility'])).toEqual(['visible', undefined]);
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(2);
  });

  it('finds the one nearest the finger, where it is drawn: beside the road', () => {
    const { map, road } = made();
    addFeatures(road, 'road-numbers', 'day');
    const drawn = (id: string, at: [number, number], side: number) => ({ geometry: { coordinates: at }, properties: { id, side } });
    map.queryRenderedFeatures.mockReturnValue([drawn('a', [100, 100], 270), drawn('b', [120, 100], 90)]);
    expect(featureAt(road, { x: 88, y: 100 }, 22)).toMatchObject({ id: 'a', x: 83 });
    expect(featureAt(road, { x: 130, y: 100 }, 22)).toMatchObject({ id: 'b', x: 137 });
  });
});
