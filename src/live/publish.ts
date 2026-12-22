import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { LivePublisher } from '../collect.ts';
import type { Sign } from '../signs/types.ts';
import { liveFiles } from './files.ts';

const put = (s3: S3Client, bucket: string, key: string, body: unknown, cacheControl: string) =>
  s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: JSON.stringify(body),
    ContentType: 'application/json',
    CacheControl: cacheControl,
  }));

/**
 * Writes the facts file only when it is new, always before the `latest.json` that names it. It
 * remembers only what it wrote itself, so a new Lambda writes the current facts file once more.
 */
export function s3LivePublisher(s3: S3Client, bucket: string, recorded: boolean): LivePublisher {
  let written: string | undefined;
  return {
    async publish(signs: Sign[], at: { checkedAt: string; changedAt: string }): Promise<void> {
      const { latest, facts } = liveFiles(signs, { ...at, recorded });
      if (latest.signsFile !== written) {
        await put(s3, bucket, `live/${latest.signsFile}`, facts, 'public, max-age=31536000, immutable');
        written = latest.signsFile;
      }
      await put(s3, bucket, 'live/latest.json', latest, 'public, max-age=30');
    },
  };
}
