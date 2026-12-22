import { describe, expect, it } from 'vitest';
import { parsePlace } from '../../src/network/place.ts';

const place = (road: string, direction: string, from: string, to: string) => ({ road, direction, from, to });

describe('parsePlace', () => {
  it.each([
    ['M5 northbound between J19 and J18', place('M5', 'northbound', 'J19', 'J18')],
    ['M25 anti-clockwise between J22 and J21A', place('M25', 'anti-clockwise', 'J22', 'J21A')],
    ['M1 southbound between J29a and J29', place('M1', 'southbound', 'J29A', 'J29')],
    ['M6 southbound between M6 Toll and J3', place('M6', 'southbound', 'M6 Toll', 'J3')],
    ['M62 eastbound at the Birch services between J18 and J19', place('M62', 'eastbound', 'J18', 'J19')],
    ['M62 eastbound between J8 and J9 after services', place('M62', 'eastbound', 'J8', 'J9')],
    ['A1(M) southbound between J14 and A1', place('A1(M)', 'southbound', 'J14', 'A1')],
    ['M6 Toll southbound between T2 and M42 Jct 8', place('M6 Toll', 'southbound', 'T2', 'M42 Jct 8')],
    ['M6 northbound between M1/A14 and J1', place('M6', 'northbound', 'M1/A14', 'J1')],
    ['A14 eastbound between J31 and J32', place('A14', 'eastbound', 'J31', 'J32')],
    ['A14 eastbound between J5 (Rothwell Lodge Services) and J6', place('A14', 'eastbound', 'J5', 'J6')],
    ['M23 spur (Gatwick) eastbound between M23 J9 and J9A', { ...place('M23', 'eastbound', 'J9', 'J9A'), isSpur: true }],
  ])('reads %s', (text, expected) => {
    expect(parsePlace(text)).toEqual(expected);
  });

  it.each([
    'A140 northbound between J1 and J2',
    'A14 eastbound within J32',
    'link road from A14 J22 westbound to A1 northbound',
    'A1 southbound between M25/A1(M) and A5135',
    'M5 northbound within J19',
    'M42 J6 northbound exit',
    'link road from M5 J15 southbound to M4 J20 westbound',
    '',
  ])('gives null for "%s"', text => {
    expect(parsePlace(text)).toBeNull();
  });
});
