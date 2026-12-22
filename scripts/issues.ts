/**
 * What the issues reader last wrote: each source's state, the counts, and how many closures it could not place.
 *
 * Usage: npm run issues -- local                  (.local/live/issues-0.json, from npm run recorded-signs)
 *        npm run issues -- staging                (the staging site bucket, with your AWS credentials)
 *        npm run issues -- staging --unplaced     (also the reader's unplaced closures of the last hour, from its log)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { names, REGION } from '../infra/config.ts';
import type { IssueSource, IssuesFile, Weather } from '../src/issues/types.ts';

const WEATHER_ORDER: Weather[] = ['snow', 'ice', 'fog', 'gusts', 'rain'];

/** One line a source (read at, late, replay), the counts, the speed limits, then "unplaced: N". */
export function summariseIssues(file: IssuesFile): string[] {
  const sources = (Object.entries(file.sources) as [IssueSource, IssuesFile['sources'][IssueSource]][]).map(([name, s]) =>
    [`${name}: ${s.readAt ? `read at ${s.readAt}` : 'never read'}`, ...(s.replayOf ? [`replayed from ${s.replayOf}`] : []), ...(s.late ? ['LATE'] : [])]
      .join(', '));
  const unarea = file.floods.filter(f => f.warning && f.outline === null).length;
  const weather = WEATHER_ORDER.flatMap(w => (file.counts.weather[w] ? [`${w} ${file.counts.weather[w]}`] : []));
  return [
    `generated ${file.generatedAt}`,
    ...sources,
    `closed: ${file.counts.closed} stretches`,
    `floods: ${file.counts.floods} stretches, ${file.floods.length} flood${file.floods.length === 1 ? '' : 's'} listed (${unarea} without its area)`,
    `weather: ${weather.length > 0 ? weather.join(', ') : 'none'}`,
    `speed limits: ${file.stretches.filter(s => s.limits).length} stretches`,
    `unplaced: ${file.unplaced}`,
  ];
}

const account = () => execFileSync('aws', ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], { encoding: 'utf8' }).trim();

async function readFile(where: string): Promise<IssuesFile> {
  if (where === 'local') {
    return JSON.parse(readFileSync(new URL('../.local/live/issues-0.json', import.meta.url), 'utf8')) as IssuesFile;
  }
  if (where !== 'staging') throw new Error('Usage: npm run issues -- local|staging [--unplaced]');
  const got = await new S3Client({ region: REGION }).send(new GetObjectCommand({
    Bucket: names('staging').siteBucket(account()), Key: 'live/issues.json',
  }));
  return JSON.parse(await got.Body!.transformToString()) as IssuesFile;
}

/** The reader's unplaced lines of the last hour, newest run's first, through CloudWatch Logs Insights. */
function unplacedLines(): string {
  const group = `/aws/lambda/${names('staging').issuesReader}`;
  const end = Math.floor(Date.now() / 1000);
  const aws = (args: string[]) => execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8' });
  const { queryId } = JSON.parse(aws(['logs', 'start-query', '--log-group-name', group, '--start-time', String(end - 3600),
    '--end-time', String(end), '--query-string',
    'filter ispresent(unplaced) | stats max(records) as n by unplaced, reason | sort reason, unplaced | limit 500'])) as { queryId: string };
  for (;;) {
    const answer = JSON.parse(aws(['logs', 'get-query-results', '--query-id', queryId])) as {
      status: string; results: { field: string; value: string }[][];
    };
    if (answer.status === 'Complete') {
      return answer.results.map(row => Object.fromEntries(row.map(c => [c.field, c.value])) as Record<string, string>)
        .map(r => `  ${r.reason}: ${r.unplaced} (${r.n} records)`).join('\n');
    }
    if (answer.status !== 'Running' && answer.status !== 'Scheduled') throw new Error(`The log query ended ${answer.status}`);
    execFileSync('sleep', ['1']);
  }
}

async function main(): Promise<void> {
  const [where = '', flag] = process.argv.slice(2);
  for (const line of summariseIssues(await readFile(where))) console.log(line);
  if (flag === '--unplaced') {
    if (where !== 'staging') throw new Error('--unplaced reads the staging reader\'s log');
    console.log(`\nunplaced closures in the last hour:\n${unplacedLines()}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
