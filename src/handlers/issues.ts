import path from 'node:path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { SQSHandler } from 'aws-lambda';
import { ISSUES, newestWeather, runIssues } from '../issues/run.ts';
import { issuesMetricLine } from '../metrics.ts';
import { dynamoEventStore } from '../store/events.ts';
import { s3OutlineCache } from '../store/outlines.ts';
import { indexRoads, loadNetwork } from '../traffic/roads.ts';
import { environment, required } from './env.ts';

const s3 = new S3Client({});
const siteBucket = required('SITE_BUCKET');
const rawBucket = required('RAW_BUCKET');
const env = environment();
const replayOf = process.env.CLOSURES_REPLAY_OF;
const events = dynamoEventStore(DynamoDBDocumentClient.from(new DynamoDBClient({})), required('SOURCES_TABLE'));
const outlines = s3OutlineCache(s3, rawBucket);
/** Bundled beside the handler, as the traffic reader's. Loaded once a container. */
const roads = indexRoads(loadNetwork(path.join(process.env.LAMBDA_TASK_ROOT ?? '.', 'network.json.gz')));

/** One flood area's outline from the EA, as GeoJSON. */
async function fetchOutline(id: string): Promise<unknown> {
  const url = `https://environment.data.gov.uk/flood-monitoring/id/floodAreas/${encodeURIComponent(id)}/polygon`;
  const answer = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!answer.ok) throw new Error(`The EA answered ${answer.status} for the area ${id}`);
  return answer.json();
}

const line = (value: object): void => { process.stdout.write(`${JSON.stringify(value)}\n`); };

/** Whatever the batch holds, one run from the current store. An error throws, so SQS tries again. */
export const handler: SQSHandler = async (_event, context) => {
  const now = new Date();
  const result = await runIssues({
    events, outlines, fetchOutline, roads, env, log: line, now: () => now, timeLeftMs: () => context.getRemainingTimeInMillis(),
    weather: () => newestWeather(s3, rawBucket, now),
    write: async body => {
      await s3.send(new PutObjectCommand({
        Bucket: siteBucket, Key: ISSUES, Body: JSON.stringify(body), ContentType: 'application/json',
        CacheControl: 'public, max-age=30',
      }));
    },
    ...(replayOf ? { closuresReplayOf: replayOf } : {}),
  });
  process.stdout.write(`${issuesMetricLine(result, now, env)}\n`);
};
