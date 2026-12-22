/**
 * What the lit signs say, by kind, and every message the traffic reader cannot read.
 *
 * Usage: npm run messages -- local      (the recording in .local/live, from npm run recorded-signs)
 *        npm run messages -- staging    (the staging site bucket, with your AWS credentials)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { names, REGION } from '../infra/config.ts';
import type { LatestFile } from '../src/live/files.ts';
import { readMessage } from '../src/traffic/kinds.ts';
import type { Kind } from '../src/traffic/types.ts';

const EXAMPLES = 3;

/** Per kind, most signs first: the count, and its messages as `N x words` (all of them for unread). */
export function summariseMessages(latest: LatestFile): { kind: Kind; count: number; examples: string[] }[] {
  const byKind = new Map<Kind, Map<string, number>>();
  for (const sign of latest.lit) {
    const kind = readMessage(sign.lines).kind;
    const messages = byKind.get(kind) ?? new Map<string, number>();
    const words = sign.lines.join(' / ');
    messages.set(words, (messages.get(words) ?? 0) + 1);
    byKind.set(kind, messages);
  }
  return [...byKind].map(([kind, messages]) => {
    const ranked = [...messages].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return {
      kind,
      count: ranked.reduce((sum, [, n]) => sum + n, 0),
      examples: (kind === 'unread' ? ranked : ranked.slice(0, EXAMPLES)).map(([words, n]) => `${n} x ${words}`),
    };
  }).sort((a, b) => b.count - a.count);
}

async function readLatest(where: string): Promise<LatestFile> {
  if (where === 'local') {
    return JSON.parse(readFileSync(new URL('../.local/live/recording-0.json', import.meta.url), 'utf8')) as LatestFile;
  }
  if (where !== 'staging') throw new Error('Usage: npm run messages -- local|staging');
  // As scripts/smoke.sh does: the account is part of the bucket's name.
  const account = execFileSync('aws', ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], { encoding: 'utf8' }).trim();
  const got = await new S3Client({ region: REGION }).send(new GetObjectCommand({
    Bucket: names('staging').siteBucket(account), Key: 'live/latest.json',
  }));
  return JSON.parse(await got.Body!.transformToString()) as LatestFile;
}

async function main(): Promise<void> {
  const latest = await readLatest(process.argv[2] ?? '');
  console.log(`${latest.lit.length} lit signs, changed at ${latest.changedAt}`);
  for (const { kind, count, examples } of summariseMessages(latest)) {
    console.log(`\n${kind}: ${count}`);
    for (const example of examples) console.log(`  ${example}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
