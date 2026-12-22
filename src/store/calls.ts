import { GetCommand, PutCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { CallLog } from '../sources/turns.ts';

/** Beside the sources in their table, under names that none of their queries ask for. */
const KEY = { pk: 'national-highways', sk: 'CALLS' };

/** Rather no call than a run that hangs. */
const soon = () => ({ abortSignal: AbortSignal.timeout(5_000) });

/** The last calls to National Highways of all sources but the signs. */
export function dynamoCallLog(db: DynamoDBDocumentClient, table: string): CallLog {
  return {
    async read() {
      const { Item } = await db.send(new GetCommand({ TableName: table, Key: KEY, ConsistentRead: true }), soon());
      return { calls: (Item?.calls as number[] | undefined) ?? [], version: (Item?.version as number | undefined) ?? 0 };
    },
    async write(calls, version) {
      try {
        await db.send(new PutCommand({
          TableName: table,
          Item: { ...KEY, calls, version: version + 1 },
          ConditionExpression: 'attribute_not_exists(pk) OR version = :seen',
          ExpressionAttributeValues: { ':seen': version },
        }), soon());
        return true;
      } catch (e) {
        if (e instanceof Error && e.name === 'ConditionalCheckFailedException') return false;
        throw e;
      }
    },
  };
}
