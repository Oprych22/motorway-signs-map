import { expect, test } from 'vitest';
import { parsePages, ShapeError } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const pages = loadFixture();
const wrap = (rec: unknown) => ({ D2Payload: { vmsControllerStatus: [rec] } });
const firstRecord = () => structuredClone((pages as any[])[0].D2Payload.vmsControllerStatus[0]);

test('real capture gives 3890 unique signs', () => {
  const s = parsePages(pages);
  expect(s).toHaveLength(3890);
  expect(new Set(s.map(x => x.id)).size).toBe(3890);
  expect(s.filter(x => x.lines.some(l => l.trim()))).toHaveLength(1032);
});

test('signs come out sorted by id', () => {
  const ids = parsePages(pages).map(x => x.id);
  expect(ids).toEqual([...ids].sort());
});

test('reads one sign fully', () => {
  expect(parsePages(pages).find(x => x.id === 'M5/8444B')).toEqual({
    id: 'M5/8444B', road: 'M5', direction: 'northBound', place: 'M5 northbound between J19 and J18',
    lat: 51.480927, lon: -2.702307, size: '2x16 Characters', type: 'instructionOrMessage',
    lines: ['M48 HGVS', 'USE M49/M4'], setAt: '2026-12-15T06:01:16.16Z' });
});

test('blank sign has no lines; missing size is null', () => {
  const s = parsePages(pages);
  expect(s.find(x => x.id === 'M25/4084J')!.lines).toEqual([]);
  expect(s.some(x => x.size === null)).toBe(true);
});

test('lines follow lineIndex, not the order they arrive in', () => {
  const rec = firstRecord();
  rec.vmsStatus[0].vmsStatus.vmsMessage[0].vmsMessage.displayAreaSettings[0]
    .displayAreaSettings.vmsTextDisplay.textLine.reverse();
  expect(parsePages([wrap(rec)])[0]!.lines).toEqual(['M48 HGVS', 'USE M49/M4']);
});

test('repeat with a later setAt wins, whichever comes first', () => {
  const copy = structuredClone(pages) as any[];
  const rec = firstRecord();
  rec.vmsStatus[0].vmsStatus.vmsMessage[0].vmsMessage.timeLastSet = '2026-12-15T15:00:00.00Z';
  for (const order of [[...copy, wrap(rec)], [wrap(rec), ...copy]])
    expect(parsePages(order).find(x => x.id === 'M5/8444B')!.setAt).toBe('2026-12-15T15:00:00.00Z');
});

/** The whole capture with one JSON field renamed everywhere, as if National Highways had changed it. */
const renamed = (field: string) =>
  JSON.parse(JSON.stringify(pages).replaceAll(`"${field}":`, `"${field}V2":`)) as unknown[];

test.each(['displayAreaSettings', 'vmsTextDisplay', 'textLine'])(
  'a renamed %s is an error, not a country of blank signs', field => {
    expect(() => parsePages(renamed(field))).toThrow(ShapeError);
  });

test('wrong shape throws ShapeError', () => {
  expect(() => parsePages([{ error: 'x' }])).toThrow(ShapeError);
  expect(() => parsePages([null])).toThrow(ShapeError);
});

test.each([
  ['id', (s: any) => { delete s.vmsStatusExtensionG.externalIdentifier; }, /externalIdentifier/],
  ['position', (s: any) => { delete s.vmsStatusExtensionG.vmsLocation.locPointLocation.pointByCoordinates; }, /M5\/8444B.*latitude/],
  ['road', (s: any) => {
    s.vmsStatusExtensionG.vmsLocation.locPointLocation.supplementaryPositionalDescription.roadInformation = [];
  }, /M5\/8444B.*roadName/],
  ['message', (s: any) => { s.vmsMessage = []; }, /M5\/8444B.*vmsMessage/],
  ['timeLastSet', (s: any) => { delete s.vmsMessage[0].vmsMessage.timeLastSet; }, /M5\/8444B.*timeLastSet/],
  ['readable timeLastSet', (s: any) => { s.vmsMessage[0].vmsMessage.timeLastSet = 'soon'; }, /M5\/8444B.*timeLastSet/],
])('a sign without %s throws a ShapeError naming it', (_name, spoil, message) => {
  const rec = firstRecord();
  spoil(rec.vmsStatus[0].vmsStatus);
  const run = () => parsePages([wrap(rec)]);
  expect(run).toThrow(ShapeError);
  expect(run).toThrow(message);
});
