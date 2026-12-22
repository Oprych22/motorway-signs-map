import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import points from '../../src/sources/weather-points.json';
import { loadClosures, loadLimits } from '../fixtures/load.ts';

const [s3, db, ssm] = [mockClient(S3Client), mockClient(DynamoDBDocumentClient), mockClient(SSMClient)];
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

beforeEach(() => {
  vi.resetModules();
  for (const m of [s3, db, ssm]) m.reset();
  db.on(QueryCommand).resolves({ Items: [] });
  db.on(BatchWriteCommand).resolves({});
  db.on(PutCommand).resolves({});
  db.on(GetCommand).resolves({});
  s3.on(PutObjectCommand).resolves({});
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'k' } });
  vi.stubEnv('RAW_BUCKET', 'bucket');
  vi.stubEnv('SOURCES_TABLE', 'table');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** Starts the Lambda with these settings; every request is answered with `body`. */
async function start(env: Record<string, string>, body = '', status = 200) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));
  vi.stubGlobal('fetch', fetch);
  const { handler } = await import('../../src/handlers/source.ts');
  return { handler, asked: () => fetch.mock.calls.map(([url]) => url) };
}

test.each([
  ['floods', 'floods.json', 'https://environment.data.gov.uk/flood-monitoring/id/floods'],
  ['tfl', 'tfl.json', 'https://api.tfl.gov.uk/Road/all/Disruption'],
  ['holidays', 'holidays.json', 'https://www.gov.uk/bank-holidays.json'],
  ['warnings', 'warnings-made-up.xml', 'https://www.metoffice.gov.uk/public/data/PWSCache/WarningsRSS/Region/UK'],
])('%s is fetched, kept raw under its own name and marked fresh', async (name, file, url) => {
  const { handler, asked } = await start({ SOURCE_NAME: name }, fixture(file));
  const result = await handler();

  expect(result.source).toBe(name);
  expect(result.events).toBeGreaterThan(0);
  expect(asked()).toEqual([url]);
  const puts = s3.commandCalls(PutObjectCommand).map(c => c.args[0].input);
  expect(puts).toEqual([expect.objectContaining({ Bucket: 'bucket', Key: expect.stringMatching(`^raw/${name}/\\d{4}/`) })]);
  expect(db.commandCalls(PutCommand).map(c => c.args[0].input)).toEqual([
    { TableName: 'table', Item: expect.objectContaining({ pk: name, sk: 'FRESH', eventCount: result.events }) },
  ]);
  expect(ssm.calls()).toHaveLength(0);
});

test('weather is kept raw only', async () => {
  const { handler, asked } = await start({ SOURCE_NAME: 'weather' }, JSON.stringify(points.map(() => ({ hourly: {} }))));
  expect(await handler()).toEqual({ source: 'weather', events: 0, changed: 0 });
  expect(new URL(asked()[0]!).host).toBe('api.open-meteo.com');
  expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1);
  expect(db.commandCalls(BatchWriteCommand)).toHaveLength(0);
});

const forecasts = points.map((): { hourly: object | null } => ({ hourly: {} }));
test.each<[string, unknown, RegExp]>([
  ['with an entry missing', forecasts.slice(1), /entries for/],
  ['with an entry without a forecast', [...forecasts.slice(1), { hourly: null }], /no hourly forecast for 1 of/],
  ['that is a web page', '<html>Maintenance</html>', /<html>Maintenance/],
])('a weather answer %s is kept raw and not marked fresh', async (_name, answer, message) => {
  const { handler } = await start({ SOURCE_NAME: 'weather' }, typeof answer === 'string' ? answer : JSON.stringify(answer));
  await expect(handler()).rejects.toThrow(message);
  const puts = s3.commandCalls(PutObjectCommand).map(c => c.args[0].input);
  expect(puts).toEqual([expect.objectContaining({ Key: expect.stringMatching('^raw/weather/') })]);
  expect(JSON.parse(gunzipSync(puts[0]!.Body as Buffer).toString('utf8')).pages).toEqual([answer]);
  expect(db.calls()).toHaveLength(0);
});

const replayClosures = (fetchedAt: string) => {
  const Prefix = 'seed-closures/planned/';
  s3.on(ListObjectsV2Command, { Bucket: 'bucket', Prefix }).resolves({ Contents: [{ Key: `${Prefix}a.json.gz` }] });
  s3.on(GetObjectCommand).resolves({
    Body: { transformToByteArray: async () => gzipSync(JSON.stringify({ fetchedAt, pages: loadClosures().planned })) },
  } as any);
  return start({ SOURCE_NAME: 'closures-planned', SOURCE: 'replay', REPLAY_PREFIX: Prefix });
};

test('replayed closures come from S3, moved onto today, and ask nobody', async () => {
  const { handler, asked } = await replayClosures('2026-12-15T14:55:00.000Z');
  const result = await handler();
  expect(result.source).toBe('closures-planned');
  // Those over by now are dropped; the rest are moved, so none of the capture's own times is left.
  expect(result.events).toBeGreaterThan(0);
  expect(result.events).toBeLessThanOrEqual(826);
  expect(asked()).toEqual([]);
  expect(ssm.calls()).toHaveLength(0);
});

test('replayed closures need the capture\'s time to move onto today', async () => {
  const { handler } = await replayClosures('x');
  await expect(handler()).rejects.toThrow(/fetchedAt/);
});

test.each(['planned', 'unplanned'] as const)('%s closures come from National Highways', async type => {
  const env = { SOURCE_NAME: `closures-${type}`, SOURCE: 'nh', NH_KEY_PARAM: '/key' };
  // One page: the planned list's last one, as its first is full and would look cut short.
  const { handler, asked } = await start(env, JSON.stringify(loadClosures()[type].at(-1)));
  expect((await handler()).source).toBe(`closures-${type}`);
  expect(asked()).toHaveLength(1);
  // The call is counted for all of these sources, before the events.
  expect(db.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({ sk: 'CALLS', calls: [expect.any(Number)] });
  const { origin, pathname, searchParams } = new URL(asked()[0]!);
  expect(origin + pathname).toBe('https://api.data.nationalhighways.co.uk/roads/v2.0/closures');
  expect(searchParams.get('closureType')).toBe(type);
  expect(searchParams.has('startDateTime')).toBe(type === 'unplanned');
});

test.each(['planned', 'unplanned'] as const)('%s speed limits come from National Highways', async type => {
  const env = { SOURCE_NAME: `speed-limits-${type}`, SOURCE: 'nh', NH_KEY_PARAM: '/key' };
  const { handler, asked } = await start(env, JSON.stringify(loadLimits()[type][0]));
  expect(await handler()).toMatchObject({ source: `speed-limits-${type}`, events: type === 'planned' ? 41 : 53 });
  expect(asked()).toHaveLength(1);
  const { origin, pathname, searchParams } = new URL(asked()[0]!);
  expect(origin + pathname).toBe('https://api.data.nationalhighways.co.uk/sma/v1.0/speedManagedAreas');
  expect(searchParams.get('speedRestrictionType')).toBe(type);
  expect(searchParams.has('startDateTime')).toBe(type === 'unplanned');
});

test('replayed speed limits come from S3 and are all in force, whenever that is', async () => {
  const Prefix = 'seed-limits/unplanned/';
  const { unplannedFetchedAt: fetchedAt, unplanned: pages } = loadLimits();
  s3.on(ListObjectsV2Command, { Bucket: 'bucket', Prefix }).resolves({ Contents: [{ Key: `${Prefix}a.json.gz` }] });
  s3.on(GetObjectCommand).resolves({ Body: { transformToByteArray: async () => gzipSync(JSON.stringify({ fetchedAt, pages })) } } as any);
  const { handler, asked } = await start({ SOURCE_NAME: 'speed-limits-unplanned', SOURCE: 'replay', REPLAY_PREFIX: Prefix });
  expect(await handler()).toMatchObject({ events: 53 });
  expect(asked()).toEqual([]);
});

test('after National Highways refuses the key, the next run reads it again', async () => {
  const { handler } = await start({ SOURCE_NAME: 'closures-planned', SOURCE: 'nh', NH_KEY_PARAM: '/key' }, '', 401);
  await expect(handler()).rejects.toThrow(/401/);
  await expect(handler()).rejects.toThrow(/401/);
  expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(2);
  expect(db.commandCalls(PutCommand).map(c => c.args[0].input.Item?.sk)).toEqual(['CALLS', 'CALLS']);
});

test.each([
  [{ SOURCE_NAME: 'signs' }, /SOURCE_NAME.*signs/],
  [{ SOURCE_NAME: 'closures-planned', SOURCE: 'nonsense' }, /SOURCE must be/],
  [{ SOURCE_NAME: 'closures-planned', SOURCE: 'nh', NH_KEY_PARAM: '' }, /NH_KEY_PARAM/],
])('wrong settings %j fail by name', async (env, message) => {
  await expect(start(env)).rejects.toThrow(message);
});
