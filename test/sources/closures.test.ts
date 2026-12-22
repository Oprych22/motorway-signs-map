import { expect, test, vi } from 'vitest';
import { closuresSource } from '../../src/sources/closures.ts';

const getKey = async () => 'not-a-real-key';
const CLOSURES = 'https://api.data.nationalhighways.co.uk/roads/v2.0/closures';
const now = () => new Date('2026-12-19T22:48:30.123Z');

test.each([
  ['planned', `${CLOSURES}?closureType=planned`],
  ['unplanned', `${CLOSURES}?closureType=unplanned&startDateTime=2026-12-18T22:48:30&endDateTime=2026-12-19T22:48:30`],
] as const)('%s closures: 3 pages at most, no retries', async (type, start) => {
  const looping = vi.fn(async (_url: string | URL | Request) => new Response('{}', { headers: { 'x-next': start } }));
  await expect(closuresSource({ type, getKey, fetch: looping, now }).fetchPages()).rejects.toThrow(/over 3/);
  expect(looping.mock.calls.map(c => c[0])).toEqual([start, start, start]);

  const down = vi.fn(async () => new Response('', { status: 503 }));
  await expect(closuresSource({ type, getKey, fetch: down, now }).fetchPages()).rejects.toThrow(/503/);
  expect(down).toHaveBeenCalledTimes(1);
});

test('the window moves with the clock: one source serves a Lambda for hours', async () => {
  const asked = vi.fn(async (_url: string) => new Response('{}'));
  const times = ['2026-12-19T10:00:00Z', '2026-12-19T11:00:00Z'].map(t => new Date(t));
  const source = closuresSource({ type: 'unplanned', getKey, fetch: asked as unknown as typeof fetch, now: () => times.shift()! });
  await source.fetchPages();
  await source.fetchPages();
  expect(asked.mock.calls.map(c => new URL(c[0]).searchParams.get('endDateTime')))
    .toEqual(['2026-12-19T10:00:00', '2026-12-19T11:00:00']);
});
