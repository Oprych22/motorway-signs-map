import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { parseClosures } from '../../src/events/parse/closures.ts';
import { shiftClosures, shiftDays } from '../../src/sources/shift-closures.ts';

const captures = JSON.parse(gunzipSync(readFileSync(
  new URL('../fixtures/closures-2026-12-15.json.gz', import.meta.url),
)).toString('utf8')) as { planned: unknown[]; unplanned: unknown[] };

const capturedAt = new Date('2026-12-15T14:55:00Z');
const parsePlanned = parseClosures('closures-planned');
// Both captured as 2026-12-15T21:00Z to 2026-12-16T06:00Z: one planned, one suspended.
const PLANNED = '531114/1-1796652809-0af8040f-3efd-4238-a011-628b382def44';
const SUSPENDED = '531114/1-1796651446-7dc79198-1db7-4a1d-b4c7-bf037b74292b';

const shiftedAt = (now: string) =>
  new Map(parsePlanned(shiftClosures(captures.planned, capturedAt, new Date(now))).map(e => [e.id, e]));

describe('shiftDays', () => {
  test.each([
    ['2026-12-18T16:00:00Z', 3],
    // At 02:00 the latest 14:55 at or before now is yesterday's, so last night's closures are this night's.
    ['2026-12-18T02:00:00Z', 2],
    ['2026-12-15T14:55:00Z', 0],
  ])('at %s the capture moves %i days', (now, days) => {
    expect(shiftDays(capturedAt, new Date(now))).toBe(days);
  });
});

describe('shiftClosures', () => {
  test('at 02:00 last night\'s closure is in force, not tonight\'s coming up', () => {
    expect(shiftedAt('2026-12-18T02:00:00Z').get(PLANNED)).toMatchObject({
      start: '2026-12-17T21:00:00.000Z', end: '2026-12-18T06:00:00.000Z', status: 'active',
    });
  });

  test('at 16:00 the same closure is tonight\'s, planned', () => {
    expect(shiftedAt('2026-12-18T16:00:00Z').get(PLANNED)).toMatchObject({
      start: '2026-12-18T21:00:00.000Z', end: '2026-12-19T06:00:00.000Z', status: 'planned',
    });
  });

  test('a suspended closure stays suspended', () => {
    expect(shiftedAt('2026-12-18T02:00:00Z').get(SUSPENDED)?.status).toBe('suspended');
  });

  test('closures over by now are dropped, and nothing left is over', () => {
    const now = '2026-12-18T16:00:00Z';
    const events = [...shiftedAt(now).values()];
    expect(events.length).toBeGreaterThan(0);
    expect(events.length).toBeLessThan(826);
    expect(events.every(e => e.end === null || e.end >= new Date(now).toISOString())).toBe(true);
  });

  test('statuses follow the moved times', () => {
    const now = new Date('2026-12-18T02:00:00Z').toISOString();
    for (const e of shiftedAt(now).values()) {
      if (e.status === 'suspended' || e.start === null || e.end === null) continue;
      expect(e.status).toBe(e.start <= now ? 'active' : 'planned');
    }
  });

  test('a situation left with no records is removed', () => {
    const page = (start: string, end: string) => ({
      D2Payload: {
        situation: [{
          idG: 's1',
          situationRecord: [{
            sitRoadOrCarriagewayOrLaneManagement: {
              idG: 'r1',
              validity: { validityStatus: 'active', validityTimeSpecification: { overallStartTime: start, overallEndTime: end } },
            },
          }],
        }],
      },
    });
    const out = shiftClosures([page('2026-12-15T10:00:00Z', '2026-12-15T12:00:00Z')], capturedAt, new Date('2026-12-15T14:55:00Z'));
    expect(out).toEqual([{ D2Payload: { situation: [] } }]);
  });

  test('the input pages are untouched', () => {
    const before = structuredClone(captures.planned);
    shiftClosures(captures.planned, capturedAt, new Date('2026-12-18T02:00:00Z'));
    expect(captures.planned).toEqual(before);
  });
});
