import { describe, expect, test } from 'vitest';
import { isSourceName, overdue, SOURCE_NAMES, SOURCES, timing } from '../../src/events/registry.ts';
import type { Freshness, SourceName } from '../../src/events/types.ts';

const NOW = new Date('2026-12-15T14:55:00Z');
const freshFor = (ages: Partial<Record<SourceName, number>>) => new Map(
  Object.entries(ages).map(([source, minutes]): [SourceName, Freshness] => [source as SourceName, {
    source: source as SourceName, okAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(), eventCount: 1,
  }]));

test('every source is registered under its own name, with the fewest events it may send', () => {
  expect(Object.fromEntries(SOURCE_NAMES.map(n => [SOURCES[n].definition.name, SOURCES[n].definition.minEvents]))).toEqual({
    'closures-unplanned': 0, 'closures-planned': 50, 'speed-limits-unplanned': 0, 'speed-limits-planned': 5, weather: 0, warnings: 0, floods: 0, tfl: 1, holidays: 8,
  });
  expect(SOURCE_NAMES.filter(n => SOURCES[n].definition.parse === null)).toEqual(['weather']);
});

test('knows a source name from any other text', () => {
  expect(isSourceName('floods')).toBe(true);
  expect(isSourceName('signs')).toBe(false);
  expect(isSourceName('toString')).toBe(false);
});

test('only planned closures are remembered after they are gone: an ended speed limit goes at once', () => {
  expect(SOURCE_NAMES.filter(n => SOURCES[n].definition.keepGoneMs !== undefined)).toEqual(['closures-planned']);
});

test('only the weather runs at another pace in staging', () => {
  expect(SOURCE_NAMES.filter(n => timing(n, 'staging') !== timing(n, 'production'))).toEqual(['weather']);
});

describe('overdue', () => {
  const limits: [SourceName, 'staging' | 'production', number][] = [
    ['closures-unplanned', 'production', 15],
    ['closures-planned', 'production', 150],
    ['speed-limits-unplanned', 'production', 15],
    ['speed-limits-planned', 'production', 150],
    ['weather', 'production', 100],
    ['weather', 'staging', 400],
    ['warnings', 'production', 45],
    ['floods', 'production', 60],
    ['tfl', 'production', 30],
    ['holidays', 'production', 50 * 60],
  ];
  test.each(limits)('%s in %s is late after %i minutes, not before', (name, env, limit) => {
    expect(overdue(NOW, [name], freshFor({ [name]: limit }), env)).toEqual([]);
    expect(overdue(NOW, [name], freshFor({ [name]: limit + 1 }), env)).toEqual([name]);
  });

  test('names exactly the late ones', () => {
    const fresh = freshFor({ floods: 61, tfl: 5, warnings: 46 });
    expect(overdue(NOW, ['floods', 'tfl', 'warnings'], fresh, 'production')).toEqual(['floods', 'warnings']);
  });

  test('one that has never run is late, and so is one with an unreadable time', () => {
    expect(overdue(NOW, ['floods'], new Map(), 'production')).toEqual(['floods']);
    const odd = new Map([['floods', { source: 'floods', okAt: 'nonsense', eventCount: 1 }]] as [SourceName, Freshness][]);
    expect(overdue(NOW, ['floods'], odd, 'production')).toEqual(['floods']);
  });

  test('a source nobody asked for is ignored', () => {
    expect(overdue(NOW, ['tfl'], freshFor({ tfl: 1, floods: 9999 }), 'production')).toEqual([]);
  });
});
