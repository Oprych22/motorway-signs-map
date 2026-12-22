import { GetCommand, PutCommand, ScanCommand, type DynamoDBDocumentClient, type ScanCommandOutput } from '@aws-sdk/lib-dynamodb';
import { cellOf } from './cells.ts';
import type { Change, Roadwork } from './types.ts';

/** The index with only the works that go on: ended ones have no `cell`, and so are not in it. */
export const GOING_ON = 'going-on';
/** How long an ended work is remembered. An archive comes a month after its first day, and is put in some days later. */
const REMEMBER_DAYS = 45;
const DAY_S = 86_400;
const HEARD = { pk: 'HEARD' };

export interface RoadworksStore {
  /** False when what is stored is newer. */
  put(change: Change, now: Date): Promise<boolean>;
  goingOn(): Promise<Roadwork[]>;
  /** When Street Manager last sent something. */
  readHeard(): Promise<string | null>;
  writeHeard(at: Date): Promise<void>;
}

const refused = (e: unknown): boolean => e instanceof Error && e.name === 'ConditionalCheckFailedException';

export function dynamoRoadworks(db: DynamoDBDocumentClient, table: string): RoadworksStore {
  return {
    async put({ ref, version, work }, now) {
      // Counted from now or from the planned end, whichever is later: works can last a year.
      const from = Math.max(now.getTime(), work ? Date.parse(work.until) : 0) / 1000;
      try {
        await db.send(new PutCommand({
          TableName: table,
          Item: { pk: `WORK#${ref}`, version, expires: Math.floor(from) + REMEMBER_DAYS * DAY_S, ...(work ? { cell: cellOf(work.lat, work.lon), work } : {}) },
          ConditionExpression: 'attribute_not_exists(pk) OR version < :version',
          ExpressionAttributeValues: { ':version': version },
        }));
        return true;
      } catch (e) {
        if (refused(e)) return false;
        throw e;
      }
    },

    async goingOn() {
      const works: Roadwork[] = [];
      let from: ScanCommandOutput['LastEvaluatedKey'];
      do {
        const page: ScanCommandOutput = await db.send(new ScanCommand({ TableName: table, IndexName: GOING_ON, ExclusiveStartKey: from }));
        works.push(...(page.Items ?? []).map(item => item.work as Roadwork));
        from = page.LastEvaluatedKey;
      } while (from);
      return works;
    },

    async readHeard() {
      const { Item } = await db.send(new GetCommand({ TableName: table, Key: HEARD }));
      return (Item?.at as string | undefined) ?? null;
    },

    async writeHeard(at) {
      await db.send(new PutCommand({ TableName: table, Item: { ...HEARD, at: at.toISOString() } }));
    },
  };
}

/** The newest of each permit: a job often gets several messages in one minute. */
export function newestOf<T extends { change: Change }>(items: T[]): T[] {
  const newest = new Map<string, T>();
  for (const item of items) {
    const before = newest.get(item.change.ref);
    if (!before || before.change.version < item.change.version) newest.set(item.change.ref, item);
  }
  return [...newest.values()];
}
