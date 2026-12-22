import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Sign } from '../../src/signs/types.ts';
import { dynamoStateStore } from '../../src/store/state.ts';

const db = mockClient(DynamoDBDocumentClient);
beforeEach(() => { db.reset(); });

const sleep = vi.fn(async (_ms: number) => {});
const store = () => dynamoStateStore(DynamoDBDocumentClient.from(new DynamoDBClient({})), 'table', sleep);
const sign = (id: string): Sign => ({
  id, road: 'M5', direction: 'northBound', place: 'somewhere', lat: 51, lon: -2, size: null, type: 'travelTime',
  lines: [], setAt: '2026-12-15T06:01:16.16Z',
});
const meta = { hash: 'h', signCount: 2, changedAt: '2026-12-15T14:55:00.000Z' };
const requests = () => db.commandCalls(BatchWriteCommand).map(c => c.args[0].input.RequestItems!.table!);

test('readMeta gives null when there is none', async () => {
  db.on(GetCommand).resolves({});
  expect(await store().readMeta()).toBeNull();
});

test('meta is kept at META and read back without its key', async () => {
  db.on(PutCommand).resolves({});
  db.on(GetCommand, { TableName: 'table', Key: { pk: 'META' }, ConsistentRead: true }).resolves({ Item: { pk: 'META', ...meta } });
  await store().writeMeta(meta);
  expect(db.commandCalls(PutCommand)[0]!.args[0].input).toEqual({ TableName: 'table', Item: { pk: 'META', ...meta } });
  expect(await store().readMeta()).toEqual(meta);
});

test('readAll follows pagination and leaves out META', async () => {
  db.on(ScanCommand, { TableName: 'table' })
    .resolves({ Items: [{ pk: 'SIGN#M5/1', ...sign('M5/1') }, { pk: 'META', ...meta }], LastEvaluatedKey: { pk: 'META' } });
  db.on(ScanCommand, { TableName: 'table', ExclusiveStartKey: { pk: 'META' } })
    .resolves({ Items: [{ pk: 'SIGN#M5/2', ...sign('M5/2') }] });
  expect(await store().readAll()).toEqual(new Map([['M5/1', sign('M5/1')], ['M5/2', sign('M5/2')]]));
});

test('apply writes and deletes in batches of 25', async () => {
  db.on(BatchWriteCommand).resolves({});
  const put = Array.from({ length: 28 }, (_, i) => sign(`M5/${i}`));
  await store().apply({ put, removed: ['M6/1', 'M6/2'] });
  expect(requests().map(r => r.length)).toEqual([25, 5]);
  expect(requests().flat()).toEqual([
    ...put.map(s => ({ PutRequest: { Item: { pk: `SIGN#${s.id}`, ...s } } })),
    { DeleteRequest: { Key: { pk: 'SIGN#M6/1' } } },
    { DeleteRequest: { Key: { pk: 'SIGN#M6/2' } } },
  ]);
});

test('apply with nothing to do makes no call', async () => {
  await store().apply({ put: [], removed: [] });
  expect(requests()).toEqual([]);
});

test('apply sends unprocessed items again, and only those', async () => {
  const left = { DeleteRequest: { Key: { pk: 'SIGN#M6/2' } } };
  db.on(BatchWriteCommand).resolvesOnce({ UnprocessedItems: { table: [left] } }).resolves({ UnprocessedItems: {} });
  await store().apply({ put: [], removed: ['M6/1', 'M6/2'] });
  expect(requests()).toHaveLength(2);
  expect(requests()[1]).toEqual([left]);
});

test('items still unprocessed after 5 tries throw', async () => {
  const left = { DeleteRequest: { Key: { pk: 'SIGN#M6/1' } } };
  db.on(BatchWriteCommand).resolves({ UnprocessedItems: { table: [left] } });
  await expect(store().apply({ put: [], removed: ['M6/1'] })).rejects.toThrow(/1 .*after 5 tries/);
  expect(requests()).toHaveLength(5);
});
