import { describe, expect, test } from 'vitest';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import { parsePlace } from '../../src/network/place.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const signs = parsePages(loadFixture());

describe('run', () => {
  test('M25 J7 to J5 takes the short way round, anti-clockwise', () => {
    const run = roads.run('M25', 'J7', 'J5')!;
    expect(run.every(s => s.direction === 'anti-clockwise')).toBe(true);
    expect(run[0]!.from).toBe('J7');
    expect(run.at(-1)!.to).toBe('J5');
    expect(run.length).toBeLessThan(5);
  });

  test('M25 J5 to J7 is clockwise', () => {
    expect(roads.run('M25', 'J5', 'J7')!.every(s => s.direction === 'clockwise')).toBe(true);
  });

  test('M6 J19 to J16 is southbound', () => {
    const run = roads.run('M6', 'J19', 'J16')!;
    expect(run.every(s => s.direction === 'southbound')).toBe(true);
    expect([run[0]!.from, run.at(-1)!.to]).toEqual(['J19', 'J16']);
  });

  test('a run not in the network is null, not guessed', () => {
    expect(roads.run('A1', 'J55', 'J54')).toBeNull();
    expect(roads.run('M6', 'J999', 'J1')).toBeNull();
  });
});

describe('place', () => {
  test('a sign on a motorway stretch, and how far along', () => {
    const sign = signs.find(s => s.place === 'M6 southbound between J19 and J18')!;
    const at = roads.place(sign)!;
    expect(at.stretch.id).toBe('M6/southbound/J19-J18');
    expect(at.km).toBeGreaterThanOrEqual(0);
    expect(at.km).toBeLessThanOrEqual(at.stretch.km);
  });

  test('a sign whose words skip a junction is on the nearest stretch between the two', () => {
    const sign = signs.find(s => s.place === 'A14 westbound between J6 and J4')!;
    expect(['A14/westbound/J6-J5', 'A14/westbound/J5-J4']).toContain(roads.place(sign)!.stretch.id);
    // Put at the start of each stretch in turn, it is on that one.
    for (const id of ['A14/westbound/J16-J15', 'A14/westbound/J15-J14', 'A14/westbound/J14-J13']) {
      const { line } = roads.byId.get(id)!;
      const [lat, lon] = line[Math.floor(line.length / 2)]!;
      expect(roads.place({ place: 'A14 westbound between J16 and J13', lat, lon })!.stretch.id).toBe(id);
    }
  });

  test('never by guess: the wrong order, half way round the M25, or far from the road', () => {
    const [lat, lon] = roads.byId.get('M6/southbound/J19-J18')!.line[5]!;
    expect(roads.place({ place: 'M6 southbound between J18 and J19', lat, lon })).toBeNull();
    const m25 = roads.byId.get('M25/clockwise/J22-J23')!.line[1]!;
    expect(roads.place({ place: 'M25 clockwise between J23 and J22', lat: m25[0], lon: m25[1] })).toBeNull();
    expect(roads.place({ place: 'A14 westbound between J16 and J13', lat: 51.5, lon: 0 })).toBeNull();
  });

  test('at least 112 of the 131 signs on the A14 are on a stretch', () => {
    const own = signs.filter(s => s.road === 'A14');
    expect(own).toHaveLength(131);
    expect(own.filter(s => roads.place(s)).length).toBeGreaterThanOrEqual(112);
  });

  test('the signs whose words name no stretch, and where they are put', () => {
    const skipping = signs.flatMap(s => {
      const p = parsePlace(s.place);
      const at = p && roads.place(s);
      return p && at && at.stretch.id !== `${p.road}/${p.direction}/${p.from}-${p.to}` && !p.isSpur ? [`${s.id}: ${s.place} -> ${at.stretch.id}`] : [];
    });
    expect(skipping.sort()).toMatchInlineSnapshot(`
      [
        "A14/0283B: A14 westbound between J6 and J4 -> A14/westbound/J6-J5",
        "A14/0505B: A14 westbound between J16 and J13 -> A14/westbound/J14-J13",
        "A14/0516B: A14 westbound between J16 and J13 -> A14/westbound/J15-J14",
        "M42/6377A: M42 northbound between J5 and J6 -> M42/northbound/J5-J5A",
        "M42/6383A: M42 northbound between J5 and J6 -> M42/northbound/J5-J5A",
        "M42/6386A: M42 northbound between J5 and J6 -> M42/northbound/J5-J5A",
        "M42/6388A: M42 northbound between J5 and J6 -> M42/northbound/J5-J5A",
        "M42/6391A: M42 northbound between J5 and J6 -> M42/northbound/J5-J5A",
        "M42/6398A: M42 northbound between J5 and J6 -> M42/northbound/J5A-J6",
        "M42/6402A: M42 northbound between J5 and J6 -> M42/northbound/J5A-J6",
        "M42/6409A: M42 northbound between J5 and J6 -> M42/northbound/J5A-J6",
        "M42/6414A: M42 northbound between J5 and J6 -> M42/northbound/J5A-J6",
        "M42/6416A1: M42 northbound between J5 and J6 -> M42/northbound/J5A-J6",
        "M42/6416A2: M42 northbound between J5 and J6 -> M42/northbound/J5A-J6",
        "M55/5206B: M55 westbound between J1 and J3 -> M55/westbound/J2-J3",
        "M60/9105B: M60 anti-clockwise between J8 and J6 -> M60/anti-clockwise/J7-J6",
        "M60/9105L: M60 anti-clockwise between J8 and J6 -> M60/anti-clockwise/J7-J6",
        "M60/9106A: M60 clockwise between J6 and J8 -> M60/clockwise/J7-J8",
        "M60/9116J: M60 clockwise between J6 and J8 -> M60/clockwise/J7-J8",
        "M60/9127J: M60 clockwise between J6 and J8 -> M60/clockwise/J7-J8",
        "M60/9128B: M60 anti-clockwise between J8 and J6 -> M60/anti-clockwise/J7-J6",
      ]
    `);
  });

  test('a sign on an A road without junction numbers is on no stretch', () => {
    const sign = signs.find(s => /^A1 .* between /.test(s.place))!;
    expect(roads.place(sign)).toBeNull();
  });
});

test('after gives the next stretch on the same road and direction', () => {
  const next = roads.after('M6/southbound/J19-J18')!;
  expect(next).toMatchObject({ from: 'J18', road: 'M6', direction: 'southbound' });
});
