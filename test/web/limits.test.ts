import { describe, expect, it } from 'vitest';
import { SOURCES } from '../../src/events/registry.ts';
import type { IssuesFile, SpeedLimit, StretchIssues } from '../../src/issues/types.ts';
import type { TrafficFile } from '../../src/traffic/types.ts';
import { limitsOf, withoutOldLimits } from '../../web/src/limits.ts';
import { limitFeatures } from '../../web/src/map/limits.ts';
import type { Lines } from '../../web/src/map/traffic.ts';

/** Northbound, 2.2 km and 11.1 km; eastbound, 1.4 km. */
const lines: Lines = new Map([
  ['short', [[-1, 52], [-1, 52.02]]],
  ['long', [[-1, 52], [-1, 52.1]]],
  ['east', [[-1, 52], [-0.98, 52]]],
]);
const limit: SpeedLimit = { mph: 40, advisory: false, roadworks: false, since: null, parts: [{ fromKm: 0, toKm: 1 }], onPart: true };
const stretch = (id: string, over: Partial<StretchIssues> = {}): StretchIssues => ({ id, now: [], comingUp: [], worst: null, symbol: null, limits: [limit], ...over });
const without = (id: string): StretchIssues => ({ id, now: [], comingUp: [], worst: null, symbol: null });
const at = (minutes: number) => new Date(Date.parse('2026-12-19T23:00:00Z') + minutes * 60_000);
const file = (...stretches: StretchIssues[]): IssuesFile => ({
  generatedAt: '2026-12-19T23:00:00Z',
  sources: { closures: { readAt: 'x', late: false }, weather: { readAt: 'x', late: false }, floods: { readAt: 'x', late: false } },
  stretches, floods: [], counts: { closed: 0, floods: 0, weather: {} }, unplaced: 0,
  limitsReadAt: { signs: '2026-12-19T23:00:00Z', roadworks: '2026-12-19T23:00:00Z' },
});
const features = (issues: IssuesFile | null, traffic: TrafficFile | null = null) => limitFeatures(issues, traffic, lines).features;
const ids = (...a: Parameters<typeof features>) => [...new Set(features(...a).map(f => f.properties.id))];
/** How far along the long stretch each number is, in km. */
const kms = (...parts: SpeedLimit['parts']) =>
  features(file(stretch('long', { limits: [{ ...limit, parts }] }))).map(f => Number(((f.geometry.coordinates[1]! - 52) * 111.195).toFixed(2)));

describe('the numbers', () => {
  it('stand only along the part with the limit, left of travel', () => {
    expect(kms({ fromKm: 1, toKm: 2 })).toEqual([1.5]);
    expect(kms({ fromKm: 1, toKm: 4 })).toEqual([1.75, 3.25]);
    expect(kms({ fromKm: 1, toKm: 1.02 }, { fromKm: 9, toKm: 10 })).toEqual([1.01, 9.5]);
    expect(features(file(stretch('short'), stretch('east'))).map(f => f.properties)).toEqual([{ id: 'short', mph: 40, bin: 12 }, { id: 'east', mph: 40, bin: 0 }]);
  });

  it('leave the middle of the stretch to its weather symbol, without leaving their part', () => {
    expect(kms({ fromKm: 0, toKm: 11.12 }).every(km => Math.abs(km - 5.56) > 0.6)).toBe(true);
    const [moved] = kms({ fromKm: 5.2, toKm: 6.6 });
    expect(moved).toBeCloseTo(6.23, 1);
    expect(kms({ fromKm: 5.4, toKm: 5.8 })).toEqual([5.6]);
  });

  it('only for mandatory limits: a bare number cannot say that it is advisory', () => {
    const advisory = { ...limit, mph: 30, advisory: true };
    expect(features(file(stretch('short', { limits: [advisory] })))).toEqual([]);
    expect(features(file(stretch('short', { limits: [advisory, limit] }))).map(f => f.properties.mph)).toEqual([40]);
  });

  it('none without a limit, on a closed road, or on a stretch without a line', () => {
    expect(ids(file(without('short'), stretch('east', { worst: 'closed' }), stretch('gone'), stretch('long')))).toEqual(['long']);
    const traffic = { stretches: [{ id: 'long', trouble: 'closed' }, { id: 'east', trouble: 'queue' }] } as unknown as TrafficFile;
    expect(ids(file(stretch('long'), stretch('east')), traffic)).toEqual(['east']);
    expect(ids(null)).toEqual([]);
  });
});

describe('a limit that nobody has confirmed lately', () => {
  const works = { ...limit, mph: 50, roadworks: true };
  const shown = (minutes: number, f = file(stretch('long', { limits: [limit, works] }))) =>
    limitsOf(withoutOldLimits(f, at(minutes))!.stretches[0]!).mandatory?.mph;

  it('goes after 15 minutes on signs and 150 for roadworks, also when the file is no longer written', () => {
    expect([0, 15, 15.1, 150, 150.1].map(m => shown(m))).toEqual([40, 40, 50, 50, undefined]);
    expect(SOURCES['speed-limits-unplanned'].timing.overdueAfterMinutes).toBe(15);
    expect(SOURCES['speed-limits-planned'].timing.overdueAfterMinutes).toBe(150);
  });

  it('is not shown without a time, and a file without limits stays as it is', () => {
    const old = file(stretch('long'));
    delete old.limitsReadAt;
    expect(shown(0, old)).toBeUndefined();
    expect(shown(0, { ...old, limitsReadAt: { signs: null, roadworks: null } })).toBeUndefined();
    const before = { ...old, stretches: [without('long')] };
    expect(withoutOldLimits(before, at(999))).toBe(before);
    expect(withoutOldLimits(null, at(0))).toBeNull();
  });
});
