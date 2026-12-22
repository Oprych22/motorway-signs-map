import { describe, expect, test } from 'vitest';
import { buildFeatures, readRecord, recordsIn, TYPES } from '../../src/features/read.ts';
import type { FeatureKind } from '../../src/features/types.ts';
import type { Network } from '../../src/network/types.ts';
import { loadNetwork } from '../../src/traffic/roads.ts';

/** Two carriageways of a motorway that runs north along 1.5 west, 30 m apart. A degree of longitude is 67.6 km here. */
const line = (lon: number, north: boolean): [number, number][] => (north ? [[52.5, lon], [52.6, lon]] : [[52.6, lon], [52.5, lon]]);
const network: Network = {
  osmDate: '2026-12-01',
  stretches: [
    { id: 'M6/northbound/J1-J2', road: 'M6', direction: 'northbound', from: 'J1', to: 'J2', km: 11, line: line(-1.5, true), next: [] },
    { id: 'M6/southbound/J2-J1', road: 'M6', direction: 'southbound', from: 'J2', to: 'J1', km: 11, line: line(-1.49956, false), next: [] },
  ],
};

interface Made { lat?: number; lon?: number; road?: string; direction?: string; place?: string; marker?: string; status?: string; about?: string; type?: string; element?: string }

const onRoad = (m: Made) => ({
  linearElement: { locLinearElementByCode: { roadName: m.road ?? 'M6', linearElementByCodeExtensionG: { linearElementType: m.element ?? 'aCarriageway' } } },
});
const described = (m: Made) => ({ supplementaryPositionalDescription: { locationDescription: m.place ?? 'M6 northbound between J1 and J2' } });
/** As National Highways writes them, with only what is read. */
const point = (kind: FeatureKind, m: Made = {}): any => ({
  type: m.type ?? TYPES[kind], typeDescription: m.about ?? 'In service and off network Roadside telephone service on SRN',
  ...(m.marker === undefined ? {} : { description: `${m.marker} TEL` }),
  validity: { validityStatus: m.status ?? 'active' },
  locationReference: { locPointLocation: {
    pointByCoordinates: { pointCoordinates: { latitude: m.lat ?? 52.55, longitude: m.lon ?? -1.50015 } },
    pointAlongLinearElement: [{ directionAtPoint: m.direction ?? 'northBound', ...onRoad(m) }],
    ...described(m),
  } },
});
const area = (posList: string, m: Made = {}): any => ({
  type: 'emergencyArea', typeDescription: 'Specifies the Emergency Areas on the SRN', validity: { validityStatus: 'active' },
  locationReference: {
    locLinearLocation: { gmlLineString: { locGmlLineString: { posList } }, ...described(m) },
    locSingleRoadLinearLocation: { linearWithinLinearElement: [{ directionOnLinearSection: m.direction ?? 'northBound', ...onRoad(m) }] },
  },
});
const page = (...records: unknown[]) => ({ D2Payload: { limitOrFeature: [{ limitOrFeatureRecord: records }] } });
const build = (given: Partial<Record<FeatureKind, unknown[]>>) =>
  buildFeatures({ refuge: [page(...(given.refuge ?? []))], phone: [page(...(given.phone ?? []))] }, network, '2026-12-19');

describe('readRecord', () => {
  test('a phone, with the road and the direction in our words', () => {
    expect(readRecord(point('phone'), 'phone')).toEqual({
      at: [52.55, -1.50015], road: 'M6', direction: 'northbound', place: 'M6 northbound between J1 and J2', main: true, doubted: false,
    });
  });

  test('a refuge area is a short line: its middle', () => {
    expect(readRecord(area('52.551 -1.5 52.552 -1.6 52.553 -1.7'), 'refuge')).toMatchObject({ at: [52.552, -1.6], main: true });
    expect(readRecord(area('52.551 -1.5 52.552 -1.6'), 'refuge')).toMatchObject({ at: [52.552, -1.6] });
  });

  test('where the words and the fields disagree, the words are right', () => {
    const gatwick = point('phone', { road: 'M23', direction: 'northBound', place: 'M23 spur (Gatwick) westbound between M23 J9 and J9A' });
    expect(readRecord(gatwick, 'phone')).toMatchObject({ road: 'M23', direction: 'westbound' });
    expect(readRecord(point('phone', { road: 'M6 TOLL', place: 'connector at T4' }), 'phone')).toMatchObject({ road: 'M6 Toll', direction: 'northbound' });
    expect(readRecord(point('phone', { direction: 'anticlockwise', place: 'link road' }), 'phone')).toMatchObject({ direction: 'anti-clockwise' });
  });

  test('a slip road is not the main carriageway', () => {
    expect(readRecord(point('phone', { element: 'aCarriagewayExitSlip' }), 'phone')).toMatchObject({ main: false });
  });

  test('what says that it is out of service is left out', () => {
    expect(readRecord(point('phone', { about: 'Out of service Roadside telephone' }), 'phone')).toBe('out of service');
    expect(readRecord(point('phone', { about: 'Telephone not in service' }), 'phone')).toBe('out of service');
    expect(readRecord(point('phone', { status: 'suspended' }), 'phone')).toBe('out of service');
  });

  test('a record without a place, or of another kind, is not read', () => {
    expect(readRecord({}, 'phone')).toBe('unread');
    expect(readRecord(null, 'phone')).toBe('unread');
    expect(readRecord(point('phone', { type: 'busStop' }), 'phone')).toBe('unread');
    expect(readRecord(area('52.5'), 'refuge')).toBe('unread');
    expect(readRecord(point('phone', { direction: 'sideways' }), 'phone')).toBe('unread');
  });
});

describe('buildFeatures', () => {
  test('a phone beside the main carriageway is put on the road, and drawn left of travel', () => {
    const { file, counts } = build({ phone: [point('phone')] });
    expect(file).toEqual({ read: '2026-12-19', places: ['M6 northbound between J1 and J2'], refuge: [], phone: [[52.55, -1.5, 0, 270]] });
    expect(counts.phone).toEqual({ records: 1, kept: 1, spots: 1 });
  });

  test('one on a slip road keeps its own place', () => {
    const { file } = build({ phone: [point('phone', { element: 'aCarriagewayExitSlip' })] });
    expect(file.phone[0]!.slice(0, 2)).toEqual([52.55, -1.50015]);
  });

  test('farther than 50 m from the road it names, or beside the other carriageway only, it is left out', () => {
    const { file, counts } = build({ phone: [
      point('phone', { lon: -1.502 }), // 135 m
      point('phone', { lon: -1.49926, direction: 'northBound' }), // 20 m from the southbound side, 50 from its own
      point('phone', { road: 'M60', place: 'M60 clockwise between J1 and J2' }),
    ] });
    expect(file.phone).toEqual([]);
    expect(counts.phone).toEqual({ records: 3, kept: 0, spots: 0, 'not on our roads': 1, 'other direction': 2 });
  });

  // Real ones of 2026-12-19. The words say one carriageway; the letter of the marker post and the place say the other.
  test.each([
    { marker: 'M25/5708B', road: 'M25', direction: 'clockwise', place: 'M25 clockwise between J27 and J28', element: 'aCarriageway', lat: 51.619106, lon: 0.2481024 },
    { marker: 'M1/3600B', road: 'M1', direction: 'northBound', place: 'M1 northbound within J21A junction for A46', element: 'aCarriageway', lat: 52.6408614, lon: -1.2228026 },
    { marker: 'M621/1082A', road: 'M621', direction: 'westBound', place: 'M621 westbound between J3 and J2A', element: 'bCarriageway', lat: 53.784104, lon: -1.5532639 },
  ])('$marker is said to be on the wrong carriageway, so it is left out', made => {
    const real = loadNetwork(new URL('../../data/network.json.gz', import.meta.url));
    const counts = (m: Made) => buildFeatures({ refuge: [page()], phone: [page(point('phone', m))] }, real, '2026-12-19').counts.phone;
    expect(counts(made)).toEqual({ records: 1, kept: 0, spots: 0, 'other direction': 1 });
    expect(counts({ ...made, marker: made.marker.replace(/[AB]$/, made.element[0]!.toUpperCase()) })).toMatchObject({ kept: 1 });
  });

  test('a letter alone proves nothing: nearer to the carriageway it is said to be on, it stays', () => {
    expect(build({ phone: [point('phone', { marker: 'M6/5787B' })] }).counts.phone).toMatchObject({ kept: 1 });
    expect(build({ phone: [point('phone', { marker: 'M6/5787B', lon: -1.4997 })] }).counts.phone).toMatchObject({ 'other direction': 1 });
    expect(build({ phone: [point('phone', { marker: 'M6/5787J', lon: -1.4997 })] }).counts.phone).toMatchObject({ kept: 1 });
  });

  test('a refuge area knows the phones within 20 m on its own carriageway', () => {
    const at = (metres: number) => 52.55 + metres / 111_195;
    const refuge = [area('52.55 -1.50015 52.55 -1.50015')];
    const phones = (...phone: unknown[]) => build({ refuge, phone }).file;
    expect(phones(point('phone', { lat: at(30) }), point('phone', { lat: at(15) })).refuge).toEqual([[52.55, -1.5, 0, 270, 0]]);
    expect(phones(point('phone', { lat: at(-10) }), point('phone', { lat: at(15) })).refuge).toEqual([[52.55, -1.5, 0, 270, 0, 1]]);
    expect(phones(point('phone', { lat: at(22) })).refuge).toEqual([[52.55, -1.5, 0, 270]]);
    expect(phones(point('phone', { lon: -1.4995, direction: 'southBound', place: 'M6 southbound between J2 and J1' })).refuge[0]).toHaveLength(4);
    expect(phones(point('phone', { element: 'aCarriagewayExitSlip' })).refuge[0]).toHaveLength(4);
  });

  test('a phone between two refuge areas belongs to the nearer one', () => {
    const { file } = build({ refuge: [area('52.55 -1.5 52.55 -1.5'), area('52.5502 -1.5 52.5502 -1.5')], phone: [point('phone', { lat: 52.55012 })] });
    expect(file.refuge.map(row => row.slice(4))).toEqual([[], [0]]);
  });

  test('phones at one spot are one symbol that says how many; a refuge area listed twice is one', () => {
    const { file, counts } = build({ phone: [point('phone'), point('phone'), point('phone')], refuge: [area('52.55 -1.50015 52.55 -1.50015'), area('52.55 -1.50015 52.55 -1.50015')] });
    expect(file.phone).toEqual([[52.55, -1.5, 0, 270, 3]]);
    expect(file.refuge).toEqual([[52.55, -1.5, 0, 270, 0]]);
    expect(counts.phone).toMatchObject({ kept: 3, spots: 1 });
  });

  test('the same file whatever the order of the records', () => {
    const records = [point('phone', { lat: 52.57 }), point('phone', { lat: 52.51 }), point('phone', { lat: 52.53, place: 'M6 northbound within J1' })];
    expect(build({ phone: records }).file).toEqual(build({ phone: [...records].reverse() }).file);
  });
});

test('a page of another shape is an error, not an empty map', () => {
  expect(() => recordsIn([{ message: 'Rate limit is exceeded' }])).toThrow('no list of limits or features');
});
