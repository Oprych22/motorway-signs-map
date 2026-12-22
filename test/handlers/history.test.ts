import { gunzipSync } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { packCapture } from '../../src/store/capture.ts';
import { loadHour } from '../fixtures/load.ts';

const s3 = mockClient(S3Client);
const capture = loadHour()[0]!;
const written: string[] = [];

beforeEach(() => {
  vi.resetModules();
  s3.reset();
  s3.on(ListObjectsV2Command).callsFake(({ Prefix }) => ({
    Contents: ['raw/signs/2026/12/18/1557.json.gz', 'raw/checks/2026/12/18/1600'].filter(k => k.startsWith(Prefix)).map(Key => ({ Key })),
  }));
  s3.on(GetObjectCommand).callsFake(({ Key }) => {
    if (Key === 'history/days.json') throw new NoSuchKey({ message: 'none', $metadata: {} });
    return { Body: { transformToByteArray: async () => packCapture(capture) } };
  });
  s3.on(PutObjectCommand).resolves({});
  vi.stubEnv('ENVIRONMENT', 'staging');
  vi.stubEnv('SOURCE', 'replay');
  vi.stubEnv('SITE_BUCKET', 'site');
  vi.stubEnv('RAW_BUCKET', 'raw');
  vi.stubEnv('LAMBDA_TASK_ROOT', 'data');
  written.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { written.push(String(chunk)); return true; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test('an hour asked for by hand: page files in the site bucket, rows a line each in the raw one, a metric', async () => {
  const { handler } = await import('../../src/handlers/history.ts');
  expect(await handler({ from: '2026-12-18T16:00:00Z', to: '2026-12-18T17:00:00Z' })).toEqual({ hours: 1, last: '2026-12-18T16:05:00.000Z' });
  const puts = new Map(s3.commandCalls(PutObjectCommand).map(c => [c.args[0].input.Key!, c.args[0].input]));
  expect(JSON.parse(puts.get('history/replay/2026-12-18/16.json')!.Body as string)).toMatchObject({ recorded: true, hour: '2026-12-18T16:00:00.000Z' });
  expect([...puts].filter(([key]) => /spans|coverage/.test(key)).map(([, p]) => p.Bucket)).toEqual(['raw', 'raw']);
  const rows = gunzipSync(puts.get('history/spans/day=2026-12-18/16.json.gz')!.Body as Buffer).toString().split('\n');
  expect(rows.at(-1)).toBe('');
  expect(JSON.parse(rows[0]!)).toMatchObject({ source: 'signs', start: '2026-12-18T16:00:00.000Z' });
  expect(JSON.parse(written[0]!)).toMatchObject({ Environment: 'staging', HistoryHours: 1 });
});
