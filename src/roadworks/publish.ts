import { createHash } from 'node:crypto';
import { cellOf } from './cells.ts';
import { isShown } from './read.ts';
import type { CellFile, Roadwork, RoadworksIndex } from './types.ts';

export const FOLDER = 'live/roadworks/';
export const INDEX = `${FOLDER}index.json`;

/** The files as they should be now. Sorted, so that the same works always make the same file. */
export function cellFiles(works: Roadwork[], now: Date): Map<string, CellFile> {
  const byCell = new Map<string, Roadwork[]>();
  for (const work of works) {
    if (!isShown(work, now)) continue;
    const cell = cellOf(work.lat, work.lon);
    byCell.set(cell, [...(byCell.get(cell) ?? []), work]);
  }
  return new Map([...byCell].sort(([a], [b]) => (a < b ? -1 : 1)).map(([cell, list]) => {
    // Field by field: the store gives them back in an order of its own.
    const sorted = list.sort((a, b) => (a.ref < b.ref ? -1 : 1))
      .map(({ ref, kind, lat, lon, street, town, who, since, until }) => ({ ref, kind, lat, lon, street, town, who, since, until }));
    return [cell, { hash: createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 12), works: sorted }];
  }));
}

/**
 * Writes the cells that changed, then the index that names them. A cell without works only goes from the index:
 * the page asks for nothing that is not in it.
 */
export async function publishRoadworks(d: {
  works(): Promise<Roadwork[]>; heardAt(): Promise<string | null>; readIndex(): Promise<unknown>;
  write(key: string, body: unknown): Promise<void>; now: () => Date;
}): Promise<{ works: number; cells: number; written: number; heardAt: string | null }> {
  const now = d.now();
  const [works, heardAt, before] = await Promise.all([d.works(), d.heardAt(), d.readIndex()]);
  const known = (before as RoadworksIndex | null)?.cells ?? {};
  const files = cellFiles(works, now);
  const changed = [...files].filter(([cell, { hash }]) => known[cell] !== hash);
  await Promise.all(changed.map(([cell, file]) => d.write(`${FOLDER}${cell}.json`, file)));
  const cells = Object.fromEntries([...files].map(([cell, { hash }]) => [cell, hash]));
  await d.write(INDEX, { generatedAt: now.toISOString(), heardAt, cells } satisfies RoadworksIndex);
  return { works: [...files.values()].reduce((sum, file) => sum + file.works.length, 0), cells: files.size, written: changed.length, heardAt };
}
