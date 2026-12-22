import { describe, expect, test } from 'vitest';
import type { Span } from '../../src/history/hour.ts';
import { areasFile, isUsualDay, sumsInCode, weekFile, type Sums } from '../../src/history/sums.ts';
import { nextDate, ukDay } from '../../src/uk.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const A = 'M25/anti-clockwise/J13-J12';
const B = 'M4/eastbound/J3-J2';

/** Cut at every UTC hour, as the history job writes them. */
function span(start: string, minutes: number, o: Partial<Span> = {}): Span[] {
  const rows: Span[] = [];
  const end = Date.parse(start) + minutes * MINUTE;
  for (let at = Date.parse(start); at < end;) {
    const cut = Math.min(end, (Math.floor(at / HOUR) + 1) * HOUR);
    rows.push({ stretch: A, state: 'queue', source: 'signs', cause: 'queue', start: new Date(at).toISOString(), end: new Date(cut).toISOString(), ...o });
    at = cut;
  }
  return rows;
}
/** Every hour of these UK days, up to but not with `to`, known in full but for the exceptions. */
function known(from: string, to: string, except: Record<string, number> = {}): { hour: string; known_minutes: number }[] {
  const rows = [];
  for (let at = ukDay(from).start.getTime(); at < ukDay(to).start.getTime(); at += HOUR) {
    const hour = new Date(at).toISOString();
    rows.push({ hour, known_minutes: except[hour] ?? 60 });
  }
  return rows;
}
const sums = (o: { spans: Span[]; today: string; from?: string; coverage?: ReturnType<typeof known>; bankHolidays?: string[] }): Sums => sumsInCode({
  spans: o.spans, today: o.today, coverage: o.coverage ?? known(o.from ?? nextDate(o.today, -5), o.today), bankHolidays: new Set(o.bankHolidays),
});
const only = (s: Sums) => {
  expect(s.stretches).toHaveLength(1);
  return s.stretches[0]!;
};
/** Where an hour of the week stands; Monday is 0. */
const slot = (weekday: number, hour: number): number => weekday * 24 + hour;
const [MON, FRI, SUN] = [0, 4, 6];

describe('the period', () => {
  test('ends with yesterday in UK time', () => {
    // In summer the UK day of 10 June ends at 23:00 UTC.
    const s = sums({ today: '2027-06-11', spans: [...span('2027-06-10T22:30:00Z', 30), ...span('2027-06-10T23:00:00Z', 45)] });
    expect(only(s).queuedMinutes).toBe(30);
  });

  test('is the last 28 days', () => {
    const s = sums({ today: '2027-06-30', from: '2027-05-01', spans: [...span('2027-06-01T12:00:00Z', 40), ...span('2027-06-02T12:00:00Z', 20)] });
    expect(s).toMatchObject({ since: '2027-06-02', days: 28 });
    expect(only(s).queuedMinutes).toBe(20);
  });

  test('counts only the dates of which something is known, and starts with the first', () => {
    const coverage = [...known('2027-06-05', '2027-06-07'), { hour: '2027-06-04T12:00:00.000Z', known_minutes: 0 }, { hour: '2027-06-08T12:00:00.000Z', known_minutes: 1 }];
    expect(sums({ today: '2027-06-11', coverage, spans: [] })).toMatchObject({ since: '2027-06-05', days: 3, stretches: [] });
  });

  test('with nothing known has no days', () => {
    expect(sums({ today: '2027-06-11', coverage: [], spans: [] })).toMatchObject({ since: '2027-06-11', days: 0, stretches: [] });
  });
});

describe('times queued', () => {
  const day = (...spans: Span[][]) => only(sums({ today: '2027-02-04', spans: spans.flat() }));

  test('a queue across two hour files, or with another cause, is one', () => {
    const s = day(span('2027-02-02T16:40:00Z', 50), span('2027-02-02T17:30:00Z', 15, { cause: 'speed' }));
    expect(s).toMatchObject({ queuedMinutes: 65, timesQueued: 1, longestMinutes: 65, longestStart: '2027-02-02T16:40:00.000Z' });
  });

  test('9 minutes is none, but its minutes count', () => {
    expect(day(span('2027-02-02T16:10:00Z', 9))).toMatchObject({ queuedMinutes: 9, timesQueued: 0, longestMinutes: 0, longestStart: null });
  });

  test('two with 14 minutes between are one, of the minutes queued', () => {
    expect(day(span('2027-02-02T16:00:00Z', 10), span('2027-02-02T16:24:00Z', 10)))
      .toMatchObject({ queuedMinutes: 20, timesQueued: 1, longestMinutes: 20, longestStart: '2027-02-02T16:00:00.000Z' });
  });

  test('two with 15 minutes between are two; of equally long ones the first is named', () => {
    expect(day(span('2027-02-02T16:25:00Z', 10), span('2027-02-02T16:00:00Z', 10)))
      .toMatchObject({ timesQueued: 2, longestMinutes: 10, longestStart: '2027-02-02T16:00:00.000Z' });
  });

  test('two blips of a minute are none, however far apart', () => {
    expect(day(span('2027-02-02T16:00:00Z', 1), span('2027-02-02T16:14:00Z', 1)).timesQueued).toBe(0);
  });

  test('never joins across time that is not known', () => {
    const spans = [...span('2027-02-02T16:00:00Z', 10), ...span('2027-02-02T16:20:00Z', 10)];
    const s = sums({ today: '2027-02-04', spans, coverage: known('2027-02-01', '2027-02-04', { '2027-02-02T16:00:00.000Z': 50 }) });
    expect(only(s).timesQueued).toBe(2);
  });

  test('a queue right up to the next hour is one, though some of the hour is not known', () => {
    const s = sums({ today: '2027-02-04', spans: span('2027-02-02T16:30:00Z', 60), coverage: known('2027-02-01', '2027-02-04', { '2027-02-02T16:00:00.000Z': 40 }) });
    expect(only(s)).toMatchObject({ timesQueued: 1, longestMinutes: 60 });
  });

  test('stretches are not joined with each other', () => {
    const s = sums({ today: '2027-02-04', spans: [...span('2027-02-02T16:00:00Z', 10), ...span('2027-02-02T16:10:00Z', 12, { stretch: B })] });
    expect(s.stretches.map(x => [x.stretch, x.longestMinutes])).toEqual([[A, 10], [B, 12]]);
  });
});

describe('slow and closed', () => {
  test('slow time stands apart and never ranks', () => {
    const s = sums({ today: '2027-02-04', spans: [...span('2027-02-02T06:00:00Z', 600, { state: 'slow', stretch: B }), ...span('2027-02-02T16:00:00Z', 5)] });
    expect(s.stretches.find(x => x.stretch === B)).toMatchObject({ slowMinutes: 600, queuedMinutes: 0, timesQueued: 0 });
    expect(areasFile(s, new Date('2027-02-04T04:30:00Z')).areas.map(a => a.stretch)).toEqual([A]);
  });

  test('closed by signs and by National Highways on one day is one closed day', () => {
    const s = sums({ today: '2027-02-04', spans: [
      ...span('2027-02-02T06:00:00Z', 30, { state: 'closed' }), ...span('2027-02-02T06:10:00Z', 30, { state: 'closed', source: 'closures', cause: 'closures' }),
    ] });
    expect(only(s)).toMatchObject({ closedDays: 1, queuedMinutes: 0, slowMinutes: 0 });
  });

  test('closed across midnight is two', () => {
    expect(only(sums({ today: '2027-02-04', spans: span('2027-02-01T23:30:00Z', 60, { state: 'closed' }) })).closedDays).toBe(2);
  });
});

describe('usual', () => {
  test('leaves out bank holidays and 21 December to 3 January', () => {
    const holidays = new Set(['2026-12-25', '2026-12-28', '2027-03-26']);
    const usual = (date: string) => isUsualDay(date, holidays);
    expect(['2026-12-25', '2026-12-28', '2026-12-21', '2026-12-31', '2027-01-03', '2027-03-26'].filter(usual)).toEqual([]);
    expect(['2026-12-20', '2027-01-04', '2027-03-25'].filter(d => !usual(d))).toEqual([]);
  });

  test('counts the days with 10 minutes or more in the hour', () => {
    const s = sums({ today: '2027-03-01', from: '2027-02-01', spans: [
      ...span('2027-02-01T17:05:00Z', 10), ...span('2027-02-08T17:05:00Z', 9), ...span('2027-02-15T17:00:00Z', 5), ...span('2027-02-15T17:50:00Z', 5),
    ] });
    expect(s.countedDays[slot(MON, 17)]).toBe(4);
    expect(only(s).usualDays[slot(MON, 17)]).toBe(2);
    expect(only(s).minutes[slot(MON, 17)]).toBe(29);
  });

  test('a day with 44 known minutes in the hour does not count, with 45 it does', () => {
    const spans = [...span('2027-02-01T17:00:00Z', 20), ...span('2027-02-08T17:00:00Z', 20)];
    const s = sums({ today: '2027-02-15', spans, coverage: known('2027-02-01', '2027-02-15', { '2027-02-01T17:00:00.000Z': 44, '2027-02-08T17:00:00.000Z': 45 }) });
    expect(s.countedDays[slot(MON, 17)]).toBe(1);
    expect(only(s).usualDays[slot(MON, 17)]).toBe(1);
    expect(only(s).minutes[slot(MON, 17)]).toBe(40);
    expect(s.knownMinutes[slot(MON, 17)]).toBe(89);
  });

  test('a bank holiday counts for the list but not for usual', () => {
    const s = sums({ today: '2027-04-02', from: '2027-03-22', bankHolidays: ['2027-03-26'], spans: span('2027-03-26T17:00:00Z', 30) });
    expect(s.countedDays[slot(FRI, 17)]).toBe(0);
    expect(only(s)).toMatchObject({ queuedMinutes: 30 });
    expect(only(s).usualDays[slot(FRI, 17)]).toBe(0);
  });

  test('the ninth last Monday is not used, the eighth is, though older than the list', () => {
    const s = sums({ today: '2027-06-28', from: '2027-04-01', spans: [...span('2027-04-26T17:00:00Z', 30), ...span('2027-05-03T17:00:00Z', 30)] });
    expect(s.countedDays[slot(MON, 18)]).toBe(8);
    expect(only(s)).toMatchObject({ queuedMinutes: 0 });
    expect(only(s).usualDays[slot(MON, 18)]).toBe(1);
  });
});

describe('when the clocks change', () => {
  test('the hour that comes twice is one day, with up to 120 minutes known', () => {
    const s = sums({ today: '2027-11-01', from: '2027-10-31', spans: [...span('2027-10-31T00:55:00Z', 10)] });
    expect(s.knownMinutes[slot(SUN, 1)]).toBe(120);
    expect(s.countedDays[slot(SUN, 1)]).toBe(1);
    expect(only(s).minutes[slot(SUN, 1)]).toBe(10);
    expect(only(s).usualDays[slot(SUN, 1)]).toBe(1);
    expect(s.days).toBe(1);
  });

  test('the hour that does not come gets nothing', () => {
    const s = sums({ today: '2027-03-29', from: '2027-03-28', spans: span('2027-03-28T00:30:00Z', 60) });
    expect([0, 1, 2].map(h => [s.knownMinutes[slot(SUN, h)], s.countedDays[slot(SUN, h)], only(s).minutes[slot(SUN, h)]])).toEqual([[60, 1, 30], [0, 0, 0], [60, 1, 30]]);
  });
});

describe('the files', () => {
  const NOW = new Date('2027-02-12T04:30:00Z');
  const row = (stretch: string, queuedMinutes: number, o: Partial<Sums['stretches'][number]> = {}): Sums['stretches'][number] => ({
    stretch, queuedMinutes, slowMinutes: 0, timesQueued: 1, longestMinutes: 12, longestStart: '2027-02-02T16:00:00.000Z', closedDays: 0,
    minutes: Array<number>(168).fill(0), usualDays: Array<number>(168).fill(0), ...o,
  });
  const of = (days: number, ...stretches: Sums['stretches']): Sums => ({
    since: '2027-02-01', days, knownMinutes: Array<number>(168).fill(60), countedDays: Array<number>(168).fill(1), stretches,
  });

  test('six days give plain totals', () => {
    expect(areasFile(of(6, row(A, 100, { slowMinutes: 11, closedDays: 2 })), NOW)).toEqual({
      generatedAt: '2027-02-12T04:30:00.000Z', since: '2027-02-01', days: 6, perWeek: false, recorded: false,
      areas: [{ stretch: A, queuedMinutes: 100, slowMinutes: 11, timesQueued: 1, longestMinutes: 12, longestStart: '2027-02-02T16:00:00.000Z', closedDays: 2 }],
    });
  });

  test('figures made of a recording say so', () => {
    expect(areasFile(of(6), NOW, true).recorded).toBe(true);
  });

  test('from seven days on minutes and times are per week; the longest and closed days stay as they are', () => {
    const file = areasFile(of(10, row(A, 100, { slowMinutes: 11, timesQueued: 5, closedDays: 2 })), NOW);
    expect(file.perWeek).toBe(true);
    expect(file.areas[0]).toMatchObject({ queuedMinutes: 70, slowMinutes: 8, timesQueued: 3.5, longestMinutes: 12, closedDays: 2 });
    expect(areasFile(of(7, row(A, 100)), NOW)).toMatchObject({ perWeek: true, areas: [{ queuedMinutes: 100 }] });
  });

  test('most queued first, then by name, and none without queueing', () => {
    const file = areasFile(of(6, row('c', 5), row('b', 9), row('a', 5), row('d', 0)), NOW);
    expect(file.areas.map(a => a.stretch)).toEqual(['b', 'a', 'c']);
  });

  test('the week file holds the grids of what queued, and the days a year on that are not usual', () => {
    const minutes = Array<number>(168).fill(0).with(17, 30);
    const usualDays = Array<number>(168).fill(0).with(18, 1);
    const file = weekFile(of(6, row(A, 30, { minutes }), row(B, 0, { usualDays }), row('c', 0)), new Set(['2027-03-26', '2026-12-28', '2028-04-14']), NOW);
    expect(file).toMatchObject({ generatedAt: '2027-02-12T04:30:00.000Z', since: '2027-02-01', days: 6 });
    expect([file.knownMinutes.length, file.countedDays.length]).toEqual([168, 168]);
    expect(Object.keys(file.stretches)).toEqual([A, B]);
    expect(file.stretches[A]).toEqual({ minutes, usualDays: Array(168).fill(0) });
    expect(file.notUsual.slice(0, 2)).toEqual(['2027-03-26', '2027-12-21']);
    expect(file.notUsual.at(-1)).toBe('2028-01-03');
    expect(file.notUsual).toHaveLength(15);
  });

  test('the week file starts at the UK day, also late in a summer evening', () => {
    const file = weekFile(of(6), new Set(['2027-06-10', '2027-06-11']), new Date('2027-06-10T23:30:00Z'));
    expect(file.notUsual[0]).toBe('2027-06-11');
  });
});
