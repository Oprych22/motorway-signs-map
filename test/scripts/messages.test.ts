import { expect, test } from 'vitest';
import { summariseMessages } from '../../scripts/messages.ts';
import { liveFiles } from '../../src/live/files.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

const { latest } = liveFiles(parsePages(loadFixture()), { checkedAt: 'c', changedAt: 'x', recorded: false });

test('every lit sign is counted under one kind, most first', () => {
  const summary = summariseMessages(latest);
  expect(summary.reduce((sum, k) => sum + k.count, 0)).toBe(latest.lit.length);
  expect(summary.map(k => k.count)).toEqual(summary.map(k => k.count).sort((a, b) => b - a));
  expect(summary[0]!.kind).toBe('journeyTime');
});

test('unread examples are distinct messages, each with its count', () => {
  const unread = summariseMessages(latest).find(k => k.kind === 'unread')!;
  expect(new Set(unread.examples).size).toBe(unread.examples.length);
  expect(unread.examples).toContain('6 x [hcd6]');
});
