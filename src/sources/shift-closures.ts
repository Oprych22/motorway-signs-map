import { at, text } from '../shape.ts';

const DAY_MS = 86_400_000;

/**
 * Whole days to add so the capture's moment lands on the latest same time of day at or before `now`. At 02:00 that
 * is yesterday's, so the night that is on now replays as the capture's night, not tomorrow's. Days are UTC days, so
 * across a clock change the replayed closures sit an hour off UK time: a replay, not a fact.
 */
export function shiftDays(capturedAt: Date, now: Date): number {
  return Math.floor((now.getTime() - capturedAt.getTime()) / DAY_MS);
}

/** The record inside its type wrapper ({ sitRoadOrCarriagewayOrLaneManagement: record }), as the parser reads it. */
const recordOf = (wrapped: unknown): Record<string, unknown> | undefined => {
  if (wrapped === null || typeof wrapped !== 'object') return undefined;
  const record: unknown = Object.values(wrapped as Record<string, unknown>)[0];
  return record !== null && typeof record === 'object' ? (record as Record<string, unknown>) : undefined;
};

const timeOf = (value: unknown): number | null => {
  const t = Date.parse(text(value) ?? '');
  return Number.isNaN(t) ? null : t;
};

/**
 * Staging plays back the closures of 2026-12-15 14:55 UTC. Returns new pages (the input is untouched) with every
 * closure moved by `shiftDays`, keeping its time of day and its length, and its status set from the moved times as
 * National Highways would have it now: inside its window `active`, before it `planned`; a `suspended` one stays so.
 * Closures over by `now` are dropped, and a situation left with no records goes too.
 */
export function shiftClosures(pages: unknown[], capturedAt: Date, now: Date): unknown[] {
  const shift = shiftDays(capturedAt, now) * DAY_MS;
  const nowMs = now.getTime();
  return structuredClone(pages).map(page => {
    const payload = at(page, 'D2Payload');
    const situations = at(payload, 'situation');
    if (!Array.isArray(situations)) return page;
    (payload as Record<string, unknown>).situation = (situations as unknown[]).flatMap(situation => {
      const records = at(situation, 'situationRecord');
      if (!Array.isArray(records)) return [situation];
      const kept = (records as unknown[]).filter(wrapped => {
        const record = recordOf(wrapped);
        const validity = at(record, 'validity') as Record<string, unknown> | undefined;
        const times = at(validity, 'validityTimeSpecification') as Record<string, unknown> | undefined;
        if (validity === undefined || times === undefined) return true;
        const start = timeOf(times.overallStartTime);
        const end = timeOf(times.overallEndTime);
        if (start !== null) times.overallStartTime = new Date(start + shift).toISOString();
        if (end !== null) times.overallEndTime = new Date(end + shift).toISOString();
        if (end !== null && end + shift < nowMs) return false;
        if (validity.validityStatus !== 'suspended' && start !== null) {
          validity.validityStatus = start + shift <= nowMs ? 'active' : 'planned';
        }
        return true;
      });
      if (kept.length === 0) return [];
      (situation as Record<string, unknown>).situationRecord = kept;
      return [situation];
    });
    return page;
  });
}
