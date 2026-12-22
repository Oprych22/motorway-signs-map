import { at, text } from '../shape.ts';
import type { Sign } from './types.ts';

/** National Highways sent something that is not the sign data we know how to read. */
export class ShapeError extends Error {
  override name = 'ShapeError';
}

/**
 * The words on a sign, or nothing for a blank one. National Highways writes a blank sign as empty
 * display settings, so anything else without readable lines is a change of format, not a blank sign.
 */
function readLines(message: unknown, need: <T>(value: T | undefined, field: string) => T): string[] {
  const settings = need(at(message, 'displayAreaSettings', 0, 'displayAreaSettings') ?? undefined, 'displayAreaSettings');
  if (typeof settings === 'object' && Object.keys(settings).length === 0) return [];
  const lines = at(settings, 'vmsTextDisplay', 'textLine');
  return need(Array.isArray(lines) ? (lines as unknown[]) : undefined, 'vmsTextDisplay.textLine')
    .map((line, i) => {
      const words = at(line, 'textLine', 'textLine');
      const index = at(line, 'lineIndex');
      return {
        index: typeof index === 'number' ? index : i,
        words: need(typeof words === 'string' ? words : undefined, 'textLine'),
      };
    })
    .sort((a, b) => a.index - b.index)
    .map(line => line.words);
}

function readSign(record: unknown): Sign {
  const status = at(record, 'vmsStatus', 0, 'vmsStatus');
  const details = at(status, 'vmsStatusExtensionG');
  const id = text(at(details, 'externalIdentifier'));
  if (id === undefined) throw new ShapeError('A sign has no externalIdentifier');

  const need = <T>(value: T | undefined, field: string): T => {
    if (value === undefined) throw new ShapeError(`Sign ${id} has no usable ${field}`);
    return value;
  };
  const number = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

  const point = at(details, 'vmsLocation', 'locPointLocation');
  const coordinates = at(point, 'pointByCoordinates', 'pointCoordinates');
  const position = at(point, 'supplementaryPositionalDescription');
  const message = need(at(status, 'vmsMessage', 0, 'vmsMessage') ?? undefined, 'vmsMessage');
  const setAt = text(at(message, 'timeLastSet'));

  return {
    id,
    road: need(text(at(position, 'roadInformation', 0, 'roadName')), 'roadName'),
    direction: text(at(position, 'supplementaryPositionalDescriptionExtensionG', 'direction')) ?? '',
    place: text(at(position, 'locationDescription')) ?? '',
    lat: need(number(at(coordinates, 'latitude')), 'latitude'),
    lon: need(number(at(coordinates, 'longitude')), 'longitude'),
    size: text(at(details, 'description')) ?? null,
    type: text(at(message, 'messageInformationType', 0)) ?? 'unknown',
    lines: readLines(message, need),
    setAt: need(setAt !== undefined && !Number.isNaN(Date.parse(setAt)) ? setAt : undefined, 'timeLastSet'),
  };
}

/**
 * Turn the pages of one snapshot into signs, sorted by id. The feed repeats some signs, across pages
 * too; when the copies differ (a sign changed between two page calls) the later one wins.
 */
export function parsePages(pages: unknown[]): Sign[] {
  const signs = new Map<string, Sign>();
  pages.forEach((page, i) => {
    const records = at(page, 'D2Payload', 'vmsControllerStatus');
    if (!Array.isArray(records)) throw new ShapeError(`Page ${i + 1} has no D2Payload.vmsControllerStatus list`);
    for (const record of records as unknown[]) {
      const sign = readSign(record);
      const seen = signs.get(sign.id);
      if (!seen || Date.parse(sign.setAt) > Date.parse(seen.setAt)) signs.set(sign.id, sign);
    }
  });
  return [...signs.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}
