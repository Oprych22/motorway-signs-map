import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { unpackCapture } from '../store/capture.ts';
import { rawKey } from '../store/raw.ts';
import type { SnapshotSource } from './source.ts';

/**
 * The newest copy a collector kept under `prefix` (e.g. `raw/signs/`), no older than `maxAgeMinutes`. Lets the nightly
 * check read what National Highways sent a minute ago instead of asking again: while production collects, another
 * call could go over the key's 10 a minute. Keys sort by time, so listing after the oldest allowed one finds the
 * newest without listing the day (a day of signs is 1,440 keys, one list call holds 1,000).
 */
export function storedSource(o: {
  s3: S3Client; bucket: string; prefix: string; maxAgeMinutes: number; now?: () => Date;
}): SnapshotSource {
  const now = o.now ?? (() => new Date());
  return {
    async fetchPages() {
      const startAfter = rawKey(new Date(now().getTime() - o.maxAgeMinutes * 60_000), o.prefix);
      const listed = await o.s3.send(new ListObjectsV2Command({ Bucket: o.bucket, Prefix: o.prefix, StartAfter: startAfter }));
      const key = (listed.Contents ?? []).flatMap(c => (c.Key?.endsWith('.json.gz') ? [c.Key] : [])).sort().at(-1);
      if (key === undefined) throw new Error(`No copy under ${o.prefix} in the last ${o.maxAgeMinutes} minutes`);
      const object = await o.s3.send(new GetObjectCommand({ Bucket: o.bucket, Key: key }));
      return unpackCapture(await object.Body!.transformToByteArray()).pages;
    },
  };
}
