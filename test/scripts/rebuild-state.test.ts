import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { parseOptions, rebuildState } from '../../scripts/rebuild-state.ts';
import type { StateMeta } from '../../src/collect.ts';
import { contentHash } from '../../src/signs/diff.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { packCapture } from '../../src/store/capture.ts';
import { rawKey } from '../../src/store/raw.ts';
import { loadFixture } from '../fixtures/load.ts';
import { memoryStores } from '../fixtures/stores.ts';

const pages = loadFixture();
const signs = parsePages(pages);
const s3 = mockClient(S3Client);
/** Key to body, as the bucket holds them. */
const bucket = new Map<string, Uint8Array>();

/** Lists the way S3 does: in key order, a few at a time. A real day can hold 1,440 keys, over the 1,000 of one page. */
beforeEach(() => {
  bucket.clear();
  s3.reset();
  s3.on(ListObjectsV2Command).callsFake((input: { Prefix: string; ContinuationToken?: string }) => {
    const keys = [...bucket.keys()].filter(k => k.startsWith(input.Prefix)).sort();
    const from = Number(input.ContinuationToken ?? 0);
    const next = from + 2;
    return {
      Contents: keys.slice(from, next).map(Key => ({ Key })),
      ...(next < keys.length ? { IsTruncated: true, NextContinuationToken: String(next) } : {}),
    };
  });
  s3.on(GetObjectCommand).callsFake((input: { Key: string }) => ({
    Body: { transformToByteArray: async () => bucket.get(input.Key)! },
  }));
});

function keep(time: string, content: unknown[] = pages): string {
  const key = rawKey(new Date(time));
  bucket.set(key, packCapture({ fetchedAt: new Date(time).toISOString(), pages: content }));
  return key;
}

const rebuild = (at: string, state = memoryStores().state) =>
  rebuildState({ s3: new S3Client({}), bucket: 'bucket', state, at: new Date(at) });

test('takes the newest snapshot at or before the time, past the first page of keys', async () => {
  keep('2026-12-15T10:00:00Z');
  keep('2026-12-15T11:00:00Z');
  keep('2026-12-15T12:00:00Z');
  const wanted = keep('2026-12-15T13:00:00Z');
  keep('2026-12-15T13:01:00Z');
  expect(await rebuild('2026-12-15T13:00:00Z')).toEqual({ key: wanted, signCount: signs.length });
});

test('goes back over midnight', async () => {
  const wanted = keep('2026-12-31T23:58:00Z');
  keep('2027-01-01T00:10:00Z');
  expect((await rebuild('2027-01-01T00:05:00Z')).key).toBe(wanted);
});

test('refuses when there is no snapshot in the 7 days before, and leaves the state alone', async () => {
  keep('2026-12-08T11:59:00Z');
  keep('2026-12-15T12:01:00Z');
  const { state, log } = memoryStores();
  await expect(rebuild('2026-12-15T12:00:00Z', state)).rejects.toThrow(/no snapshot/);
  expect(log).toEqual([]);
});

test('a snapshot from exactly 7 days before still counts', async () => {
  const wanted = keep('2026-12-08T12:00:00Z');
  expect((await rebuild('2026-12-15T12:00:00Z')).key).toBe(wanted);
});

test('corrects a wrong sign, removes an extra one and fills in the missing', async () => {
  keep('2026-12-15T12:00:00Z');
  const { state, signs: stored } = memoryStores();
  const [first, second, ...rest] = signs;
  await state.apply({
    put: [{ ...first!, lines: ['WRONG'] }, { ...first!, id: 'M99/1' }, ...rest],
    removed: [],
  });
  expect(stored.has(second!.id)).toBe(false);
  await rebuild('2026-12-15T12:00:00Z', state);
  expect(stored).toEqual(new Map(signs.map(s => [s.id, s])));
});

test('the meta describes the snapshot and is written last', async () => {
  keep('2026-12-15T12:00:00Z');
  const { state, log, meta } = memoryStores();
  await rebuild('2026-12-15T18:30:00Z', state);
  expect(meta()).toEqual({
    hash: contentHash(signs), signCount: signs.length, changedAt: '2026-12-15T12:00:00.000Z',
  });
  expect(log.at(-1)).toBe('writeMeta');
});

test('a rebuild that dies half way leaves a hash that the collector will not trust', async () => {
  keep('2026-12-15T12:00:00Z');
  const { state, meta } = memoryStores();
  const before: StateMeta = { hash: contentHash(signs), signCount: signs.length, changedAt: '2026-12-15T12:00:00.000Z' };
  await state.writeMeta(before);
  state.apply = async () => { throw new Error('throttled'); };
  await expect(rebuild('2026-12-15T12:00:00Z', state)).rejects.toThrow('throttled');
  expect(meta()!.hash).not.toBe(before.hash);
});

test('a damaged snapshot is refused before the state is touched', async () => {
  keep('2026-12-15T12:00:00Z', [{ nonsense: true }]);
  const { state, log } = memoryStores();
  await expect(rebuild('2026-12-15T12:00:00Z', state)).rejects.toThrow(/Page 1/);
  expect(log).toEqual([]);
});

test('reads the command line', () => {
  expect(parseOptions(['--bucket', 'b', '--table', 't', '--at', '2026-12-15T12:00:00Z']))
    .toEqual({ bucket: 'b', table: 't', at: new Date('2026-12-15T12:00:00Z') });
});

test.each([
  ['nothing', []],
  ['no table', ['--bucket', 'b', '--at', '2026-12-15T12:00:00Z']],
  ['a time that is not one', ['--bucket', 'b', '--table', 't', '--at', 'yesterdayZ']],
  ['a time with no zone, which would be read as local', ['--bucket', 'b', '--table', 't', '--at', '2026-07-15T12:00:00']],
])('refuses %s', (_name, args) => {
  expect(() => parseOptions(args)).toThrow(/--bucket .* --table .* --at/);
});
