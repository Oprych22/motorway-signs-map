import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { fill, movedTo, newestStates } from '../../scripts/roadworks.ts';
import { filesInZip } from '../../scripts/zip.ts';
import type { Change, Roadwork } from '../../src/roadworks/types.ts';

test('reads a zip, packed and as it is, and refuses half a one', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'zip-'));
  try {
    const bodies = [JSON.stringify({ a: 'x'.repeat(5000) }), '{"b":2}'];
    execFileSync('python3', ['-I', '-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('a.json', sys.argv[2], zipfile.ZIP_DEFLATED)
    z.writestr('b.json', sys.argv[3], zipfile.ZIP_STORED)`, `${folder}/t.zip`, ...bodies]);
    expect([...filesInZip(`${folder}/t.zip`)].map(String)).toEqual(bodies);
    writeFileSync(`${folder}/half.zip`, 'PK\x03\x04 and no more');
    expect(() => [...filesInZip(`${folder}/half.zip`)]).toThrow('no zip');
  } finally {
    rmSync(folder, { recursive: true });
  }
});

const work = (ref: string, more: Partial<Roadwork> = {}): Roadwork => ({
  ref, kind: 'lights', lat: 52.5, lon: -1.9, street: 'A', town: 'B', who: 'C', since: '2026-11-30T08:15:00.000Z', until: '2026-12-02', ...more,
});

test('the newest message of a permit counts, whatever the order; what cannot be read is counted', () => {
  const event = (number: number, state: string) => ({
    event_type: 'WORK_START', event_reference: number, event_time: `2026-11-30T09:00:0${number}Z`, object_reference: 'A', object_data: { work_status_ref: state },
  });
  const { states, read, unread } = newestStates([event(2, 'completed'), event(1, 'in_progress'), {}]);
  expect([states.get('A')!.version, read, unread]).toEqual([expect.stringMatching(/2$/), 3, 1]);
});

test('fills in every permit, the ended ones too, so that the months can come in any order', async () => {
  const stored = new Map<string, Change>();
  const put = vi.fn(async (change: Change) => {
    if ((stored.get(change.ref)?.version ?? '') >= change.version) return false;
    stored.set(change.ref, change);
    return true;
  });
  const month = (version: string, w: Roadwork | null) => new Map([['A', { ref: 'A', version, work: w }]]);
  expect(await fill({ put }, month('2026-12', null), new Date())).toEqual({ sent: 1, taken: 1 });
  expect(await fill({ put }, month('2026-11', work('A')), new Date())).toEqual({ sent: 1, taken: 0 });
  expect(stored.get('A')!.work).toBeNull();
});

test('moves an archive to today by whole days, from its last message and not from a start that somebody mistyped', () => {
  const states = new Map([['A', work('A')], ['typo', work('typo', { since: '2026-12-20T09:00:00.000Z' })], ['ended', null]].map(([ref, w]) =>
    [ref as string, { ref, version: `2026-11-30T${ref === 'ended' ? '17' : '09'}:00:00.000Z#000000000001`, work: w } as Change]));
  expect(movedTo(states, new Date('2026-12-22T18:00:00Z'))[0]).toMatchObject({ since: '2026-12-22T08:15:00.000Z', until: '2026-12-24' });
});
