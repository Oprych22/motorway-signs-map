import { describe, expect, it } from 'vitest';
import { findMissingMovements } from '../../src/network/movements.ts';
import type { Extract, ExtractWay, Stretch } from '../../src/network/types.ts';

// Points are [km north, km east].
const points: Record<string, [number, number]> = {
  a0: [0, 0], a1: [5, 0], a2: [10, 0], a3: [15, 0], // the M1
  b0: [12, -5], b1: [12, 3], b2: [12, 8], // the M2
  l: [11, 1], o: [11, 1.06], m: [11.5, 2], t: [15, 1], u: [17, 1],
};
const names = Object.keys(points);
const at = (name: string): [number, number] => [52 + points[name]![0] / 111.2, -1 + points[name]![1] / 68.5];
type Way = [nodes: string, refs?: string[], kind?: ExtractWay['kind']];
const extractOf = (...ways: Way[]): Extract => ({
  osmDate: 'd', junctions: {},
  nodes: Object.fromEntries(names.map((n, i) => [i + 1, at(n)])),
  ways: ways.map(([nodes, refs = [], kind = refs.length ? 'motorway' : 'link'], i) => ({
    id: i + 1, kind, refs, oneway: true, nodes: nodes.split(' ').map(n => names.indexOf(n) + 1),
  })),
});
const stretch = (road: string, from: string, to: string, nodes: string, next: string[] = []): Stretch => ({
  id: `${road}/northbound/${from}-${to}`, road, direction: 'northbound', from, to, km: 5, next,
  line: nodes.split(' ').map(n => at(n).map(x => Math.round(x * 1e5) / 1e5) as [number, number]),
});
const missing = (extract: Extract, ...stretches: Stretch[]) =>
  findMissingMovements(extract, { osmDate: 'd', stretches }).map(m => `${m.from} > ${m.to}`);

const M1: Way = ['a0 a1 a2 a3', ['M1']];
const M2: Way = ['b0 b1 b2', ['M2']];

describe('findMissingMovements', () => {
  const m1 = (next: string[] = []) => stretch('M1', 'J1', 'J2', 'a0 a1 a2', next);
  const onwards = stretch('M1', 'J2', 'J3', 'a2 a3');
  const m2 = stretch('M2', 'J1', 'J2', 'b0 b1 b2');

  it('finds a way over links that no stretch has in its list', () => {
    const extract = extractOf(M1, M2, ['a2 l'], ['l b1']);
    expect(missing(extract, m1(), onwards, m2)).toEqual(['M1/northbound/J1-J2 > M2/northbound/J1-J2']);
    expect(missing(extract, m1(['M2/northbound/J1-J2']), onwards, m2)).toEqual([]);
  });

  it('accepts a link to the stretch after the one joined', () => {
    const extract = extractOf(M1, M2, ['a2 l'], ['l b1']);
    const first = stretch('M2', 'J1', 'J2', 'b0 b1', ['M2/northbound/J2-J3']);
    const second = stretch('M2', 'J2', 'J3', 'b1 b2');
    expect(missing(extract, m1(['M2/northbound/J2-J3']), onwards, first, second)).toEqual([]);
  });

  it('drives on past another road on a roundabout, and over a short numbered piece', () => {
    const extract = extractOf(M1, M2, ['a2 l'], ['l m', ['M3']], ['m b1', [], 'motorway'], ['m t']);
    expect(missing(extract, m1(), onwards, m2)).toEqual(['M1/northbound/J1-J2 > M2/northbound/J1-J2']);
  });

  it('drives on round a roundabout that another road runs over', () => {
    // The first 60 m have that road's number, the rest of the roundabout has none.
    const extract = extractOf(M1, M2, ['a2 l'], ['l o', ['M3']], ['o m', [], 'motorway'], ['m b1']);
    const round = stretch('M3', 'J1', 'J2', 'l o m t', ['M2/northbound/J1-J2']);
    expect(missing(extract, m1([round.id]), onwards, round, m2)).toEqual(['M1/northbound/J1-J2 > M2/northbound/J1-J2']);
  });

  it('drives on round a roundabout that the other side of the same road runs over', () => {
    const extract = extractOf(M1, M2, ['a2 l'], ['l o', ['M1']], ['o m', [], 'motorway'], ['m b1']);
    const back: Stretch = { ...stretch('M1', 'J3', 'J2', 'l o m t', ['M2/northbound/J1-J2']), id: 'back', direction: 'southbound' };
    expect(missing(extract, m1(), onwards, back, m2)).toEqual(['M1/northbound/J1-J2 > M2/northbound/J1-J2']);
  });

  it('finds a road that leaves with no link in between, also half way along', () => {
    const extract = extractOf(M1, ['a1 l b1', ['M2']]);
    expect(missing(extract, m1(), stretch('M2', 'M1', 'J1', 'a1 l b1')))
      .toEqual(['M1/northbound/J1-J2 > M2/northbound/M1-J1']);
  });

  it('follows a road past its last stretch to the links there', () => {
    const extract = extractOf(M1, ['t b1'], ['a3 t', ['M1']], M2);
    expect(missing(extract, m1(), onwards, m2)).toEqual(['M1/northbound/J2-J3 > M2/northbound/J1-J2']);
  });

  it('leaves out going back to the road where this one begins', () => {
    const extract = extractOf(M1, ['a1 l m', ['M2']], ['l a2']);
    const off = stretch('M2', 'M1', 'J1', 'a1 l m');
    expect(missing(extract, m1([off.id]), onwards, off)).toEqual([]);
  });

  it('accepts a link from the last stretch of the road, when the exit is already at the junction before', () => {
    const extract = extractOf(M1, M2, ['a2 l'], ['l b1']);
    const last = stretch('M1', 'J2', 'M2', 'a2 a3', ['M2/northbound/J1-J2']);
    expect(missing(extract, m1([last.id]), last, m2)).toEqual([]);
    expect(missing(extract, m1(), last, m2)).toEqual(['M1/northbound/J1-J2 > M2/northbound/J1-J2']);
  });

  it('leaves out a road that only leads back', () => {
    const extract = extractOf(M1, ['a2 l'], ['l m', ['M2']]);
    expect(missing(extract, m1(), onwards, stretch('M2', 'J1', 'M1', 'l m'))).toEqual([]);
  });
});
