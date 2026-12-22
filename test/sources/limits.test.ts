import { expect, test, vi } from 'vitest';
import { limitsSource } from '../../src/sources/limits.ts';

const getKey = async () => 'not-a-real-key';
const LIMITS = 'https://api.data.nationalhighways.co.uk/sma/v1.0/speedManagedAreas';
const now = () => new Date('2026-12-19T22:48:30.123Z');

test.each([
  ['planned', `${LIMITS}?speedRestrictionType=planned`],
  ['unplanned', `${LIMITS}?speedRestrictionType=unplanned&startDateTime=2026-12-18T22:48:30&endDateTime=2026-12-19T22:48:30`],
] as const)('%s speed limits: 3 pages at most, no retries', async (type, start) => {
  const looping = vi.fn(async (_url: string | URL | Request) => new Response('{}', { headers: { 'x-next': start } }));
  await expect(limitsSource({ type, getKey, fetch: looping, now }).fetchPages()).rejects.toThrow(/over 3/);
  expect(looping.mock.calls.map(c => c[0])).toEqual([start, start, start]);

  const down = vi.fn(async () => new Response('', { status: 503 }));
  await expect(limitsSource({ type, getKey, fetch: down, now }).fetchPages()).rejects.toThrow(/503/);
  expect(down).toHaveBeenCalledTimes(1);
});
