import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { SQSHandler } from 'aws-lambda';
import { inTurns } from '../issues/run.ts';
import { readMessage } from '../roadworks/read.ts';
import { dynamoRoadworks, newestOf } from '../roadworks/store.ts';
import type { Change } from '../roadworks/types.ts';
import { required } from './env.ts';

const store = dynamoRoadworks(DynamoDBDocumentClient.from(new DynamoDBClient({})), required('ROADWORKS_TABLE'));
const AT_ONCE = 10;

/** Only messages that fail go back to the queue; after 3 times they wait among the dead letters. */
export const handler: SQSHandler = async event => {
  const now = new Date();
  const failed = new Set<string>();
  const fail = (id: string, e: unknown): void => {
    failed.add(id);
    process.stderr.write(`${JSON.stringify({ message: id, error: e instanceof Error ? e.message : String(e) })}\n`);
  };
  const read: { id: string; change: Change }[] = [];
  for (const { messageId, body } of event.Records) {
    try {
      read.push({ id: messageId, change: readMessage(JSON.parse(body)) });
    } catch (e) {
      fail(messageId, e);
    }
  }
  // When the newest of a permit fails, the older ones of the same batch have gone, and are not missed: it comes again.
  await inTurns(newestOf(read), AT_ONCE, async ({ id, change }) => {
    try {
      await store.put(change, now);
    } catch (e) {
      fail(id, e);
    }
  });
  if (read.length > 0) await store.writeHeard(now);
  return { batchItemFailures: [...failed].map(itemIdentifier => ({ itemIdentifier })) };
};
