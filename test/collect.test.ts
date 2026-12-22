import { beforeEach, expect, test } from 'vitest';
import { collect, type LivePublisher } from '../src/collect.ts';
import { parsePages } from '../src/signs/parse.ts';
import { loadFixture } from './fixtures/load.ts';
import { memoryStores } from './fixtures/stores.ts';

const pages = loadFixture();
const START = new Date('2026-12-15T14:55:00Z');
const later = (minutes: number) => new Date(START.getTime() + minutes * 60_000);

/** The same capture cut down to its first `count` signs. */
function only(count: number): unknown[] {
  const keep = new Set(parsePages(pages).slice(0, count).map(s => s.id));
  const copy = structuredClone(pages) as any[];
  for (const page of copy) page.D2Payload.vmsControllerStatus = page.D2Payload.vmsControllerStatus
    .filter((r: any) => keep.has(r.vmsStatus[0].vmsStatus.vmsStatusExtensionG.externalIdentifier));
  return copy;
}

/** The same capture with one sign saying something else. */
function edited(words: string): unknown[] {
  const copy = structuredClone(pages) as any[];
  const status = copy[0].D2Payload.vmsControllerStatus[0].vmsStatus[0].vmsStatus;
  status.vmsMessage[0].vmsMessage.displayAreaSettings[0].displayAreaSettings.vmsTextDisplay.textLine[0].textLine.textLine = words;
  return copy;
}

const runLive = (snapshot: unknown[], at: Date) => run(snapshot, at, stores.publisher);

let stores: ReturnType<typeof memoryStores>;
beforeEach(() => { stores = memoryStores(); });

const run = (snapshot: unknown[], at: Date, live?: LivePublisher) =>
  collect({ source: { fetchPages: async () => snapshot }, raw: stores.raw, state: stores.state, now: () => at, live });

test('first run saves raw, stores every sign, then writes meta', async () => {
  expect(await run(pages, START)).toEqual({ outcome: 'changed', signCount: 3890, changed: 3890, minutesSinceChange: 0 });
  expect(stores.log).toEqual(['save', 'readAll', 'apply +3890 -0', 'writeMeta']);
  expect(stores.signs.size).toBe(3890);
  expect(stores.meta()).toMatchObject({ signCount: 3890, changedAt: START.toISOString() });
});

test('same snapshot five minutes later changes nothing', async () => {
  await run(pages, START);
  stores.log.length = 0;
  expect(await run(pages, later(5))).toEqual({ outcome: 'unchanged', signCount: 3890, changed: 0, minutesSinceChange: 5 });
  expect(stores.log.filter(line => !line.startsWith('checked'))).toEqual([]);
});

test('one edited sign writes one sign', async () => {
  await run(pages, START);
  expect(await run(edited('NEW WORDS'), later(1))).toMatchObject({ outcome: 'changed', changed: 1, minutesSinceChange: 0 });
  expect(stores.signs.get('M5/8444B')!.lines[0]).toBe('NEW WORDS');
  expect(stores.meta()!.changedAt).toBe(later(1).toISOString());
});

test('a removed sign counts as a change', async () => {
  await run(pages, START);
  expect(await run(only(3889), later(1))).toMatchObject({ outcome: 'changed', changed: 1, signCount: 3889 });
  expect(stores.signs.size).toBe(3889);
});

test('short snapshot is rejected: kept aside, state untouched, however long it lasts', async () => {
  await run(pages, START);
  stores.log.length = 0;
  for (const minutes of [1, 11, 60])
    await expect(run(only(3000), later(minutes))).rejects.toThrow(/too few signs/);
  expect(stores.log).toEqual(['saveRejected', 'saveRejected', 'saveRejected']);
  expect(stores.signs.size).toBe(3890);
});

test('a snapshot that lost its last page is rejected', async () => {
  await run(pages, START);
  await expect(run(pages.slice(0, 4), later(1))).rejects.toThrow(/too few signs/);
  expect(stores.signs.size).toBe(3890);
  expect(await run(pages, later(2))).toMatchObject({ outcome: 'unchanged', minutesSinceChange: 2 });
});

test('a smaller drop is believed once it has lasted 10 minutes', async () => {
  await run(pages, START);
  for (const minutes of [1, 2, 10])
    await expect(run(only(3600), later(minutes))).rejects.toThrow(/too few signs/);
  expect(await run(only(3600), later(11))).toMatchObject({ outcome: 'changed', signCount: 3600, changed: 290 });
  expect(await run(only(3600), later(12))).toMatchObject({ outcome: 'unchanged' });
});

test('a good snapshot in between starts the 10 minutes again', async () => {
  await run(pages, START);
  await expect(run(only(3600), later(1))).rejects.toThrow(/too few signs/);
  await run(pages, later(5));
  await expect(run(only(3600), later(12))).rejects.toThrow(/too few signs/);
});

test('a handful of signs going away is believed at once', async () => {
  await run(pages, START);
  expect(await run(only(3850), later(1))).toMatchObject({ outcome: 'changed', changed: 40 });
});

test('a snapshot that cannot be read is kept aside, so its history is not lost', async () => {
  await run(pages, START);
  stores.log.length = 0;
  const broken = structuredClone(pages) as any[];
  delete broken[0].D2Payload.vmsControllerStatus[0].vmsStatus[0].vmsStatus.vmsStatusExtensionG.vmsLocation;
  await expect(run(broken, later(1))).rejects.toThrow(/M5\/8444B/);
  expect(stores.log).toEqual(['saveRejected']);
});

/** Let one `apply` write only the first sign, then die. */
function crashDuringNextApply() {
  const apply = stores.state.apply.bind(stores.state);
  stores.state.apply = async c => {
    stores.state.apply = apply;
    await apply({ put: c.put.slice(0, 1), removed: [] });
    throw new Error('died');
  };
}

test('crash repair: the next run with the same snapshot finishes the job', async () => {
  crashDuringNextApply();
  await expect(run(pages, START)).rejects.toThrow('died');
  expect(stores.meta()).toBeNull();
  stores.log.length = 0;
  expect(await run(pages, later(1))).toMatchObject({ outcome: 'changed', changed: 3889 });
  expect(stores.log.slice(-2)).toEqual(['apply +3889 -0', 'writeMeta']);
  expect([...stores.signs.values()]).toHaveLength(3890);
});

test('crash repair: also when the next snapshot is back to what it was before the crash', async () => {
  await run(pages, START);
  crashDuringNextApply();
  await expect(run(edited('HALF WRITTEN'), later(1))).rejects.toThrow('died');
  await run(pages, later(2));
  expect(stores.signs.get('M5/8444B')!.lines[0]).toBe('M48 HGVS');
});

test('after a crash the size guard still knows the last good count', async () => {
  await run(pages, START);
  crashDuringNextApply();
  await expect(run(edited('HALF WRITTEN'), later(1))).rejects.toThrow('died');
  await expect(run(only(3000), later(2))).rejects.toThrow(/too few signs/);
});

test('a changed run publishes after the state is written, with changedAt now', async () => {
  await runLive(pages, START);
  expect(stores.log).toEqual(['save', 'readAll', 'apply +3890 -0', 'writeMeta', 'publish']);
  expect(stores.published[0]).toMatchObject({ checkedAt: START.toISOString(), changedAt: START.toISOString() });
  expect(stores.published[0]!.signs).toHaveLength(3890);
});

test('an unchanged run publishes with changedAt from the stored meta', async () => {
  await runLive(pages, START);
  await runLive(pages, later(5));
  expect(stores.published).toHaveLength(2);
  expect(stores.published[1]).toMatchObject({ checkedAt: later(5).toISOString(), changedAt: START.toISOString() });
});

test('a refused snapshot publishes nothing', async () => {
  await runLive(pages, START);
  await expect(runLive(only(100), later(1))).rejects.toThrow(/too few/);
  expect(stores.published).toHaveLength(1);
});

test('a failed publish fails the run after the state is safe, and the next run publishes', async () => {
  stores.live.failing = true;
  await expect(runLive(pages, START)).rejects.toThrow('publish failed');
  expect(stores.signs.size).toBe(3890);
  expect(stores.meta()).toMatchObject({ changedAt: START.toISOString() });
  stores.live.failing = false;
  stores.log.length = 0;
  expect(await runLive(pages, later(1))).toMatchObject({ outcome: 'unchanged', changed: 0 });
  expect(stores.log).toEqual(['publish', `checked ${later(1).toISOString()}`]);
  expect(stores.published[0]).toMatchObject({ changedAt: START.toISOString() });
});

const checks = () => stores.log.filter(line => line.startsWith('checked'));

test('an unchanged snapshot is recorded as a check', async () => {
  await run(pages, START);
  await run(pages, later(5));
  expect(checks()).toEqual([`checked ${later(5).toISOString()}`]);
});

test('a changed snapshot is not recorded as a check: its own file says so', async () => {
  await run(pages, START);
  await run(edited('NEW WORDS'), later(1));
  expect(checks()).toEqual([]);
});

test('a refused snapshot is not recorded as a check', async () => {
  await run(pages, START);
  await expect(run(only(3000), later(1))).rejects.toThrow(/too few signs/);
  expect(checks()).toEqual([]);
});

test('a check that cannot be written is logged and does not fail the run', async () => {
  await runLive(pages, START);
  stores.checks.failing = true;
  const lines: object[] = [];
  const result = await collect({
    source: { fetchPages: async () => pages }, raw: stores.raw, state: stores.state, now: () => later(1), live: stores.publisher,
    log: line => lines.push(line),
  });
  expect(result.outcome).toBe('unchanged');
  expect(stores.published).toHaveLength(2);
  expect(lines).toEqual([{ check: 'no check written' }]);
});
