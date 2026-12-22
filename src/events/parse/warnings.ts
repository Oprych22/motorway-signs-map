import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { at, text } from '../../shape.ts';
import { ShapeError } from '../../signs/parse.ts';
import type { RoadEvent } from '../types.ts';

// Entity processing is off, so '&amp;' stays as written; the five standard ones are undone below.
const xml = new XMLParser({
  processEntities: false, parseTagValue: false, ignoreAttributes: true, isArray: name => name === 'item',
});

const decode = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const hash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);

/**
 * The Met Office feed has been empty every time it was looked at, so no real item has been seen:
 * dates stay null and any field may be missing. Only the id must exist, and it always does.
 */
export function parseWarnings(pages: unknown[]): RoadEvent[] {
  const page = pages[0];
  if (typeof page !== 'string') throw new ShapeError('Warnings answer is not text');
  let doc: unknown;
  try {
    doc = xml.parse(page);
  } catch {
    throw new ShapeError('Warnings answer is not XML');
  }
  const channel = at(doc, 'rss', 'channel');
  if (channel === undefined || typeof channel !== 'object') throw new ShapeError('Warnings answer is not an RSS feed');
  const items = (at(channel, 'item') ?? []) as unknown[];
  const rows = items.map(item => {
    const title = text(at(item, 'title'));
    const base = text(at(item, 'guid')) ?? text(at(item, 'link')) ?? hash(title ?? JSON.stringify(item ?? null));
    return { item, title, base };
  });
  const uses = new Map<string, number>();
  for (const r of rows) uses.set(r.base, (uses.get(r.base) ?? 0) + 1);
  return rows.map(({ item, title, base }): RoadEvent => ({
    // A shared id would make the store keep only one warning. Where it is shared, add a hash of
    // the whole item, so the result does not depend on the order of the feed.
    source: 'warnings', id: uses.get(base)! > 1 ? `${base}-${hash(JSON.stringify(item ?? null))}` : base,
    kind: 'weatherWarning', title: decode(title ?? ''),
    place: '', status: null, start: null, end: null, line: [],
  }));
}
