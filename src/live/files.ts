import { createHash } from 'node:crypto';
import type { Sign } from '../signs/types.ts';

/** `live/latest.json`: small, read every 30 seconds. Types only are imported by the web page. */
export interface LatestFile {
  checkedAt: string;
  changedAt: string;
  /** True when the signs are a replayed capture, not the live feed. */
  recorded: boolean;
  /** e.g. `signs-1a2b3c4d5e6f.json`, next to this file. */
  signsFile: string;
  lit: { id: string; type: string; lines: string[]; setAt: string }[];
}

/** What does not change from minute to minute. */
export type SignFacts = Pick<Sign, 'id' | 'road' | 'direction' | 'place' | 'lat' | 'lon' | 'size'>;

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The two live files' contents. Sorted by id, so the order the signs come in changes nothing. */
export function liveFiles(
  signs: Sign[],
  at: { checkedAt: string; changedAt: string; recorded: boolean },
): { latest: LatestFile; facts: SignFacts[] } {
  const sorted = [...signs].sort(byId);
  const facts = sorted.map(({ id, road, direction, place, lat, lon, size }) => ({ id, road, direction, place, lat, lon, size }));
  const hash = createHash('sha256').update(JSON.stringify(facts)).digest('hex').slice(0, 12);
  const lit = sorted
    .filter(s => s.lines.length > 0)
    .map(({ id, type, lines, setAt }) => ({ id, type, lines, setAt }));
  return { latest: { ...at, signsFile: `signs-${hash}.json`, lit }, facts };
}
