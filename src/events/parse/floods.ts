import { at, text } from '../../shape.ts';
import { ShapeError } from '../../signs/parse.ts';
import type { RoadEvent } from '../types.ts';

const zoneOffsetMinutes = (utcMs: number): number => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utcMs));
  const n = (type: string) => Number(parts.find(p => p.type === type)!.value);
  const shown = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((shown - utcMs) / 60_000);
};

/** The Environment Agency writes UK wall-clock time with no zone: '2026-07-01T16:06:00' -> UTC. */
export function ukTimeToUtc(local: string): string {
  const asIfUtc = Date.parse(`${local}Z`);
  if (Number.isNaN(asIfUtc)) throw new ShapeError(`Not a time: ${local}`);
  // Two passes: the offset must be the one in force at the real instant, not at the guess.
  const first = asIfUtc - zoneOffsetMinutes(asIfUtc) * 60_000;
  return new Date(asIfUtc - zoneOffsetMinutes(first) * 60_000).toISOString();
}

export function parseFloods(pages: unknown[]): RoadEvent[] {
  const items = at(pages[0], 'items');
  if (!Array.isArray(items)) throw new ShapeError('Flood answer has no items list');
  return items.map((item: unknown): RoadEvent => {
    const id = text(at(item, 'floodAreaID'));
    if (id === undefined) throw new ShapeError('A flood item has no floodAreaID');
    const severity = text(at(item, 'severity')) ?? 'Flood';
    const raised = text(at(item, 'timeRaised'));
    const level = at(item, 'severityLevel');
    return {
      source: 'floods', id, kind: 'flood', title: severity,
      place: text(at(item, 'description')) ?? '',
      // "Warning no longer in force" stays as an event; the status says so.
      status: severity,
      // A time with a zone, or garbage, throws on purpose: a changed format should raise the
      // late-source alarm, and the raw answer is already saved.
      start: raised === undefined ? null : ukTimeToUtc(raised),
      end: null, line: [],
      // 1 severe flood warning, 2 flood warning, 3 flood alert, 4 no longer in force.
      level: typeof level === 'number' ? level : null,
    };
  });
}
