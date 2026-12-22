import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { collect, type RunResult } from '../collect.ts';
import { s3LivePublisher } from '../live/publish.ts';
import { metricLine } from '../metrics.ts';
import { parameterKey } from '../sources/key.ts';
import { nhSource } from '../sources/nh.ts';
import { replaySource } from '../sources/replay.ts';
import type { SnapshotSource } from '../sources/source.ts';
import { s3RawStore } from '../store/raw.ts';
import { dynamoStateStore } from '../store/state.ts';
import { required } from './env.ts';

const s3 = new S3Client({});
const bucket = required('RAW_BUCKET');
const environment = required('ENVIRONMENT');
const raw = s3RawStore(s3, bucket);
const state = dynamoStateStore(DynamoDBDocumentClient.from(new DynamoDBClient({})), required('STATE_TABLE'));
const sourceName = required('SOURCE');
const { source, reset } = chooseSource(sourceName);
const siteBucket = process.env.SITE_BUCKET;
/** Staging replays a capture, so what the page shows is a recording. */
const live = siteBucket ? s3LivePublisher(s3, siteBucket, sourceName === 'replay') : undefined;

function chooseSource(name: string): { source: SnapshotSource; reset: () => void } {
  switch (name) {
    case 'nh': {
      const key = parameterKey(new SSMClient({}), required('NH_KEY_PARAM'));
      return { source: nhSource({ getKey: key.get }), reset: key.forget };
    }
    case 'replay':
      return { source: replaySource({ s3, bucket, prefix: required('REPLAY_PREFIX') }), reset: () => {} };
    default:
      throw new Error(`SOURCE must be nh or replay, not ${name}`);
  }
}

const log = (line: object): void => { process.stdout.write(`${JSON.stringify(line)}\n`); };

/** Runs once a minute. Errors are thrown on purpose: the Lambda error alarm watches for them. */
export const handler = async (): Promise<RunResult> => {
  const now = new Date();
  try {
    const result = await collect({ source, raw, state, now: () => now, live, log });
    // Straight to stdout: console.log adds a prefix in Lambda.
    process.stdout.write(`${metricLine(result, now, environment)}\n`);
    return result;
  } catch (e) {
    // The key may have been rotated since this Lambda started.
    reset();
    throw e;
  }
};
