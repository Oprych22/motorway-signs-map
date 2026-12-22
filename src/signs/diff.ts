import { createHash } from 'node:crypto';
import type { Sign } from './types.ts';

/** Everything about a sign that counts as content, in a fixed order. */
const fingerprint = (s: Sign): string =>
  JSON.stringify([s.id, s.road, s.direction, s.place, s.lat, s.lon, s.size, s.type, s.lines, s.setAt]);

/** The same signs saying the same things give the same hash, in whatever order they come. */
export function contentHash(signs: Sign[]): string {
  const hash = createHash('sha256');
  for (const line of signs.map(fingerprint).sort()) hash.update(line).update('\n');
  return hash.digest('hex');
}

/** What has to be written to turn `before` into `after`. */
export function changedSigns(before: Map<string, Sign>, after: Sign[]): { put: Sign[]; removed: string[] } {
  const put = after.filter(sign => {
    const old = before.get(sign.id);
    return !old || fingerprint(old) !== fingerprint(sign);
  });
  const present = new Set(after.map(s => s.id));
  return { put, removed: [...before.keys()].filter(id => !present.has(id)) };
}
