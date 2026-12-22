import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { correctJunctions } from '../../scripts/build-network.ts';
import type { RoadEvent } from '../../src/events/types.ts';
import { placeClosure, readClosurePlace } from '../../src/issues/place.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';

const network = loadNetwork(new URL('../../data/network.json.gz', import.meta.url));
const roads = indexRoads(network);
const a14 = network.stretches.filter(s => s.road === 'A14');

test('the motorways are as they were before the A14 came, but for the end of the M11 that now has a name', () => {
  const added = ['M11/northbound/J14-A14', 'M11/southbound/A14-J14'];
  const before = network.stretches.filter(s => s.road !== 'A14' && !added.includes(s.id));
  expect(before).toHaveLength(1031);
  const content = JSON.stringify(before.map(({ id, km, line }) => [id, km, line]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)));
  // A new map file changes this too: then compare the gaps file instead, and write the new hash here.
  expect(createHash('sha256').update(content).digest('hex')).toBe('ef1162b631870c38006f67099564290963c405a929066a44fced055ebf3d958a');
});

describe('the A14', () => {
  test.each([['J1', 'J62'], ['J62', 'J1'], ['J23', 'J24B'], ['J24B', 'J23'], ['J8', 'J3'], ['J3', 'J8']])('is one road from %s to %s', (from, to) => {
    const run = roads.run('A14', from, to)!;
    expect([run[0]!.from, run.at(-1)!.to]).toEqual([from, to]);
    const east = Number.parseInt(from.slice(1)) < Number.parseInt(to.slice(1));
    expect(new Set(run.map(s => s.direction))).toEqual(new Set([east ? 'eastbound' : 'westbound']));
    for (const [i, s] of run.slice(1).entries()) expect(s.from).toBe(run[i]!.to);
  });

  test('is as long as the road is, both ways', () => {
    const km = (from: string, to: string) => roads.run('A14', from, to)!.reduce((sum, s) => sum + s.km, 0);
    for (const length of [km('J1', 'J62'), km('J62', 'J1')]) {
      expect(length).toBeGreaterThan(195);
      expect(length).toBeLessThan(210);
    }
  });

  test('has no stretch that a compass word could not say', () => {
    expect(new Set(a14.map(s => s.direction))).toEqual(new Set(['eastbound', 'westbound']));
  });
});

test('a number that signs write otherwise is put right only while the map still has it', () => {
  expect(correctJunctions({ 5919983986: '24', 1: '24' })).toEqual({ 5919983986: '24B', 1: '24' });
  expect(() => correctJunctions({ 5919983986: '99' })).toThrow('5919983986');
  expect(correctJunctions({ 1: '24' })).toEqual({ 1: '24' });
});

test('the title of a closure on the A14 is read like that of a motorway; the A140 is another road', () => {
  expect(readClosurePlace('A14 eastbound Jct 18 exit slip road closure'))
    .toEqual({ road: 'A14', directions: ['eastbound'], from: 'J18', to: null, slip: true });
  expect(readClosurePlace('A140 northbound Jct 18 exit slip road closure')).toBeNull();
  expect(readClosurePlace('A1 northbound Jct 18 exit slip road closure')).toBeNull();
});

describe('J24, J24A and J24B of the A14 are one junction', () => {
  test.each([
    ['J23', 'J24', 'A14/eastbound/J23-J24B'], ['J23', 'J24A', 'A14/eastbound/J23-J24B'], ['J24', 'J25', 'A14/eastbound/J24B-J25'],
    ['J24A', 'J25', 'A14/eastbound/J24B-J25'], ['J25', 'J24', 'A14/westbound/J25-J24A'], ['J25', 'J24B', 'A14/westbound/J25-J24A A14/westbound/J24A-J24B'],
    ['J24', 'J23', 'A14/westbound/J24B-J23'],
  ])('a sign that says %s-%s', (from, to, ids) => {
    expect(roads.run('A14', from, to)!.map(s => s.id).join(' ')).toBe(ids);
  });

  test('from one part of it to another only as the map has it; other roads keep their letters', () => {
    expect(roads.run('A14', 'J24B', 'J24A')).toBeNull();
    expect(roads.run('M6', 'J10', 'J11A')).not.toBeNull();
    expect(roads.run('M6', 'J10', 'J12A')).toBeNull();
  });

  test('a closure title with it', () => {
    const e: RoadEvent = {
      source: 'closures-planned', id: 'a/b', kind: 'closure', title: 'A14 eastbound Jct 23 to Jct 24 carriageway closure', place: '', status: 'active',
      start: null, end: null, line: [], management: 'carriagewayClosures',
    };
    expect(placeClosure(e, roads)).toEqual({ stretches: ['A14/eastbound/J23-J24B'] });
  });
});
