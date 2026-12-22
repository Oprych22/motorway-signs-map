import { AthenaClient, GetQueryExecutionCommand, GetQueryResultsCommand, StartQueryExecutionCommand } from '@aws-sdk/client-athena';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Context } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AreasFile, WeekFile } from '../../src/history/types.ts';
import { packCapture } from '../../src/store/capture.ts';

const s3 = mockClient(S3Client);
const athena = mockClient(AthenaClient);
const written: string[] = [];
const context = { getRemainingTimeInMillis: () => 300_000 } as Context;
const holidays = { 'england-and-wales': { events: [{ title: 'Made-up day', date: '2027-02-16' }] } };
let raw: Record<string, unknown>;

const ROWS: [has: string, columns: string[], row: string[]][] = [
  ['AS counted_days', ['since', 'days', 'known', 'counted'], ['2026-12-18', '2', '{"17":60}', '{"17":1}']],
  ['AS usual', ['stretch', 'queued', 'slow', 'minutes', 'usual'], ['a', '600000', '0', '{"17":600000}', '{"17":1}']],
  ['AS longest', ['stretch', 'times', 'longest', 'start'], ['a', '1', '600000', '2026-12-18T17:00:00.000Z']],
];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: new Date('2027-02-12T04:30:00Z'), toFake: ['Date'] });
  raw = { 'raw/holidays/2027/02/11/0400.json.gz': {}, 'raw/holidays/2027/02/12/0400.json.gz': holidays };
  s3.reset();
  s3.on(ListObjectsV2Command).callsFake(({ Prefix }) => ({ Contents: Object.keys(raw).filter(k => k.startsWith(Prefix)).map(Key => ({ Key })) }));
  s3.on(GetObjectCommand).callsFake(({ Key }) => ({ Body: { transformToByteArray: async () => packCapture({ fetchedAt: '', pages: [raw[Key]] }) } }));
  s3.on(PutObjectCommand).resolves({});
  athena.reset();
  let ids = 0;
  const asked = new Map<string, string>();
  athena.on(StartQueryExecutionCommand).callsFake(({ QueryString }) => { const id = `q${ids += 1}`; asked.set(id, QueryString); return { QueryExecutionId: id }; });
  athena.on(GetQueryExecutionCommand).resolves({ QueryExecution: { Status: { State: 'SUCCEEDED' } } });
  athena.on(GetQueryResultsCommand).callsFake(({ QueryExecutionId }) => {
    const [, columns, row] = ROWS.find(([has]) => asked.get(QueryExecutionId)!.includes(has)) ?? ['', ['stretch', 'days'], null];
    const data = (values: string[]) => ({ Data: values.map(VarCharValue => ({ VarCharValue })) });
    return { ResultSet: { ResultSetMetadata: { ColumnInfo: columns.map(Name => ({ Name })) }, Rows: [data(columns), ...(row ? [data(row)] : [])] } };
  });
  for (const [k, v] of Object.entries({ ENVIRONMENT: 'staging', SITE_BUCKET: 'site', RAW_BUCKET: 'raw', HISTORY_DATABASE: 'db', HISTORY_WORKGROUP: 'wg', SOURCE: 'replay' })) vi.stubEnv(k, v);
  written.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { written.push(String(chunk)); return true; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

const puts = () => s3.commandCalls(PutObjectCommand).map(c => c.args[0].input);

test('writes the week, then the ranking, kept for an hour, and a metric', async () => {
  const { handler } = await import('../../src/handlers/nightly.ts');
  await handler({}, context);
  expect(puts().map(p => [p.Bucket, p.Key, p.CacheControl])).toEqual([
    ['site', 'history/week.json', 'public, max-age=3600'], ['site', 'history/areas.json', 'public, max-age=3600'],
  ]);
  const [week, areas] = puts().map(p => JSON.parse(p.Body as string) as unknown) as [WeekFile, AreasFile];
  expect(areas).toMatchObject({ generatedAt: '2027-02-12T04:30:00.000Z', days: 2, recorded: true, areas: [{ stretch: 'a', queuedMinutes: 10, timesQueued: 1 }] });
  expect(week.stretches['a']!.usualDays[17]).toBe(1);
  expect(week.notUsual[0]).toBe('2027-02-16');
  expect(athena.commandCalls(StartQueryExecutionCommand).map(c => c.args[0].input.WorkGroup)).toEqual(['wg', 'wg', 'wg', 'wg']);
  expect(JSON.parse(written.at(-1)!)).toMatchObject({ Environment: 'staging', HistoryStretches: 1 });
});

test('the queries leave out Christmas and the bank holidays of the last 8 weeks', async () => {
  raw['raw/holidays/2027/02/12/0400.json.gz'] = { 'england-and-wales': { events: [{ title: 'x', date: '2027-02-02' }, { title: 'y', date: '2026-08-31' }] } };
  const { handler } = await import('../../src/handlers/nightly.ts');
  await handler({}, context);
  const sql = athena.commandCalls(StartQueryExecutionCommand).map(c => c.args[0].input.QueryString!).find(q => q.includes('AS usual'))!;
  expect(/NOT IN \(([^)]*)\)/.exec(sql)![1]!.split(', ')).toEqual([
    ...Array.from({ length: 11 }, (_, i) => `'2026-12-${21 + i}'`), "'2027-01-01'", "'2027-01-02'", "'2027-01-03'", "'2027-02-02'",
  ]);
});

test.each([
  ['none is kept', () => { raw = {}; }],
  ['it cannot be read', () => { raw['raw/holidays/2027/02/12/0400.json.gz'] = { wrong: true }; }],
])('without bank holidays it says so and goes on: %s', async (_name, spoil) => {
  spoil();
  const { handler } = await import('../../src/handlers/nightly.ts');
  await handler({}, context);
  expect(written.join('')).toMatch(/No bank holidays/);
  expect((JSON.parse(puts()[0]!.Body as string) as WeekFile).notUsual[0]).toBe('2027-12-21');
});
