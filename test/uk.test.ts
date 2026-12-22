import { expect, test } from 'vitest';
import { nextDate, ukDay, ukParts } from '../src/uk.ts';

const hours = (date: string) => { const { start, end } = ukDay(date); return (end.getTime() - start.getTime()) / 3_600_000; };

test('a UK day is 24 hours, but 23 and 25 when the clocks change', () => {
  expect(ukDay('2026-12-18')).toEqual({ start: new Date('2026-12-18T00:00:00Z'), end: new Date('2026-12-19T00:00:00Z') });
  expect(ukDay('2027-06-01')).toEqual({ start: new Date('2027-05-31T23:00:00Z'), end: new Date('2027-06-01T23:00:00Z') });
  expect([hours('2026-12-18'), hours('2027-03-28'), hours('2027-10-31')]).toEqual([24, 23, 25]);
});

test('UTC as it reads on a clock in the UK', () => {
  expect(ukParts(new Date('2026-12-18T17:42:30Z'))).toEqual({ date: '2026-12-18', weekday: 4, hour: 17, minute: 42 });
  expect(ukParts(new Date('2027-06-01T23:30:00Z'))).toEqual({ date: '2027-06-02', weekday: 2, hour: 0, minute: 30 });
  expect(ukParts(new Date('2027-01-04T00:00:00Z'))).toMatchObject({ weekday: 0, hour: 0 });
  expect(ukParts(new Date('2027-01-03T23:59:00Z'))).toMatchObject({ weekday: 6, hour: 23 });
});

test('the hour that comes twice in October is 01:00 both times', () => {
  expect(ukParts(new Date('2027-10-31T00:30:00Z'))).toMatchObject({ hour: 1 });
  expect(ukParts(new Date('2027-10-31T01:30:00Z'))).toMatchObject({ hour: 1 });
});

test('dates step over months, years and clock changes', () => {
  expect(nextDate('2026-12-31', 1)).toBe('2027-01-01');
  expect(nextDate('2027-03-01', -1)).toBe('2027-02-28');
  expect(nextDate('2027-03-28', 1)).toBe('2027-03-29');
});
