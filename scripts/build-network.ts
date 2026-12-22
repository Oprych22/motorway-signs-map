/**
 * Build the motorway network from an OpenStreetMap extract (tools/roads) and a capture of the signs.
 * Writes data/network.json.gz, and data/network-gaps.md with what is missing or looks odd.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { checkNetwork } from '../src/network/check.ts';
import { findMissingMovements, type Movement } from '../src/network/movements.ts';
import { isJunction, parseDirection, parsePlace } from '../src/network/place.ts';
import { buildNetwork } from '../src/network/trace.ts';
import type { Extract, Network } from '../src/network/types.ts';
import { findShared, findUncovered, type Uncovered } from '../src/network/uncovered.ts';
import { parsePages } from '../src/signs/parse.ts';
import { indexRoads } from '../src/traffic/roads.ts';
import type { Sign } from '../src/signs/types.ts';

const USAGE = 'Usage: npx tsx scripts/build-network.ts --extract <network-extract.json> [--signs <pages.json.gz>]';
const path = (name: string): string => fileURLToPath(new URL(`../${name}`, import.meta.url));

export function parseOptions(args: string[]): { extract: string; signs: string } {
  const { values } = parseArgs({ args, options: { extract: { type: 'string' }, signs: { type: 'string' } } });
  if (!values.extract) throw new Error(USAGE);
  return { extract: values.extract, signs: values.signs ?? path('test/fixtures/signs-2026-12-15.json.gz') };
}

/** Junctions that National Highways' signs number otherwise than the map: by node id, what the map has and what signs say. */
const CORRECTIONS: Record<string, { map: string; signs: string }> = {
  // The A14's eastbound exit for Bar Hill. Westbound the map has 24A and 24B, as all signs do in both directions.
  5919983986: { map: '24', signs: '24B' },
};

/** Fails when the map has changed there, so that a correction is looked at again and not applied blindly. */
export function correctJunctions(junctions: Extract['junctions']): Extract['junctions'] {
  const right = { ...junctions };
  for (const [node, { map, signs }] of Object.entries(CORRECTIONS)) {
    if (!(node in right)) continue;
    if (right[node] !== map) throw new Error(`Junction node ${node} is "${right[node]}" on the map now, not "${map}": look at CORRECTIONS`);
    right[node] = signs;
  }
  return right;
}

/** Node writes no time into the gzip header, so the same network always gives the same bytes. */
export const packNetwork = (network: Network): Buffer => gzipSync(JSON.stringify(network), { level: 9 });

/** The stretches signs name with a road, not a junction, at one end. */
function otherEnds(network: Network, signs: Sign[]): { covered: string[]; missing: string[] } {
  const ids = new Set(network.stretches.map(s => s.id));
  const named = new Set(signs.flatMap(sign => {
    const p = parsePlace(sign.place);
    return p && !(isJunction(p.from) && isJunction(p.to)) ? [`${p.road}/${p.direction}/${p.from}-${p.to}`] : [];
  }));
  const all = [...named].sort();
  return { covered: all.filter(id => ids.has(id)), missing: all.filter(id => !ids.has(id)) };
}

/** Shorter pieces are only counted. */
const LISTED_KM = 1;

/** A point to about 100 m, enough to find it on a map. */
const near = (p: [number, number]): string => p.map(x => x.toFixed(3)).join(', ');

function describeUncovered(pieces: Uncovered[]): string {
  const sum = (list: Uncovered[]) => list.reduce((km, p) => km + p.km, 0).toFixed(1);
  const long = pieces.filter(p => p.km >= LISTED_KM);
  const short = Map.groupBy(pieces.filter(p => p.km < LISTED_KM), p => p.road);
  return `## Motorway in no stretch

On the map as motorway, but no stretch runs over it: ${sum(pieces)} km in ${pieces.length} pieces, both directions counted.
The usual reasons:

- The road goes on after its last junction, and neither signs nor a motorway it joins give that end a name.
- The road has no junction numbers on the map, such as the A329(M), and does not join two other motorways.
- It is a second way through a junction, a side road or a roundabout.

Pieces of ${LISTED_KM} km and more, with where they begin and end (latitude, longitude):

${long.map(p => `- ${p.road}: ${p.km.toFixed(1)} km, from ${near(p.from)} to ${near(p.to)}`).join('\n') || 'None.'}

Shorter pieces, added up:

${[...short].sort(([a], [b]) => (a < b ? -1 : 1)).map(([road, list]) => `- ${road}: ${sum(list)} km in ${list.length}`).join('\n') || 'None.'}
`;
}

function describeMovements(movements: Movement[]): string {
  return `## Movements with no link (${movements.length})

Turns from one motorway to another that can be driven over slip roads and roundabouts that are motorway, but
that no \`next\` list has. \`src/network/movements.ts\` finds them by driving over the map, apart from the
code that makes the links. A link must start within 3 km of the end of the stretch before it. Where two
motorways share road, or a motorway's first kilometres are in no stretch, the next start is further away.
Not listed: ways that lead straight back to the road just left, and exits right where a road's first stretch begins.

${movements.map(m => `- ${m.from} to ${m.to}: leaves at ${near(m.leavesAt)}, starts ${m.startsAway.toFixed(1)} km away`).join('\n') || 'None.'}
`;
}

/** What can only be told with the map extract at hand. It names the network file that it belongs to. */
export function describeLeftOut(packed: Buffer, movements: Movement[], uncovered: Uncovered[]): string {
  return `
The rest was worked out from the map, for the network.json.gz with sha256
${createHash('sha256').update(packed).digest('hex')}.

${describeMovements(movements)}
${describeUncovered(uncovered)}`;
}

/** Roads whose direction words no sign gives. */
function namedByCompass(network: Network, signs: Sign[]): string[] {
  const said = new Set(signs.map(s => (parsePlace(s.place) ?? parseDirection(s.place))?.road));
  const roads = Map.groupBy(network.stretches.filter(s => !said.has(s.road)), s => s.road);
  return [...roads].map(([road, list]) => `${road}: ${[...new Set(list.map(s => s.direction))].sort().join(' and ')}`).sort();
}

/** Signs whose trouble cannot be drawn, because they stand on no stretch. */
function signsOnNoStretch(network: Network, signs: Sign[]): { notMotorway: number; notInNetwork: number } {
  const roads = indexRoads(network);
  let notMotorway = 0;
  let notInNetwork = 0;
  for (const sign of signs) {
    if (!parsePlace(sign.place)) notMotorway++;
    else if (!roads.place(sign)) notInNetwork++;
  }
  return { notMotorway, notInNetwork };
}

export function describeGaps(network: Network, signs: Sign[]): string {
  const { named, covered, gaps, suspicious, unread } = checkNetwork(network, signs);
  const others = otherEnds(network, signs);
  const off = signsOnNoStretch(network, signs);
  const list = (lines: string[]) => (lines.length ? lines.map(l => `- ${l}`).join('\n') : 'None.');
  return `# Gaps in the motorway network

Written by \`scripts/build-network.ts\`; do not edit by hand. Map data of ${network.osmDate}.
Derived from OpenStreetMap, (c) OpenStreetMap contributors, ODbL.

- Stretches in the network: ${network.stretches.length}
- Named by signs as between two junctions: ${named}
- Of those, covered: ${covered}

## Named by signs, not in the network (${gaps.length})

${list(gaps)}

"Split on the map" means that the road is there, in two or more stretches.

## Signs between two places that could not be read (${unread.length})

${list(unread)}

## Direction words from the compass

No sign names these roads, so their words go by the line of the road. They may differ from National Highways' own.

${list(namedByCompass(network, signs))}

## Suspicious lengths (${suspicious.length})

Longer than 35 km, or more than 25% and 2 km different from the opposite direction. A stretch runs from
the point where traffic leaves at one junction to the point where it leaves at the next. Those points lie
before the junction, so on opposite sides of it for the two directions. At a large interchange they are
2 to 3 km apart, which is a lot on a short stretch. Where the map has the number in one direction only,
the other direction uses the point right opposite, so there the distance is 0.0 km.

${list(suspicious)}

## Signs on no stretch (${off.notMotorway + off.notInNetwork} of ${signs.length})

They still show as boards and lights, but trouble they report cannot be drawn on a stretch.

- Not on a main carriageway between two places (A roads without junction numbers, slip roads, unread places): ${off.notMotorway}
- On a place the network does not have: ${off.notInNetwork}

## Ends named after a road (${others.covered.length} of ${others.covered.length + others.missing.length} covered)

Signs name these with a road at one end, such as "between M6 Toll and J3". The network has such a name only
where a motorway begins or ends, not for a place between two junctions. Not covered:

${list(others.missing)}

## Stretches that share road

Both run over the same road for this far, so one closure can matter to both.

${list(findShared(network).map(s => `${s.ids.join(' and ')}: ${s.km.toFixed(2)} km`))}

## Not in the network by design

- Links to another motorway only follow motorway slip roads. Where traffic has to use a roundabout that is
  not itself motorway, as between the A1(M) and the M25, there is no link.
- Roads between two pieces of motorway, such as the A282 at Dartford between the M25's J2 and J30.
- Scotland and Wales: the map file is of England.
`;
}

function main(): void {
  const options = parseOptions(process.argv.slice(2));
  const raw = JSON.parse(readFileSync(options.extract, 'utf8')) as Extract;
  const extract = { ...raw, junctions: correctJunctions(raw.junctions) };
  const signs = parsePages(JSON.parse(gunzipSync(readFileSync(options.signs)).toString('utf8')) as unknown[]);
  const network = buildNetwork(extract, signs);
  const packed = packNetwork(network);
  writeFileSync(path('data/network.json.gz'), packed);
  const movements = findMissingMovements(extract, network);
  writeFileSync(path('data/network-gaps.md'), 
    describeGaps(network, signs) + describeLeftOut(packed, movements, findUncovered(extract, network)));
  const { named, covered, gaps, suspicious } = checkNetwork(network, signs);
  console.log(`${network.stretches.length} stretches, ${(packed.length / 1024).toFixed(0)} KB gzipped`);
  console.log(`Covered ${covered} of ${named} named by signs, ${gaps.length} gaps, ${suspicious.length} suspicious, ${movements.length} movements with no link`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
