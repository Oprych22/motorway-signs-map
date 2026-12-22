import { kmBetween } from '../../network/geo.ts';
import { at, text } from '../../shape.ts';
import { ShapeError } from '../../signs/parse.ts';
import type { RoadEvent } from '../types.ts';
import { readPlace, readPublication, readTime } from './publication.ts';

const MPH_PER_KMH = 0.621371;
/**
 * How many records fill a page of this feed is not known: 483 on one page was the most seen (2026-12-19), closures
 * have 500 and road features 1,000. So only a last page of exactly that many is taken for one with more behind it.
 */
const PAGE_STEP = 500;

/** 64.3736 km/h -> 40. Null for a speed that is on no temporary limit: the unit may have changed, so it is not shown. */
export function toMph(kmh: unknown): number | null {
  if (typeof kmh !== 'number') return null;
  const mph = Math.round(kmh * MPH_PER_KMH);
  return mph >= 20 && mph <= 70 && mph % 10 === 0 ? mph : null;
}

/** 0 is how National Highways says that a limit has ended; a signal that does not work says nothing. */
const inForce = (record: unknown): boolean =>
  at(record, 'validity', 'validityStatus') === 'active'
  && at(record, 'temporarySpeedLimit') !== 0
  && at(record, 'speedManagementExtensionG', 'isSignalWorking') !== false;

/** "M25 J11 clockwise exit", "M62 J34 eastbound access", "link road from M6 J4A southbound to M42 J8" */
const OFF_THE_MAIN_ROAD = /\b(?:exit|access|link road|slip road)\b/i;
const lengthOf = (line: RoadEvent['line']): number => line.slice(1).reduce((km, p, i) => km + kmBetween(line[i]!, p), 0);

function readRecord(source: RoadEvent['source'], id: string, record: unknown): RoadEvent {
  const { places, sections } = readPlace(record);
  const times = at(record, 'validity', 'validityTimeSpecification');
  const onSigns = source === 'speed-limits-unplanned';
  const place = [...new Set(places)].join('; ');
  return {
    source, id, kind: 'speedLimit',
    title: text(at(record, 'generalPublicComment', 0, 'comment'))?.trim() ?? place,
    place,
    status: 'active',
    start: readTime(at(times, 'overallStartTime')),
    // Always 15 minutes after the start on signs, whatever happens: only the status tells when it is over.
    end: onSigns ? null : readTime(at(times, 'overallEndTime')),
    line: [],
    lines: sections.filter(s => s.line.length > 1 && !OFF_THE_MAIN_ROAD.test(s.place)).map(s => s.line),
    km: Number(sections.reduce((km, s) => km + lengthOf(s.line), 0).toFixed(3)),
    mph: toMph(at(record, 'temporarySpeedLimit')),
    advisory: at(record, 'complianceOption') === 'advisory',
  };
}

/**
 * National Highways' temporary speed limits: one event for each that is in force now. On signs a situation is one
 * signal and its newest record is what the signal says, so a limit that has ended cannot be hidden by an older one.
 */
export const parseLimits = (source: 'speed-limits-planned' | 'speed-limits-unplanned') => (pages: unknown[]): RoadEvent[] => {
  const onSigns = source === 'speed-limits-unplanned';
  const { newest, lastPage } = readPublication(pages, (situation, record) => (onSigns ? situation : `${situation}/${record}`));
  if (lastPage > 0 && lastPage % PAGE_STEP === 0) {
    throw new ShapeError(`The speed limits look cut short: the last page is full, with ${lastPage} records`);
  }
  return [...newest].flatMap(([id, record]) => (inForce(record) ? [readRecord(source, id, record)] : []));
};
