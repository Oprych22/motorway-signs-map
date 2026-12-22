import { describe, expect, it } from 'vitest';
import type { WeekFile } from '../../src/history/types.ts';
import { usualLine } from '../../web/src/usual.ts';

const ID = 'M25/anti-clockwise/J13-J12';
const hours = (all: number, but: Record<number, number> = {}): number[] => Array.from({ length: 168 }, (_, i) => but[i] ?? all);
/** Monday 17:00 to 18:00 queued on `queued` of the last `counted` Mondays; every other hour on none of 8. */
const week = (queued: number, counted: number, o: Partial<WeekFile> = {}): WeekFile => ({
  generatedAt: '2027-02-08T04:30:00.000Z', since: '2027-01-11', days: 28, notUsual: [], knownMinutes: hours(240),
  countedDays: hours(8, { 17: counted }), stretches: { [ID]: { minutes: hours(0), usualDays: hours(0, { 17: queued }) } }, ...o,
});
const MONDAY = new Date('2027-02-08T17:20:00Z');
const line = (file: WeekFile, trouble: Parameters<typeof usualLine>[2], now = MONDAY, id = ID) => usualLine(file, id, trouble, now);

describe('usualLine', () => {
  it('queueing on fewer than half of the days is busier than usual', () => {
    expect(line(week(1, 5), 'queue')).toBe('Busier than usual: queued on 1 of the last 5 Mondays at 17:00');
  });

  it('queueing on half or more is usual', () => {
    expect(line(week(3, 6), 'queue')).toBe('Usual for a Monday at 17:00: queued on 3 of the last 6');
  });

  it('not queueing on more than half is quieter; on half it says nothing', () => {
    const words = 'Quieter than usual: queued on 4 of the last 6 Mondays at 17:00';
    expect(line(week(4, 6), null)).toBe(words);
    expect(line(week(4, 6), 'slow')).toBe(words);
    expect(line(week(3, 6), null)).toBeNull();
  });

  it('needs 4 days', () => {
    expect(line(week(0, 3), 'queue')).toBeNull();
    expect(line(week(0, 4), 'queue')).toBe('Busier than usual: queued on 0 of the last 4 Mondays at 17:00');
  });

  it('says nothing of a closed stretch, nor on a day that is not like others', () => {
    expect(line(week(6, 6), 'closed')).toBeNull();
    expect(line(week(1, 5, { notUsual: ['2027-02-08'] }), 'queue')).toBeNull();
  });

  it('says nothing from a file more than 3 days old', () => {
    const at = (generatedAt: string) => line(week(1, 5, { generatedAt }), 'queue');
    expect(at('2027-02-05T17:20:00.000Z')).not.toBeNull();
    expect(at('2027-02-05T17:19:00.000Z')).toBeNull();
  });

  it('takes a stretch that is not in the file as one that never queued', () => {
    expect(line(week(5, 5), 'queue', MONDAY, 'M4/eastbound/J3-J2')).toBe('Busier than usual: queued on 0 of the last 5 Mondays at 17:00');
  });

  it('goes by the hour in the UK, in summer too', () => {
    expect(line(week(5, 5), 'queue', new Date('2027-02-08T17:59:59Z'))).toContain('at 17:00: queued on 5');
    expect(line(week(5, 5), 'queue', new Date('2027-02-08T18:00:00Z'))).toContain('0 of the last 8 Mondays at 18:00');
    const summer = week(5, 5, { generatedAt: '2027-06-07T03:30:00.000Z' });
    expect(line(summer, 'queue', new Date('2027-06-07T16:00:00Z'))).toContain('Monday at 17:00: queued on 5');
    expect(line(summer, 'queue', new Date('2027-06-07T17:00:00Z'))).toContain('Mondays at 18:00');
  });
});
