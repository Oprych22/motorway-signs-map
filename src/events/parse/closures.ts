import { at, text } from '../../shape.ts';
import { ShapeError } from '../../signs/parse.ts';
import type { RoadEvent } from '../types.ts';
import { readPlace, readPublication, readTime } from './publication.ts';

/**
 * National Highways sends 500 records a page (seen 2026-12-15: 500, then 326). So a last page this full
 * means there is probably more that we were not pointed to. A list that really is an exact multiple of
 * 500 is rare: it fails once and is right the next hour.
 */
const FULL_PAGE_RECORDS = 500;

function readRecord(source: RoadEvent['source'], id: string, record: unknown): RoadEvent {
  const { places, line } = readPlace(record);
  const validity = at(record, 'validity');
  const times = at(validity, 'validityTimeSpecification');
  // Set on signs and signals: no title but the type of closure, and an end 15 minutes after the start that says
  // nothing (active for hours after it, 2026-12-19). Only the status tells when it is over.
  const onSigns = source === 'closures-unplanned';

  return {
    source, id, kind: 'closure',
    title: (onSigns ? places[0] : undefined) ?? text(at(record, 'generalPublicComment', 0, 'comment'))?.trim() ?? '',
    place: [...new Set(places)].join('; '),
    status: text(at(validity, 'validityStatus')) ?? null,
    start: readTime(at(times, 'overallStartTime')),
    end: onSigns ? null : readTime(at(times, 'overallEndTime')),
    line,
    // carriagewayClosures, laneClosures or other (narrow lanes, speed limits): stage 3b draws only the first.
    management: text(at(record, 'roadOrCarriagewayOrLaneManagementType', 'value')) ?? null,
  };
}

/**
 * National Highways closures: one event per record. Anything that would lose or mix up closures
 * (no list, no id, a list cut short) throws; a record that only lacks details is kept, so that one
 * poor record does not cost us the hundreds of others.
 */
export const parseClosures = (source: 'closures-planned' | 'closures-unplanned') => (pages: unknown[]): RoadEvent[] => {
  const { newest, lastPage } = readPublication(pages, (situation, record) => `${situation}/${record}`);
  if (lastPage >= FULL_PAGE_RECORDS) {
    throw new ShapeError(`The closures list looks cut short: its last page is full, with ${lastPage} records`);
  }
  return [...newest].map(([id, record]) => readRecord(source, id, record));
};
