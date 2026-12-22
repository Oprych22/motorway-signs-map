import { gunzipSync } from 'node:zlib';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { expect, test } from 'vitest';
import { s3RawStore } from '../../src/store/raw.ts';

test('saves a gzipped capture under its UTC minute', async () => {
  const s3 = mockClient(S3Client);
  s3.on(PutObjectCommand).resolves({});
  const pages = [{ a: 'é' }, { b: 2 }];
  const key = await s3RawStore(new S3Client({}), 'bucket').save(new Date('2026-12-15T14:55:42Z'), pages);

  expect(key).toBe('raw/signs/2026/12/15/1455.json.gz');
  const input = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
  expect(input).toMatchObject({ Bucket: 'bucket', Key: key });
  expect(JSON.parse(gunzipSync(input.Body as Buffer).toString('utf8')))
    .toEqual({ fetchedAt: '2026-12-15T14:55:42.000Z', pages });
});

test('a rejected snapshot goes where a rebuild will not pick it up', async () => {
  mockClient(S3Client).on(PutObjectCommand).resolves({});
  expect(await s3RawStore(new S3Client({}), 'b').saveRejected(new Date('2026-12-15T14:55:42Z'), []))
    .toBe('raw/rejected/2026/12/15/1455.json.gz');
});

test('pads single digits, so keys sort by time', async () => {
  mockClient(S3Client).on(PutObjectCommand).resolves({});
  expect(await s3RawStore(new S3Client({}), 'b').save(new Date('2027-01-02T03:04:00Z'), []))
    .toBe('raw/signs/2027/01/02/0304.json.gz');
});

test('a good check is an empty object under its UTC minute', async () => {
  const s3 = mockClient(S3Client);
  s3.on(PutObjectCommand).resolves({});
  await s3RawStore(new S3Client({}), 'bucket').checked(new Date('2026-12-18T14:55:42Z'));
  expect(s3.commandCalls(PutObjectCommand)[0]!.args[0].input).toEqual({ Bucket: 'bucket', Key: 'raw/checks/2026/12/18/1455', Body: '' });
});
