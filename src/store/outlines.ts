import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { Cached, OutlineCache } from '../issues/floods.ts';

const PREFIX = 'cache/flood-areas/';
/** EA flood area codes, such as 031WAF114: nothing that could reach another key. */
const AREA_ID = /^[A-Za-z0-9_-]+$/;

function keyOf(id: string): string {
  if (!AREA_ID.test(id)) throw new Error(`Not a flood area id: ${id}`);
  return `${PREFIX}${id}.json`;
}

/** Flood area outlines kept in the raw bucket: they change rarely, so each is fetched from the EA once a month. */
export function s3OutlineCache(s3: S3Client, bucket: string): OutlineCache {
  /**
   * What this container has read or written, so that a run every minute does not ask S3 for every flood again: with 35
   * floods that was half the cost of the project. Only the reader writes these files, and `outlineOf` goes by the dates
   * in them, so one kept here is refetched when it is due. Missing ones are not kept: another container may have written it.
   */
  const known = new Map<string, Cached>();
  return {
    /**
     * Listed first: the reader may list only under cache/flood-areas/, and without leave to list the whole bucket
     * S3 answers a GetObject of a missing key with "access denied", not "no such key".
     */
    async get(id) {
      const Key = keyOf(id);
      const kept = known.get(id);
      if (kept) return kept;
      const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: Key, MaxKeys: 1 }));
      if (!(listed.Contents ?? []).some(c => c.Key === Key)) return null;
      const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key }));
      const read = JSON.parse(await got.Body!.transformToString()) as Cached;
      known.set(id, read);
      return read;
    },
    async put(id, value) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: keyOf(id), Body: JSON.stringify(value), ContentType: 'application/json' }));
      known.set(id, value);
    },
  };
}
