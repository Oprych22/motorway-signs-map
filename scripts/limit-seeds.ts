/**
 * Writes the captures of speed limits that staging plays back, from the fixture, into .local/seed-limits/. Uploading
 * them is one command, in RUNBOOK ("The other sources"); it uses your AWS credentials, so it is not done here.
 *
 * Usage: npx tsx scripts/limit-seeds.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { packCapture } from '../src/store/capture.ts';
import { rawKey } from '../src/store/raw.ts';

const FIXTURE = new URL('../test/fixtures/speed-limits-2026-12-19.json.gz', import.meta.url);
const FOLDER = new URL('../.local/', import.meta.url);

/** The two files by their key in the raw bucket. */
export function limitSeeds(): Map<string, Buffer> {
  const { fetchedAt, planned, unplannedFetchedAt, unplanned } = JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString('utf8')) as {
    fetchedAt: string; planned: unknown[]; unplannedFetchedAt: string; unplanned: unknown[];
  };
  return new Map([
    [rawKey(new Date(fetchedAt), 'seed-limits/planned/'), packCapture({ fetchedAt, pages: planned })],
    [rawKey(new Date(unplannedFetchedAt), 'seed-limits/unplanned/'), packCapture({ fetchedAt: unplannedFetchedAt, pages: unplanned })],
  ]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const [key, body] of limitSeeds()) {
    const file = new URL(key, FOLDER);
    mkdirSync(new URL('.', file), { recursive: true });
    writeFileSync(file, body);
    console.log(`.local/${key}: ${body.length} bytes`);
  }
}
