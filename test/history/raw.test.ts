import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { readRawHour } from '../../src/history/raw.ts';
import { packCapture } from '../../src/store/capture.ts';
import { loadHour } from '../fixtures/load.ts';

const s3 = mockClient(S3Client);
const HOUR = new Date('2026-12-18T00:00:00Z');
const pages = loadHour()[0]!.pages;
let objects: Record<string, unknown>;
let got: string[];

beforeEach(() => {
  objects = {};
  got = [];
  s3.reset();
  s3.on(ListObjectsV2Command).callsFake(({ Prefix }) => ({ Contents: Object.keys(objects).filter(k => k.startsWith(Prefix)).sort().map(Key => ({ Key })) }));
  s3.on(GetObjectCommand).callsFake(({ Key }) => {
    got.push(Key);
    const value = objects[Key];
    return { Body: { transformToByteArray: async () => value as Uint8Array, transformToString: async () => JSON.stringify(value) } };
  });
});
const keep = (key: string, fetchedAt: string, kept: unknown[] = pages) => { objects[key] = packCapture({ fetchedAt, pages: kept }); };
const read = () => readRawHour(new S3Client({}), 'raw', HOUR);

test('the snapshots of the hour, and the newest before it, here from the day before', async () => {
  keep('raw/signs/2026/12/17/2340.json.gz', '2026-12-17T23:40:14Z');
  keep('raw/signs/2026/12/17/2351.json.gz', '2026-12-17T23:51:14Z');
  keep('raw/signs/2026/12/18/0007.json.gz', '2026-12-18T00:07:14Z');
  keep('raw/signs/2026/12/18/0100.json.gz', '2026-12-18T01:00:14Z');
  const raw = await read();
  expect(raw.signs.map(s => s.at.toISOString())).toEqual(['2026-12-17T23:51:14.000Z', '2026-12-18T00:07:14.000Z']);
  expect(raw.signs[0]!.signs.length).toBeGreaterThan(3800);
  expect(got).toHaveLength(2);
});

test('the checks of the hour and of the 5 minutes before it', async () => {
  for (const at of ['17/2354', '17/2355', '17/2359', '18/0000', '18/0059', '18/0100']) objects[`raw/checks/2026/12/${at}`] = '';
  expect((await read()).checks.map(c => c.toISOString().slice(8, 16))).toEqual(['17T23:55', '17T23:59', '18T00:00', '18T00:59']);
});

test('the other sources the same way; one without any answers has none', async () => {
  keep('raw/floods/2026/12/17/2345.json.gz', '2026-12-17T23:45:02Z', [{ items: [] }]);
  keep('raw/floods/2026/12/18/0015.json.gz', '2026-12-18T00:15:02Z', [{ items: [] }]);
  const { sources } = await read();
  expect(sources.floods!.map(f => f.at.toISOString().slice(11, 16))).toEqual(['23:45', '00:15']);
  expect(sources.weather).toEqual([]);
});

test('outlines of the floods come from the cache only; one that is not there is null', async () => {
  const flood = (floodAreaID: string, severityLevel: number) => ({ floodAreaID, severity: 'x', severityLevel, description: '' });
  keep('raw/floods/2026/12/18/0015.json.gz', '2026-12-18T00:15:02Z', [{ items: [flood('A1', 2), flood('B2', 3), flood('OLD', 4)] }]);
  const outline = [[[51, -1], [52, -1], [52, 0], [51, -1]]];
  objects['cache/flood-areas/A1.json'] = { outline, fetchedAt: '2026-12-01T00:00:00Z' };
  expect([...(await read()).outlines]).toEqual([['A1', outline], ['B2', null]]);
});
