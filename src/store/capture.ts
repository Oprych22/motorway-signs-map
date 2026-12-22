import { gunzipSync, gzipSync } from 'node:zlib';

/** One snapshot as it is kept in S3, under `raw/` and `seed/` alike. */
export interface Capture {
  /** ISO time the snapshot was taken. */
  fetchedAt: string;
  /** The pages exactly as National Highways sent them. */
  pages: unknown[];
}

export const packCapture = (capture: Capture): Buffer => gzipSync(JSON.stringify(capture));

export const unpackCapture = (body: Uint8Array): Capture =>
  JSON.parse(gunzipSync(body).toString('utf8')) as Capture;
