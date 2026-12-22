import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { readRawHour } from '../history/raw.ts';
import { hoursOf, runHistory } from '../history/run.ts';
import { historyMetricLine } from '../metrics.ts';
import { s3LiveFiles } from '../store/files.ts';
import { indexRoads, loadNetwork } from '../traffic/roads.ts';
import { environment, required } from './env.ts';

const s3 = new S3Client({});
const rawBucket = required('RAW_BUCKET');
const files = s3LiveFiles(s3, required('SITE_BUCKET'));
const env = environment();
const replayOf = process.env.CLOSURES_REPLAY_OF;
const roads = indexRoads(loadNetwork(path.join(process.env.LAMBDA_TASK_ROOT ?? '.', 'network.json.gz')));

/** Rows for Athena: a line of JSON each. */
async function putRows(key: string, rows: object[]): Promise<void> {
  await s3.send(new PutObjectCommand({
    Bucket: rawBucket, Key: key, Body: gzipSync(rows.map(r => `${JSON.stringify(r)}\n`).join('')), ContentType: 'application/gzip',
  }));
}

/** Every 15 minutes, for this hour and the one before; by hand with `from` and `to`, for any range (RUNBOOK). */
export const handler = async (event: { from?: string; to?: string }): ReturnType<typeof runHistory> => {
  const now = new Date();
  const result = await runHistory({
    hours: hoursOf(event, now), now, read: hour => readRawHour(s3, rawBucket, hour), files, putRows, roads, env,
    recorded: process.env.SOURCE === 'replay', ...(replayOf ? { closuresReplayOf: replayOf } : {}),
  });
  process.stdout.write(`${historyMetricLine(result, now, env)}\n`);
  return result;
};
