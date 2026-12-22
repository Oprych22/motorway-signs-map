import { describe, expect, test, vi } from 'vitest';
import { collectSource } from '../../src/events/collect.ts';
import type { EventStore, Freshness, RoadEvent, SourceDefinition, SourceName } from '../../src/events/types.ts';

const ev = (id: string, title = 't'): RoadEvent => ({
  source: 'floods', id, kind: 'flood', title, place: 'p', status: null, start: null, end: null, line: [[51, -1]],
});
const NOW = new Date('2026-12-15T14:55:00Z');

function setup(opts: { before?: RoadEvent[]; parse?: SourceDefinition['parse']; check?: SourceDefinition['check']; minEvents?: number; keepGoneMs?: number } = {}) {
  const calls: string[] = [];
  const stored = new Map((opts.before ?? []).map(e => [e.id, e]));
  const applied: { put: RoadEvent[]; removed: string[]; seenAt: string }[] = [];
  const fresh: Freshness[] = [];
  const events: EventStore = {
    readEvents: vi.fn(async (_s: SourceName) => { calls.push('read'); return new Map(stored); }),
    apply: vi.fn(async (_s, c) => { calls.push('apply'); applied.push(c); }),
    writeFreshness: vi.fn(async f => { calls.push('fresh'); fresh.push(f); }),
    readFreshness: vi.fn(async () => null),
  };
  const saveRaw = vi.fn(async () => { calls.push('raw'); return 'raw/floods/k.json.gz'; });
  const definition: SourceDefinition = {
    name: 'floods', minEvents: opts.minEvents ?? 0,
    parse: opts.parse === undefined ? () => [] : opts.parse,
    check: opts.check,
    ...(opts.keepGoneMs === undefined ? {} : { keepGoneMs: opts.keepGoneMs }),
  };
  const run = () => collectSource({
    definition, source: { fetchPages: async () => [{ page: 1 }] }, saveRaw, events, now: () => NOW,
  });
  return { run, calls, applied, fresh, saveRaw, events };
}

test('keeps raw, then events, then freshness', async () => {
  const s = setup({ parse: () => [ev('a')] });
  await s.run();
  expect(s.calls).toEqual(['raw', 'read', 'apply', 'fresh']);
  expect(s.fresh).toEqual([{ source: 'floods', okAt: NOW.toISOString(), eventCount: 1 }]);
});

test('writes only what changed', async () => {
  const before = [ev('edited', 'old'), ev('same'), ev('gone')];
  const after = [ev('edited', 'new'), ev('same'), ev('fresh')];
  const s = setup({ before, parse: () => after });
  const result = await s.run();
  expect(s.applied[0]!.put.map(e => e.id).sort()).toEqual(['edited', 'fresh']);
  expect(s.applied[0]!.removed).toEqual(['gone']);
  expect(s.applied[0]!.seenAt).toBe(NOW.toISOString());
  expect(result).toEqual({ source: 'floods', events: 3, changed: 3 });

  const again = setup({ before: after, parse: () => after });
  expect(await again.run()).toEqual({ source: 'floods', events: 3, changed: 0 });
  expect(again.calls).toEqual(['raw', 'read', 'fresh']);
  expect(again.applied).toEqual([]);
  expect(again.fresh).toHaveLength(1);
});

describe('a source that has its events remembered', () => {
  const HOUR = 3_600_000;
  const time = (hours: number): string => new Date(NOW.getTime() + hours * HOUR).toISOString();
  const closure = (id: string, status: string, endsIn: number, goneSince?: number, startsIn = -6): RoadEvent =>
    ({ ...ev(id), status, start: time(startsIn), end: time(endsIn), ...(goneSince === undefined ? {} : { goneAt: time(goneSince) }) });

  test('one that goes while active, inside its window, or just ended is kept and marked; any other goes', async () => {
    const before = [closure('early', 'active', 5), closure('over', 'planned', -1), closure('in its window', 'planned', 5), closure('long over', 'planned', -4),
      closure('called off', 'planned', 5, undefined, 1), closure('suspended', 'suspended', 5)];
    const s = setup({ before, keepGoneMs: 3 * HOUR });
    await s.run();
    expect(s.applied[0]!.put).toEqual(before.slice(0, 3).map(e => ({ ...e, goneAt: NOW.toISOString() })));
    expect(s.applied[0]!.removed).toEqual(['long over', 'called off', 'suspended']);
    expect(s.fresh[0]!.eventCount).toBe(0);
  });

  test('it goes 3 hours later, and until then nothing is written', async () => {
    const s = setup({ before: [closure('new', 'active', 5, -2.9), closure('old', 'active', 5, -3.1)], keepGoneMs: 3 * HOUR });
    await s.run();
    expect(s.applied).toEqual([{ put: [], removed: ['old'], seenAt: NOW.toISOString() }]);
  });

  test('one that comes back is itself again', async () => {
    const back = closure('a', 'active', 5);
    const s = setup({ before: [{ ...back, goneAt: time(-1) }], parse: () => [back], keepGoneMs: 3 * HOUR });
    await s.run();
    expect(s.applied[0]!.put).toEqual([back]);
  });

  test('for any other source it goes at once', async () => {
    const s = setup({ before: [closure('early', 'active', 5), closure('over', 'active', -1)] });
    await s.run();
    expect(s.applied[0]).toMatchObject({ put: [], removed: ['early', 'over'] });
  });
});

test('key order does not make an event look changed', async () => {
  const a = ev('a');
  const reordered = Object.fromEntries(Object.entries(a).reverse()) as unknown as RoadEvent;
  const s = setup({ before: [a], parse: () => [reordered] });
  expect((await s.run()).changed).toBe(0);
});

test('parse failure keeps the raw answer', async () => {
  const s = setup({ parse: () => { throw new Error('bad shape'); } });
  await expect(s.run()).rejects.toThrow('bad shape');
  expect(s.saveRaw).toHaveBeenCalledTimes(1);
  expect(s.calls).toEqual(['raw']);
});

test('too few events', async () => {
  const s = setup({ minEvents: 1, parse: () => [] });
  await expect(s.run()).rejects.toThrow(/too few events/);
  expect(s.calls).toEqual(['raw']);
});

test('raw only', async () => {
  const s = setup({ parse: null });
  expect(await s.run()).toEqual({ source: 'floods', events: 0, changed: 0 });
  expect(s.calls).toEqual(['raw', 'fresh']);
  expect(s.fresh[0]!.eventCount).toBe(0);
});

test.each<[string, SourceDefinition['parse']]>([
  ['a raw-only source', null],
  ['a source with a parser', () => [ev('a')]],
])('%s: the check sees the pages after they are kept, and its throw leaves the rest alone', async (_name, parse) => {
  const check = vi.fn((_pages: unknown[]) => {});
  const good = setup({ parse, check });
  await good.run();
  expect(check).toHaveBeenCalledExactlyOnceWith([{ page: 1 }]);
  expect(good.fresh).toHaveLength(1);

  const bad = setup({ parse, check: () => { throw new Error('odd answer'); } });
  await expect(bad.run()).rejects.toThrow('odd answer');
  expect(bad.calls).toEqual(['raw']);
});

test('repeated id is stored once, the later winning', async () => {
  const s = setup({ parse: () => [ev('a', 'first'), ev('a', 'second')] });
  const result = await s.run();
  expect(s.applied[0]!.put).toEqual([ev('a', 'second')]);
  expect(result.events).toBe(1);
});
