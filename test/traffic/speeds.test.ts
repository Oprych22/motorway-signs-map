import { describe, expect, test } from 'vitest';
import type { LatestFile, SignFacts } from '../../src/live/files.ts';
import { readTraffic } from '../../src/traffic/read.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import { MIN_MINUTES, SLOW_MPH, speedsByStretch, timedParts, type TimedPart } from '../../src/traffic/speeds.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const M6 = roads.byId.get('M6/southbound/J19-J18')!;
const at = { stretch: M6, km: 3 };
const sign = { id: 's', setAt: '2026-12-15T14:50:00Z' };
const J18 = M6;
const J17 = roads.after(J18.id)!;
const J16 = roads.after(J17.id)!;
const mph = (km: number, minutes: number) => Math.round((km * 0.621371) / (minutes / 60));

describe('timedParts', () => {
  test('two targets give two parts; the second is timed alone', () => {
    const parts = timedParts(sign, at, [{ to: 'J17', minutes: 10 }, { to: 'J16', minutes: 25 }], roads);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({ stretches: [J18.id, J17.id], minutes: 10, sign: 's', at: sign.setAt });
    expect(parts[0]!.km).toBeCloseTo(M6.km - 3 + J17.km, 2);
    expect(parts[1]).toMatchObject({ stretches: [J16.id], minutes: 15 });
    expect(parts[1]!.km).toBeCloseTo(J16.km, 2);
    expect(parts[1]!.mph).toBe(mph(J16.km, 15));
  });

  test('miles on the sign win over the network', () => {
    const [part] = timedParts(sign, at, [{ to: 'J17', minutes: 20, miles: 20 }], roads);
    expect(part!.km).toBeCloseTo(20 / 0.621371, 2);
    expect(part!.mph).toBe(60);
  });

  test('a target not reachable, or a road the network does not end at, gives no part', () => {
    expect(timedParts(sign, at, [{ to: 'J1', minutes: 10 }], roads)).toEqual([]);
    expect(timedParts(sign, at, [{ to: 'A1', minutes: 10 }], roads)).toEqual([]);
    expect(timedParts(sign, at, [{ to: 'J19', minutes: 10 }], roads)).toEqual([]);
  });

  test(`a part timed at under ${MIN_MINUTES} minutes gives no speed: whole minutes are too rough for it`, () => {
    const parts = timedParts(sign, at, [{ to: 'J17', minutes: MIN_MINUTES - 1 }, { to: 'J16', minutes: MIN_MINUTES * 3 }], roads);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.stretches).toEqual([J16.id]);
  });

  test('a road the network ends at is a target', () => {
    const m42 = roads.byId.get('M40/northbound/J16-M42')!;
    const parts = timedParts(sign, { stretch: m42, km: 0 }, [{ to: 'M42', minutes: 9 }], roads);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.stretches).toEqual([m42.id]);
  });
});

test('speedsByStretch keeps the shorter of two overlapping parts', () => {
  const long: TimedPart = { stretches: ['a', 'b'], km: 10, minutes: 10, mph: 37, at: 't1', sign: 'x' };
  const short: TimedPart = { stretches: ['b'], km: 4, minutes: 2, mph: 75, at: 't0', sign: 'y' };
  const speeds = speedsByStretch([long, short]);
  expect(speeds.get('a')).toEqual({ mph: 37, at: 't1' });
  expect(speeds.get('b')).toEqual({ mph: 75, at: 't0' });
});

describe('speeds in the traffic picture', () => {
  const [lat, lon] = M6.line[0]!;
  const facts: SignFacts[] = [{ id: 's', road: 'M6', direction: 'southbound', place: 'M6 southbound between J19 and J18', lat, lon, size: null }];
  const read = (minutes: number) => {
    const latest: LatestFile = {
      checkedAt: 'c', changedAt: 'x', recorded: false, signsFile: 'f',
      lit: [{ id: 's', type: 'travelTime', lines: ['J17 1 MINS', `J16 ${1 + minutes} MINS`], setAt: sign.setAt }],
    };
    return readTraffic(latest, facts, roads, new Date('2026-12-15T15:00:00Z')).stretches.find(s => s.id === J16.id)!;
  };
  const at = (target: number) => Math.round((J16.km * 0.621371 * 60) / target);

  test(`under ${SLOW_MPH} mph is slow, from the start`, () => {
    const s = read(at(30));
    expect(s.speed!.mph).toBeLessThan(SLOW_MPH);
    expect(s).toMatchObject({ trouble: 'slow', fromKm: 0 });
  });

  test('a speed that is not slow sets the speed only', () => {
    const s = read(at(55));
    expect(s.speed!.mph).toBeGreaterThanOrEqual(SLOW_MPH);
    expect(s.trouble).toBeNull();
  });
});
