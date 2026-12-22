import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { simplify, stretchLines } from '../../scripts/build-stretches.ts';
import { loadNetwork } from '../../src/traffic/roads.ts';

const network = loadNetwork(new URL('../../data/network.json.gz', import.meta.url));

test('data/stretches.json has a line for every stretch of the network, and no other', () => {
  const file = JSON.parse(readFileSync(new URL('../../data/stretches.json', import.meta.url), 'utf8'));
  expect(file).toEqual(stretchLines(network));
  const ids = file.features.map((f: { properties: { id: string } }) => f.properties.id).sort();
  expect(ids).toEqual(network.stretches.map(s => s.id).sort());
});

test('lines are [lon, lat], 5 decimals, in the direction of travel', () => {
  const m6 = network.stretches.find(s => s.id === 'M6/southbound/J19-J18')!;
  const line = stretchLines(network).features.find(f => f.properties.id === m6.id)!.geometry.coordinates;
  expect(line[0]).toEqual([Number(m6.line[0]![1].toFixed(5)), Number(m6.line[0]![0].toFixed(5))]);
  expect(line.at(-1)).toEqual([Number(m6.line.at(-1)![1].toFixed(5)), Number(m6.line.at(-1)![0].toFixed(5))]);
});

test('simplify keeps the ends and drops points within 10 m of the line', () => {
  // About 1 km along a parallel, with a point 5 m off it and one 50 m off it.
  const line: [number, number][] = [[52, -1], [52.00004, -0.995], [52, -0.99], [52.00045, -0.9875], [52, -0.985]];
  expect(simplify(line, 0.01)).toEqual([[52, -1], [52, -0.99], [52.00045, -0.9875], [52, -0.985]]);
});
