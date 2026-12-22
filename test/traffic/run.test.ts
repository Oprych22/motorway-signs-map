import { beforeAll, describe, expect, test } from 'vitest';
import { liveFiles, type LatestFile, type SignFacts } from '../../src/live/files.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { indexRoads, loadNetwork, type RoadIndex } from '../../src/traffic/roads.ts';
import { runReader, type LiveFiles } from '../../src/traffic/run.ts';
import type { TrafficFile } from '../../src/traffic/types.ts';
import { loadFixture } from '../fixtures/load.ts';

let roads: RoadIndex;
let latest: LatestFile;
let facts: SignFacts[];
beforeAll(() => {
  roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
  ({ latest, facts } = liveFiles(parsePages(loadFixture()), { checkedAt: '2026-12-15T14:55:00Z', changedAt: '2026-12-15T14:54:00Z', recorded: true }));
});

/**
 * Live files in memory, with what was written. Each write makes a new version, as S3's ETag; a conditional write to a
 * version that is no longer there is refused, as S3 answers 412. `meanwhile` runs after a versioned read, as another reader.
 */
function memory(files: Record<string, unknown>, meanwhile = (): void => undefined) {
  const writes: { key: string; body: unknown; cacheControl: string; ifVersion?: string | null | undefined }[] = [];
  const versions = new Map<string, number>(Object.keys(files).map(key => [key, 1]));
  const version = (key: string): string | null => (key in files ? `v${versions.get(key)}` : null);
  const put = (key: string, body: unknown): void => { files[key] = body; versions.set(key, (versions.get(key) ?? 0) + 1); };
  const store: LiveFiles = {
    read: async key => files[key] ?? null,
    readVersioned: async key => {
      const found = key in files ? { body: files[key], version: version(key)! } : null;
      meanwhile();
      return found;
    },
    write: async (key, body, cacheControl, ifVersion) => {
      if (ifVersion !== undefined && version(key) !== ifVersion) return false;
      writes.push({ key, body, cacheControl, ifVersion });
      put(key, body);
      return true;
    },
  };
  return { store, writes, put };
}

const run = (files: Record<string, unknown>, meanwhile?: (put: (key: string, body: unknown) => void) => void) => {
  const m: ReturnType<typeof memory> = memory(files, () => meanwhile?.(m.put));
  const logs: object[] = [];
  const done = runReader({ files: m.store, roads, now: () => new Date('2026-12-15T14:55:10Z'), log: l => logs.push(l) });
  return { done, writes: m.writes, logs };
};

describe('runReader', () => {
  test('with no traffic.json yet, it writes one based on latest.changedAt', async () => {
    const { done, writes } = run({ 'live/latest.json': latest, [`live/${latest.signsFile}`]: facts });
    expect(await done).toMatchObject({ outcome: 'written', unread: 9 });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ key: 'live/traffic.json', cacheControl: 'public, max-age=30' });
    expect((writes[0]!.body as TrafficFile).basedOn).toBe(latest.changedAt);
  });

  test('the same changedAt is not read again', async () => {
    const { done, writes } = run({ 'live/latest.json': latest, 'live/traffic.json': { basedOn: latest.changedAt, unread: 9, unplaced: 66 } });
    expect(await done).toMatchObject({ outcome: 'same' });
    expect(writes).toEqual([]);
  });

  test('a newer traffic.json is never overwritten by an older latest.json', async () => {
    const { done, writes } = run({
      'live/latest.json': latest, [`live/${latest.signsFile}`]: facts,
      'live/traffic.json': { basedOn: '2026-12-15T14:59:00Z', unread: 0, unplaced: 0 },
    });
    expect(await done).toMatchObject({ outcome: 'older' });
    expect(writes).toEqual([]);
  });

  test('it writes only over the version of traffic.json it read, or only where there is none', async () => {
    const first = run({ 'live/latest.json': latest, [`live/${latest.signsFile}`]: facts });
    await first.done;
    expect(first.writes[0]!.ifVersion).toBeNull();
    const second = run({
      'live/latest.json': latest, [`live/${latest.signsFile}`]: facts,
      'live/traffic.json': { basedOn: '2026-12-15T14:50:00Z', unread: 0, unplaced: 0 },
    });
    await second.done;
    expect(second.writes[0]!.ifVersion).toBe('v1');
  });

  test('a picture another reader wrote while this one worked is not overwritten', async () => {
    const newer = { basedOn: '2026-12-15T14:59:00Z', unread: 0, unplaced: 0 };
    for (const before of [{}, { 'live/traffic.json': { basedOn: '2026-12-15T14:50:00Z', unread: 0, unplaced: 0 } }]) {
      const files: Record<string, unknown> = { 'live/latest.json': latest, [`live/${latest.signsFile}`]: facts, ...before };
      const { done, writes } = run(files, put => put('live/traffic.json', newer));
      expect(await done).toMatchObject({ outcome: 'older' });
      expect(writes).toEqual([]);
      expect(files['live/traffic.json']).toBe(newer);
    }
  });

  test('when an older picture was written meanwhile, it reads again and writes its newer one over it', async () => {
    const older = { basedOn: '2026-12-15T14:40:00Z', unread: 0, unplaced: 0 };
    let once = false;
    const files: Record<string, unknown> = { 'live/latest.json': latest, [`live/${latest.signsFile}`]: facts };
    const { done, writes } = run(files, put => { if (!once) { once = true; put('live/traffic.json', older); } });
    expect(await done).toMatchObject({ outcome: 'written' });
    expect(writes).toHaveLength(1);
    expect((files['live/traffic.json'] as TrafficFile).basedOn).toBe(latest.changedAt);
  });

  test('a missing facts file throws, so the queue tries again', async () => {
    await expect(run({ 'live/latest.json': latest }).done).rejects.toThrow(/signs-/);
  });

  test('a missing latest.json throws', async () => {
    await expect(run({}).done).rejects.toThrow(/latest\.json/);
  });

  test('each distinct unread message is logged once', async () => {
    const { done, logs } = run({ 'live/latest.json': latest, [`live/${latest.signsFile}`]: facts });
    await done;
    const unread = logs.flatMap(l => ('unread' in l ? [(l as { unread: string }).unread] : []));
    expect(unread.length).toBeGreaterThan(0);
    expect(new Set(unread).size).toBe(unread.length);
    expect(unread).toContain('[hcd6]');
  });

  test('a sign that gives a diversion its symbol is logged with its code', async () => {
    const said = (id: string, lines: string[]) => ({ ...latest.lit[0]!, id, lines });
    const lit = [said('M6/7756A', ['Diversion', 'follow', '[hc83]']), said('A', ['DIVERSION', 'AHEAD']), said('B', ['[hcd6]'])];
    const { done, logs } = run({ 'live/latest.json': { ...latest, lit }, [`live/${latest.signsFile}`]: facts });
    await done;
    expect(logs.filter(l => 'diversion' in l)).toEqual([{ diversion: 'M6/7756A', says: 'Diversion / follow / [hc83]' }]);
  });
});
