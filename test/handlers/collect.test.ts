import { gzipSync } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadFixture } from '../fixtures/load.ts';

const [s3, db, ssm] = [mockClient(S3Client), mockClient(DynamoDBDocumentClient), mockClient(SSMClient)];
const written: string[] = [];

beforeEach(() => {
  vi.resetModules();
  for (const m of [s3, db, ssm]) m.reset();
  db.on(GetCommand).resolves({});
  db.on(ScanCommand).resolves({ Items: [] });
  db.on(BatchWriteCommand).resolves({});
  db.on(PutCommand).resolves({});
  s3.on(PutObjectCommand).resolves({});
  vi.stubEnv('ENVIRONMENT', 'staging');
  vi.stubEnv('RAW_BUCKET', 'bucket');
  vi.stubEnv('STATE_TABLE', 'table');
  written.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { written.push(String(chunk)); return true; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

test('a replayed capture goes to S3 and DynamoDB, and one metric line is logged', async () => {
  vi.stubEnv('SOURCE', 'replay');
  vi.stubEnv('REPLAY_PREFIX', 'seed/');
  s3.on(ListObjectsV2Command, { Bucket: 'bucket', Prefix: 'seed/' }).resolves({ Contents: [{ Key: 'seed/a.json.gz' }] });
  s3.on(GetObjectCommand).resolves({
    Body: { transformToByteArray: async () => gzipSync(JSON.stringify({ fetchedAt: 'x', pages: loadFixture() })) },
  } as any);
  const { handler } = await import('../../src/handlers/collect.ts');

  expect(await handler()).toMatchObject({ outcome: 'changed', signCount: 3890 });
  expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1);
  expect(s3.commandCalls(PutObjectCommand)[0]!.args[0].input.Key).not.toMatch(/^live\//);
  expect(db.commandCalls(BatchWriteCommand)).toHaveLength(Math.ceil(3890 / 25));
  expect(ssm.calls()).toHaveLength(0);
  expect(written).toHaveLength(1);
  expect(written[0]).toMatch(/\n$/);
  expect(JSON.parse(written[0]!)).toMatchObject({ Environment: 'staging', SignCount: 3890 });
});

test('with SITE_BUCKET, a replayed capture is published as a recording', async () => {
  vi.stubEnv('SOURCE', 'replay');
  vi.stubEnv('REPLAY_PREFIX', 'seed/');
  vi.stubEnv('SITE_BUCKET', 'site');
  s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: 'seed/a.json.gz' }] });
  s3.on(GetObjectCommand).resolves({
    Body: { transformToByteArray: async () => gzipSync(JSON.stringify({ fetchedAt: 'x', pages: loadFixture() })) },
  } as any);
  const { handler } = await import('../../src/handlers/collect.ts');

  await handler();
  const live = s3.commandCalls(PutObjectCommand).filter(c => c.args[0].input.Bucket === 'site');
  expect(live.map(c => c.args[0].input.Key)).toEqual([expect.stringMatching(/^live\/signs-/), 'live/latest.json']);
  expect(JSON.parse(live[1]!.args[0].input.Body as string).recorded).toBe(true);
});

test('after National Highways refuses the key, the next run reads it again', async () => {
  vi.stubEnv('SOURCE', 'nh');
  vi.stubEnv('NH_KEY_PARAM', '/key');
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'k' } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
  const { handler } = await import('../../src/handlers/collect.ts');

  await expect(handler()).rejects.toThrow(/401/);
  await expect(handler()).rejects.toThrow(/401/);
  expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(2);
  expect(written).toEqual([]);
});

test('a missing setting fails by name', async () => {
  vi.stubEnv('SOURCE', 'nh');
  vi.stubEnv('NH_KEY_PARAM', undefined);
  await expect(import('../../src/handlers/collect.ts')).rejects.toThrow(/NH_KEY_PARAM/);
});

test('an unknown source fails', async () => {
  vi.stubEnv('SOURCE', 'nonsense');
  await expect(import('../../src/handlers/collect.ts')).rejects.toThrow(/SOURCE/);
});
