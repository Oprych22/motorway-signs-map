/**
 * Writes data/road-features.json: the refuge areas and emergency telephones beside our motorways, from pages that
 * scripts/fetch-features.ts downloaded. Asks nobody anything. RUNBOOK.md, "Road features".
 *
 * National Highways has bus stops too. They are left out on purpose: of those near our motorways nearly all are on bridges and
 * in side streets, and some are only points of a timetable. On a map of motorways they would mislead.
 *
 * Usage: npx tsx scripts/build-features.ts <folder with the pages> <the day they were read, 2026-12-19>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildFeatures, KINDS, TYPES } from '../src/features/read.ts';
import type { FeatureKind, FeaturesFile } from '../src/features/types.ts';
import { loadNetwork } from '../src/traffic/roads.ts';

/** What one kind is called on disk, by both scripts. */
export const pagesFile = (kind: FeatureKind): string => `rlf-${TYPES[kind]}-all.json`;

/** A line for each place, so that a change can be read in a diff. */
export function write(file: FeaturesFile): string {
  const rows = (list: unknown[]): string => `[\n${list.map(one => JSON.stringify(one)).join(',\n')}\n]`;
  const { read, places, refuge, phone } = file;
  return `{"read":${JSON.stringify(read)},\n"places":${rows(places)},\n"refuge":${rows(refuge)},\n"phone":${rows(phone)}}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [folder, read = ''] = process.argv.slice(2);
  if (!folder || !/^\d{4}-\d\d-\d\d$/.test(read) || Number.isNaN(Date.parse(read))) {
    console.error('Usage: npx tsx scripts/build-features.ts <folder with the pages> <the day they were read, 2026-12-19>');
    process.exit(2);
  }
  const pages = Object.fromEntries(KINDS.map(kind => [kind, JSON.parse(readFileSync(join(folder, pagesFile(kind)), 'utf8'))])) as Record<FeatureKind, unknown[]>;
  const { file, counts } = buildFeatures(pages, loadNetwork(new URL('../data/network.json.gz', import.meta.url)), read);
  const content = write(file);
  writeFileSync(new URL('../data/road-features.json', import.meta.url), content);
  console.table(counts);
  console.log(`data/road-features.json: ${Math.round(content.length / 1000)} KB, ${Math.round(gzipSync(content).length / 1000)} KB gzipped`);
}
