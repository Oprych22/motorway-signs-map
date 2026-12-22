/**
 * Downloads the refuge areas and emergency telephones from National Highways, for scripts/build-features.ts.
 * About 8 calls in 8 minutes: the key allows 10 a minute, and production uses the same one. RUNBOOK.md, "Road features".
 *
 * Usage: NH_API_KEY=... npx tsx scripts/fetch-features.ts <folder>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { KINDS, TYPES } from '../src/features/read.ts';
import { nhPages } from '../src/sources/nh.ts';
import { pagesFile } from './build-features.ts';

const FEATURES = 'https://api.data.nationalhighways.co.uk/rlf/v1.0/roadLimitsAndFeatures';
/** The phones were 7 pages of 1,000 on 2026-12-19. */
const MOST_PAGES = 12;
/** Production makes up to 8 in these minutes, retries included: 7 for the signs and 1 for the speed limits. */
const CALLS_A_MINUTE = 2;
/** Minutes of the hour in which production reads the planned closures and the planned speed limits. */
const TAKEN = [30, 44];
/** Production asks at the start of a minute. Later, a call too many would be refused to us and not to it. */
const FROM_SECOND = 30;
const TO_SECOND = 50;
const TIMEOUT_MS = 20_000;

/** When the next call may be made, with `made` of them in this minute already: now, or later. */
export function nextTurn(now: Date, made: number): Date {
  const free = (at: Date): boolean => at.getUTCMinutes() % 2 === 0 && !TAKEN.includes(at.getUTCMinutes());
  if (free(now) && made < CALLS_A_MINUTE && now.getUTCSeconds() <= TO_SECOND) {
    return now.getUTCSeconds() >= FROM_SECOND ? now : new Date(Math.floor(now.getTime() / 60_000) * 60_000 + FROM_SECOND * 1000);
  }
  const turn = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + FROM_SECOND * 1000);
  do turn.setTime(turn.getTime() + 60_000);
  while (!free(turn));
  return turn;
}

export async function fetchFeatures(o: {
  folder: string;
  key: string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: (words: string) => void;
}): Promise<void> {
  const { folder, key, fetch: ask = fetch, now = () => new Date(), log = console.log } = o;
  const sleep = o.sleep ?? (ms => new Promise(done => setTimeout(done, ms)));
  if (!key) throw new Error('Set NH_API_KEY first: RUNBOOK.md, "Road features"');
  let minute = '';
  let made = 0;
  const inTurn: typeof fetch = async (input, init) => {
    const thisMinute = (): string => now().toISOString().slice(0, 16);
    const wait = nextTurn(now(), thisMinute() === minute ? made : 0).getTime() - now().getTime();
    if (wait > 0) {
      log(`Waiting ${Math.ceil(wait / 1000)} seconds`);
      await sleep(wait);
    }
    made = thisMinute() === minute ? made + 1 : 1;
    minute = thisMinute();
    // The time allowed starts now, not before the wait.
    return ask(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  };
  mkdirSync(folder, { recursive: true });
  for (const kind of KINDS) {
    // No retries: a refusal means that the minute is full, and production needs the next one.
    const source = nhPages({
      start: `${FEATURES}?limitOrFeatureType=${TYPES[kind]}`, maxPages: MOST_PAGES, retries: 0, getKey: () => Promise.resolve(key), fetch: inTurn,
    });
    const pages = await source.fetchPages();
    writeFileSync(join(folder, pagesFile(kind)), JSON.stringify(pages));
    log(`${TYPES[kind]}: ${pages.length} pages`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [folder] = process.argv.slice(2);
  if (!folder) {
    console.error('Usage: NH_API_KEY=... npx tsx scripts/fetch-features.ts <folder>');
    process.exit(2);
  }
  fetchFeatures({ folder, key: process.env['NH_API_KEY'] }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
