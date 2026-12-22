/**
 * Makes the live files for the local page and the home preview from the saved capture: the signs file, and two
 * recordings that take turns as latest.json, so that boards change. The second is an edited copy, like staging's.
 * Each recording has its traffic picture beside it, read as the traffic reader would, to take turns as traffic.json,
 * and the issues the issues reader would write from the saved closures, floods and weather (the same for both).
 * The place is git-ignored and outside web/dist: a recording must not reach a real build.
 *
 * Usage: npm run recorded-signs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { savedIssues } from '../e2e/recording.ts';
import { liveFiles } from '../src/live/files.ts';
import { parsePages } from '../src/signs/parse.ts';
import type { Sign } from '../src/signs/types.ts';
import { readTraffic } from '../src/traffic/read.ts';
import { indexRoads, loadNetwork } from '../src/traffic/roads.ts';

const capture = new URL('../test/fixtures/signs-2026-12-15.json.gz', import.meta.url);
const folder = new URL('../.local/live/', import.meta.url);

const signs = parsePages(JSON.parse(gunzipSync(readFileSync(capture)).toString('utf8')) as unknown[]);
const lit = signs.filter(sign => sign.lines.length > 0);
const newest = lit.filter(sign => sign.type !== 'travelTime').sort((a, b) => b.setAt.localeCompare(a.setAt)).slice(0, 20);

/** Which signs differ in the second recording, all over England: others' words, dark, or newly lit. */
const every = (list: Sign[], n: number): Set<string> => new Set(list.filter((_, i) => i % n === 0).map(sign => sign.id));
const otherWords = new Set([...every(lit, 40), ...every(newest, 4)]); // the newest are what the list shows first
const goesDark = every(lit.filter(sign => !otherWords.has(sign.id)), 70);
const lightsUp = every(signs.filter(sign => sign.lines.length === 0), 200);

/** Real words from another sign of the same size. */
function wordsFor(sign: Sign): Pick<Sign, 'type' | 'lines' | 'setAt'> {
  const said = sign.lines.join();
  const alike = lit.filter(other => other.size === sign.size && other.lines.join() !== said && other.type === 'instructionOrMessage');
  const from = alike[signs.indexOf(sign) % alike.length] ?? lit[0]!;
  return { type: from.type, lines: from.lines, setAt: sign.setAt };
}

const second = signs.map(sign => {
  if (goesDark.has(sign.id)) return { ...sign, lines: [] };
  return otherWords.has(sign.id) || lightsUp.has(sign.id) ? { ...sign, ...wordsFor(sign) } : sign;
});

const roads = indexRoads(loadNetwork(new URL('../data/network.json.gz', import.meta.url)));

mkdirSync(folder, { recursive: true });
for (const [i, recording] of [signs, second].entries()) {
  // @now@ is filled in when a recording is served: tools/home-preview/replay.sh, and web/vite.config.ts.
  const { latest, facts } = liveFiles(recording, { checkedAt: '@now@', changedAt: '@now@', recorded: true });
  writeFileSync(new URL(latest.signsFile, folder), JSON.stringify(facts));
  writeFileSync(new URL(`recording-${i}.json`, folder), JSON.stringify(latest));
  const traffic = { ...readTraffic(latest, facts, roads, new Date()), readAt: '@now@' };
  writeFileSync(new URL(`traffic-${i}.json`, folder), JSON.stringify(traffic));
  console.log(`${latest.signsFile}: ${facts.length} signs, ${latest.lit.length} lit, ${traffic.holdUps.length} hold-ups`);
}
console.log(`${otherWords.size} change, ${goesDark.size} go dark, ${lightsUp.size} light up`);

// The issues of one evening, when the saved weather is fresh and overnight closures are in force; read and
// generated times are @now@, as above.
const issues = savedIssues();
const recordedIssues = {
  ...issues,
  generatedAt: '@now@',
  sources: Object.fromEntries(Object.entries(issues.sources).map(([name, s]) => [name, { ...s, readAt: '@now@', late: false }])),
};
for (const i of [0, 1]) writeFileSync(new URL(`issues-${i}.json`, folder), JSON.stringify(recordedIssues));
console.log(`issues: ${issues.stretches.length} stretches, ${issues.counts.closed} closed, ${issues.unplaced} unplaced`);
