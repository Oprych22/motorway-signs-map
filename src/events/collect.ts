import type { SnapshotSource } from '../sources/source.ts';
import type { EventStore, RoadEvent, SourceDefinition, SourceName } from './types.ts';

/** The same event gives the same text whatever order its keys were built in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v);
}

/**
 * One run for one source. The raw answer is kept first, so whatever goes wrong after, it can be
 * parsed again. Freshness is written last, also when nothing changed: it says the source answered,
 * not that it said something new.
 */
export async function collectSource(d: {
  definition: SourceDefinition;
  source: SnapshotSource;
  saveRaw: (at: Date, pages: unknown[]) => Promise<string>;
  events: EventStore;
  now: () => Date;
}): Promise<{ source: SourceName; events: number; changed: number }> {
  const { name, minEvents, check, parse, keepGoneMs = 0 } = d.definition;
  const pages = await d.source.fetchPages();
  const at = d.now();
  await d.saveRaw(at, pages);
  check?.(pages);

  if (!parse) {
    await d.events.writeFreshness({ source: name, okAt: at.toISOString(), eventCount: 0 });
    return { source: name, events: 0, changed: 0 };
  }

  const parsed = parse(pages);
  if (parsed.length < minEvents) {
    throw new Error(`too few events from ${name}: ${parsed.length}, expected at least ${minEvents}`);
  }
  // A repeated id is one event; the later one wins.
  const now = new Map<string, RoadEvent>(parsed.map(e => [e.id, e]));

  const before = await d.events.readEvents(name);
  const put = [...now.values()].filter(e => {
    const old = before.get(e.id);
    return !old || canonical(old) !== canonical(e);
  });
  const isOver = (since: string | null): boolean => since === null || at.getTime() - Date.parse(since) > keepGoneMs;
  const removed: string[] = [];
  for (const e of before.values()) {
    if (now.has(e.id)) continue;
    const inWindow = e.status === 'planned' && e.start !== null && Date.parse(e.start) <= at.getTime() && (e.end === null || Date.parse(e.end) > at.getTime());
    const justEnded = e.end !== null && Date.parse(e.end) <= at.getTime() && !isOver(e.end);
    if (e.goneAt === undefined && keepGoneMs > 0 && (e.status === 'active' || inWindow || justEnded)) put.push({ ...e, goneAt: at.toISOString() });
    else if (e.goneAt === undefined || isOver(e.goneAt)) removed.push(e.id);
  }
  if (put.length > 0 || removed.length > 0) {
    await d.events.apply(name, { put, removed, seenAt: at.toISOString() });
  }
  await d.events.writeFreshness({ source: name, okAt: at.toISOString(), eventCount: now.size });
  return { source: name, events: now.size, changed: put.length + removed.length };
}
