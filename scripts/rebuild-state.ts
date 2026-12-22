/**
 * Rebuilds the current state from the raw snapshots, as it was at a given time.
 *
 *   npx tsx scripts/rebuild-state.ts --bucket <raw bucket> --table <state table> --at 2026-12-15T21:00:00Z
 *
 * Pause the collector first (RUNBOOK): it writes to the same table.
 */
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, ListObjectsV2Command, S3Client, type ListObjectsV2CommandOutput } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { REGION } from '../infra/config.ts';
import { bringStateTo, type StateStore } from '../src/collect.ts';
import { contentHash } from '../src/signs/diff.ts';
import { parsePages } from '../src/signs/parse.ts';
import { unpackCapture } from '../src/store/capture.ts';
import { RAW_PREFIX, rawKey } from '../src/store/raw.ts';
import { dynamoStateStore } from '../src/store/state.ts';

const USAGE = 'Usage: rebuild-state.ts --bucket <raw bucket> --table <state table> --at <time with a zone, like 2026-12-15T21:00:00Z>';
const DAY_MS = 24 * 60 * 60_000;
const DAYS_BACK = 7;

async function keysUnder(s3: S3Client, bucket: string, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page: ListObjectsV2CommandOutput = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
    );
    for (const { Key } of page.Contents ?? []) if (Key) keys.push(Key);
    token = page.NextContinuationToken;
  } while (token);
  return keys;
}

/** The newest snapshot taken at or before `at`, to the minute, looking back 7 days. */
async function newestSnapshot(s3: S3Client, bucket: string, at: Date): Promise<string> {
  const newest = rawKey(at);
  const oldest = rawKey(new Date(at.getTime() - DAYS_BACK * DAY_MS));
  for (let back = 0; back <= DAYS_BACK; back++) {
    const day = rawKey(new Date(at.getTime() - back * DAY_MS)).slice(0, RAW_PREFIX.length + 'yyyy/mm/dd/'.length);
    // Keys sort by time.
    const key = (await keysUnder(s3, bucket, day)).filter(k => k >= oldest && k <= newest).sort().at(-1);
    if (key) return key;
  }
  throw new Error(`There is no snapshot in ${bucket} in the ${DAYS_BACK} days before ${at.toISOString()}`);
}

/** Make the state match the newest snapshot at or before `at`. Nothing is written until that snapshot has been read and understood. */
export async function rebuildState(o: {
  s3: S3Client;
  bucket: string;
  state: StateStore;
  at: Date;
}): Promise<{ key: string; signCount: number }> {
  const key = await newestSnapshot(o.s3, o.bucket, o.at);
  const object = await o.s3.send(new GetObjectCommand({ Bucket: o.bucket, Key: key }));
  const capture = unpackCapture(await object.Body!.transformToByteArray());
  const signs = parsePages(capture.pages);
  await bringStateTo(o.state, {
    signs, hash: contentHash(signs), at: capture.fetchedAt, meta: await o.state.readMeta(),
  });
  return { key, signCount: signs.length };
}

export function parseOptions(args: string[]): { bucket: string; table: string; at: Date } {
  const { values } = parseArgs({
    args,
    options: { bucket: { type: 'string' }, table: { type: 'string' }, at: { type: 'string' } },
  });
  const at = new Date(values.at ?? '');
  const hasZone = /(Z|[+-]\d\d:\d\d)$/.test(values.at ?? '');
  if (!values.bucket || !values.table || !hasZone || Number.isNaN(at.getTime())) throw new Error(USAGE);
  return { bucket: values.bucket, table: values.table, at };
}

async function main(): Promise<void> {
  const { bucket, table, at } = parseOptions(process.argv.slice(2));
  console.log(`This overwrites the table ${table} (${REGION})`);
  console.log(`with the signs as they were at ${at.toISOString()}, from the bucket ${bucket}.`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Type the table name to go ahead: ');
  prompt.close();
  if (answer.trim() !== table) throw new Error('Not confirmed; nothing was changed');

  const started = Date.now();
  const { key, signCount } = await rebuildState({
    s3: new S3Client({ region: REGION }),
    bucket,
    state: dynamoStateStore(DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION })), table),
    at,
  });
  console.log(`Rebuilt ${signCount} signs from ${key} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
