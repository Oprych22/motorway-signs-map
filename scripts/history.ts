/**
 * Looks after the history.
 *
 * Usage: npm run history -- checks <staging|production> --from <ISO> --to <ISO> [--dry-run]
 *          Writes the records of good checks that are missing, from the collector's log (kept for 14 days).
 *        npm run history -- build <staging|production> --from <ISO> --to <ISO>
 *          Makes the history of these hours from the raw snapshots, with the code of the Lambdas, in .local/history/ for
 *          the local page and the home preview. Only reads from AWS. What was there of another build goes.
 *        npm run history -- remake <staging|production> --from <ISO> --to <ISO>
 *          Has the history Lambda make these hours again, 6 at a time. Writes over the files there.
 *        npm run history -- compare <staging|production> --day <UK date that is over>
 *          Athena's sums up to that day, and over made-up rows, against the code's. Any difference fails. Reads only.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, type ListObjectsV2CommandOutput } from '@aws-sdk/client-s3';
import { compare } from './compare.ts';
import { names, production, REGION, staging } from '../infra/config.ts';
import { parseHolidays } from '../src/events/parse/holidays.ts';
import type { Span } from '../src/history/hour.ts';
import { keysUnder as listKeys, readRawHour } from '../src/history/raw.ts';
import { runHistory } from '../src/history/run.ts';
import { areasFile, sumsInCode, weekFile } from '../src/history/sums.ts';
import { unpackCapture } from '../src/store/capture.ts';
import { checkKey, CHECKS_PREFIX } from '../src/store/raw.ts';
import { indexRoads, loadNetwork } from '../src/traffic/roads.ts';
import type { LiveFiles } from '../src/traffic/run.ts';
import { nextDate, ukParts } from '../src/uk.ts';

const USAGE = `Usage: npm run history -- checks|build|remake <staging|production> --from <time with a zone> --to <time with a zone> [--dry-run, for checks]
       npm run history -- compare <staging|production> --day <a UK date that is over>`;
/** A log query gives 10,000 rows at most; 6 hours have 360 checks. */
const PIECE_MS = 6 * 3_600_000;

/** The keys of the checks in these log rows (CloudWatch's UTC times), one a minute, sorted. */
export function checkKeys(rows: { timestamp: string }[]): string[] {
  return [...new Set(rows.map(({ timestamp }) => {
    const at = new Date(`${timestamp.replace(' ', 'T')}Z`);
    if (Number.isNaN(at.getTime())) throw new Error(`Not a time in the log: ${timestamp}`);
    return checkKey(at);
  }))].sort();
}

export function pieces(from: Date, to: Date): { from: Date; to: Date }[] {
  const all: { from: Date; to: Date }[] = [];
  for (let at = from.getTime(); at < to.getTime(); at += PIECE_MS) {
    all.push({ from: new Date(at), to: new Date(Math.min(at + PIECE_MS, to.getTime())) });
  }
  return all;
}

type Env = 'staging' | 'production';

const run = promisify(execFile);
async function aws(...args: string[]): Promise<unknown> {
  const { stdout } = await run('aws', [...args, '--region', REGION, '--output', 'json'], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function rawBucket(env: Env): Promise<string> {
  const found = await aws('cloudformation', 'describe-stack-resources', '--stack-name', names(env).dataStack,
    '--query', "StackResources[?ResourceType=='AWS::S3::Bucket'].PhysicalResourceId | [0]") as string | null;
  if (!found) throw new Error(`No raw bucket in ${names(env).dataStack}`);
  return found;
}

async function unchangedRuns(env: Env, from: Date, to: Date): Promise<{ timestamp: string }[]> {
  const seconds = (at: Date): string => String(Math.floor(at.getTime() / 1000));
  const { queryId } = await aws('logs', 'start-query', '--log-group-name', `/aws/lambda/${names(env).collector}`,
    '--start-time', seconds(from), '--end-time', seconds(to),
    '--query-string', 'fields @timestamp | filter outcome = "unchanged" | sort @timestamp asc | limit 10000') as { queryId: string };
  for (;;) {
    const { status, results } = await aws('logs', 'get-query-results', '--query-id', queryId) as {
      status: string; results: { field: string; value: string }[][];
    };
    if (status === 'Complete') return results.map(row => ({ timestamp: row.find(c => c.field === '@timestamp')!.value }));
    if (status !== 'Running' && status !== 'Scheduled') throw new Error(`The log query ended ${status}`);
    await new Promise(resolve => { setTimeout(resolve, 1000); });
  }
}

async function keysUnder(s3: S3Client, bucket: string, prefix: string): Promise<Set<string>> {
  const keys = new Set<string>();
  let token: string | undefined;
  do {
    const page: ListObjectsV2CommandOutput = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const { Key } of page.Contents ?? []) if (Key) keys.add(Key);
    token = page.NextContinuationToken;
  } while (token);
  return keys;
}

async function copyChecks(env: Env, from: Date, to: Date, dryRun: boolean): Promise<void> {
  const rows = (await Promise.all(pieces(from, to).map(p => unchangedRuns(env, p.from, p.to)))).flat();
  const wanted = checkKeys(rows);
  const s3 = new S3Client({ region: REGION });
  const bucket = await rawBucket(env);
  const there = await keysUnder(s3, bucket, CHECKS_PREFIX);
  const missing = wanted.filter(key => !there.has(key));
  console.log(`${wanted.length} checks in the log, ${missing.length} not in ${bucket} yet`);
  if (dryRun) return;
  for (let i = 0; i < missing.length; i += 20) {
    await Promise.all(missing.slice(i, i + 20).map(Key => s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body: '' }))));
  }
  console.log(`Wrote ${missing.length}`);
}

const HOUR_MS = 3_600_000;

export function hoursBetween(from: Date, to: Date): Date[] {
  const hours: Date[] = [];
  for (let at = Math.floor(from.getTime() / HOUR_MS) * HOUR_MS; at < to.getTime(); at += HOUR_MS) hours.push(new Date(at));
  return hours;
}

const HOURS_AT_ONCE = 6;

/** What to ask the history Lambda for, so that every hour the range touches is made. */
export function remakes(from: Date, to: Date): { from: string; to: string }[] {
  const hours = hoursBetween(from, to);
  return Array.from({ length: Math.ceil(hours.length / HOURS_AT_ONCE) }, (_, i) => {
    const some = hours.slice(i * HOURS_AT_ONCE, (i + 1) * HOURS_AT_ONCE);
    return { from: some[0]!.toISOString(), to: new Date(some.at(-1)!.getTime() + HOUR_MS).toISOString() };
  });
}

/** One after the other: they all write days.json. */
async function remake(env: Env, from: Date, to: Date): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'remake-'));
  const answer = join(folder, 'answer.json');
  try {
    for (const range of remakes(from, to)) {
      const { FunctionError } = await aws('lambda', 'invoke', '--function-name', names(env).history, '--cli-binary-format', 'raw-in-base64-out',
        '--cli-read-timeout', '310', '--payload', JSON.stringify(range), answer) as { FunctionError?: string };
      const said = readFileSync(answer, 'utf8');
      if (FunctionError) throw new Error(`Stopped at ${range.from}, all before it is made: ${said}`);
      console.log(`${range.from} to ${range.to}: ${said}`);
    }
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** A folder that stands in for the site bucket. Nothing else writes there, so the versions are not looked at. */
export function localFiles(folder: URL): LiveFiles {
  const parsed = (key: string): unknown => {
    try {
      return JSON.parse(readFileSync(new URL(key, folder), 'utf8')) as unknown;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  };
  return {
    read: key => Promise.resolve(parsed(key)),
    readVersioned(key) {
      const body = parsed(key);
      return Promise.resolve(body === null ? null : { body, version: '' });
    },
    write(key, body) {
      const path = new URL(key, folder);
      mkdirSync(new URL('.', path), { recursive: true });
      writeFileSync(path, JSON.stringify(body));
      return Promise.resolve(true);
    },
  };
}

/** Hours fetched before they are needed: the waiting is for S3, the rest is for one processor. */
const AHEAD = 2;

async function holidaysKept(s3: S3Client, bucket: string): Promise<Set<string>> {
  const newest = (await listKeys(s3, bucket, 'raw/holidays/')).at(-1);
  const object = newest && await s3.send(new GetObjectCommand({ Bucket: bucket, Key: newest }));
  return new Set(object ? parseHolidays(unpackCapture(await object.Body!.transformToByteArray()).pages).map(h => h.id) : []);
}

async function build(env: Env, from: Date, to: Date): Promise<void> {
  const config = env === 'production' ? production : staging;
  const s3 = new S3Client({ region: REGION });
  const bucket = await rawBucket(env);
  const local = new URL('../.local/', import.meta.url);
  rmSync(new URL('history/', local), { recursive: true, force: true });
  const files = localFiles(local);
  const hours = hoursBetween(from, to);
  const waiting = new Map<number, ReturnType<typeof readRawHour>>();
  const fetchHour = (hour: Date | undefined): ReturnType<typeof readRawHour> | undefined => {
    if (!hour) return undefined;
    const found = waiting.get(hour.getTime()) ?? readRawHour(s3, bucket, hour);
    waiting.set(hour.getTime(), found);
    return found;
  };
  const spans: Span[] = [];
  const coverage: { hour: string; known_minutes: number }[] = [];
  const now = new Date(Math.min(to.getTime(), Date.now()));
  const { last } = await runHistory({
    hours, now, files, env, roads: indexRoads(loadNetwork(new URL('../data/network.json.gz', import.meta.url))),
    recorded: config.source === 'replay', ...(config.closuresReplayOf ? { closuresReplayOf: config.closuresReplayOf } : {}),
    async read(hour) {
      const i = hours.findIndex(h => h.getTime() === hour.getTime());
      for (const next of hours.slice(i + 1, i + 1 + AHEAD)) fetchHour(next)?.catch(() => undefined);
      const raw = await fetchHour(hour)!;
      waiting.delete(hour.getTime());
      return raw;
    },
    putRows(key, rows) {
      if (key.includes('/spans/')) spans.push(...rows as Span[]);
      else coverage.push(...rows as typeof coverage);
      return Promise.resolve();
    },
  });
  const bankHolidays = await holidaysKept(s3, bucket);
  // As if made the night after, so that the last day counts too.
  const today = nextDate(ukParts(new Date(now.getTime() - 1)).date, 1);
  const sums = sumsInCode({ spans, coverage, bankHolidays, today });
  await files.write('history/week.json', weekFile(sums, bankHolidays, now), '');
  await files.write('history/areas.json', areasFile(sums, now, config.source === 'replay'), '');
  console.log(`${hours.length} hours to ${last}, ${spans.length} spans, ${sums.stretches.length} stretches, ${sums.days} days, in .local/history/`);
}

function time(value: string | undefined): Date {
  const at = new Date(value ?? '');
  if (!/(Z|[+-]\d\d:\d\d)$/.test(value ?? '') || Number.isNaN(at.getTime())) throw new Error(USAGE);
  return at;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2), allowPositionals: true,
    options: { from: { type: 'string' }, to: { type: 'string' }, day: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
  });
  const [command, env] = positionals;
  if (env !== 'staging' && env !== 'production') throw new Error(USAGE);
  if (command === 'checks') await copyChecks(env, time(values.from), time(values.to), values['dry-run']);
  else if (command === 'build') await build(env, time(values.from), time(values.to));
  else if (command === 'remake') await remake(env, time(values.from), time(values.to));
  else if (command === 'compare') {
    const day = values.day ?? '';
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(Date.parse(day)) || day >= ukParts(new Date()).date) throw new Error(USAGE);
    const s3 = new S3Client({ region: REGION });
    const bucket = await rawBucket(env);
    const { historyDatabase: database, historyWorkgroup: workgroup } = names(env);
    const same = await compare({ s3, bucket, database, workgroup, region: REGION, today: nextDate(day, 1), bankHolidays: await holidaysKept(s3, bucket) });
    if (!same) throw new Error('The SQL and the code do not agree');
  } else throw new Error(USAGE);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
