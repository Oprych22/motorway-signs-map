import path from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import type { SQSHandler } from 'aws-lambda';
import { readerMetricLine } from '../metrics.ts';
import { s3LiveFiles } from '../store/files.ts';
import { indexRoads, loadNetwork } from '../traffic/roads.ts';
import { runReader, type LiveFiles } from '../traffic/run.ts';
import { required } from './env.ts';

const s3 = new S3Client({});
const bucket = required('SITE_BUCKET');
const environment = required('ENVIRONMENT');
/** Bundled beside the handler, so the reader ships with the network it was tested with. Loaded once a container. */
const roads = indexRoads(loadNetwork(path.join(process.env.LAMBDA_TASK_ROOT ?? '.', 'network.json.gz')));

export const files: LiveFiles = s3LiveFiles(s3, bucket);

const line = (value: object): void => { process.stdout.write(`${JSON.stringify(value)}\n`); };

/**
 * Whatever the batch holds, the picture is read once from the newest files. An error throws, so SQS
 * tries again and, after three tries, the message waits in the dead-letter queue with an alarm.
 */
export const handler: SQSHandler = async () => {
  const now = new Date();
  const result = await runReader({ files, roads, now: () => now, log: line });
  process.stdout.write(`${readerMetricLine(result, now, environment)}\n`);
};
