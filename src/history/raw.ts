import { GetObjectCommand, ListObjectsV2Command, type ListObjectsV2CommandOutput, type S3Client } from '@aws-sdk/client-s3';
import { parseFloods } from '../events/parse/floods.ts';
import { isShownFlood, type Outline, type OutlineCache } from '../issues/floods.ts';
import { inTurns } from '../issues/run.ts';
import { parsePages } from '../signs/parse.ts';
import { unpackCapture } from '../store/capture.ts';
import { s3OutlineCache } from '../store/outlines.ts';
import { checkKey, CHECKS_PREFIX, RAW_PREFIX, rawKey } from '../store/raw.ts';
import { GOOD_FOR_MS, HOUR_MS, SHOWN_SOURCES, type RawHour } from './hour.ts';

/** Raw files read at once. */
const AT_ONCE = 8;

/** All keys under the prefix, sorted; under `raw/` that is by time. */
export async function keysUnder(s3: S3Client, bucket: string, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page: ListObjectsV2CommandOutput = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const { Key } of page.Contents ?? []) if (Key) keys.push(Key);
    token = page.NextContinuationToken;
  } while (token);
  return keys.sort();
}

/** `raw/floods/2026/12/18/` */
const dayOf = (at: Date, prefix: string): string => rawKey(at, prefix).replace(/[^/]+$/, '');

/** The keys of the hour, after the newest one before it from the same day or the day before. Keys sort by time. */
async function keysOfHour(s3: S3Client, bucket: string, prefix: string, hour: Date): Promise<string[]> {
  const [start, end] = [rawKey(hour, prefix), rawKey(new Date(hour.getTime() + HOUR_MS), prefix)];
  const today = await keysUnder(s3, bucket, dayOf(hour, prefix));
  const before = today.findLast(k => k < start)
    ?? (await keysUnder(s3, bucket, dayOf(new Date(hour.getTime() - 24 * HOUR_MS), prefix))).at(-1);
  return [...(before === undefined ? [] : [before]), ...today.filter(k => k >= start && k < end)];
}

async function checksOf(s3: S3Client, bucket: string, hour: Date): Promise<Date[]> {
  const from = new Date(hour.getTime() - GOOD_FOR_MS);
  const [start, end] = [checkKey(from), checkKey(new Date(hour.getTime() + HOUR_MS))];
  /** `raw/checks/2026/12/18/17`, all minutes of one hour. */
  const prefixes = [from, hour].map(at => checkKey(at).slice(0, -2));
  const keys = (await Promise.all(prefixes.map(p => keysUnder(s3, bucket, p)))).flat();
  return keys.filter(k => k >= start && k < end).map(k => {
    const [, y, m, d, h, min] = /(\d{4})\/(\d\d)\/(\d\d)\/(\d\d)(\d\d)$/.exec(k.slice(CHECKS_PREFIX.length))!;
    return new Date(`${y}-${m}-${d}T${h}:${min}:00Z`);
  });
}

/** Outlines already kept for the live map. Nothing is fetched: one that is not there is "not drawn". */
async function outlinesOf(floods: { pages: unknown[] }[], cache: OutlineCache): Promise<Map<string, Outline | null>> {
  const ids = new Set(floods.flatMap(({ pages }) => {
    try {
      return parseFloods(pages).filter(isShownFlood).map(f => f.id);
    } catch {
      return []; // an answer that cannot be read shows no floods either
    }
  }));
  const outlines = new Map<string, Outline | null>([...ids].sort().map(id => [id, null]));
  await inTurns([...ids], AT_ONCE, async id => {
    const cached = await cache.get(id);
    if (cached && 'outline' in cached) outlines.set(id, cached.outline);
  });
  return outlines;
}

/** Everything kept about one UTC hour. */
export async function readRawHour(s3: S3Client, bucket: string, hour: Date): Promise<RawHour> {
  const read = async <T>(prefix: string, take: (at: Date, pages: unknown[]) => T): Promise<T[]> => {
    const keys = await keysOfHour(s3, bucket, prefix, hour);
    const found: T[] = [];
    await inTurns(keys.map((key, i) => ({ key, i })), AT_ONCE, async ({ key, i }) => {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const { fetchedAt, pages } = unpackCapture(await object.Body!.transformToByteArray());
      found[i] = take(new Date(fetchedAt), pages);
    });
    return found;
  };
  // Read into signs one by one: the raw pages of an hour together are 60 MB.
  const signs = await read(RAW_PREFIX, (at, pages) => ({ at, signs: parsePages(pages) }));
  const sources: RawHour['sources'] = {};
  for (const name of SHOWN_SOURCES) sources[name] = await read(`raw/${name}/`, (at, pages) => ({ at, pages }));
  return {
    hour, signs, sources,
    checks: await checksOf(s3, bucket, hour),
    outlines: await outlinesOf(sources.floods ?? [], s3OutlineCache(s3, bucket)),
  };
}
