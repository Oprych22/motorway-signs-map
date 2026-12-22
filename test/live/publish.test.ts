import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { s3LivePublisher } from '../../src/live/publish.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const s3 = mockClient(S3Client);
const signs = parsePages(loadFixture());
const at = { checkedAt: '2026-12-15T14:55:00.000Z', changedAt: '2026-12-15T14:50:00.000Z' };
const keys = () => s3.commandCalls(PutObjectCommand).map(c => c.args[0].input.Key);

beforeEach(() => { s3.reset(); s3.on(PutObjectCommand).resolves({}); });

test('the first publish writes the facts file, then latest.json', async () => {
  await s3LivePublisher(new S3Client({}), 'site', true).publish(signs, at);
  const calls = s3.commandCalls(PutObjectCommand).map(c => c.args[0].input);
  expect(calls.map(c => c.Key)).toEqual([expect.stringMatching(/^live\/signs-[0-9a-f]{12}\.json$/), 'live/latest.json']);
  expect(calls.map(c => c.CacheControl)).toEqual(['public, max-age=31536000, immutable', 'public, max-age=30']);
  expect(calls.map(c => c.ContentType)).toEqual(['application/json', 'application/json']);
  expect(calls.every(c => c.Bucket === 'site')).toBe(true);
  const latest = JSON.parse(calls[1]!.Body as string);
  expect(latest).toMatchObject({ recorded: true, ...at });
  expect(calls[0]!.Key).toBe(`live/${latest.signsFile}`);
});

test('the same facts again write only latest.json', async () => {
  const publisher = s3LivePublisher(new S3Client({}), 'site', false);
  await publisher.publish(signs, at);
  s3.resetHistory();
  await publisher.publish(signs, at);
  expect(keys()).toEqual(['live/latest.json']);
});

test('a failed facts write leaves latest.json alone, and the next call tries both again', async () => {
  const publisher = s3LivePublisher(new S3Client({}), 'site', false);
  s3.on(PutObjectCommand).rejects(new Error('denied'));
  await expect(publisher.publish(signs, at)).rejects.toThrow('denied');
  expect(keys()).toHaveLength(1);
  s3.reset();
  s3.on(PutObjectCommand).resolves({});
  await publisher.publish(signs, at);
  expect(keys()).toEqual([expect.stringMatching(/^live\/signs-/), 'live/latest.json']);
});
