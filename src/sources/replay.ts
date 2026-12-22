import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { unpackCapture } from '../store/capture.ts';
import type { SnapshotSource } from './source.ts';

/**
 * Plays saved captures back, one a minute in key order, round and round. Keeps staging off the real API.
 * `transform` changes the pages as they are played, given when the capture was taken and the clock (closures move
 * onto today with it); a capture without a readable `fetchedAt` then fails rather than guess.
 */
export function replaySource(o: {
  s3: S3Client; bucket: string; prefix: string; now?: () => Date;
  transform?: (pages: unknown[], fetchedAt: Date, now: Date) => unknown[];
}): SnapshotSource {
  const now = o.now ?? (() => new Date());
  return {
    async fetchPages() {
      // One list call holds 1,000 keys; staging has a handful.
      const listed = await o.s3.send(new ListObjectsV2Command({ Bucket: o.bucket, Prefix: o.prefix }));
      const keys = (listed.Contents ?? []).flatMap(c => (c.Key?.endsWith('.json.gz') ? [c.Key] : [])).sort();
      const key = keys[Math.floor(now().getTime() / 60_000) % keys.length];
      if (key === undefined) throw new Error(`There are no captures under ${o.prefix}`);
      const object = await o.s3.send(new GetObjectCommand({ Bucket: o.bucket, Key: key }));
      const capture = unpackCapture(await object.Body!.transformToByteArray());
      if (!o.transform) return capture.pages;
      const fetchedAt = new Date(capture.fetchedAt);
      if (Number.isNaN(fetchedAt.getTime())) throw new Error(`The capture ${key} has no readable fetchedAt`);
      return o.transform(capture.pages, fetchedAt, now());
    },
  };
}
