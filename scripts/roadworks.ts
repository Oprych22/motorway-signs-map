/**
 * Street Manager's monthly archives (https://opendata.manage-roadworks.service.gov.uk/permit/2026/11.zip, out on the 1st of the next month).
 *
 *   npm run roadworks -- preview <zip>...                 the works at the end of the last one, moved to today, for the local page and the home preview
 *   npm run roadworks -- fill staging|production <zip>... puts the last state of every permit in the store, where nothing newer is known
 *
 * `fill` needs `aws login`. Give it every month from which works may still go on, in any order.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { names, REGION } from '../infra/config.ts';
import { inTurns } from '../src/issues/run.ts';
import { cellFiles } from '../src/roadworks/publish.ts';
import { matters, readMessage } from '../src/roadworks/read.ts';
import { dynamoRoadworks, type RoadworksStore } from '../src/roadworks/store.ts';
import type { Change, Roadwork, RoadworksIndex } from '../src/roadworks/types.ts';
import { nextDate } from '../src/uk.ts';
import { filesInZip } from './zip.ts';

/** The newest state of every permit, through the same code as the live messages. */
export function newestStates(messages: Iterable<unknown>): { states: Map<string, Change>; read: number; unread: number } {
  const states = new Map<string, Change>();
  let read = 0;
  let unread = 0;
  for (const message of messages) {
    read += 1;
    if (!matters(message)) continue;
    try {
      const change = readMessage(message);
      const before = states.get(change.ref);
      if (!before || before.version < change.version) states.set(change.ref, change);
    } catch {
      unread += 1;
    }
  }
  return { states, read, unread };
}

/**
 * Every permit, the ended ones too: their markers keep an older archive, or a message that comes late, from bringing the
 * start back. So the months can come in any order. About 200,000 small writes for a month: some minutes, and well under a dollar.
 */
export async function fill(store: Pick<RoadworksStore, 'put'>, states: Map<string, Change>, now: Date): Promise<{ sent: number; taken: number }> {
  let taken = 0;
  await inTurns([...states.values()], 50, async change => { if (await store.put(change, now)) taken += 1; });
  return { sent: states.size, taken };
}

/** The works as if the last message had come today: whole days on, so that the times of day stay. */
export function movedTo(states: Map<string, Change>, now: Date): Roadwork[] {
  // Not from when the works began: some of those are mistyped, a year ahead.
  const last = [...states.values()].reduce((newest, { version }) => (version > newest ? version : newest), '');
  const days = Math.floor((now.getTime() - Date.parse(last.split('#')[0]!)) / 86_400_000);
  return [...states.values()].flatMap(({ work }) => work ?? [])
    .map(work => ({ ...work, since: new Date(Date.parse(work.since) + days * 86_400_000).toISOString(), until: nextDate(work.until, days) }));
}

function* messagesIn(paths: string[]): Generator<unknown> {
  for (const path of paths) for (const file of filesInZip(path)) yield JSON.parse(file.toString('utf8'));
}

async function main([command, ...rest]: string[]): Promise<void> {
  const now = new Date();
  const paths = command === 'fill' ? rest.slice(1) : rest;
  const environment = rest[0];
  if (!['preview', 'fill'].includes(command ?? '') || paths.length === 0 || (command === 'fill' && environment !== 'staging' && environment !== 'production')) {
    throw new Error('usage: npm run roadworks -- preview <zip>... | fill staging|production <zip>...');
  }
  const { states, read, unread } = newestStates(messagesIn(paths));
  console.log(`${read} messages, ${unread} unread, ${[...states.values()].filter(({ work }) => work).length} works going on`);
  if (command === 'fill') {
    const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
    const { sent, taken } = await fill(dynamoRoadworks(db, names(environment as 'staging').roadworksTable), states, now);
    console.log(`${sent} sent to ${environment}, ${taken} taken; of the others something newer is known`);
    return;
  }
  const folder = new URL('../.local/live/roadworks/', import.meta.url);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const files = cellFiles(movedTo(states, now), now);
  for (const [cell, file] of files) writeFileSync(new URL(`${cell}.json`, folder), JSON.stringify(file));
  const index: RoadworksIndex = { generatedAt: '@now@', heardAt: '@now@', cells: Object.fromEntries([...files].map(([cell, { hash }]) => [cell, hash])) };
  writeFileSync(new URL('recorded.json', folder), JSON.stringify(index));
  const sizes = [...files.values()].map(file => file.works.length);
  console.log(`${files.size} cells, ${sizes.reduce((a, b) => a + b, 0)} works, at most ${Math.max(...sizes)} in one`);
}

if (process.argv[1] === import.meta.filename) await main(process.argv.slice(2));
