import { at, text } from '../../shape.ts';
import { ShapeError } from '../../signs/parse.ts';
import type { RoadEvent } from '../types.ts';

/** England and Wales only: the roads we watch are there. */
export function parseHolidays(pages: unknown[]): RoadEvent[] {
  const events = at(pages[0], 'england-and-wales', 'events');
  if (!Array.isArray(events)) throw new ShapeError('Bank holiday answer has no england-and-wales events');
  return events.map((e: unknown): RoadEvent => {
    const date = text(at(e, 'date'));
    if (date === undefined) throw new ShapeError('A bank holiday has no date');
    return {
      source: 'holidays', id: date, kind: 'holiday', title: text(at(e, 'title')) ?? '',
      place: '', status: null, start: date, end: date, line: [],
    };
  });
}
