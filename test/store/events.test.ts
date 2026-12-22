import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import type { RoadEvent } from '../../src/events/types.ts';
import { dynamoEventStore } from '../../src/store/events.ts';

const db = mockClient(DynamoDBDocumentClient);
beforeEach(() => { db.reset(); sleeps.length = 0; });

const sleeps: number[] = [];
const store = () => dynamoEventStore(
  DynamoDBDocumentClient.from(new DynamoDBClient({})), 'table', async ms => { sleeps.push(ms); },
);
const ev = (id: string): RoadEvent => ({
  source: 'floods', id, kind: 'flood', title: 't', place: 'p', status: 'x', start: null, end: null, line: [],
});
const stored = (e: RoadEvent, extra = {}) =>
  ({ pk: 'floods', sk: `EVENT#${e.id}`, ...e, firstSeenAt: 'F', changedAt: 'C', ...extra });
const writes = () => db.commandCalls(BatchWriteCommand).map(c => c.args[0].input.RequestItems!.table!);

test('readEvents queries one source, follows pagination and returns clean events', async () => {
  db.on(QueryCommand).resolvesOnce({ Items: [stored(ev('a'))], LastEvaluatedKey: { pk: 'floods', sk: 'EVENT#a' } })
    .resolves({ Items: [stored(ev('b'))] });
  expect(await store().readEvents('floods')).toEqual(new Map([['a', ev('a')], ['b', ev('b')]]));
  const calls = db.commandCalls(QueryCommand).map(c => c.args[0].input);
  expect(calls[0]).toMatchObject({
    TableName: 'table', KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
    ExpressionAttributeValues: { ':pk': 'floods', ':p': 'EVENT#' },
  });
  expect(calls[1]!.ExclusiveStartKey).toEqual({ pk: 'floods', sk: 'EVENT#a' });
});

test('freshness is kept at FRESH and read back without its keys', async () => {
  const f = { source: 'floods' as const, okAt: '2026-12-15T14:55:00.000Z', eventCount: 4 };
  db.on(PutCommand).resolves({});
  db.on(GetCommand).resolves({ Item: { pk: 'floods', sk: 'FRESH', ...f } });
  await store().writeFreshness(f);
  expect(db.commandCalls(PutCommand)[0]!.args[0].input).toEqual({ TableName: 'table', Item: { pk: 'floods', sk: 'FRESH', ...f } });
  expect(await store().readFreshness('floods')).toEqual(f);
  expect(db.commandCalls(GetCommand)[0]!.args[0].input.Key).toEqual({ pk: 'floods', sk: 'FRESH' });
});

test('readFreshness gives null when there is none', async () => {
  db.on(GetCommand).resolves({});
  expect(await store().readFreshness('floods')).toBeNull();
});

test('apply keeps firstSeenAt of ids already stored and sets changedAt', async () => {
  db.on(QueryCommand).resolves({ Items: [{ pk: 'floods', sk: 'EVENT#old', firstSeenAt: 'EARLIER' }] });
  db.on(BatchWriteCommand).resolves({});
  await store().apply('floods', { put: [ev('old'), ev('new')], removed: ['gone'], seenAt: 'NOW' });
  expect(writes().flat()).toEqual([
    { PutRequest: { Item: { pk: 'floods', sk: 'EVENT#old', ...ev('old'), firstSeenAt: 'EARLIER', changedAt: 'NOW' } } },
    { PutRequest: { Item: { pk: 'floods', sk: 'EVENT#new', ...ev('new'), firstSeenAt: 'NOW', changedAt: 'NOW' } } },
    { DeleteRequest: { Key: { pk: 'floods', sk: 'EVENT#gone' } } },
  ]);
});

test('apply looks up firstSeenAt through every page', async () => {
  db.on(QueryCommand)
    .resolvesOnce({ Items: [], LastEvaluatedKey: { pk: 'floods', sk: 'EVENT#x' } })
    .resolves({ Items: [{ pk: 'floods', sk: 'EVENT#a', firstSeenAt: 'EARLIER' }] });
  db.on(BatchWriteCommand).resolves({});
  await store().apply('floods', { put: [ev('a')], removed: [], seenAt: 'NOW' });
  expect(db.commandCalls(QueryCommand)).toHaveLength(2);
  expect(writes().flat()[0]).toMatchObject({ PutRequest: { Item: { firstSeenAt: 'EARLIER' } } });
});

test('apply writes in batches of 25', async () => {
  db.on(QueryCommand).resolves({ Items: [] });
  db.on(BatchWriteCommand).resolves({});
  const put = Array.from({ length: 28 }, (_, i) => ev(`e${i}`));
  await store().apply('floods', { put, removed: ['g1', 'g2'], seenAt: 'NOW' });
  expect(writes().map(r => r.length)).toEqual([25, 5]);
});

test('apply sends unprocessed items again', async () => {
  const left = { DeleteRequest: { Key: { pk: 'floods', sk: 'EVENT#g' } } };
  db.on(BatchWriteCommand).resolvesOnce({ UnprocessedItems: { table: [left] } }).resolves({});
  await store().apply('floods', { put: [], removed: ['g'], seenAt: 'NOW' });
  expect(writes()).toEqual([[left], [left]]);
  expect(sleeps).toEqual([100]);
});

test('apply with nothing to do makes no call', async () => {
  await store().apply('floods', { put: [], removed: [], seenAt: 'NOW' });
  expect(db.calls()).toHaveLength(0);
});

test('apply with only removals makes no lookup', async () => {
  db.on(BatchWriteCommand).resolves({});
  await store().apply('floods', { put: [], removed: ['g'], seenAt: 'NOW' });
  expect(db.commandCalls(QueryCommand)).toHaveLength(0);
});
