import { GetCommand, PutCommand, QueryCommand, type DynamoDBDocumentClient, type QueryCommandOutput } from '@aws-sdk/lib-dynamodb';
import type { EventStore, Freshness, RoadEvent, SourceName } from '../events/types.ts';
import { wait, writeBatches, type WriteRequest } from './batch.ts';

const FRESH = 'FRESH';
const eventSort = (id: string) => `EVENT#${id}`;
const KEYS = ['pk', 'sk', 'firstSeenAt', 'changedAt'];

function without(item: Record<string, unknown>, names: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([name]) => !names.includes(name)));
}

/**
 * Current events in one DynamoDB table: partition per source, an item per event and one called FRESH.
 * Collecting a source uses Query, Put and BatchWrite; the check for late sources uses only Get. Each
 * Lambda role gets just its own part (infra/sources-stack.ts).
 */
export function dynamoEventStore(
  db: DynamoDBDocumentClient,
  table: string,
  sleep: (ms: number) => Promise<void> = wait,
): EventStore {
  async function eventItems(source: SourceName, projection?: string): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let from: QueryCommandOutput['LastEvaluatedKey'];
    do {
      const page: QueryCommandOutput = await db.send(new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': source, ':p': 'EVENT#' },
        ProjectionExpression: projection,
        ConsistentRead: true,
        ExclusiveStartKey: from,
      }));
      items.push(...(page.Items ?? []));
      from = page.LastEvaluatedKey;
    } while (from);
    return items;
  }

  return {
    async readEvents(source) {
      const events = new Map<string, RoadEvent>();
      for (const item of await eventItems(source)) {
        const event = without(item, KEYS) as unknown as RoadEvent;
        events.set(event.id, event);
      }
      return events;
    },

    async apply(source, { put, removed, seenAt }) {
      const writes: WriteRequest[] = [];
      if (put.length > 0) {
        // `firstSeenAt` is when an id first appeared, so look up what is already stored.
        const first = new Map<string, string>();
        for (const item of await eventItems(source, 'sk, firstSeenAt')) {
          first.set(item.sk as string, item.firstSeenAt as string);
        }
        for (const event of put) {
          const sk = eventSort(event.id);
          writes.push({
            PutRequest: { Item: { pk: source, sk, ...event, firstSeenAt: first.get(sk) ?? seenAt, changedAt: seenAt } },
          });
        }
      }
      for (const id of removed) writes.push({ DeleteRequest: { Key: { pk: source, sk: eventSort(id) } } });
      await writeBatches(db, table, writes, sleep);
    },

    async writeFreshness(f) {
      await db.send(new PutCommand({ TableName: table, Item: { pk: f.source, sk: FRESH, ...f } }));
    },

    async readFreshness(source) {
      const { Item } = await db.send(new GetCommand({ TableName: table, Key: { pk: source, sk: FRESH }, ConsistentRead: true }));
      return Item ? (without(Item, ['pk', 'sk']) as unknown as Freshness) : null;
    },
  };
}
