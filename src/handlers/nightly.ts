import { AthenaClient } from '@aws-sdk/client-athena';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Context } from 'aws-lambda';
import { parseHolidays } from '../events/parse/holidays.ts';
import { runQuery, sumsFromRows, sumsQueries } from '../history/queries.ts';
import { keysUnder } from '../history/raw.ts';
import { areasFile, isUsualDay, USUAL_DAYS, weekFile } from '../history/sums.ts';
import { nightlyMetricLine } from '../metrics.ts';
import { unpackCapture } from '../store/capture.ts';
import { s3LiveFiles } from '../store/files.ts';
import { nextDate, ukParts } from '../uk.ts';
import { environment, required } from './env.ts';

const s3 = new S3Client({});
const athena = new AthenaClient({});
const rawBucket = required('RAW_BUCKET');
const files = s3LiveFiles(s3, required('SITE_BUCKET'));
const database = required('HISTORY_DATABASE');
const workgroup = required('HISTORY_WORKGROUP');
const env = environment();
const CACHE = 'public, max-age=3600';

/** The dates of the newest answer kept. Without one "usual" knows only Christmas, which is no reason to make no figures. */
async function bankHolidays(): Promise<Set<string>> {
  const newest = (await keysUnder(s3, rawBucket, 'raw/holidays/')).at(-1);
  if (newest === undefined) {
    process.stdout.write('No bank holidays: none are kept\n');
    return new Set();
  }
  const object = await s3.send(new GetObjectCommand({ Bucket: rawBucket, Key: newest }));
  const body = await object.Body!.transformToByteArray();
  try {
    return new Set(parseHolidays(unpackCapture(body).pages).map(h => h.id));
  } catch (e) {
    process.stdout.write(`No bank holidays: ${newest} cannot be read: ${String(e)}\n`);
    return new Set();
  }
}

/** Every night: adds up the days until yesterday with Athena, and writes the week grids and the ranking for the page. */
export const handler = async (_event: unknown, context: Context): Promise<{ stretches: number; days: number }> => {
  const now = new Date();
  const today = ukParts(now).date;
  const holidays = await bankHolidays();
  const notUsual = Array.from({ length: USUAL_DAYS }, (_, i) => nextDate(today, i - USUAL_DAYS)).filter(d => !isUsualDay(d, holidays));
  const queries = sumsQueries({ database, today, notUsual });
  const run = (sql: string) => runQuery(athena, { sql, workgroup, timeLeftMs: () => context.getRemainingTimeInMillis() });
  const [coverage, stretches, times, closed] = await Promise.all(
    [run(queries.coverage), run(queries.stretches), run(queries.times), run(queries.closed)]);
  const sums = sumsFromRows({ coverage, stretches, times, closed });
  await files.write('history/week.json', weekFile(sums, holidays, now), CACHE);
  await files.write('history/areas.json', areasFile(sums, now, process.env.SOURCE === 'replay'), CACHE);
  const result = { stretches: sums.stretches.length, days: sums.days };
  process.stdout.write(`${nightlyMetricLine(result, now, env)}\n`);
  return result;
};
