import { BatchWriteCommand, type BatchWriteCommandInput, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export type WriteRequest = NonNullable<BatchWriteCommandInput['RequestItems']>[string][number];

/** The most DynamoDB takes in one batch. */
const BATCH = 25;
const TRIES = 5;

export const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

async function writeBatch(
  db: DynamoDBDocumentClient, table: string, batch: WriteRequest[], sleep: (ms: number) => Promise<void>,
): Promise<void> {
  let left = batch;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt > 0) await sleep(50 * 2 ** attempt);
    const result = await db.send(new BatchWriteCommand({ RequestItems: { [table]: left } }));
    left = result.UnprocessedItems?.[table] ?? [];
    if (left.length === 0) return;
  }
  throw new Error(`${left.length} items could not be written to ${table} after ${TRIES} tries`);
}

/** Write in batches of 25; items DynamoDB hands back are sent again, with a growing pause. */
export async function writeBatches(
  db: DynamoDBDocumentClient, table: string, writes: WriteRequest[], sleep: (ms: number) => Promise<void> = wait,
): Promise<void> {
  for (let i = 0; i < writes.length; i += BATCH) await writeBatch(db, table, writes.slice(i, i + BATCH), sleep);
}
