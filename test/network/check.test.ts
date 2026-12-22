import { describe, expect, it } from 'vitest';
import { checkNetwork } from '../../src/network/check.ts';
import type { Stretch } from '../../src/network/types.ts';
import type { Sign } from '../../src/signs/types.ts';

function stretch(road: string, direction: string, from: string, to: string, km: number): Stretch {
  return { id: `${road}/${direction}/${from}-${to}`, road, direction, from, to, km, line: [], next: [] };
}
const sign = (place: string): Sign => ({
  id: place, road: '', direction: '', place, lat: 0, lon: 0, size: null, type: '', lines: [], setAt: '',
});
const check = (stretches: Stretch[], places: string[] = []) =>
  checkNetwork({ osmDate: '', stretches }, places.map(sign));

describe('checkNetwork', () => {
  it('counts each stretch that signs name between two junctions once', () => {
    const result = check([stretch('M1', 'northbound', 'J1', 'J2', 5)], [
      'M1 northbound between J1 and J2', 'M1 northbound at the Example services between J1 and J2',
      'M1 northbound between J2 and J3', 'M1 southbound between J1 and M25', 'M1 northbound within J2',
    ]);
    expect(result).toMatchObject({ named: 2, covered: 1 });
    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0]).toMatch(/^M1\/northbound\/J2-J3: /);
  });

  it('finds the stretch of a spur in whichever order the sign names its ends', () => {
    const spur = 'M1 spur (Airport) eastbound between M1 J9 and J9A';
    expect(check([stretch('M1', 'eastbound', 'J9A', 'J9', 2)], [spur])).toMatchObject({ named: 1, covered: 1, gaps: [] });
    expect(check([stretch('M1', 'westbound', 'J9', 'J9A', 2)], [spur])).toMatchObject({ named: 1, covered: 0 });
  });

  it('lists motorway texts between two places that it cannot read', () => {
    expect(check([], ['M1 parallel road between J1 and J2', 'M1 northbound within J2', 'A1 parallel road between J1 and J2']).unread)
      .toEqual(['M1 parallel road between J1 and J2']);
  });

  it('says when only the opposite direction exists, and when a junction in between splits the stretch', () => {
    const { gaps } = check([
      stretch('M1', 'southbound', 'J2', 'J1', 5),
      stretch('M1', 'northbound', 'J4', 'J5', 5), stretch('M1', 'northbound', 'J5', 'J6', 5),
    ], ['M1 northbound between J1 and J2', 'M1 northbound between J4 and J6', 'M1 northbound between J7 and J8']);
    expect(gaps).toEqual([
      'M1/northbound/J1-J2: only the opposite direction exists',
      'M1/northbound/J4-J6: split on the map at J5',
      'M1/northbound/J7-J8: J7 and J8 not on the map in this direction',
    ]);
  });

  it('says when two junctions are one point on the map', () => {
    const point: [number, number] = [52, -1];
    const { gaps } = check([
      { ...stretch('M1', 'northbound', 'J1', 'J2', 5), line: [[51, -1], point] },
      { ...stretch('M1', 'northbound', 'J3', 'J4', 5), line: [point, [53, -1]] },
    ], ['M1 northbound between J2 and J3']);
    expect(gaps).toEqual(['M1/northbound/J2-J3: J2 and J3 are one point on the map in this direction']);
  });

  it('marks a stretch over 35 km as suspicious', () => {
    const { suspicious } = check([stretch('M1', 'northbound', 'J1', 'J2', 35.1), stretch('M1', 'northbound', 'J2', 'J3', 35)]);
    expect(suspicious).toHaveLength(1);
    expect(suspicious[0]).toMatch(/^M1\/northbound\/J1-J2: /);
  });

  it('marks a stretch that differs from its reverse by more than 25% and 2 km', () => {
    const pair = (there: number, back: number) =>
      check([stretch('M1', 'northbound', 'J1', 'J2', there), stretch('M1', 'southbound', 'J2', 'J1', back)]).suspicious;
    expect(pair(10, 7)).toHaveLength(2);
    expect(pair(20, 17)).toEqual([]); // 3 km, but under 25%
    expect(pair(3, 1.5)).toEqual([]); // half, but under 2 km
  });
});
