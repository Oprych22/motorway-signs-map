import { gzipSync } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { replaySource } from '../../src/sources/replay.ts';

const s3 = mockClient(S3Client);
beforeEach(() => { s3.reset(); });

const capture = (name: string) => ({
  Body: { transformToByteArray: async () => gzipSync(JSON.stringify({ fetchedAt: 'x', pages: [name] })) },
}) as any;

const at = (epochMinutes: number) =>
  replaySource({ s3: new S3Client({}), bucket: 'b', prefix: 'seed/', now: () => new Date(epochMinutes * 60_000 + 30_000) });

test('replay picks key number floor(epoch minutes) mod count, keys sorted', async () => {
  s3.on(ListObjectsV2Command, { Bucket: 'b', Prefix: 'seed/' })
    .resolves({ Contents: [{ Key: 'seed/c.json.gz' }, { Key: 'seed/a.json.gz' }, { Key: 'seed/b.json.gz' }] });
  for (const name of ['a', 'b', 'c'])
    s3.on(GetObjectCommand, { Bucket: 'b', Key: `seed/${name}.json.gz` }).resolves(capture(name));
  expect(await at(300).fetchPages()).toEqual(['a']);
  expect(await at(301).fetchPages()).toEqual(['b']);
  expect(await at(302).fetchPages()).toEqual(['c']);
  expect(await at(303).fetchPages()).toEqual(['a']);
});

test('only .json.gz files count as captures', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'seed/' }, { Key: 'seed/a.json.gz' }] });
  s3.on(GetObjectCommand, { Bucket: 'b', Key: 'seed/a.json.gz' }).resolves(capture('a'));
  expect(await at(300).fetchPages()).toEqual(['a']);
  expect(await at(301).fetchPages()).toEqual(['a']);
});

test('no keys rejects', async () => {
  s3.on(ListObjectsV2Command).resolves({});
  await expect(at(300).fetchPages()).rejects.toThrow(/no captures/);
});

test('a transform gets the pages, the capture\'s fetchedAt and the clock', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'seed/a.json.gz' }] });
  s3.on(GetObjectCommand).resolves({
    Body: { transformToByteArray: async () => gzipSync(JSON.stringify({ fetchedAt: '2026-12-15T14:55:00.000Z', pages: ['a'] })) },
  } as any);
  const now = new Date('2026-12-18T02:00:00Z');
  const calls: unknown[][] = [];
  const source = replaySource({
    s3: new S3Client({}), bucket: 'b', prefix: 'seed/', now: () => now,
    transform: (pages, fetchedAt, at) => { calls.push([pages, fetchedAt, at]); return ['moved']; },
  });
  expect(await source.fetchPages()).toEqual(['moved']);
  expect(calls).toEqual([[['a'], new Date('2026-12-15T14:55:00.000Z'), now]]);
});

test('a transform needs the capture\'s fetchedAt', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'seed/a.json.gz' }] });
  s3.on(GetObjectCommand).resolves(capture('a'));
  const source = replaySource({ s3: new S3Client({}), bucket: 'b', prefix: 'seed/', transform: pages => pages });
  await expect(source.fetchPages()).rejects.toThrow(/fetchedAt/);
});
