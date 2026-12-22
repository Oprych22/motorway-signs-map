import { S3Client } from '@aws-sdk/client-s3';
import { SSMClient } from '@aws-sdk/client-ssm';
import { SOURCES } from '../events/registry.ts';
import type { SourceName } from '../events/types.ts';
import { at } from '../shape.ts';
import { parsePages } from '../signs/parse.ts';
import { closuresSource } from '../sources/closures.ts';
import { parameterKey } from '../sources/key.ts';
import { nhSource } from '../sources/nh.ts';
import type { SnapshotSource } from '../sources/source.ts';
import { storedSource } from '../sources/stored.ts';
import { RAW_PREFIX } from '../store/raw.ts';
import { required } from './env.ts';

const MIN_SIGNS = 3000;
/** 1,032 signs were lit on a December afternoon. The figure at 03:00 has not been measured, so this is set low. */
const MIN_LIT = 100;

/** The parsers let one record go without a detail. Most records going without means the field has moved. */
function mostHave<T>(what: string, records: T[], details: Record<string, (record: T) => boolean>): void {
  for (const [field, has] of Object.entries(details)) {
    const missing = records.filter(r => !has(r)).length;
    if (missing > records.length / 2) throw new Error(`${missing} of ${records.length} ${what} have no ${field}`);
  }
}

/** Does National Highways still send what the parser expects? Reads one snapshot and stores nothing. */
export async function checkContract(source: SnapshotSource): Promise<{ signCount: number }> {
  const signs = parsePages(await source.fetchPages());
  const signCount = signs.length;
  if (signCount < MIN_SIGNS) throw new Error(`National Highways sent ${signCount} signs, fewer than ${MIN_SIGNS}`);
  const lit = signs.filter(s => s.lines.some(line => line.trim())).length;
  if (lit < MIN_LIT) throw new Error(`Only ${lit} signs are lit, fewer than ${MIN_LIT}`);

  mostHave('signs', signs, {
    type: s => s.type !== 'unknown',
    direction: s => s.direction !== '',
    place: s => s.place !== '',
  });
  return { signCount };
}

/**
 * The same question for closures, in both lists. No unplanned closures at all is a good night, not a fault,
 * and one or two say nothing about most, so only the planned ones are counted and looked at for details.
 */
export async function checkClosures(
  planned: SnapshotSource, unplanned: SnapshotSource,
): Promise<{ planned: number; unplanned: number }> {
  const read = async (name: SourceName, source: SnapshotSource) =>
    SOURCES[name].definition.parse!(await source.fetchPages());
  // Together, so that two slow answers still fit in one run.
  const [plannedEvents, unplannedEvents] = await Promise.all([
    read('closures-planned', planned), read('closures-unplanned', unplanned),
  ]);
  const { minEvents } = SOURCES['closures-planned'].definition;
  if (plannedEvents.length < minEvents) {
    throw new Error(`National Highways sent ${plannedEvents.length} planned closures, fewer than ${minEvents}`);
  }
  mostHave('planned closures', plannedEvents, {
    place: e => e.place !== '',
    start: e => e.start !== null,
    end: e => e.end !== null,
    line: e => e.line.length > 0,
  });
  return { planned: plannedEvents.length, unplanned: unplannedEvents.length };
}

/** Below this, one odd limit could be most of them. */
const ENOUGH_LIMITS = 10;

/** The same question for temporary speed limits. A quiet night has few on the signs, but roadworks always have some. */
export async function checkLimits(
  planned: SnapshotSource, unplanned: SnapshotSource,
): Promise<{ plannedLimits: number; unplannedLimits: number }> {
  const read = async (name: SourceName, source: SnapshotSource) =>
    SOURCES[name].definition.parse!(await source.fetchPages());
  const [roadworks, onSigns] = await Promise.all([
    read('speed-limits-planned', planned), read('speed-limits-unplanned', unplanned),
  ]);
  const { minEvents } = SOURCES['speed-limits-planned'].definition;
  if (roadworks.length < minEvents) {
    throw new Error(`National Highways sent ${roadworks.length} planned speed limits in force, fewer than ${minEvents}`);
  }
  for (const [what, limits] of [['planned speed limits', roadworks], ['speed limits on signs', onSigns]] as const) {
    if (limits.length < ENOUGH_LIMITS) continue;
    mostHave(what, limits, { speed: e => e.mph !== null, place: e => e.place !== '', start: e => e.start !== null });
  }
  return { plannedLimits: roadworks.length, unplannedLimits: onSigns.length };
}

/** The collector keeps the signs every minute, so a copy older than this means it has stopped. */
const SIGNS_MAX_AGE_MINUTES = 15;
const STORED = ['signs', 'closures', 'limits'] as const;

/**
 * What production collects, from `READS_STORED` (e.g. "signs,closures"). Those are checked on the copy the collector
 * kept, not asked for again: with the collector's calls, the check's own would go over the key's 10 a minute.
 */
function readsStored(): Set<(typeof STORED)[number]> {
  const names = (process.env.READS_STORED ?? '').split(',').filter(Boolean);
  const unknown = names.filter(n => !(STORED as readonly string[]).includes(n));
  if (unknown.length) throw new Error(`READS_STORED names ${unknown.join(', ')}; it takes ${STORED.join(', ')}`);
  return new Set(names as (typeof STORED)[number][]);
}

/**
 * Runs in production, at night: once for the signs, once with `{"check":"closures"}` and once with `{"check":"limits"}`.
 * A throw raises the contract alarm.
 */
export const handler = async (
  event?: unknown,
): Promise<Awaited<ReturnType<typeof checkContract | typeof checkClosures | typeof checkLimits>>> => {
  const check = at(event, 'check');
  if (check !== undefined && check !== 'closures' && check !== 'limits') throw new Error(`Unknown check: ${JSON.stringify(check)}`);
  const stored = readsStored();
  const kept = (prefix: string, maxAgeMinutes: number) =>
    storedSource({ s3: new S3Client({}), bucket: required('RAW_BUCKET'), prefix, maxAgeMinutes });

  // A list counts as late after its overdue time, so a copy within it is one the collector took on time.
  const keptList = (name: SourceName) => kept(`raw/${name}/`, SOURCES[name].timing.overdueAfterMinutes);

  if (check === 'limits') {
    // Never asked for: there is no minute with room for two more lists.
    if (!stored.has('limits')) throw new Error('The speed limits are only checked where they are collected');
    return checkLimits(keptList('speed-limits-planned'), keptList('speed-limits-unplanned'));
  }

  const getKey = () => parameterKey(new SSMClient({}), required('NH_KEY_PARAM')).get;
  if (check === undefined) {
    return checkContract(stored.has('signs') ? kept(RAW_PREFIX, SIGNS_MAX_AGE_MINUTES) : nhSource({ getKey: getKey() }));
  }
  if (stored.has('closures')) {
    return checkClosures(keptList('closures-planned'), keptList('closures-unplanned'));
  }
  const key = getKey();
  return checkClosures(closuresSource({ type: 'planned', getKey: key }), closuresSource({ type: 'unplanned', getKey: key }));
};
