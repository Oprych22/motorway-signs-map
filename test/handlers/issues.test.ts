import { readFileSync } from 'node:fs';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { SQSEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newestWeather } from '../../src/issues/run.ts';

const [s3, db] = [mockClient(S3Client), mockClient(DynamoDBDocumentClient)];
const weatherCapture = readFileSync(new URL('../fixtures/weather.json.gz', import.meta.url));
const written: string[] = [];

beforeEach(() => {
  vi.resetModules();
  s3.reset();
  db.reset();
  db.on(QueryCommand).resolves({ Items: [] });
  db.on(GetCommand).resolves({ Item: { pk: 'weather', sk: 'FRESH', source: 'weather', okAt: new Date().toISOString(), eventCount: 0 } });
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'raw/weather/2026/12/17/1843.json.gz' }] });
  s3.on(GetObjectCommand).resolves({ Body: { transformToByteArray: async () => new Uint8Array(weatherCapture) } } as any);
  s3.on(PutObjectCommand).resolves({});
  for (const [name, value] of Object.entries({
    ENVIRONMENT: 'staging', SITE_BUCKET: 'site', RAW_BUCKET: 'raw', SOURCES_TABLE: 'sources',
    CLOSURES_REPLAY_OF: '2026-12-15', LAMBDA_TASK_ROOT: 'data',
  })) vi.stubEnv(name, value);
  written.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { written.push(String(chunk)); return true; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const event = (n: number): SQSEvent => ({ Records: Array.from({ length: n }, (_, i) => ({ messageId: String(i) })) }) as any;

test('a batch of three messages is one run and one write of live/issues.json', async () => {
  const { handler } = await import('../../src/handlers/issues.ts');
  await handler(event(3), {} as any, () => {});
  const puts = s3.commandCalls(PutObjectCommand).map(c => c.args[0].input);
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ Bucket: 'site', Key: 'live/issues.json', CacheControl: 'public, max-age=30', ContentType: 'application/json' });
  expect(JSON.parse(puts[0]!.Body as string).sources.closures.replayOf).toBe('2026-12-15');
  // Closures and speed limits from both feeds, and the floods: one Query each.
  expect(db.commandCalls(QueryCommand).map(c => c.args[0].input.ExpressionAttributeValues?.[':pk']).sort())
    .toEqual(['closures-planned', 'closures-unplanned', 'floods', 'speed-limits-planned', 'speed-limits-unplanned']);
  const metric = written.map(l => JSON.parse(l) as Record<string, unknown>).find(l => l._aws);
  expect(metric).toMatchObject({ Environment: 'staging', IssuesClosed: 0, IssuesUnplaced: 0 });
});

test('the store failing throws, so SQS tries again', async () => {
  db.on(QueryCommand).rejects(new Error('ProvisionedThroughputExceeded'));
  const { handler } = await import('../../src/handlers/issues.ts');
  await expect(handler(event(1), {} as any, () => {})).rejects.toThrow('ProvisionedThroughputExceeded');
  expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
});

test('newestWeather takes the largest key of today', async () => {
  s3.reset();
  s3.on(ListObjectsV2Command, { Prefix: 'raw/weather/2026/12/17/' }).resolves({
    Contents: [{ Key: 'raw/weather/2026/12/17/1807.json.gz' }, { Key: 'raw/weather/2026/12/17/1843.json.gz' }, { Key: 'raw/weather/2026/12/17/1820.json.gz' }],
  });
  s3.on(GetObjectCommand).resolves({ Body: { transformToByteArray: async () => new Uint8Array(weatherCapture) } } as any);
  const pages = await newestWeather(new S3Client({}), 'raw', new Date('2026-12-17T22:10:00Z'));
  expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input).toMatchObject({ Bucket: 'raw', Key: 'raw/weather/2026/12/17/1843.json.gz' });
  expect(Array.isArray(pages?.[0])).toBe(true);
});

test('newestWeather looks at yesterday just after midnight, and gives null when neither day has one', async () => {
  s3.reset();
  s3.on(ListObjectsV2Command, { Prefix: 'raw/weather/2026/12/18/' }).resolves({});
  s3.on(ListObjectsV2Command, { Prefix: 'raw/weather/2026/12/17/' }).resolves({ Contents: [{ Key: 'raw/weather/2026/12/17/2337.json.gz' }] });
  s3.on(GetObjectCommand).resolves({ Body: { transformToByteArray: async () => new Uint8Array(weatherCapture) } } as any);
  expect(await newestWeather(new S3Client({}), 'raw', new Date('2026-12-18T00:05:00Z'))).not.toBeNull();
  s3.on(ListObjectsV2Command).resolves({});
  expect(await newestWeather(new S3Client({}), 'raw', new Date('2026-12-18T00:05:00Z'))).toBeNull();
});
