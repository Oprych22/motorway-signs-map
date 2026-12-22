import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3ServiceException, type S3Client } from '@aws-sdk/client-s3';
import type { LiveFiles } from '../traffic/run.ts';

/** 412: the file is no longer the version read; 409: another write to it at the same moment. */
const lostTo = (e: unknown): boolean => e instanceof S3ServiceException && [409, 412].includes(e.$metadata.httpStatusCode ?? 0);

/** JSON files in the site bucket. Needs leave to list the bucket: without it, a missing file reads as "access denied". */
export function s3LiveFiles(s3: S3Client, bucket: string): LiveFiles {
  async function get(key: string): Promise<{ body: unknown; version: string } | null> {
    try {
      const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return { body: JSON.parse(await got.Body!.transformToString()) as unknown, version: got.ETag! };
    } catch (e) {
      if (e instanceof NoSuchKey) return null;
      throw e;
    }
  }

  return {
    read: async key => (await get(key))?.body ?? null,
    readVersioned: get,
    async write(key, body, cacheControl, ifVersion) {
      try {
        await s3.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: JSON.stringify(body), ContentType: 'application/json', CacheControl: cacheControl,
          ...(ifVersion === undefined ? {} : ifVersion === null ? { IfNoneMatch: '*' } : { IfMatch: ifVersion }),
        }));
        return true;
      } catch (e) {
        if (ifVersion !== undefined && lostTo(e)) return false;
        throw e;
      }
    },
  };
}
