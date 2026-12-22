import { expect, test } from 'vitest';
import { parseLimits } from '../../src/events/parse/limits.ts';
import { shiftLimits } from '../../src/sources/shift-limits.ts';
import { loadLimits } from '../fixtures/load.ts';

const capture = loadLimits();
const capturedAt = new Date(capture.unplannedFetchedAt);
const unplanned = parseLimits('speed-limits-unplanned');
const shown = (now: string) => unplanned(shiftLimits(capture.unplanned, capturedAt, new Date(now)));

test.each([
  ['at the moment of the capture', '2026-12-19T23:04:30Z'],
  ['16 minutes later, after every end', '2026-12-19T23:20:00Z'],
  ['the next afternoon', '2026-12-20T15:00:00Z'],
  ['weeks later, in the night', '2027-01-30T03:30:00Z'],
])('every limit in force stays so, set within the last day: %s', (_when, now) => {
  const events = shown(now);
  expect(events).toHaveLength(53);
  const ages = events.map(e => (Date.parse(now) - Date.parse(e.start!)) / 3_600_000);
  expect(Math.min(...ages)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...ages)).toBeLessThan(24 + 8);
});

test('two runs of one day say the same, so nothing is written again', () => {
  expect(shown('2026-12-20T10:00:00Z')).toEqual(shown('2026-12-20T10:02:00Z'));
});

test('roadworks stay in force too, and the capture itself is left alone', () => {
  const before = JSON.stringify(capture.planned);
  const moved = shiftLimits(capture.planned, new Date(capture.fetchedAt), new Date('2027-03-01T12:00:00Z'));
  expect(parseLimits('speed-limits-planned')(moved)).toHaveLength(41);
  expect(JSON.stringify(capture.planned)).toBe(before);
});

test('pages it cannot read pass through, for the parser to refuse', () => {
  expect(shiftLimits(['<html>', { D2Payload: {} }], capturedAt, new Date('2027-01-01T00:00:00Z'))).toEqual(['<html>', { D2Payload: {} }]);
});
