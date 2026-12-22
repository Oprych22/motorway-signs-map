import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { parseClosures } from '../../src/events/parse/closures.ts';
import type { RoadEvent } from '../../src/events/types.ts';
import { placeClosure } from '../../src/issues/place.ts';
import { readIssues } from '../../src/issues/read.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';

/** National Highways' unplanned closures of the 24 hours before 2026-12-19 22:48 UTC. */
const pages = JSON.parse(gunzipSync(readFileSync(
  new URL('../fixtures/closures-unplanned-2026-12-19.json.gz', import.meta.url),
)).toString('utf8')) as unknown[];
const closures = parseClosures('closures-unplanned')(pages);
const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const NOW = new Date('2026-12-19T22:48:30Z');
const read = (events: RoadEvent[]) => readIssues({
  closures: events, floods: [], weather: null, outlines: new Map(), fresh: new Map(), roads, points: new Map(),
  now: NOW, env: 'production', rule: 'active',
});
const onSigns = (over: Partial<RoadEvent>): RoadEvent => ({
  source: 'closures-unplanned', id: 'signs/a/1', kind: 'closure', title: '', place: '', status: 'active',
  start: '2026-12-19T12:00:00Z', end: null, line: [], management: 'carriagewayClosures', ...over,
});
const at = (place: string) => onSigns({ title: place, place });

test('closures still active are shown, hours after the end National Highways gives them', () => {
  const file = read(closures);
  const shown = file.stretches.flatMap(s => s.now.map(i => `${s.id}: ${i.what}`));
  expect(shown.toSorted()).toEqual([
    'A14/westbound/J23-J22: Lane closures',
    'M25/anti-clockwise/J9-J8: Lane closures',
    'M25/clockwise/J24-J25: Lane closures',
    'M27/westbound/J10-J9: Lane closures',
    'M3/westbound/J4-J4A: Lane closures',
    'M5/northbound/J3-J2: Lane closures',
  ]);
});

test('three signs of one closure are one line, from when the first was set', () => {
  const [one, ...more] = read(closures).stretches.find(s => s.id === 'M25/anti-clockwise/J9-J8')!.now;
  expect(more).toEqual([]);
  const first = closures.filter(c => c.status === 'active' && c.place === 'M25 anti-clockwise between J9 and J8').map(c => c.start!).sort()[0];
  expect(one).toMatchObject({ detail: 'M25 anti-clockwise between J9 and J8', start: first, end: null, confirmed: true });
});

test('a carriageway shut on the signs is drawn as closed', () => {
  expect(read([at('M6 northbound between J33 and J34')]).stretches).toMatchObject([
    { id: 'M6/northbound/J33-J34', worst: 'closed', now: [{ kind: 'closed', what: 'Closed' }] },
  ]);
});

test.each([
  ['within a junction', 'M62 eastbound within J21'],
  ['an exit', 'M25 J21A clockwise exit'],
  ['a link road', 'link road from M42 southbound to M5 J4A southbound'],
])('%s is not put on a stretch by guess', (_what, place) => {
  expect(placeClosure(at(place), roads)).toEqual({ unplaced: 'unread' });
});

test('a stretch that is not on the network is said to be so', () => {
  expect(placeClosure(at('M6 northbound between J98 and J99'), roads)).toEqual({ unplaced: 'not on the network' });
});

test('a group of sections is on each of them', () => {
  const both = onSigns({ title: 'M6 northbound between J4 and J4A', place: 'M6 northbound between J4 and J4A; M6 northbound between J4A and J5' });
  expect(placeClosure(both, roads)).toEqual({ stretches: ['M6/northbound/J4-J4A', 'M6/northbound/J4A-J5'] });
});
