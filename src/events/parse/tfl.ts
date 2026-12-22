import { at, text } from '../../shape.ts';
import { ShapeError } from '../../signs/parse.ts';
import type { RoadEvent } from '../types.ts';

/** TfL writes a point as the text '[lon,lat]'. */
function readPoint(point: unknown): [number, number][] {
  if (typeof point !== 'string') return [];
  try {
    const pair: unknown = JSON.parse(point);
    if (Array.isArray(pair) && typeof pair[0] === 'number' && typeof pair[1] === 'number') return [[pair[1], pair[0]]];
  } catch { /* an unreadable point is a missing point */ }
  return [];
}

export function parseTfl(pages: unknown[]): RoadEvent[] {
  const items = pages[0];
  if (!Array.isArray(items)) throw new ShapeError('TfL answer is not a list');
  return items.map((item: unknown): RoadEvent => {
    const id = text(at(item, 'id'));
    if (id === undefined) throw new ShapeError('A TfL disruption has no id');
    const title = [text(at(item, 'category')), text(at(item, 'subCategory'))].filter(Boolean).join(': ');
    return {
      source: 'tfl', id, kind: 'disruption', title,
      place: text(at(item, 'location')) ?? '',
      status: text(at(item, 'status')) ?? null,
      start: text(at(item, 'startDateTime')) ?? null,
      end: text(at(item, 'endDateTime')) ?? null,
      line: readPoint(at(item, 'point')),
    };
  });
}
