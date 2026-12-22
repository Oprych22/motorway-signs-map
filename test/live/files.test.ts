import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { liveFiles } from '../../src/live/files.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const signs = parsePages(loadFixture());
const at = { checkedAt: '2026-12-15T14:55:00.000Z', changedAt: '2026-12-15T14:50:00.000Z', recorded: false };

test('the capture gives every sign its facts and the lit ones their words', () => {
  const { latest, facts } = liveFiles(signs, at);
  expect(facts).toHaveLength(3890);
  expect(latest.lit).toHaveLength(1032);
  expect(latest).toMatchObject(at);
  expect(latest.signsFile).toMatch(/^signs-[0-9a-f]{12}\.json$/);
  expect(Object.keys(facts[0]!).sort()).toEqual(['direction', 'id', 'lat', 'lon', 'place', 'road', 'size']);
});

test('the facts file name does not depend on the order of the signs', () => {
  expect(liveFiles([...signs].reverse(), at).latest.signsFile).toBe(liveFiles(signs, at).latest.signsFile);
});

test('a changed message keeps the name, a moved sign changes it', () => {
  const name = liveFiles(signs, at).latest.signsFile;
  const said = signs.map((s, i) => (i === 0 ? { ...s, lines: ['NEW WORDS'] } : s));
  const moved = signs.map((s, i) => (i === 0 ? { ...s, lat: s.lat + 0.001 } : s));
  expect(liveFiles(said, at).latest.signsFile).toBe(name);
  expect(liveFiles(moved, at).latest.signsFile).not.toBe(name);
});

test('latest.json gzipped stays under 20,000 bytes', () => {
  const size = gzipSync(JSON.stringify(liveFiles(signs, at).latest)).length;
  console.log(`latest.json gzipped: ${size} bytes`);
  expect(size).toBeLessThan(20_000);
});
