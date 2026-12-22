import type { LatestFile, SignFacts } from '../live/files.ts';
import { readMessage } from './kinds.ts';
import { readTraffic } from './read.ts';
import type { RoadIndex } from './roads.ts';
import type { TrafficFile } from './types.ts';

export const LATEST = 'live/latest.json';
export const TRAFFIC = 'live/traffic.json';

export interface LiveFiles {
  /** Null when missing. */
  read(key: string): Promise<unknown>;
  /** With its version (S3's ETag); null when missing. */
  readVersioned(key: string): Promise<{ body: unknown; version: string } | null>;
  /**
   * With `ifVersion`, only if the file is still that version, or with null still missing: false when it was not,
   * because another write came first.
   */
  write(key: string, body: unknown, cacheControl: string, ifVersion?: string | null): Promise<boolean>;
}

export type ReaderOutcome = 'written' | 'same' | 'older';

/**
 * Read the newest live files, not an event's copy, so events late, repeated or out of order do no harm;
 * never write a traffic picture older than the one there. Two readers can run at once: the write is made only over
 * the version read, and one that loses starts again from the newest files, so the newer picture is the one that stays.
 */
export async function runReader(d: {
  files: LiveFiles; roads: RoadIndex; now: () => Date; log(line: object): void;
}): Promise<{ outcome: ReaderOutcome; unread: number; unplaced: number }> {
  for (let attempt = 1; ; attempt += 1) {
    const result = await readOnce(d);
    if (result !== 'lost') return result;
    // Another write came first. More than a few in a row is no race: let SQS try again later.
    if (attempt === TRIES) throw new Error(`${TRAFFIC} changed under the reader ${TRIES} times`);
  }
}

const TRIES = 3;

/**
 * Signs that say "Diversion" with a symbol code, such as "Diversion / follow [hc83]". What the codes stand for is not
 * known yet: these lines, beside National Highways' routes, are to tell (RUNBOOK, "Diversions").
 */
export const diversionCodes = (lit: LatestFile['lit']): { diversion: string; says: string }[] =>
  lit.map(s => ({ diversion: s.id, says: s.lines.join(' / ') })).filter(({ says }) => /\bdiver(?:sion|ted)\b/i.test(says) && /\[\w+\]/.test(says));

async function readOnce(d: Parameters<typeof runReader>[0]): Promise<Awaited<ReturnType<typeof runReader>> | 'lost'> {
  const latest = (await d.files.read(LATEST)) as LatestFile | null;
  if (!latest) throw new Error(`${LATEST} is missing`);
  const found = await d.files.readVersioned(TRAFFIC);
  const before = (found?.body ?? null) as TrafficFile | null;
  if (before && before.basedOn === latest.changedAt) return { outcome: 'same', unread: before.unread, unplaced: before.unplaced };
  if (before && before.basedOn > latest.changedAt) return { outcome: 'older', unread: before.unread, unplaced: before.unplaced };

  const factsKey = `live/${latest.signsFile}`;
  const facts = (await d.files.read(factsKey)) as SignFacts[] | null;
  if (!facts) throw new Error(`${factsKey} is missing`);
  const traffic = readTraffic(latest, facts, d.roads, d.now());
  const unread = new Set(latest.lit.filter(s => readMessage(s.lines).kind === 'unread').map(s => s.lines.join(' / ')));
  const written = await d.files.write(TRAFFIC, traffic, 'public, max-age=30', found?.version ?? null);
  if (!written) return 'lost';
  for (const message of [...unread].sort()) d.log({ unread: message });
  for (const line of diversionCodes(latest.lit)) d.log(line);
  return { outcome: 'written', unread: traffic.unread, unplaced: traffic.unplaced };
}
