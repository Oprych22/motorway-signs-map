import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { roadworksMetricLine } from '../metrics.ts';
import { INDEX, publishRoadworks } from '../roadworks/publish.ts';
import { dynamoRoadworks } from '../roadworks/store.ts';
import { s3LiveFiles } from '../store/files.ts';
import { environment, required } from './env.ts';

const files = s3LiveFiles(new S3Client({}), required('SITE_BUCKET'));
const store = dynamoRoadworks(DynamoDBDocumentClient.from(new DynamoDBClient({})), required('ROADWORKS_TABLE'));
const env = environment();

/** The works going on now, as files for the page. */
export const handler = async (): Promise<object> => {
  const now = new Date();
  const result = await publishRoadworks({
    works: () => store.goingOn(), heardAt: () => store.readHeard(), readIndex: () => files.read(INDEX),
    write: async (key, body) => { await files.write(key, body, 'public, max-age=60'); },
    now: () => now,
  });
  process.stdout.write(`${roadworksMetricLine(result, now, env)}\n`);
  return result;
};
