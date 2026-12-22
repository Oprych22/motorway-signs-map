import { expect, test } from 'vitest';
import type { IssuesFile } from '../../src/issues/types.ts';
import { summariseIssues } from '../../scripts/issues.ts';

const file: IssuesFile = {
  generatedAt: '2026-12-17T22:10:00.000Z',
  sources: {
    closures: { readAt: '2026-12-17T22:08:00.000Z', late: false, replayOf: '2026-12-15' },
    weather: { readAt: '2026-12-17T18:43:05.132Z', late: false },
    floods: { readAt: null, late: true },
  },
  stretches: [],
  floods: [{ id: 'F1', title: 'Flood warning', place: 'Somewhere', warning: true, outline: null, placed: true }],
  counts: { closed: 12, floods: 0, weather: { gusts: 3, snow: 1 } },
  unplaced: 469,
};

test('one line a source, then the counts, then the unplaced', () => {
  expect(summariseIssues(file)).toEqual([
    'generated 2026-12-17T22:10:00.000Z',
    'closures: read at 2026-12-17T22:08:00.000Z, replayed from 2026-12-15',
    'weather: read at 2026-12-17T18:43:05.132Z',
    'floods: never read, LATE',
    'closed: 12 stretches',
    'floods: 0 stretches, 1 flood listed (1 without its area)',
    'weather: snow 1, gusts 3',
    'speed limits: 0 stretches',
    'unplaced: 469',
  ]);
});

test('no bad weather says so', () => {
  expect(summariseIssues({ ...file, counts: { ...file.counts, weather: {} } })).toContain('weather: none');
});
