import { expect, test } from 'vitest';
import { limitSeeds } from '../../scripts/limit-seeds.ts';
import { parseLimits } from '../../src/events/parse/limits.ts';
import { unpackCapture } from '../../src/store/capture.ts';

test('the seeds are captures that the replay can read, under the prefixes it looks in', () => {
  const seeds = [...limitSeeds()].map(([key, body]) => ({ key, ...unpackCapture(body) }));
  expect(seeds.map(s => [s.key, s.fetchedAt])).toEqual([
    ['seed-limits/planned/2026/12/19/2240.json.gz', '2026-12-19T22:40:31Z'],
    ['seed-limits/unplanned/2026/12/19/2304.json.gz', '2026-12-19T23:04:30Z'],
  ]);
  expect(parseLimits('speed-limits-planned')(seeds[0]!.pages)).toHaveLength(41);
  expect(parseLimits('speed-limits-unplanned')(seeds[1]!.pages)).toHaveLength(53);
});
