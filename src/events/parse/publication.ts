import { at, text } from '../../shape.ts';
import { ShapeError } from '../../signs/parse.ts';
import type { RoadEvent } from '../types.ts';

/* What National Highways' feeds of closures and of speed limits have in common: pages of situations, each with records. */

type Point = RoadEvent['line'][number];

/** '51.67 0.12 51.68 0.13' -> latitude and longitude pairs. A line that cannot be read is no line. */
function readLine(posList: unknown): Point[] {
  const numbers = (text(posList) ?? '').trim().split(/\s+/).map(Number);
  if (numbers.length % 2 !== 0 || !numbers.every(Number.isFinite)) return [];
  return Array.from({ length: numbers.length / 2 }, (_, i): Point => [numbers[2 * i]!, numbers[2 * i + 1]!]);
}

/**
 * UTC, as every time seen so far, passes through as written. A time without a zone, or one that cannot be
 * read, is no time: one poor record must not stop the feed. If the format changes for all of them, the
 * daily contract check fails, as it does when most planned closures have no start or no end.
 */
export function readTime(value: unknown): string | null {
  const time = text(value);
  if (time === undefined) return null;
  if (!/(Z|[+-]\d\d:\d\d)$/.test(time) || Number.isNaN(Date.parse(time))) return null;
  return time.endsWith('Z') ? time : new Date(time).toISOString();
}

/**
 * The situations of one page. National Highways may leave the list out when there is nothing to tell, so
 * a real publication without it is empty, but only when it is the only page: one page of several exists
 * because there is something to list. Should the key be renamed instead, the planned feed's minimum of
 * 50 events and the daily contract test still notice.
 */
function readSituations(page: unknown, pageNumber: number, pageCount: number): unknown[] {
  const payload = at(page, 'D2Payload');
  const situations = at(payload, 'situation');
  if (Array.isArray(situations)) return situations as unknown[];
  const isPublication = text(at(payload, 'publicationTime')) !== undefined && text(at(payload, 'feedType')) !== undefined;
  if (situations === undefined && isPublication && pageCount === 1) return [];
  throw new ShapeError(`Page ${pageNumber} has no D2Payload.situation list`);
}

/**
 * A record is wrapped in a key that names its type, such as sitRoadOrCarriagewayOrLaneManagement.
 * We use nothing that depends on the type, so any type will do.
 */
function unwrap(situationId: string, wrapped: unknown): { id: string; record: unknown } {
  const entries = wrapped !== null && typeof wrapped === 'object' ? Object.entries(wrapped) : [];
  for (const [, record] of entries) {
    const id = text(at(record, 'idG'));
    if (id !== undefined) return { id, record };
  }
  const types = entries.map(([type]) => type).join(', ') || 'nothing';
  throw new ShapeError(`A record of situation ${situationId} has no id (it holds ${types})`);
}

/** Where a record is: one section of road, or a group of them. */
export function readPlace(record: unknown): { places: string[]; line: Point[]; sections: { place: string; line: Point[] }[] } {
  const location = at(record, 'locationReference');
  const group = at(location, 'locLocationGroupByList', 'locationContainedInGroup');
  const sections = (Array.isArray(group) ? (group as unknown[]) : [location]).map(s => at(s, 'locLinearLocation'));
  const read = sections.map(s => ({
    place: text(at(s, 'supplementaryPositionalDescription', 'locationDescription')),
    line: readLine(at(s, 'gmlLineString', 'locGmlLineString', 'posList')),
  }));
  return {
    places: read.flatMap(s => s.place ?? []),
    // The sections come in no useful order and can be far apart, so these are places on the road,
    // not one path to draw.
    line: read.flatMap(s => s.line),
    sections: read.map(s => ({ place: s.place ?? '', line: s.line })),
  };
}

/** The newest record for each `key`, of all pages, and how many records the last page holds. */
export function readPublication(
  pages: unknown[], key: (situationId: string, recordId: string) => string,
): { newest: Map<string, unknown>; lastPage: number } {
  const newest = new Map<string, { version: number; record: unknown }>();
  let lastPage = 0;
  pages.forEach((page, i) => {
    lastPage = 0;
    for (const situation of readSituations(page, i + 1, pages.length)) {
      const situationId = text(at(situation, 'idG'));
      if (situationId === undefined) throw new ShapeError('A situation has no id');
      const records = at(situation, 'situationRecord');
      if (!Array.isArray(records)) throw new ShapeError(`Situation ${situationId} has no situationRecord list`);
      lastPage += records.length;
      for (const wrapped of records as unknown[]) {
        const { id, record } = unwrap(situationId, wrapped);
        // A record without a version time counts as the oldest.
        const version = Date.parse(text(at(record, 'situationRecordVersionTime')) ?? '') || 0;
        const seen = newest.get(key(situationId, id));
        if (!seen || version >= seen.version) newest.set(key(situationId, id), { version, record });
      }
    }
  });
  return { newest: new Map([...newest].map(([id, { record }]) => [id, record])), lastPage };
}
