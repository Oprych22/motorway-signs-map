import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { kmBetween } from '../../src/network/geo.ts';
import { buildNetwork } from '../../src/network/trace.ts';
import type { Extract, ExtractWay, Network } from '../../src/network/types.ts';
import { parsePages } from '../../src/signs/parse.ts';
import type { Sign } from '../../src/signs/types.ts';
import { loadFixture } from '../fixtures/load.ts';

const sign = (place: string): Sign => ({
  id: place, road: '', direction: '', place, lat: 0, lon: 0, size: null, type: '', lines: [], setAt: '',
});

/** Nodes as `name: [km north, km east]`; junction numbers by node name. */
function extractOf(
  points: Record<string, [number, number]>,
  ways: { nodes: string; refs?: string[]; kind?: 'motorway' | 'link'; oneway?: boolean }[],
  junctions: Record<string, string>,
): Extract {
  const idOf = (name: string) => Object.keys(points).indexOf(name) + 1;
  return {
    osmDate: '2026-12-14T00:00:00Z',
    ways: ways.map((w, i): ExtractWay => ({
      id: i + 1, kind: w.kind ?? 'motorway', refs: w.refs ?? (w.kind === 'link' ? [] : ['M1']),
      oneway: w.oneway ?? true, nodes: w.nodes.split(' ').map(idOf),
    })),
    nodes: Object.fromEntries(Object.entries(points).map(([name, [north, east]]) =>
      [idOf(name), [52 + north / 111.2, -1 + east / 68.5]])),
    junctions: Object.fromEntries(Object.entries(junctions).map(([name, ref]) => [idOf(name), ref])),
  };
}
const ids = (n: Network) => n.stretches.map(s => s.id).sort();

describe('buildNetwork on a small made-up road', () => {
  const points: Record<string, [number, number]> = {
    n0: [0, 0], n1: [5, 0], n2: [10, 0], n3: [15, 0], n4: [20, 0],
    s4: [20, 0.03], s3: [15.5, 0.03], s2: [10.5, 0.03], s1: [5.5, 0.03], s0: [0, 0.03],
  };
  const ways = [{ nodes: 'n0 n1 n2 n3 n4' }, { nodes: 's4 s3 s2 s1 s0' }];

  it('traces from each number to the next, names directions by compass and links them up', () => {
    const network = buildNetwork(extractOf(points, ways, { n1: '1', n2: '2', n3: '3', s3: '3', s2: '2', s1: '1' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/northbound/J2-J3', 'M1/southbound/J2-J1', 'M1/southbound/J3-J2']);
    const first = network.stretches.find(s => s.id === 'M1/northbound/J1-J2')!;
    expect(first.km).toBeCloseTo(5, 1);
    expect(first.next).toEqual(['M1/northbound/J2-J3']);
  });

  it('places a number tagged on one carriageway only on the other one too', () => {
    const network = buildNetwork(extractOf(points, ways, { n1: '1', n2: '2', n3: '3', s3: '3', s1: '1' }), []);
    expect(ids(network)).toContain('M1/southbound/J3-J2');
    expect(ids(network)).toContain('M1/southbound/J2-J1');
  });

  it('keeps the stretch that signs name when they pass over a junction missing from that carriageway', () => {
    const network = buildNetwork(
      extractOf(points, ways, { n1: '1', n2: '2', n3: '3', s3: '3', s1: '1' }),
      [sign('M1 southbound between J3 and J1')],
    );
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/northbound/J2-J3', 'M1/southbound/J3-J1']);
  });

  it('takes the direction word from the signs', () => {
    const network = buildNetwork(
      extractOf(points, ways, { n1: '1', n2: '2', n3: '3' }), [sign('M1 eastbound between J1 and J2')]);
    expect(ids(network)).toContain('M1/eastbound/J2-J3');
  });

  it('reads one node with two numbers as both junctions', () => {
    const network = buildNetwork(extractOf(points, [ways[0]!], { n1: '1', n2: '2;3', n3: '4' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/northbound/J3-J4']);
    expect(network.stretches[0]!.next).toEqual(['M1/northbound/J3-J4']);
  });

  it('puts the second of two numbers at its own exit, when it has one further on', () => {
    const network = buildNetwork(extractOf(points, [ways[0]!], { n0: '1', n1: '2;3', n2: '2', n3: '3', n4: '4' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/northbound/J2-J3', 'M1/northbound/J3-J4']);
    expect(network.stretches.map(s => Math.round(s.km))).toEqual([5, 10, 5]);
  });

  it('starts a stretch where the one before ends, not on a side road with the same number', () => {
    const network = buildNetwork(extractOf({ ...points, side: [11, -1] }, [
      ways[0]!, { nodes: 'side n3' },
    ], { n1: '1', n2: '2', side: '2', n4: '3' }), []);
    expect(network.stretches.find(s => s.id === 'M1/northbound/J2-J3')!.km).toBeCloseTo(10, 1);
  });

  it('does not turn round onto the other carriageway where a motorway ends', () => {
    const network = buildNetwork(extractOf({ ...points, t1: [20.1, 0], t2: [20.1, 0.03] }, [
      { nodes: 'n0 n1 n2 n3 n4 t1 t2 s4 s3 s2 s1 s0' },
    ], { n1: '1', n2: '2', s2: '2', s1: '1' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/southbound/J2-J1']);
    expect(network.stretches.every(s => s.km < 6)).toBe(true);
  });

  it('leaves out a number that fits no neighbour and that no sign names', () => {
    const network = buildNetwork(extractOf(points, [ways[0]!], { n1: '13', n2: '14', n4: '31' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J13-J14']);
  });

  it('drops a stretch between numbers that are not neighbours, unless signs name it', () => {
    const extract = extractOf(points, [
      { nodes: 'n0 n1 n2 n3' }, { nodes: 's4 s3 s2 s1 s0', refs: ['M1'] },
    ], { n1: '8', n2: '1', s4: '1', s3: '4', s2: '8' });
    expect(ids(buildNetwork(extract, []))).not.toContain('M1/northbound/J8-J1');
    expect(ids(buildNetwork(extract, [sign('M1 northbound between J8 and J1')]))).toContain('M1/northbound/J8-J1');
  });

  it('follows a two-way motorway in both directions', () => {
    const network = buildNetwork(extractOf(points, [{ nodes: 'n0 n1 n2 n3 n4', oneway: false }], { n1: '1', n3: '2' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/southbound/J2-J1']);
  });

  it('goes on over links with the road\'s own number where its motorway ways stop', () => {
    const network = buildNetwork(extractOf({ ...points, n2: [7, 0] }, [
      { nodes: 'n0 n1' }, { nodes: 'n1 n2', kind: 'link', refs: ['M1'] }, { nodes: 'n2 n3 n4' },
    ], { n1: '1', n3: '2' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2']);
  });

  it('reads the number where a motorway begins on another one as the other one\'s', () => {
    const extract = extractOf({ ...points, e1: [10, 5], e2: [10, 9] }, [
      ways[0]!, { nodes: 'n2 e1 e2', refs: ['M2'] },
    ], { n1: '7', n2: '8', n3: '9', e1: '1', e2: '2' });
    const network = buildNetwork(extract, [sign('M2 eastbound between M1/A9 and J1')]);
    expect(ids(network)).toEqual([
      'M1/northbound/J7-J8', 'M1/northbound/J8-J9', 'M2/eastbound/J1-J2', 'M2/eastbound/M1/A9-J1']);
    expect(network.stretches.find(s => s.id === 'M1/northbound/J7-J8')!.next)
      .toEqual(['M1/northbound/J8-J9', 'M2/eastbound/M1/A9-J1']);
    // Without a sign to name it, the end gets the name of the motorway it joins.
    expect(ids(buildNetwork(extract, []))).toContain('M2/eastbound/M1-J1');
  });

  it('links to another motorway reached over links only', () => {
    const network = buildNetwork(extractOf({ ...points, e0: [10.4, 0.6], e1: [10.4, -0.5], e2: [10.4, 5], e3: [10.4, 9] }, [
      ways[0]!, { nodes: 'e1 e0 e2 e3', refs: ['M2'] }, { nodes: 'n2 e0', kind: 'link' },
    ], { n1: '1', n2: '2', n3: '3', e1: '4', e2: '5' }), []);
    expect(network.stretches.find(s => s.id === 'M1/northbound/J1-J2')!.next)
      .toEqual(['M1/northbound/J2-J3', 'M2/eastbound/J4-J5']);
  });

  it('crosses a roundabout with the road\'s own number without turning round on it', () => {
    // About 200 m across: entries n2 and s2, exits m2 and r2.
    const network = buildNetwork(extractOf({
      ...points, n2: [9.9, -0.05], m2: [10.1, -0.05], s2: [10.1, 0.05], r2: [9.9, 0.05], west: [10, -0.1], east: [10, 0.1],
    }, [
      { nodes: 'n0 n1 n2' }, { nodes: 'm2 n3 n4' }, { nodes: 's4 s3 s2' }, { nodes: 'r2 s1 s0' },
      { nodes: 'n2 west m2 s2 east r2 n2' },
    ], { n1: '1', n2: '2', n3: '3', s2: '2', s1: '1' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/northbound/J2-J3', 'M1/southbound/J2-J1', 'M1/southbound/J3-J2']);
    const back = network.stretches.find(s => s.id === 'M1/southbound/J2-J1')!;
    expect(back.line[0]![0]).toBeCloseTo(52 + 10.1 / 111.2, 4);
    expect(back.km).toBeLessThan(5);
  });

  it('takes the short road between two roundabouts as part of the interchange', () => {
    // The M1 from the north ends at round b. Round a, 0.3 km south, has the way on to the M2 southwards.
    const network = buildNetwork(extractOf({
      b1: [0.6, 0], b2: [0.5, -0.05], b3: [0.5, 0.05], a1: [0.1, 0], a2: [0, 0.05], a3: [0, -0.05],
      n: [10, 0], m: [5, 0], p: [-5, 1], q: [-1, 0.5], r: [-9, 1],
    }, [
      { nodes: 'n m b1' }, { nodes: 'b1 b2 b3 b1' }, { nodes: 'b2 a1' }, { nodes: 'a1 a2 a3 a1' },
      { nodes: 'a2 q', refs: [], kind: 'link' }, { nodes: 'q p r', refs: ['M2'] },
    ], { n: '3', m: '2', b1: '1', a1: '1', q: '8', p: '9', r: '10' }), []);
    expect(ids(network).filter(id => id.startsWith('M1/'))).toEqual(['M1/southbound/J2-J1', 'M1/southbound/J3-J2']);
    expect(network.stretches.find(s => s.id === 'M1/southbound/J2-J1')!.next).toEqual(['M2/southbound/J8-J9']);
  });

  it('links to a spur of the same road that starts at the roundabout of the junction', () => {
    // As at the M23's J9: slip road, roundabout with the number on one node, spur from another node.
    const network = buildNetwork(extractOf({
      ...points, r1: [10.5, -0.1], r2: [10.6, -0.15], r3: [10.6, -0.05], p: [11, -1], q: [11.2, -2.5],
    }, [
      { nodes: 'n0 n1 n2 n3 n4' }, { nodes: 'n2 r1', kind: 'link', refs: ['M1'] },
      { nodes: 'r1 r2 r3 r1' }, { nodes: 'r2 p q' },
    ], { n1: '8', n2: '9', n3: '10', n4: '11', r3: '9', q: '9A' }), [sign('M1 northbound between J9 and J10')]);
    expect(ids(network)).toContain('M1/northbound/J9-J9A');
    expect(network.stretches.find(s => s.id === 'M1/northbound/J8-J9')!.next)
      .toEqual(['M1/northbound/J9-J10', 'M1/northbound/J9-J9A']);
  });

  describe('links from one motorway to another', () => {
    const nextOf = (points: Record<string, [number, number]>, ways: Parameters<typeof extractOf>[1], junctions: Record<string, string>) => {
      const network = buildNetwork(extractOf(points, ways, junctions), []);
      return (id: string) => network.stretches.find(s => s.id === id)!.next;
    };
    const m1: Record<string, [number, number]> = { n0: [0, 0], n1: [5, 0], n2: [10, 0], x: [11.2, 0], n3: [11.8, 0], n4: [20, 0] };
    const m1Ways = [{ nodes: 'n0 n1 n2 x n3 n4' }];
    const m1Junctions = { n1: '1', n2: '2', n3: '3', n4: '4' };

    it('gives an exit between two junctions to the nearer one', () => {
      const next = nextOf({ ...m1, a: [11.5, 1], b: [11.5, 4], c: [11.5, 9] }, [
        ...m1Ways, { nodes: 'x a', kind: 'link' }, { nodes: 'a b c', refs: ['M2'] },
      ], { ...m1Junctions, a: '1', b: '2', c: '3' });
      expect(next('M1/northbound/J1-J2')).toEqual(['M1/northbound/J2-J3']);
      expect(next('M1/northbound/J2-J3')).toEqual(['M1/northbound/J3-J4', 'M2/eastbound/J1-J2']);
    });

    it('gives an exit just after a junction to the stretch before, however short the next one is', () => {
      const next = nextOf({ ...m1, y: [10.3, 0], a: [10.6, 1], b: [10.6, 4], c: [10.6, 9] }, [
        { nodes: 'n0 n1 n2 y x n3 n4' }, { nodes: 'y a', kind: 'link' }, { nodes: 'a b c', refs: ['M2'] },
      ], { ...m1Junctions, a: '1', b: '2', c: '3' });
      expect(next('M1/northbound/J1-J2')).toEqual(['M1/northbound/J2-J3', 'M2/eastbound/J1-J2']);
      expect(next('M1/northbound/J2-J3')).toEqual(['M1/northbound/J3-J4']);
    });

    describe('over a roundabout that is motorway', () => {
      // The M1 leaves by link at n2, goes round r1 r2 r3 r4, and links lead on to the M2.
      const round: Record<string, [number, number]> = {
        ...m1, n3: [16, 0], x: [13, 0], r1: [10.5, 0.4], r2: [10.6, 0.5], r3: [10.5, 0.6], r4: [10.4, 0.5],
        a: [10.5, 1.5], b: [10.5, 5], c: [10.5, 9], x3: [10.7, 0.5], y3: [10.8, 0.5],
      };
      const around = (...circle: { nodes: string; refs: string[] }[]) => nextOf(round, [
        ...m1Ways, { nodes: 'n2 r1', kind: 'link' }, { nodes: 'r3 a', kind: 'link' },
        ...circle, { nodes: 'a b c', refs: ['M2'] },
      ], { ...m1Junctions, a: '1', b: '2', c: '3' });

      it('finds one with the number on a part of it', () => {
        const next = around({ nodes: 'r1 r2', refs: ['M1'] }, { nodes: 'r2 r3 r4 r1', refs: [] });
        expect(next('M1/northbound/J1-J2')).toContain('M2/eastbound/J1-J2');
      });

      it('finds one with the number all round, joined by slip roads only', () => {
        const next = around({ nodes: 'r1 r2 r3 r4 r1', refs: ['M1'] });
        expect(next('M1/northbound/J1-J2')).toContain('M2/eastbound/J1-J2');
      });

      it('goes on round one without a number where a third motorway touches it', () => {
        const next = around({ nodes: 'r1 r2 r3 r4 r1', refs: [] }, { nodes: 'r2 x3 y3', refs: ['M3'] });
        expect(next('M1/northbound/J1-J2')).toContain('M2/eastbound/J1-J2');
      });
    });

    it('looks for exits on both branches when the road splits before the next junction', () => {
      // The exits of J3 lie on two branches, each with a link to another direction of the M2.
      const next = nextOf({
        ...m1, n2: [5.5, 0], s: [7, 0], e1: [10, 0.3], e2: [10.5, -0.3], n4: [20, 0.3], z: [13, -0.3],
        a: [10.5, 1], b: [10.5, 6], c: [10.5, 9], d: [11, -1], e: [11, -6], f: [11, -9],
      }, [
        { nodes: 'n0 n1 n2 s e1 n4' }, { nodes: 's e2 z' },
        { nodes: 'e1 a', kind: 'link' }, { nodes: 'a b c', refs: ['M2'] }, { nodes: 'e2 d', kind: 'link' }, { nodes: 'd e f', refs: ['M2'] },
      ], { n1: '1', n2: '2', e1: '3', e2: '3', n4: '4', a: '1', b: '2', c: '3', d: '3', e: '2', f: '1' });
      expect(next('M1/northbound/J2-J3')).toEqual(['M1/northbound/J3-J4', 'M2/eastbound/J1-J2', 'M2/westbound/J3-J2']);
    });

    it('looks along all the road after the last junction when that has no stretch', () => {
      const next = nextOf({ n0: [0, 0], n1: [5, 0], x: [7.3, 0], y: [9, 0], a: [7.5, 1], b: [7.5, 5], c: [7.5, 9] }, [
        { nodes: 'n0 n1 x y' }, { nodes: 'x a', kind: 'link' }, { nodes: 'a b c', refs: ['M2'] },
      ], { n0: '1', n1: '2', a: '1', b: '2', c: '3' });
      expect(next('M1/northbound/J1-J2')).toEqual(['M2/eastbound/J1-J2']);
    });

    it('goes on to the stretch after the one that is joined just before its end', () => {
      const next = nextOf({ ...m1, a: [11, -2], j: [11, 0.7], b: [11, 1], c: [11, 6] }, [
        ...m1Ways, { nodes: 'n2 j', kind: 'link' }, { nodes: 'a j b c', refs: ['M2'] },
      ], { ...m1Junctions, a: '1', b: '2', c: '3' });
      expect(next('M1/northbound/J1-J2')).toEqual(['M1/northbound/J2-J3', 'M2/eastbound/J2-J3']);
    });

    it('does not go on to a stretch that leads back to the road just left', () => {
      // The last 2 km of the M2 end on the M1, and the link joins them half way.
      const next = nextOf({ ...m1, a: [12, 8], b: [12, 2], j: [12, 1], e: [11.8, 0.2] }, [
        ...m1Ways, { nodes: 'n2 j', kind: 'link' }, { nodes: 'a b j e', refs: ['M2'] }, { nodes: 'e n3', kind: 'link' },
      ], { ...m1Junctions, a: '1', b: '2' });
      expect(next('M2/westbound/J1-J2')).toEqual(['M2/westbound/J2-M1']);
      expect(next('M1/northbound/J1-J2')).toEqual(['M1/northbound/J2-J3']);
    });
  });

  it('names an end after the number of the roundabout there, before any other road that meets it', () => {
    const network = buildNetwork(extractOf({
      ...points, r1: [20.1, 0.1], r2: [20.2, 0], r3: [20.1, -0.1], p: [20.3, 0], q: [23, 0], z: [20.1, 1],
    }, [
      ways[0]!, { nodes: 'n4 r1 r2 r3 n4', refs: ['M4'] }, { nodes: 'r1 p q', refs: ['M3'] }, { nodes: 'r2 z', kind: 'link' },
    ], { n2: '1', n3: '2' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2', 'M1/northbound/J2-M4']);
  });

  it('takes the words for a road from any sign that names it, when none stands between two junctions', () => {
    // The road runs more north than west.
    const extract = extractOf({ a: [0, 0], b: [5, -3], c: [10, -6] }, [{ nodes: 'a b c' }], { a: '1', b: '2', c: '3' });
    expect(ids(buildNetwork(extract, []))[0]).toBe('M1/northbound/J1-J2');
    expect(ids(buildNetwork(extract, [sign('M1 J1 westbound access from A403'), sign('M11 northbound within J2')])))
      .toEqual(['M1/westbound/J1-J2', 'M1/westbound/J2-J3']);
    // Signs between two junctions know better than the others.
    const oneNumber = { ...extract, junctions: { 1: '9A', 2: '9B', 3: '9C' } };
    expect(ids(buildNetwork(oneNumber, [
      sign('M1 J9A westbound access'), sign('M1 J9B westbound exit'), sign('M1 northbound between J9A and J9B'),
    ]))).toEqual(['M1/northbound/J9A-J9B', 'M1/northbound/J9B-J9C']);
  });

  it('brings numbers to the other side of a spur, and names it as its sign does', () => {
    // As at the M23's J9: only the side towards the airport has J9A on the map. The spur runs west.
    const network = buildNetwork(extractOf({
      ...points, r1: [10.5, -0.2], r2: [10.6, -0.3], r3: [10.6, -0.1], p: [10.62, -1], q: [10.62, -3], v: [10.59, -3], w: [10.59, -1],
      k: [11.5, 0],
    }, [
      { nodes: 'n0 n1 n2 k n3 n4' }, { nodes: 'n2 r3', kind: 'link' }, { nodes: 'r1 r2 r3 r1' },
      // A slip road leads from the roundabout to the main line. That does not make the spur a part of it.
      { nodes: 'r2 p q' }, { nodes: 'v w r3' }, { nodes: 'r1 k', kind: 'link' },
    ], { n1: '8', n2: '9', n3: '10', n4: '11', r3: '9', q: '9A' }), [
      sign('M1 northbound between J9 and J10'), sign('M1 spur (Airport) eastbound between M1 J9 and J9A'),
    ]);
    expect(ids(network).filter(id => id.includes('J9A'))).toEqual(['M1/eastbound/J9A-J9', 'M1/westbound/J9-J9A']);
    expect(network.stretches.find(s => s.id === 'M1/northbound/J8-J9')!.next)
      .toEqual(['M1/northbound/J9-J10', 'M1/westbound/J9-J9A']);
  });

  it.each([
    ['2', ['M1/southbound/J2-J1', 'M1/southbound/J3-J2']],
    ['2A', []], // a number of its own: a side road, not the other side
  ])('brings numbers to a side that has only J%s', (only, southbound) => {
    const network = buildNetwork(extractOf(points, ways, { n1: '1', n2: '2', n3: '3', s2: only }), []);
    expect(ids(network).filter(id => id.includes('southbound'))).toEqual(southbound);
  });

  it('does not take a side road with the same number for the other side when it lies elsewhere', () => {
    const network = buildNetwork(extractOf({ ...points, v: [15.5, -1], w: [10, -1] }, [
      ways[0]!, { nodes: 'v w' },
    ], { n1: '1', n2: '2', n3: '3', w: '2' }), []);
    expect(ids(network).filter(id => id.includes('southbound'))).toEqual([]);
  });

  it('never turns round at a roundabout where the other side of the road begins', () => {
    const network = buildNetwork(extractOf({
      ...points, r1: [10.5, 0.1], r2: [10.6, 0.2], r3: [10.5, 0.3], r4: [10.4, 0.2], s1: [5, 0.2], s0: [0, 0.2],
    }, [
      ways[0]!, { nodes: 'n2 r1', kind: 'link' }, { nodes: 'r1 r2 r3 r4 r1' }, { nodes: 'r4 s1 s0' },
    ], { n1: '8', n2: '9', n3: '10', r4: '9', s0: '7' }), [sign('M1 southbound between J9 and J7')]);
    expect(ids(network)).toContain('M1/southbound/J9-J7');
    expect(network.stretches.find(s => s.id === 'M1/northbound/J8-J9')!.next).toEqual(['M1/northbound/J9-J10']);
  });

  it('leads from a spur back onto the main road', () => {
    const network = buildNetwork(extractOf({ ...points, k: [11.5, 0], v: [10.5, -3], w: [10.5, -1] }, [
      { nodes: 'n0 n1 n2 k n3 n4' }, { nodes: 'v w' }, { nodes: 'w k', kind: 'link' },
    ], { n1: '8', n2: '9', n3: '10', n4: '11', w: '9', v: '9A' }), [
      sign('M1 northbound between J9 and J10'), sign('M1 spur (Airport) eastbound between M1 J9 and J9A'),
    ]);
    expect(network.stretches.find(s => s.id === 'M1/eastbound/J9A-J9')!.next).toEqual(['M1/northbound/J9-J10']);
  });

  it('follows the road where signs change its direction word', () => {
    const network = buildNetwork(extractOf(points, [ways[0]!], { n1: '1', n2: '2', n3: '3' }), [
      sign('M1 northbound between J1 and J2'), sign('M1 eastbound between J2 and J3'),
    ]);
    expect(network.stretches.find(s => s.id === 'M1/northbound/J1-J2')!.next).toEqual(['M1/eastbound/J2-J3']);
  });

  it('goes on after running over another motorway for a moment', () => {
    const network = buildNetwork(extractOf({ ...points, n2: [7, 0], n3: [8, 0], a: [6, -1], b: [9, 1] }, [
      { nodes: 'n0 n1 n2' }, { nodes: 'a n2 n3 b', refs: ['M2'] }, { nodes: 'n3 n4' },
    ], { n1: '1', n4: '2' }), []);
    expect(ids(network)).toEqual(['M1/northbound/J1-J2']);
    expect(network.stretches[0]!.km).toBeCloseTo(15, 1);
  });

  it.each([
    ['J18A after J18', { n1: '17', n2: '18', n3: '18A', n4: '19' }, ['J17-J18', 'J18-J18A', 'J18A-J19']],
    ['J18A before J18', { n1: '17', n2: '18A', n3: '18', n4: '19' }, ['J17-J18A', 'J18-J19', 'J18A-J18']],
  ])('takes %s', (_, junctions, pairs) => {
    expect(ids(buildNetwork(extractOf(points, [ways[0]!], junctions), [])))
      .toEqual(pairs.map(p => `M1/northbound/${p}`));
  });

  it('brings a road\'s only number over to the other side', () => {
    const network = buildNetwork(extractOf({ ...points, x: [0, -3], y: [0, 3] }, [
      ...ways, { nodes: 'x n0 s0 y', refs: ['M2'] },
    ], { n2: '1' }), []);
    expect(ids(network)).toEqual(['M1/northbound/M2-J1', 'M1/southbound/J1-M2']);
  });

  it('keeps a piece without numbers between two other motorways, and only such a piece', () => {
    const extract = (piece: string) => extractOf({ ...points, a: [0, -3], b: [0, 3], c: [20, -3], d: [20, 3] }, [
      { nodes: piece, refs: ['M1'] }, { nodes: 'a n0 b', refs: ['M2'] }, { nodes: 'c n4 d', refs: ['M3'] },
    ], {});
    expect(ids(buildNetwork(extract('n0 n1 n2 n3 n4'), []))).toEqual(['M1/northbound/M2-M3']);
    expect(ids(buildNetwork(extract('n0 n1 n2 n3'), []))).toEqual([]);
  });

  it('gives a road\'s end the number that signs use, when the map has no such number', () => {
    const extract = (junctions: Record<string, string>) => extractOf(points, [ways[0]!], junctions);
    const signs = [sign('M1 northbound between J3 and J4')];
    expect(ids(buildNetwork(extract({ n1: '2', n2: '3' }), signs)))
      .toEqual(['M1/northbound/J2-J3', 'M1/northbound/J3-J4']);
    // J4 is on the map at another place, so this end is not J4.
    const elsewhere = extractOf({ ...points, f1: [60, 0], f2: [65, 0], f3: [70, 0] }, [
      ways[0]!, { nodes: 'f1 f2 f3' },
    ], { n1: '2', n2: '3', f2: '4', f3: '5' });
    expect(ids(buildNetwork(elsewhere, signs))).toEqual(['M1/northbound/J2-J3', 'M1/northbound/J4-J5']);
    // Signs call the end after another junction, or in the other direction: not this end.
    expect(ids(buildNetwork(extract({ n1: '2', n2: '3' }), [sign('M1 southbound between J3 and J4')])))
      .not.toContain('M1/northbound/J3-J4');
  });

  it('links to a fork a little after the junction', () => {
    // The side road z makes the road after the fork the larger part, so the fork counts as a piece of its own.
    const network = buildNetwork(extractOf({
      ...points, k: [10.5, 0], f: [12, 2], z1: [13, -3], z2: [13, -2], z3: [13, -1], z4: [14, -0.5],
    }, [
      { nodes: 'n0 n1 n2 k n3 n4' }, { nodes: 'k f' }, { nodes: 'z1 z2 z3 z4 n3' },
    ], { n1: '8', n2: '9', k: '9', f: '9A', n4: '10' }), [sign('M1 northbound between J9 and J10')]);
    expect(network.stretches.find(s => s.id === 'M1/northbound/J8-J9')!.next)
      .toEqual(['M1/northbound/J9-J10', 'M1/northbound/J9-J9A']);
  });
});

describe('buildNetwork on the M5, M6 and M50', () => {
  const extract = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/osm-m6-m5.json.gz', import.meta.url)))
    .toString('utf8')) as Extract;
  const signs = parsePages(loadFixture());
  const network = buildNetwork(extract, signs);
  const byId = new Map(network.stretches.map(s => [s.id, s]));

  it('measures known stretches', () => {
    expect(Math.abs(byId.get('M6/northbound/J41-J42')!.km - 20.0)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(byId.get('M5/southbound/J19-J20')!.km - 10.4)).toBeLessThanOrEqual(0.3);
  });

  it('has M6 J29 to J30, whose number is on one carriageway only', () => {
    expect(byId.has('M6/northbound/J29-J30')).toBe(true);
  });

  it('never joins M5 J8 to the M50\'s J1', () => {
    expect(network.stretches.filter(s => s.road === 'M5' && s.from === 'J8' && s.to === 'J1')).toEqual([]);
    expect(network.stretches.filter(s => s.road === 'M5' && s.from === 'J1' && s.to === 'J8')).toEqual([]);
  });

  it('gives unique ids, and the same network whatever the order of the ways', () => {
    expect(byId.size).toBe(network.stretches.length);
    // A fixed shuffle, so a failure can be repeated.
    const shuffled = extract.ways
      .map((way, i) => ({ way, key: (i * 7919) % 10007 })).sort((a, b) => a.key - b.key).map(x => x.way);
    expect(buildNetwork({ ...extract, ways: shuffled }, [...signs].reverse())).toEqual(network);
  });

  it('links each stretch to ones that start within 3 km of its end', () => {
    const links = network.stretches.flatMap(s => s.next.map(id => [s, byId.get(id)!] as const));
    expect(links.length).toBeGreaterThan(100);
    const far = links.filter(([a, b]) => kmBetween(a.line.at(-1)!, b.line[0]!) > 3);
    expect(far.map(([a, b]) => `${a.id} > ${b.id}`)).toEqual([]);
  });

  it('never sends a driver onto the end of the M50 that leads back to the M5', () => {
    const toEnd = network.stretches.filter(s => s.road === 'M5' && s.next.includes('M50/eastbound/J1-M5'));
    expect(toEnd.map(s => s.id)).toEqual([]);
    expect(byId.get('M5/northbound/J9-J8')!.next).toEqual(['M5/northbound/J8-J7', 'M50/westbound/M5-J1']);
    expect(byId.get('M5/southbound/J7-J8')!.next).toEqual(['M5/southbound/J8-J9', 'M50/westbound/M5-J1']);
  });

  it('links the M5 and the M6 where they meet', () => {
    expect(byId.get('M6/southbound/J9-J8')!.next).toContain('M5/southbound/M6-J1');
  });
});
