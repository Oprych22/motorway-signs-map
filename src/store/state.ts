import {
  GetCommand, PutCommand, ScanCommand, type DynamoDBDocumentClient, type ScanCommandOutput,
} from '@aws-sdk/lib-dynamodb';
import type { StateMeta, StateStore } from '../collect.ts';
import type { Sign } from '../signs/types.ts';
import { wait, writeBatches, type WriteRequest } from './batch.ts';

const META = 'META';

const signKey = (id: string) => `SIGN#${id}`;

function withoutKey(item: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([name]) => name !== 'pk'));
}

/** Current state in one DynamoDB table: an item per sign, and one called META. */
export function dynamoStateStore(
  db: DynamoDBDocumentClient,
  table: string,
  sleep: (ms: number) => Promise<void> = wait,
): StateStore {
  return {
    async readMeta() {
      const { Item } = await db.send(new GetCommand({ TableName: table, Key: { pk: META }, ConsistentRead: true }));
      return Item ? (withoutKey(Item) as unknown as StateMeta) : null;
    },

    async readAll() {
      const signs = new Map<string, Sign>();
      let from: ScanCommandOutput['LastEvaluatedKey'];
      do {
        const page: ScanCommandOutput = await db.send(new ScanCommand({ TableName: table, ExclusiveStartKey: from }));
        for (const item of page.Items ?? []) {
          if (item.pk === META) continue;
          const sign = withoutKey(item) as unknown as Sign;
          signs.set(sign.id, sign);
        }
        from = page.LastEvaluatedKey;
      } while (from);
      return signs;
    },

    async apply({ put, removed }) {
      const writes: WriteRequest[] = [
        ...put.map(sign => ({ PutRequest: { Item: { pk: signKey(sign.id), ...sign } } })),
        ...removed.map(id => ({ DeleteRequest: { Key: { pk: signKey(id) } } })),
      ];
      await writeBatches(db, table, writes, sleep);
    },

    async writeMeta(meta) {
      await db.send(new PutCommand({ TableName: table, Item: { pk: META, ...meta } }));
    },
  };
}
