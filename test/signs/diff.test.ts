import { expect, test } from 'vitest';
import { changedSigns, contentHash } from '../../src/signs/diff.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const pages = loadFixture();
const signs = parsePages(pages);
const byId = (list: typeof signs) => new Map(list.map(s => [s.id, s]));

test('hash ignores publicationTime and input order', () => {
  const later = structuredClone(pages) as any[];
  for (const page of later) page.D2Payload.publicationTime = '2026-12-15T15:00:00.00Z';
  expect(contentHash(parsePages(later))).toBe(contentHash(signs));
  expect(contentHash([...signs].reverse())).toBe(contentHash(signs));
  expect(contentHash(signs)).toMatch(/^[0-9a-f]{64}$/);
});

test('hash does not depend on the order of a sign\'s fields', () => {
  const shuffled = signs.map(s => Object.fromEntries(Object.entries(s).reverse()) as unknown as typeof s);
  expect(contentHash(shuffled)).toBe(contentHash(signs));
});

test('hash changes when one line changes', () => {
  const edited = structuredClone(signs);
  edited.find(s => s.id === 'M5/8444B')!.lines[0] = 'M49 HGVS';
  expect(contentHash(edited)).not.toBe(contentHash(signs));
});

test('changedSigns finds one edited, one new and one removed sign', () => {
  const [edited, removed, added] = [signs[10]!, signs[20]!, signs[30]!];
  const before = byId(signs.filter(s => s !== added));
  const after = signs.filter(s => s !== removed).map(s => (s === edited ? { ...s, lines: ['NEW'] } : s));
  expect(changedSigns(before, after)).toEqual({ put: [{ ...edited, lines: ['NEW'] }, added], removed: [removed.id] });
});

test('changedSigns finds nothing for equal input', () => {
  expect(changedSigns(byId(structuredClone(signs)), signs)).toEqual({ put: [], removed: [] });
});
