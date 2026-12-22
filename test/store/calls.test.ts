import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { dynamoCallLog } from '../../src/store/calls.ts';

const db = mockClient(DynamoDBDocumentClient);
beforeEach(() => { db.reset(); });
const log = () => dynamoCallLog(db as unknown as DynamoDBDocumentClient, 'table');

test('nothing kept yet is no calls', async () => {
  db.on(GetCommand).resolves({});
  expect(await log().read()).toEqual({ calls: [], version: 0 });
  expect(db.commandCalls(GetCommand)[0]!.args[0].input).toMatchObject({ TableName: 'table', ConsistentRead: true });
});

test('a write counts only when nobody wrote since', async () => {
  db.on(PutCommand).resolvesOnce({}).rejectsOnce(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' })).rejects(new Error('down'));
  expect(await log().write([1, 2], 4)).toBe(true);
  expect(db.commandCalls(PutCommand)[0]!.args[0].input).toMatchObject({
    Item: { calls: [1, 2], version: 5 }, ConditionExpression: expect.stringContaining('version = :seen'), ExpressionAttributeValues: { ':seen': 4 },
  });
  expect(await log().write([1], 4)).toBe(false);
  await expect(log().write([1], 4)).rejects.toThrow('down');
});
