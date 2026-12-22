import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { s3OutlineCache } from '../../src/store/outlines.ts';

const s3 = mockClient(S3Client);
beforeEach(() => { s3.reset(); });
const cache = () => s3OutlineCache(new S3Client({}), 'raw');

test('an outline is kept under cache/flood-areas/<id>.json', async () => {
  s3.on(PutObjectCommand).resolves({});
  await cache().put('031WAF114', { failedAt: '2026-12-17T22:10:00.000Z' });
  expect(s3.commandCalls(PutObjectCommand)[0]!.args[0].input).toMatchObject({
    Bucket: 'raw', Key: 'cache/flood-areas/031WAF114.json', ContentType: 'application/json',
    Body: JSON.stringify({ failedAt: '2026-12-17T22:10:00.000Z' }),
  });
});

test('reads it back, and a missing one is null without asking for it', async () => {
  s3.on(ListObjectsV2Command, { Prefix: 'cache/flood-areas/A.json' }).resolves({ Contents: [{ Key: 'cache/flood-areas/A.json' }] });
  s3.on(ListObjectsV2Command, { Prefix: 'cache/flood-areas/B.json' }).resolves({});
  s3.on(GetObjectCommand, { Key: 'cache/flood-areas/A.json' })
    .resolves({ Body: { transformToString: async () => '{"failedAt":"x"}' } } as any);
  expect(await cache().get('A')).toEqual({ failedAt: 'x' });
  // The role may list only under cache/flood-areas/, so S3 would answer a GetObject of a missing key with "access denied".
  expect(await cache().get('B')).toBeNull();
  expect(s3.commandCalls(GetObjectCommand).map(c => c.args[0].input.Key)).toEqual(['cache/flood-areas/A.json']);
});

test('a key that only begins the same is not the one', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'cache/flood-areas/A.json.old' }] });
  expect(await cache().get('A')).toBeNull();
});

test('any S3 error throws', async () => {
  s3.on(ListObjectsV2Command).rejects(new Error('AccessDenied'));
  await expect(cache().get('A')).rejects.toThrow('AccessDenied');
});

test('an id that is not a plain EA code is refused, so it cannot reach another key', async () => {
  await expect(cache().get('../live/issues')).rejects.toThrow(/flood area id/);
});

test('an outline read once is kept in memory: a run every minute with 35 floods made 85,000 lists a day', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'cache/flood-areas/A.json' }] });
  s3.on(GetObjectCommand).resolves({ Body: { transformToString: async () => '{"failedAt":"x"}' } } as any);
  const kept = cache();
  expect(await kept.get('A')).toEqual({ failedAt: 'x' });
  expect(await kept.get('A')).toEqual({ failedAt: 'x' });
  expect(s3.commandCalls(ListObjectsV2Command)).toHaveLength(1);
  expect(s3.commandCalls(GetObjectCommand)).toHaveLength(1);
});

test('what is put replaces what is in memory', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'cache/flood-areas/A.json' }] });
  s3.on(GetObjectCommand).resolves({ Body: { transformToString: async () => '{"failedAt":"x"}' } } as any);
  s3.on(PutObjectCommand).resolves({});
  const kept = cache();
  await kept.get('A');
  await kept.put('A', { failedAt: 'y' });
  expect(await kept.get('A')).toEqual({ failedAt: 'y' });
});

test('a missing one is looked for again, and a put that failed is not remembered', async () => {
  s3.on(ListObjectsV2Command).resolves({});
  s3.on(PutObjectCommand).rejects(new Error('SlowDown'));
  const kept = cache();
  expect(await kept.get('A')).toBeNull();
  await expect(kept.put('A', { failedAt: 'y' })).rejects.toThrow('SlowDown');
  expect(await kept.get('A')).toBeNull();
  expect(s3.commandCalls(ListObjectsV2Command)).toHaveLength(2);
});
