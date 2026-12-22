import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { RawStore } from '../collect.ts';
import { packCapture } from './capture.ts';

export const RAW_PREFIX = 'raw/signs/';
/** Snapshots that could not be used. Outside RAW_PREFIX, so a rebuild never picks one up. */
const REJECTED_PREFIX = 'raw/rejected/';
/** Empty objects, one for each minute in which the signs were looked at and had not changed. */
export const CHECKS_PREFIX = 'raw/checks/';

/** `raw/signs/2026/12/15/1455.json.gz`, in UTC, so keys sort by time. */
export function rawKey(at: Date, prefix = RAW_PREFIX): string {
  const [date, time] = at.toISOString().split('T') as [string, string];
  return `${prefix}${date.replaceAll('-', '/')}/${time.slice(0, 5).replace(':', '')}.json.gz`;
}

/** `raw/checks/2026/12/18/1455`, in UTC. */
export const checkKey = (at: Date): string => rawKey(at, CHECKS_PREFIX).replace('.json.gz', '');

/** Keep one untouched snapshot under `prefix` (e.g. `raw/floods/`); gives back its key. */
export async function saveRaw(s3: S3Client, bucket: string, prefix: string, at: Date, pages: unknown[]): Promise<string> {
  const key = rawKey(at, prefix);
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: packCapture({ fetchedAt: at.toISOString(), pages }),
    ContentType: 'application/gzip',
  }));
  return key;
}

/** Untouched snapshots in S3: the record everything else can be rebuilt from. */
export function s3RawStore(s3: S3Client, bucket: string): RawStore {
  return {
    save: (at, pages) => saveRaw(s3, bucket, RAW_PREFIX, at, pages),
    saveRejected: (at, pages) => saveRaw(s3, bucket, REJECTED_PREFIX, at, pages),
    checked: async at => {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: checkKey(at), Body: '' }));
    },
  };
}
