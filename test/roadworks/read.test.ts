import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { cellOf, cellsIn } from '../../src/roadworks/cells.ts';
import { fromGrid, placeOf } from '../../src/roadworks/place.ts';
import { isShown, matters, readMessage } from '../../src/roadworks/read.ts';
import type { Roadwork } from '../../src/roadworks/types.ts';

const real = JSON.parse(gunzipSync(readFileSync('test/fixtures/street-manager-birmingham-2026-11.json.gz')).toString()) as any[];

const event = (data: object = {}, rest: object = {}): any => ({
  event_reference: 170469538, event_type: 'WORK_START', event_time: '2026-11-30T09:39:19.893Z', object_type: 'PERMIT', object_reference: 'GP00741185620-02',
  object_data: {
    work_status_ref: 'in_progress', actual_start_date_time: '2026-11-30T08:00:00.000Z', actual_end_date_time: null, proposed_end_date: '2026-12-11T15:30:00.000Z',
    traffic_management_type_ref: 'road_closure', current_traffic_management_type_ref: null, works_location_coordinates: 'POINT(407000 288000)',
    street_name: 'HIGH STREET ', area_name: 'NECHELLS', town: 'BIRMINGHAM', promoter_organisation: 'CADENT GAS LIMITED', ...data,
  },
  ...rest,
});

describe('places', () => {
  test("Ordnance Survey's worked example, and the origin's neighbourhood", () => {
    // Guide to coordinate systems, annex C: 651409.903, 313177.270 is 52°39'27.2531"N 1°43'4.5177"E before the shift, which moves it about 100 m.
    const [lat, lon] = fromGrid(651409.903, 313177.27);
    expect(lat).toBeCloseTo(52.65798, 4);
    expect(lon).toBeCloseTo(1.71605, 4);
  });

  test('a line has its mark halfway along, an area in its middle', () => {
    expect(placeOf('LINESTRING(407000 288000,407000 288100,407300 288100)')).toEqual(fromGrid(407100, 288100));
    expect(placeOf('POLYGON((407000 288000,407100 288000,407100 288200,407000 288200,407000 288000),(407010 288010,407020 288010,407010 288020,407010 288010))')).toEqual(fromGrid(407050, 288100));
    expect(placeOf('LINESTRING(407000 288000,407000 288000)')).toEqual(fromGrid(407000, 288000));
  });

  test.each(['', 'POINT EMPTY', 'POINT(a b)', 'POINT(0 0)', 'POINT(407000)', 'GEOMETRYCOLLECTION(POINT(1 2))'])('%s is nowhere', shape => {
    expect(placeOf(shape)).toBeNull();
  });

  test('cells are named by their south-west corner', () => {
    expect(cellOf(52.51, -1.86)).toBe('52.5_-2');
    expect(cellOf(51.2, 0.3)).toBe('51_0');
    expect(cellsIn({ south: 52.4, north: 52.6, west: -2.1, east: -1.9 })).toEqual(['52_-3', '52_-2', '52.5_-3', '52.5_-2']);
  });
});

describe('readMessage', () => {
  test('works going on', () => {
    expect(readMessage(event())).toEqual({
      ref: 'GP00741185620-02', version: '2026-11-30T09:39:19.893Z#000170469538',
      work: {
        ref: 'GP00741185620-02', kind: 'closed', lat: expect.closeTo(52.4899, 3), lon: expect.closeTo(-1.8984, 3), street: 'HIGH STREET', town: 'BIRMINGHAM',
        who: 'CADENT GAS LIMITED', since: '2026-11-30T08:00:00.000Z', until: '2026-12-11',
      },
    });
  });

  test('the traffic control of now goes before the planned one', () => {
    expect(readMessage(event({ current_traffic_management_type_ref: 'two_way_signals' })).work?.kind).toBe('lights');
    expect(readMessage(event({ current_traffic_management_type_ref: 'no_carriageway_incursion' })).work).toBeNull();
  });

  test.each([
    ['ended', { work_status_ref: 'completed' }],
    ['with an end time', { actual_end_date_time: '2026-11-30T09:00:00.000Z' }],
    ['another part of the job goes on, this one has not begun', { actual_start_date_time: null }],
    ['give and take', { traffic_management_type_ref: 'give_and_take' }],
    ['nowhere', { works_location_coordinates: null }],
  ])('not on the map: %s', (_why, data) => {
    expect(readMessage(event(data)).work).toBeNull();
  });

  test('the last day is the day in the UK, also in summer', () => {
    expect(readMessage(event({ proposed_end_date: '2026-06-27T23:00:00.000Z' })).work?.until).toBe('2026-06-28');
  });

  test('refuses what is no event', () => {
    for (const bad of [null, 'x', {}, event({}, { event_time: 'soon' }), event({}, { object_reference: '' }), event({}, { event_reference: undefined })]) {
      expect(() => readMessage(bad)).toThrow();
    }
  });

  test('versions sort by time, then number', () => {
    const v = (time: string, number: number) => readMessage(event({}, { event_time: time, event_reference: number })).version;
    expect([v('2026-11-30T09:00:00Z', 10), v('2026-11-30T09:00:00Z', 9), v('2026-11-30T08:59:59.999Z', 11)].sort()).toEqual([
      v('2026-11-30T08:59:59.999Z', 11), v('2026-11-30T09:00:00Z', 9), v('2026-11-30T09:00:00Z', 10),
    ]);
  });

  test('a month of real messages: all can be read, and leaving out the plans changes nothing', () => {
    const last = (messages: any[]) => {
      const works = new Map<string, Roadwork>();
      for (const message of messages) {
        const { ref, work } = readMessage(message);
        if (work) works.set(ref, work);
        else works.delete(ref);
      }
      return works;
    };
    const all = last(real);
    expect(last(real.filter(matters))).toEqual(all);
    const kinds = Object.groupBy(all.values(), w => w.kind);
    expect(Object.keys(kinds).sort()).toEqual(['closed', 'lane', 'lights']);
    for (const { lat, lon, street } of all.values()) {
      expect(lat).toBeGreaterThan(52.4);
      expect(lat).toBeLessThan(52.6);
      expect(lon).toBeGreaterThan(-2.1);
      expect(lon).toBeLessThan(-1.7);
      expect(street).not.toBe('');
    }
  });
});

test('matters: not plans, not other topics; what cannot be read goes on to where it is seen', () => {
  expect(matters(event())).toBe(true);
  expect(matters(event({ work_status_ref: 'planned' }, { event_type: 'PERMIT_GRANTED' }))).toBe(false);
  expect(matters(event({ work_status_ref: 'planned' }, { event_type: 'WORK_START_REVERTED' }))).toBe(true);
  expect(matters(event({}, { object_type: 'ACTIVITY' }))).toBe(false);
  expect(matters(undefined)).toBe(true);
});

test('shown from the start until 3 days after the last planned day', () => {
  const work = readMessage(event()).work!;
  expect(isShown(work, new Date('2026-11-30T07:59:00Z'))).toBe(false);
  expect(isShown(work, new Date('2026-11-30T08:00:00Z'))).toBe(true);
  expect(isShown(work, new Date('2026-12-14T23:59:00Z'))).toBe(true);
  expect(isShown(work, new Date('2026-12-15T00:00:00Z'))).toBe(false);
});
