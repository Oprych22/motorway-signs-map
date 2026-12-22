import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { storedSource } from '../../src/sources/stored.ts';
import { packCapture } from '../../src/store/capture.ts';

const s3 = mockClient(S3Client);
beforeEach(() => { s3.reset(); });

const NOW = new Date('2026-12-18T03:00:20Z');
const copy = (name: string) => ({
  Body: { transformToByteArray: async () => packCapture({ fetchedAt: 'x', pages: [name] }) },
}) as any;
const signs = (maxAgeMinutes = 15) =>
  storedSource({ s3: new S3Client({}), bucket: 'raw', prefix: 'raw/signs/', maxAgeMinutes, now: () => NOW });

test('reads the newest copy, listing only the minutes it may come from', async () => {
  s3.on(ListObjectsV2Command, { Bucket: 'raw', Prefix: 'raw/signs/', StartAfter: 'raw/signs/2026/12/18/0245.json.gz' })
    .resolves({ Contents: [{ Key: 'raw/signs/2026/12/18/0259.json.gz' }, { Key: 'raw/signs/2026/12/18/0300.json.gz' },
      { Key: 'raw/signs/2026/12/18/0258.json.gz' }] });
  s3.on(GetObjectCommand, { Bucket: 'raw', Key: 'raw/signs/2026/12/18/0300.json.gz' }).resolves(copy('newest'));
  expect(await signs().fetchPages()).toEqual(['newest']);
});

test('a window across midnight starts the day before', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'raw/signs/2026/12/18/0001.json.gz' }] });
  s3.on(GetObjectCommand).resolves(copy('a'));
  await signs(180).fetchPages();
  expect(s3.commandCalls(ListObjectsV2Command)[0]!.args[0].input.StartAfter).toBe('raw/signs/2026/12/18/0000.json.gz');
  await storedSource({ s3: new S3Client({}), bucket: 'raw', prefix: 'raw/signs/', maxAgeMinutes: 181, now: () => NOW }).fetchPages();
  expect(s3.commandCalls(ListObjectsV2Command)[1]!.args[0].input.StartAfter).toBe('raw/signs/2026/12/17/2359.json.gz');
});

test('no recent copy fails: the check must not pass on old data', async () => {
  s3.on(ListObjectsV2Command).resolves({});
  await expect(signs().fetchPages()).rejects.toThrow('No copy under raw/signs/ in the last 15 minutes');
});

test('only .json.gz files count', async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'raw/signs/2026/12/18/0259.json.gz' }, { Key: 'raw/signs/zz' }] });
  s3.on(GetObjectCommand, { Key: 'raw/signs/2026/12/18/0259.json.gz' }).resolves(copy('a'));
  expect(await signs().fetchPages()).toEqual(['a']);
});
