import { readFileSync } from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import type { Capture } from '../../src/store/capture.ts';

/** The five pages of the real capture taken 2026-12-15 14:55 UTC. */
export function loadFixture(): unknown[] {
  const file = new URL('./signs-2026-12-15.json.gz', import.meta.url);
  return JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as unknown[];
}

/** The pages of the planned and unplanned closures captured 2026-12-15. */
export function loadClosures(): { planned: unknown[]; unplanned: unknown[] } {
  const file = new URL('./closures-2026-12-15.json.gz', import.meta.url);
  return JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as { planned: unknown[]; unplanned: unknown[] };
}

/** Production's snapshots of 2026-12-18, 16:00 to 17:00 UTC, with the last one before it. */
export function loadHour(): Capture[] {
  const file = new URL('./history-hour.json.br', import.meta.url);
  return JSON.parse(brotliDecompressSync(readFileSync(file)).toString('utf8')) as Capture[];
}

/** National Highways' speed limits of 2026-12-19, 22:40 UTC (planned) and 23:04 UTC (unplanned, of the 24 hours before). */
export function loadLimits(): { fetchedAt: string; planned: unknown[]; unplannedFetchedAt: string; unplanned: unknown[] } {
  const file = new URL('./speed-limits-2026-12-19.json.gz', import.meta.url);
  return JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as ReturnType<typeof loadLimits>;
}
