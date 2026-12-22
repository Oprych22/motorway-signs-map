import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import type { SQSEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { liveFiles } from '../../src/live/files.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const s3 = mockClient(S3Client);
const written: string[] = [];
const { latest, facts } = liveFiles(parsePages(loadFixture()), { checkedAt: 'c', changedAt: '2026-12-15T14:54:00Z', recorded: true });
const body = (value: unknown) => ({ Body: { transformToString: async () => JSON.stringify(value) } }) as any;

beforeEach(() => {
  vi.resetModules();
  s3.reset();
  s3.on(GetObjectCommand, { Key: 'live/latest.json' }).resolves(body(latest));
  s3.on(GetObjectCommand, { Key: `live/${latest.signsFile}` }).resolves(body(facts));
  s3.on(GetObjectCommand, { Key: 'live/traffic.json' }).rejects(new NoSuchKey({ message: 'none', $metadata: {} }));
  s3.on(PutObjectCommand).resolves({});
  vi.stubEnv('ENVIRONMENT', 'staging');
  vi.stubEnv('SITE_BUCKET', 'site');
  vi.stubEnv('LAMBDA_TASK_ROOT', 'data');
  written.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { written.push(String(chunk)); return true; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const event = (n: number): SQSEvent => ({ Records: Array.from({ length: n }, (_, i) => ({ messageId: String(i) })) }) as any;

test('a batch of three events reads latest.json once and writes traffic.json once', async () => {
  const { handler } = await import('../../src/handlers/traffic.ts');
  await handler(event(3), {} as any, () => {});
  const gets = s3.commandCalls(GetObjectCommand).map(c => c.args[0].input.Key);
  expect(gets.filter(k => k === 'live/latest.json')).toHaveLength(1);
  const puts = s3.commandCalls(PutObjectCommand).map(c => c.args[0].input);
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ Bucket: 'site', Key: 'live/traffic.json', CacheControl: 'public, max-age=30', ContentType: 'application/json' });
  const metric = written.map(l => JSON.parse(l)).find(l => l._aws);
  expect(metric).toMatchObject({ Environment: 'staging', outcome: 'written', UnreadMessages: 9 });
});

test('an S3 error other than a missing file throws, so SQS tries again', async () => {
  s3.on(GetObjectCommand, { Key: 'live/traffic.json' }).rejects(new Error('AccessDenied'));
  const { handler } = await import('../../src/handlers/traffic.ts');
  await expect(handler(event(1), {} as any, () => {})).rejects.toThrow('AccessDenied');
});

test('it writes traffic.json only where there is none yet, or over the very version it read', async () => {
  const { handler } = await import('../../src/handlers/traffic.ts');
  await handler(event(1), {} as any, () => {});
  expect(s3.commandCalls(PutObjectCommand)[0]!.args[0].input).toMatchObject({ IfNoneMatch: '*' });
  s3.resetHistory();
  s3.on(GetObjectCommand, { Key: 'live/traffic.json' }).resolves({ ...body({ basedOn: '2026-12-15T14:00:00Z', unread: 0, unplaced: 0 }), ETag: '"abc"' });
  await handler(event(1), {} as any, () => {});
  const input = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
  expect(input).toMatchObject({ IfMatch: '"abc"' });
  expect(input).not.toHaveProperty('IfNoneMatch');
});

test('a write refused because another came first (412, 409) reads again; other errors throw', async () => {
  const refused = (status: number) => new S3ServiceException({ name: 'PreconditionFailed', $fault: 'client', $metadata: { httpStatusCode: status } });
  for (const status of [412, 409]) {
    s3.on(PutObjectCommand).rejectsOnce(refused(status)).resolves({});
    const { handler } = await import('../../src/handlers/traffic.ts');
    s3.resetHistory();
    await handler(event(1), {} as any, () => {});
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(2);
    expect(s3.commandCalls(GetObjectCommand).filter(c => c.args[0].input.Key === 'live/latest.json')).toHaveLength(2);
  }
  s3.on(PutObjectCommand).rejects(refused(403));
  const { handler } = await import('../../src/handlers/traffic.ts');
  await expect(handler(event(1), {} as any, () => {})).rejects.toThrow();
});
