import { expect, test } from 'vitest';
import { parseClosures } from '../../src/events/parse/closures.ts';
import * as floods from '../../src/issues/floods.ts';
import * as place from '../../src/issues/place.ts';
import { rememberPlaces } from '../../src/issues/places.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import { loadClosures } from '../fixtures/load.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const closures = parseClosures('closures-planned')(loadClosures().planned).slice(0, 60);
const M6 = roads.byId.get('M6/northbound/J19-J20')!.line;
const around = (d: number): floods.Outline => {
  const [lat, lon] = M6[Math.floor(M6.length / 2)]!;
  return [[[lat - d, lon - d], [lat - d, lon + d], [lat + d, lon + d], [lat + d, lon - d], [lat - d, lon - d]]];
};

test('every closure and flood gets the place it has without remembering, also when asked again', () => {
  const places = rememberPlaces(roads);
  expect(closures.length).toBeGreaterThan(10);
  for (let i = 0; i < 2; i++) {
    for (const e of closures) expect(places.place(structuredClone(e))).toEqual(place.placeClosure(e, roads));
    for (const metres of [0, 500]) expect(places.touching('F1', around(0.004), metres)).toEqual(floods.stretchesTouching(around(0.004), roads, metres));
  }
});

test('a closure under the same id with other words or another line is placed again', () => {
  const places = rememberPlaces(roads);
  const e = { ...closures[0]!, line: [], title: 'M6 Southbound Jct 19 to Jct 18 carriageway closure' };
  expect(places.place(e)).toEqual({ stretches: ['M6/southbound/J19-J18'] });
  expect(places.place({ ...e, title: 'M6 Northbound Jct 19 to Jct 20 carriageway closure' })).toEqual({ stretches: ['M6/northbound/J19-J20'] });
  const words = { ...e, title: 'M6 northbound carriageway closure' };
  expect(places.place(words)).toEqual({ unplaced: 'unread' });
  expect(places.place({ ...words, line: [M6[2]!] })).toEqual({ stretches: ['M6/northbound/J19-J20'] });
});

test('the same closure in the next answer is not worked out again', () => {
  const places = rememberPlaces(roads);
  const first = places.place(closures[0]!);
  expect(places.place(structuredClone(closures[0]!))).toBe(first);
  expect(places.touching('F1', around(0.004), 500)).toBe(places.touching('F1', around(0.004), 500));
});
