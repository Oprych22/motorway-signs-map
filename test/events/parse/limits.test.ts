import { describe, expect, test } from 'vitest';
import { parseLimits, toMph } from '../../../src/events/parse/limits.ts';
import { ShapeError } from '../../../src/signs/parse.ts';
import { loadLimits } from '../../fixtures/load.ts';

const capture = loadLimits();
const parsePlanned = parseLimits('speed-limits-planned');
const parseUnplanned = parseLimits('speed-limits-unplanned');

const record = (over: object = {}) => ({
  idG: 'r1', complianceOption: 'mandatory', temporarySpeedLimit: 64.3736,
  validity: { validityStatus: 'active', validityTimeSpecification: { overallStartTime: '2026-12-19T20:13:00.00Z', overallEndTime: '2026-12-19T20:28:00.00Z' } },
  locationReference: { locLinearLocation: {
    gmlLineString: { locGmlLineString: { posList: '51.1 -0.1 51.2 -0.2' } },
    supplementaryPositionalDescription: { locationDescription: 'M6 northbound between J4 and J4A' },
  } },
  speedManagementExtensionG: { signalIdentifier: 'M6-S1A', isSignalWorking: true },
  ...over,
});
const page = (...records: object[]) => ({ D2Payload: { situation: [{ idG: 'signs/M6-S1A', situationRecord: records.map(r => ({ sitSpeedManagement: r })) }] } });

test.each([
  [64.3736, 40], [64.3738, 40], [80.467, 50], [80.4672, 50], [96.5604, 60], [96.5606, 60], [48.2802, 30], [48.2803, 30], [32.18688, 20], [112.654, 70],
])('%d km/h is %d mph', (kmh, mph) => {
  expect(toMph(kmh)).toBe(mph);
});

// 40 and 60 km/h, as if the unit had changed; 10 and 80 mph; and no number at all.
test.each([40, 60, 16.09, 128.7, -64.3736, NaN, '64.3736', null, undefined])('%s is no limit we know', value => {
  expect(toMph(value)).toBeNull();
});

describe('the capture', () => {
  test('gives the limits in force, each with a speed', () => {
    const [planned, unplanned] = [parsePlanned(capture.planned), parseUnplanned(capture.unplanned)];
    expect([planned.length, unplanned.length]).toEqual([41, 53]);
    const count = (mph: number) => [planned, unplanned].map(list => list.filter(e => e.mph === mph).length);
    expect([30, 40, 50, 60].map(count)).toEqual([[0, 2], [13, 11], [25, 18], [3, 22]]);
    expect(planned.every(e => !e.advisory)).toBe(true);
  });

  test('a signal is known by its name, without the end that says nothing', () => {
    const [event] = parseUnplanned(capture.unplanned).filter(e => e.id === 'signs/M56-S8111B');
    expect(event).toEqual({
      source: 'speed-limits-unplanned', id: 'signs/M56-S8111B', kind: 'speedLimit', title: 'M56 eastbound between J4 and J3',
      place: 'M56 eastbound between J4 and J3', status: 'active', start: '2026-12-19T22:01:37.37Z', end: null, line: [], mph: 50, advisory: true,
      km: 0.636, lines: [expect.arrayContaining([[53.385731, -2.275774], [53.391209, -2.273014]])],
    });
  });

  test('roadworks keep their words, end and line', () => {
    const event = parsePlanned(capture.planned).find(e => e.id.startsWith('528910/'))!;
    expect(event).toMatchObject({
      title: 'M4 eastbound Jct 18 to Jct 17 speed limit 50mph (166/0 to 161/4)', place: 'M4 eastbound between J18 and J17',
      end: '2027-04-09T20:00:00.00Z', mph: 50, advisory: false,
    });
    expect(event.lines).toHaveLength(4); // separate sections, in no order
  });

  test('the line of a slip road is left out, and counts in the length', () => {
    const event = parsePlanned(capture.planned).find(e => e.title === 'M23 northbound Jct 10 lane 1 closure and exit slip road')!;
    expect(event.lines).toHaveLength(1);
    expect(event.km).toBeCloseTo(0.45, 1);
  });
});

test.each([
  ['0: the limit has ended', { temporarySpeedLimit: 0 }],
  ['suspended', { validity: { validityStatus: 'suspended' } }],
  ['still to come', { validity: { validityStatus: 'planned' } }],
  ['a signal that does not work', { speedManagementExtensionG: { isSignalWorking: false } }],
])('%s: nothing in force', (_what, over) => {
  expect(parseUnplanned([page(record(over))])).toEqual([]);
});

test('a speed nobody signs stays in, without a number, so that the reader can count it', () => {
  expect(parseUnplanned([page(record({ temporarySpeedLimit: 40 }))])).toMatchObject([{ mph: null }]);
  expect(parseUnplanned([page(record({ temporarySpeedLimit: undefined }))])).toMatchObject([{ mph: null }]);
});

test('of two records of one signal the newest counts, also when that one says it is over', () => {
  const on = record({ idG: 'a', situationRecordVersionTime: '2026-12-19T20:13:00Z' });
  const off = record({ idG: 'b', situationRecordVersionTime: '2026-12-19T20:40:00Z', temporarySpeedLimit: 0 });
  expect(parseUnplanned([page(on, off)])).toEqual([]);
  expect(parseUnplanned([page(off, on)])).toEqual([]);
  expect(parsePlanned([page(on, off)])).toHaveLength(1);
});

describe('what is not a list of limits throws', () => {
  test.each([['a web page', '<html>'], ['no list', { D2Payload: {} }]])('%s', (_what, bad) => {
    expect(() => parseUnplanned([bad])).toThrow(ShapeError);
  });

  test('a last page of exactly 500 or 1,000 records is full: more is missing. Any other number is the end', () => {
    const full = (n: number) => [page(...Array.from({ length: n }, (_, i) => record({ idG: `r${i}` })))];
    for (const n of [500, 1000]) expect(() => parsePlanned(full(n))).toThrow(/cut short/);
    for (const n of [499, 501, 730]) expect(parsePlanned(full(n))).toHaveLength(n);
    expect(parseUnplanned([{ D2Payload: { situation: [] } }])).toEqual([]);
  });
});
