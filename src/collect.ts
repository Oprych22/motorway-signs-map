import { changedSigns, contentHash } from './signs/diff.ts';
import { parsePages } from './signs/parse.ts';
import type { Sign } from './signs/types.ts';
import type { SnapshotSource } from './sources/source.ts';

/** What the stored state was last brought up to. */
export interface StateMeta {
  hash: string;
  signCount: number;
  /** ISO time of the run that last saw a change. */
  changedAt: string;
  /** ISO time since when snapshots have been a little short, if they are. */
  shortSince?: string;
}

export interface RawStore {
  /** Keep an untouched snapshot; gives back where it went. */
  save(at: Date, pages: unknown[]): Promise<string>;
  /** Keep a snapshot we could not use, apart from the good ones. */
  saveRejected(at: Date, pages: unknown[]): Promise<string>;
  /** Remember that the signs were looked at and had not changed: without it, a quiet night looks like an outage later. */
  checked(at: Date): Promise<void>;
}

export interface StateStore {
  readMeta(): Promise<StateMeta | null>;
  readAll(): Promise<Map<string, Sign>>;
  apply(c: { put: Sign[]; removed: string[] }): Promise<void>;
  writeMeta(m: StateMeta): Promise<void>;
}

/** Puts what the signs say where the web page can read it. */
export interface LivePublisher {
  publish(signs: Sign[], at: { checkedAt: string; changedAt: string }): Promise<void>;
}

export interface RunResult {
  outcome: 'changed' | 'unchanged';
  signCount: number;
  changed: number;
  minutesSinceChange: number;
}

/** Below this share of the last count, the feed is broken rather than signs being taken away. */
const BROKEN_SHARE = 0.8;
/**
 * Below this share, signs may really have gone, or the last page is missing (5% of them). A missing
 * page comes back, so a drop like this is believed only once it has lasted.
 */
const SHORT_SHARE = 0.98;
const BELIEVE_SHORT_AFTER_MS = 10 * 60_000;
/** Matches no real hash, so whatever the next run sees, it goes through the signs again. */
const UNFINISHED = 'unfinished';

/**
 * Make the stored state match these signs; gives back how many had to change. The new hash is written
 * last, so a run that dies in between leaves a hash that matches nothing, and the next run compares
 * every sign and repairs the state.
 */
export async function bringStateTo(
  state: StateStore,
  to: { signs: Sign[]; hash: string; at: string; meta: StateMeta | null },
): Promise<number> {
  const changes = changedSigns(await state.readAll(), to.signs);
  if (to.meta) await state.writeMeta({ ...to.meta, hash: UNFINISHED });
  await state.apply(changes);
  await state.writeMeta({ hash: to.hash, signCount: to.signs.length, changedAt: to.at });
  return changes.put.length + changes.removed.length;
}

/**
 * One collection run. The raw snapshot is kept before any state changes, so whatever happens to the
 * state, it can be rebuilt.
 *
 * A snapshot that cannot be used is kept aside before the run fails: a missed day cannot be fetched again.
 */
export async function collect(d: {
  source: SnapshotSource;
  raw: RawStore;
  state: StateStore;
  now: () => Date;
  live?: LivePublisher;
  log?(line: object): void;
}): Promise<RunResult> {
  const pages = await d.source.fetchPages();
  const now = d.now();
  const reject = async (why: unknown): Promise<never> => {
    await d.raw.saveRejected(now, pages);
    throw why;
  };

  let signs: Sign[];
  try {
    signs = parsePages(pages);
  } catch (e) {
    return reject(e);
  }

  const meta = await d.state.readMeta();
  if (meta && signs.length < meta.signCount * SHORT_SHARE) {
    const shortSince = meta.shortSince ?? now.toISOString();
    const broken = signs.length < meta.signCount * BROKEN_SHARE;
    if (broken || now.getTime() - Date.parse(shortSince) < BELIEVE_SHORT_AFTER_MS) {
      if (!broken && !meta.shortSince) await d.state.writeMeta({ ...meta, shortSince });
      return reject(new Error(`The snapshot has too few signs: ${signs.length}, last time ${meta.signCount}`));
    }
  }

  const hash = contentHash(signs);
  if (meta?.hash === hash) {
    if (meta.shortSince) {
      await d.state.writeMeta({ hash, signCount: meta.signCount, changedAt: meta.changedAt });
    }
    await d.live?.publish(signs, { checkedAt: now.toISOString(), changedAt: meta.changedAt });
    try {
      await d.raw.checked(now);
    } catch (e) {
      // Only the history misses a minute: no reason to fail the collecting.
      d.log?.({ check: e instanceof Error ? e.message : String(e) });
    }
    const minutesSinceChange = Math.floor((now.getTime() - Date.parse(meta.changedAt)) / 60_000);
    return { outcome: 'unchanged', signCount: signs.length, changed: 0, minutesSinceChange };
  }

  await d.raw.save(now, pages);
  const changed = await bringStateTo(d.state, { signs, hash, at: now.toISOString(), meta });
  // After the state is safe: if this fails, the next run sees the same hash and publishes then.
  await d.live?.publish(signs, { checkedAt: now.toISOString(), changedAt: now.toISOString() });
  return {
    outcome: 'changed',
    signCount: signs.length,
    changed,
    minutesSinceChange: 0,
  };
}
