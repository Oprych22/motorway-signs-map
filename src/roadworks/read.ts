import { nextDate, ukParts } from '../uk.ts';
import { placeOf } from './place.ts';
import type { Change, Roadwork, RoadworkKind } from './types.ts';

/** Street Manager's words for the traffic control. Give and take, and works that leave the road free, are left out. */
const KINDS: Record<string, RoadworkKind> = {
  road_closure: 'closed',
  multi_way_signals: 'lights',
  two_way_signals: 'lights',
  stop_go_boards: 'stop-go',
  convoy_workings: 'stop-go',
  lane_closure: 'lane',
  contra_flow: 'lane',
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const words = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function moment(value: unknown): string | null {
  const at = new Date(words(value));
  return words(value) === '' || Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** Whether a message can change what is on the map. More than half are about plans, which never were on it. */
export function matters(message: unknown): boolean {
  if (!isRecord(message) || !isRecord(message.object_data)) return true; // for the store to refuse, where it is seen
  if (message.object_type !== undefined && message.object_type !== 'PERMIT') return false;
  const state = message.object_data.work_status_ref;
  return !(words(message.event_type).startsWith('PERMIT') && (state === 'planned' || state === 'cancelled'));
}

function workOf(ref: string, data: Record<string, unknown>): Roadwork | null {
  // The state is that of the whole job. Only a start time says that this permit's part has begun.
  const since = moment(data.actual_start_date_time);
  if (data.work_status_ref !== 'in_progress' || since === null || moment(data.actual_end_date_time) !== null) return null;
  const kind = KINDS[words(data.current_traffic_management_type_ref) || words(data.traffic_management_type_ref)];
  const place = placeOf(words(data.works_location_coordinates));
  const end = moment(data.proposed_end_date);
  if (!kind || !place || end === null) return null;
  return {
    ref, kind, lat: place[0], lon: place[1], street: words(data.street_name), town: words(data.town) || words(data.area_name),
    who: words(data.promoter_organisation), since, until: ukParts(new Date(end)).date,
  };
}

/** Reads one message of the permit topic. Takes only what it needs, as more can be added to them at any time. */
export function readMessage(message: unknown): Change {
  if (!isRecord(message) || !isRecord(message.object_data)) throw new Error('This is no event of Street Manager');
  const ref = words(message.object_reference);
  const at = moment(message.event_time);
  const number = message.event_reference;
  if (ref === '' || at === null || !Number.isSafeInteger(number)) throw new Error('An event without its reference, time or number');
  return { ref, version: `${at}#${String(number).padStart(12, '0')}`, work: workOf(ref, message.object_data) };
}

/** Works still open this long after their last planned day: probably nobody reported that they ended. */
const FORGOTTEN_DAYS = 3;

export function isShown({ since, until }: Roadwork, now: Date): boolean {
  return Date.parse(since) <= now.getTime() && ukParts(now).date <= nextDate(until, FORGOTTEN_DAYS);
}
