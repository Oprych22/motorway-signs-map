import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { describeGaps, packNetwork, parseOptions } from '../../scripts/build-network.ts';
import { checkNetwork } from '../../src/network/check.ts';
import { OPPOSITE } from '../../src/network/place.ts';
import { findShared, findUncovered } from '../../src/network/uncovered.ts';
import type { Extract, Network } from '../../src/network/types.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const data = (name: string) => readFileSync(new URL(`../../data/${name}`, import.meta.url));
const signs = parsePages(loadFixture());

describe('the committed network', () => {
  const packed = data('network.json.gz');
  const network = JSON.parse(gunzipSync(packed).toString('utf8')) as Network;

  it('covers at least 600 of the stretches that signs name', () => {
    const { named, covered, gaps } = checkNetwork(network, signs);
    expect(covered).toBeGreaterThanOrEqual(600);
    expect(gaps).toHaveLength(named - covered);
  });

  it('has unique ids, and links only to stretches that exist', () => {
    const ids = new Set(network.stretches.map(s => s.id));
    expect(ids.size).toBe(network.stretches.length);
    expect(network.stretches.flatMap(s => s.next).filter(id => !ids.has(id))).toEqual([]);
  });

  it('comes with the list of its own gaps', () => {
    const committed = data('network-gaps.md').toString('utf8');
    const derived = describeGaps(network, signs);
    expect(committed.slice(0, derived.length)).toBe(derived);
    // The rest needs the extract, which is not in the repo. It says which network it was written for.
    const rest = committed.slice(derived.length);
    expect(rest).toContain(createHash('sha256').update(data('network.json.gz')).digest('hex'));
    const [, km] = /in no stretch.*?: ([\d.]+) km/s.exec(rest)!;
    const listed = [...rest.matchAll(/^- \S+(?: Toll)?(?:\/\S+)?: ([\d.]+) km/gm)].reduce((sum, m) => sum + Number(m[1]), 0);
    expect(Math.abs(listed - Number(km))).toBeLessThan(10); // rounded, line by line
  });

  it('has no link for the movements that its gaps file lists', () => {
    const listed = [...data('network-gaps.md').toString('utf8').matchAll(/^- (M.+?) to (M.+?): leaves at/gm)];
    expect(listed.length).toBeGreaterThan(0);
    for (const [, from, to] of listed) {
      expect(network.stretches.find(s => s.id === to), to).toBeDefined();
      expect(network.stretches.find(s => s.id === from)!.next, from).not.toContain(to);
    }
  });

  it('never leads over another motorway back onto the opposite carriageway at the same junction', () => {
    const byId = new Map(network.stretches.map(s => [s.id, s]));
    const back = network.stretches.flatMap(a => a.next.map(id => byId.get(id)!).filter(b => b.road !== a.road)
      .flatMap(b => b.next.map(id => byId.get(id)!)
        .filter(c => c.road === a.road && c.direction === OPPOSITE[a.direction] && c.from === a.to)
        .map(c => `${a.id} > ${b.id} > ${c.id}`)));
    expect(back).toEqual([]);
  });

  it.each([
    // The exit for the other road comes before this stretch begins.
    ['M602/eastbound/M62-J1', 'M60/anti-clockwise/J11-J10'],
    ['M606/northbound/M62-J1', 'M62/eastbound/J26-J27'],
    ['M66/northbound/M60-J4', 'M60/anti-clockwise/J18-J17'],
    ['M66/northbound/M60-J4', 'M60/clockwise/J18-J19'],
    ['M62/eastbound/M60-J18', 'M60/clockwise/J18-J19'],
    ['M62/eastbound/M60-J18', 'M66/northbound/M60-J4'],
    // Joined where the stretch is all but over.
    ['M18/northbound/J4-J5', 'M180/westbound/J1-M18'],
    ['M18/southbound/J6-J5', 'M180/westbound/J1-M18'],
    ['M6/southbound/J5-J4A', 'M42/southbound/J8-J7A'],
    // The exit is at the junction after the next one.
    ['M60/clockwise/J16-J17', 'M66/northbound/M60-J4'],
    ['M60/clockwise/J16-J17', 'M66/northbound/J4-J3'],
  ])('does not lead from %s to %s', (from, to) => {
    expect(network.stretches.find(s => s.id === from)!.next).not.toContain(to);
  });

  it.each([
    ['M6/southbound/J5-J4A', 'M42/southbound/J7A-J7'],
    ['M3/westbound/J13-J14', 'M27/eastbound/J4-J5'],
    ['M3/westbound/J13-J14', 'M27/westbound/J4-J3'],
    ['M66/southbound/J3-J4', 'M60/anti-clockwise/J18-J17'],
    ['M60/anti-clockwise/J19-J18', 'M62/eastbound/J18-J19'],
    ['A404(M)/southbound/J9A-M4', 'M4/westbound/J8-J10'],
    ['M4/eastbound/J10-J8', 'A404(M)/northbound/M4-J9A'],
    ['M65/eastbound/J1-J2', 'M61/southbound/J9-J8'],
    ['M65/westbound/J3-J2', 'M61/northbound/J9-M6'],
    ['M275/northbound/J2-J1', 'M27/westbound/J12-J11'],
    ['M4/westbound/J20-J21', 'M48/westbound/M4-J1'],
    ['M23/eastbound/J9A-J9', 'M23/northbound/J9-J8'],
    ['M60/clockwise/J17-J18', 'M66/northbound/J4-J3'],
    ['M6/northbound/J3-J3A', 'M6 Toll/northbound/M6-M42'],
    ['M6 Toll/northbound/M6-M42', 'M42/northbound/J7A-J8'],
    ['M25/anti-clockwise/J6-J5', 'M26/eastbound/M25-J2A'],
    ['M62/eastbound/J19-J20', 'A627(M)/southbound/J3-J2'],
    ['M58/eastbound/J5-J6', 'M6/southbound/J26-J25'],
    ['M23/southbound/J8-J9', 'M23/westbound/J9-J9A'],
    ['M45/eastbound/J1-M1', 'M1/southbound/J17-J16'],
    ['M4/westbound/J21-J22', 'M49/southbound/M4-J1'],
    ['A627(M)/southbound/J4-J3', 'A627(M)/southbound/J3-J2'],
  ])('leads from %s to %s', (from, to) => {
    expect(network.stretches.find(s => s.id === from)?.next).toContain(to);
  });

  it('starts no stretch where one in the opposite direction ends', () => {
    const ends = new Set(network.stretches.map(s => `${s.road} ${s.direction} ${s.line.at(-1)!.join()}`));
    expect(network.stretches.filter(s => ends.has(`${s.road} ${OPPOSITE[s.direction]} ${s.line[0]!.join()}`)).map(s => s.id))
      .toEqual([]);
  });
});

describe('findUncovered', () => {
  const extract = (nodes: Record<string, [number, number]>, ...ways: number[][]): Extract => ({
    osmDate: 'd', nodes, junctions: {},
    ways: ways.map((n, i) => ({ id: i, kind: 'motorway' as const, refs: ['M1'], oneway: true, nodes: n })),
  });
  const nodes: Record<string, [number, number]> = { 1: [52, -1], 2: [52.1, -1], 3: [52.2, -1], 4: [53, -1], 5: [53.001, -1] };

  it('lists the road that no stretch runs over, piece by piece', () => {
    const line = [nodes[1]!, nodes[2]!];
    const network: Network = { osmDate: 'd', stretches: [
      { id: 'a', road: 'M1', direction: 'northbound', from: 'J1', to: 'J2', km: 11, line, next: [] }] };
    expect(findUncovered(extract(nodes, [1, 2, 3], [4, 5]), network)).toEqual([
      { road: 'M1', km: expect.closeTo(11.1, 1) as number, from: nodes[2], to: nodes[3] },
      { road: 'M1', km: expect.closeTo(0.11, 1) as number, from: nodes[4], to: nodes[5] },
    ]);
  });
});

describe('findShared', () => {
  it('finds stretches that run over the same road', () => {
    const stretch = (id: string, line: [number, number][]): Network['stretches'][number] =>
      ({ id, road: 'M1', direction: 'northbound', from: 'J1', to: 'J2', km: 0, line, next: [] });
    const [a, b, c, d]: [number, number][] = [[52, -1], [52.1, -1], [52.2, -1], [52.1, -1.1]];
    expect(findShared({ osmDate: 'd', stretches: [
      stretch('one', [a!, b!, c!]), stretch('two', [d!, b!, c!]), stretch('back', [c!, b!, a!]), stretch('three', [a!, d!]),
    ] })).toEqual([{ ids: ['one', 'two'], km: expect.closeTo(11.1, 1) as number }]);
  });
});

describe('build-network', () => {
  it('packs the same network into the same bytes', () => {
    const network: Network = { osmDate: 'd', stretches: [] };
    expect(packNetwork(network)).toEqual(packNetwork(network));
    expect(packNetwork(network).readUInt32LE(4)).toBe(0); // the gzip time
  });

  it('needs the extract', () => {
    expect(parseOptions(['--extract', 'x.json']).extract).toBe('x.json');
    expect(() => parseOptions([])).toThrow(/Usage/);
  });
});
