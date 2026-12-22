import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test, vi } from 'vitest';

const [db, s3, sqs] = [mockClient(DynamoDBDocumentClient), mockClient(S3Client), mockClient(SQSClient)];
vi.stubEnv('ROADWORKS_TABLE', 't');
vi.stubEnv('SITE_BUCKET', 'site');
vi.stubEnv('ENVIRONMENT', 'staging');
vi.stubEnv('QUEUE_URL', 'https://queue');
const { handler: store } = await import('../../src/handlers/roadworks-store.ts');
const { handler: publish } = await import('../../src/handlers/roadworks-publish.ts');
const { handler: receive } = await import('../../src/handlers/roadworks-receive.ts');

const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
vi.spyOn(process.stderr, 'write').mockReturnValue(true);
beforeEach(() => { db.reset(); s3.reset(); sqs.reset(); out.mockClear(); });

const message = (ref: string, number: number) => JSON.stringify({
  event_type: 'WORK_STOP', event_reference: number, event_time: '2026-12-01T10:00:00Z', object_reference: ref, object_data: { work_status_ref: 'completed' },
});
const batch = (...bodies: string[]) => ({ Records: bodies.map((body, i) => ({ messageId: `m${i}`, body })) }) as any;

test('the store writes the newest of each permit, and hands back only what failed', async () => {
  db.on(PutCommand).resolves({});
  db.on(PutCommand).callsFake(input => { if (input.Item.pk === 'WORK#C') throw new Error('down'); return {}; });
  expect(await store(batch(message('A', 1), message('A', 2), 'oops', message('C', 3)), {} as any, () => undefined)).toEqual({
    batchItemFailures: [{ itemIdentifier: 'm2' }, { itemIdentifier: 'm3' }],
  });
  const items = db.commandCalls(PutCommand).map(c => c.args[0].input.Item!);
  expect(items.map(i => i.pk)).toEqual(['WORK#A', 'WORK#C', 'HEARD']);
  expect(items[0]!.version).toMatch(/#000000000002$/);
});

test('a batch with nothing readable is not taken for a sign of life', async () => {
  await store(batch('oops'), {} as any, () => undefined);
  expect(db.commandCalls(PutCommand)).toHaveLength(0);
});

test('the publisher starts without an index, and tells how much is shown', async () => {
  s3.on(GetObjectCommand).rejects(new NoSuchKey({ message: 'x', $metadata: {} }));
  s3.on(PutObjectCommand).resolves({});
  db.on(GetCommand).resolves({});
  db.on(ScanCommand).resolves({ Items: [] });
  expect(await publish()).toEqual({ works: 0, cells: 0, written: 0, heardAt: null });
  expect(s3.commandCalls(PutObjectCommand).map(c => c.args[0].input.Key)).toEqual(['live/roadworks/index.json']);
  expect(JSON.parse(out.mock.calls[0]![0] as string)).toMatchObject({ RoadworksShown: 0, RoadworksSilentMinutes: 0, Environment: 'staging' });
});

test('the receiver takes posts only, and refuses what Amazon did not sign', async () => {
  const call = (method: string, body = '') => receive({ requestContext: { http: { method } }, body, isBase64Encoded: false } as any, {} as any, () => undefined);
  expect(await call('GET')).toMatchObject({ statusCode: 405 });
  expect(await call('POST', '{"Type":"Notification"}')).toEqual({ statusCode: 403 });
  expect(sqs.commandCalls(SendMessageCommand)).toHaveLength(0);
});
