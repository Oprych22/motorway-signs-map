import { expect, test } from 'vitest';
import { historyMetricLine, isUkDaytime, metricLine, readerMetricLine, roadworksMetricLine } from '../src/metrics.ts';

test.each([
  ['2026-07-01T05:30Z', true], // 06:30 in summer
  ['2026-12-15T05:30Z', false], // 05:30 in winter
  ['2026-07-01T21:30Z', false], // 22:30 in summer
  ['2026-12-15T21:30Z', true], // 21:30 in winter
  ['2026-07-01T04:59Z', false], // 05:59 in summer
  ['2026-12-15T06:00Z', true],
  ['2026-12-15T22:00Z', false],
  ['2026-12-15T00:10Z', false],
])('isUkDaytime(%s) is %s', (time, expected) => {
  expect(isUkDaytime(new Date(time))).toBe(expected);
});

const result = { outcome: 'unchanged' as const, signCount: 3890, changed: 0, minutesSinceChange: 20 };

test('metricLine is one line of CloudWatch embedded metrics', () => {
  const at = new Date('2026-12-15T12:00:00Z');
  const line = metricLine(result, at, 'staging');
  expect(line).not.toContain('\n');
  expect(JSON.parse(line)).toEqual({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{
        Namespace: 'MotorwaySigns',
        Dimensions: [['Environment']],
        Metrics: [
          { Name: 'SignCount', Unit: 'Count' },
          { Name: 'ChangedSigns', Unit: 'Count' },
          { Name: 'DaytimeStaleMinutes', Unit: 'None' },
        ],
      }],
    },
    Environment: 'staging',
    outcome: 'unchanged',
    SignCount: 3890,
    ChangedSigns: 0,
    DaytimeStaleMinutes: 20,
  });
});

test('nothing counts as stale at night', () => {
  expect(JSON.parse(metricLine(result, new Date('2026-12-15T03:00:00Z'), 'staging'))).toMatchObject({ DaytimeStaleMinutes: 0 });
});

test.each([
  ['2026-12-15T06:05:00Z', 5], // winter: five minutes into the day
  ['2026-07-01T05:05:00Z', 5], // summer, same clock time
  ['2026-12-15T08:00:00Z', 120],
  ['2026-12-15T12:00:00Z', 300],
])('a quiet night does not count: at %s, %i minutes', (time, expected) => {
  const quiet = { ...result, minutesSinceChange: 300 };
  expect(JSON.parse(metricLine(quiet, new Date(time), 'staging'))).toMatchObject({ DaytimeStaleMinutes: expected });
});

test('readerMetricLine counts unread messages and unplaced signs per environment', () => {
  const at = new Date('2026-12-15T12:00:00Z');
  const line = readerMetricLine({ outcome: 'written', unread: 9, unplaced: 66 }, at, 'staging');
  expect(line).not.toContain('\n');
  expect(JSON.parse(line)).toEqual({
    _aws: {
      Timestamp: at.getTime(),
      CloudWatchMetrics: [{
        Namespace: 'MotorwaySigns',
        Dimensions: [['Environment']],
        Metrics: [{ Name: 'UnreadMessages', Unit: 'Count' }, { Name: 'UnplacedSigns', Unit: 'Count' }],
      }],
    },
    Environment: 'staging', outcome: 'written', UnreadMessages: 9, UnplacedSigns: 66,
  });
});

test('the history line says how many hours were written', () => {
  const line = JSON.parse(historyMetricLine({ hours: 2 }, new Date('2026-12-18T18:34:00Z'), 'staging'));
  expect(line).toMatchObject({ Environment: 'staging', HistoryHours: 2 });
  expect(line._aws.CloudWatchMetrics[0]).toEqual({ Namespace: 'MotorwaySigns', Dimensions: [['Environment']], Metrics: [{ Name: 'HistoryHours', Unit: 'Count' }] });
});

test.each([
  ['nothing ever came', null, '2026-12-15T12:00:00Z', 0],
  ['four hours by day', '2026-12-15T08:00:00Z', '2026-12-15T12:00:00Z', 240],
  ['the night does not count', '2026-12-14T21:00:00Z', '2026-12-15T07:00:00Z', 60],
])('silence of Street Manager: %s', (_what, heardAt, at, minutes) => {
  expect(JSON.parse(roadworksMetricLine({ works: 5, written: 2, heardAt }, new Date(at), 'staging'))).toMatchObject({
    RoadworksShown: 5, RoadworksSilentMinutes: minutes, Environment: 'staging', written: 2,
  });
});
