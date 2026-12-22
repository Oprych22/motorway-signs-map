import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parseFloods, ukTimeToUtc } from '../../../src/events/parse/floods.ts';
import { parseHolidays } from '../../../src/events/parse/holidays.ts';
import { parseTfl } from '../../../src/events/parse/tfl.ts';
import { parseWarnings } from '../../../src/events/parse/warnings.ts';
import { ShapeError } from '../../../src/signs/parse.ts';

const fixture = (name: string): string => readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8');
const json = (name: string): unknown => JSON.parse(fixture(name));

describe('floods', () => {
  test('reads a flood alert', () => {
    const events = parseFloods([json('floods.json')]);
    expect(events.find(e => e.id === '031WAF114')).toEqual({
      source: 'floods', id: '031WAF114', kind: 'flood', title: 'Flood alert',
      place: 'Severn Vyrnwy confluence', status: 'Flood alert',
      start: '2026-12-15T16:06:22.000Z', end: null, line: [], level: 3,
    });
  });

  test('keeps the severity level, a number or null', () => {
    expect(parseFloods([json('floods.json')]).map(e => e.level)).toEqual([3, 4]);
    expect(parseFloods([{ items: [{ floodAreaID: 'X', severityLevel: 'high' }] }])[0]!.level).toBeNull();
  });

  test('keeps a warning that is no longer in force, with that severity as status', () => {
    const page = { items: [{ floodAreaID: 'X1', description: 'Somewhere', severity: 'Warning no longer in force', timeRaised: '2026-07-01T10:00:00' }] };
    const [event] = parseFloods([page]);
    expect(event).toMatchObject({ id: 'X1', status: 'Warning no longer in force', start: '2026-07-01T09:00:00.000Z' });
  });

  test('a time with a zone or garbage is a ShapeError, on purpose', () => {
    for (const timeRaised of ['2026-12-15T16:06:22+01:00', 'soon']) {
      expect(() => parseFloods([{ items: [{ floodAreaID: 'X', timeRaised }] }])).toThrow(ShapeError);
    }
  });

  test('ukTimeToUtc is right in July and December', () => {
    expect(ukTimeToUtc('2026-07-01T16:06:00')).toBe('2026-07-01T15:06:00.000Z');
    expect(ukTimeToUtc('2026-12-15T16:06:00')).toBe('2026-12-15T16:06:00.000Z');
  });

  test('ukTimeToUtc handles the clock changes', () => {
    expect(ukTimeToUtc('2026-03-29T02:30:00')).toBe('2026-03-29T01:30:00.000Z');
    expect(ukTimeToUtc('2026-10-25T00:30:00')).toBe('2026-10-24T23:30:00.000Z');
  });
});

describe('tfl', () => {
  const page = json('tfl.json') as Record<string, unknown>[];

  test('reads a disruption', () => {
    const events = parseTfl([page]);
    expect(events).toHaveLength(5);
    expect(events.find(e => e.id === 'TIMS-239719')).toMatchObject({
      source: 'tfl', kind: 'disruption', title: 'Surface damage: Pothole',
      place: '[A406] NORTH CIRCULAR ROAD (IG1 ,IG4 ) (Redbridge)', status: 'Active',
      line: [[51.576153, 0.044275]], start: '2026-12-15T13:36:18Z', end: '2026-12-15T23:59:59Z',
    });
  });

  test('a malformed point keeps an empty line', () => {
    const [event] = parseTfl([[{ ...page[0]!, point: 'junk' }]]);
    expect(event!.line).toEqual([]);
  });

  test('an item with no point keeps an empty line', () => {
    const noPoint = { ...page[0]! };
    delete noPoint.point;
    const [event] = parseTfl([[noPoint]]);
    expect(event!.line).toEqual([]);
  });
});

describe('holidays', () => {
  test('England and Wales only', () => {
    const events = parseHolidays([json('holidays.json')]);
    expect(events.find(e => e.id === '2026-12-25')).toMatchObject({
      source: 'holidays', kind: 'holiday', title: 'Christmas Day', start: '2026-12-25', end: '2026-12-25',
    });
    const all = (json('holidays.json') as Record<string, { events: unknown[] }>);
    expect(events).toHaveLength(all['england-and-wales']!.events.length);
  });
});

describe('warnings', () => {
  test('the empty feed gives nothing', () => {
    expect(parseWarnings([fixture('warnings-none.xml')])).toEqual([]);
  });

  test('reads the invented item', () => {
    const [event] = parseWarnings([fixture('warnings-made-up.xml')]);
    expect(event).toMatchObject({
      source: 'warnings', kind: 'weatherWarning', id: 'made-up-wind-kent',
      title: 'Yellow warning of wind affecting Kent', start: null, end: null, line: [],
    });
  });

  test('an item with only a title is kept, its id a hash of the title', () => {
    const xml = '<rss><channel><item><title>Just a title</title></item></channel></rss>';
    const [a] = parseWarnings([xml]);
    const [b] = parseWarnings([xml]);
    expect(a).toMatchObject({ title: 'Just a title', place: '', status: null });
    expect(a!.id).toMatch(/^[0-9a-f]{16}$/);
    expect(a!.id).toBe(b!.id);
  });

  test('an item with nothing at all is kept', () => {
    expect(parseWarnings(['<rss><channel><item/></channel></rss>'])).toHaveLength(1);
  });

  test('several items give several events', () => {
    const xml = '<rss><channel><item><title>A</title></item><item><title>B</title></item></channel></rss>';
    expect(parseWarnings([xml]).map(e => e.title)).toEqual(['A', 'B']);
  });

  test('decodes the standard entities in titles', () => {
    const xml = '<rss><channel><item><title>Wind &amp; rain &lt;Kent&gt;</title></item></channel></rss>';
    expect(parseWarnings([xml])[0]!.title).toBe('Wind & rain <Kent>');
  });

  const feed = (...items: string[]) => `<rss><channel>${items.map(i => `<item>${i}</item>`).join('')}</channel></rss>`;

  test('a guid with an attribute gives its text', () => {
    expect(parseWarnings([feed('<guid isPermaLink="false">123</guid>')])[0]!.id).toBe('123');
  });

  test('two items with the same title and different descriptions both stay', () => {
    const events = parseWarnings([feed('<title>Wind</title><description>A</description>', '<title>Wind</title><description>B</description>')]);
    expect(new Set(events.map(e => e.id)).size).toBe(2);
  });

  test('two items with the same link and different titles both stay', () => {
    const events = parseWarnings([feed('<link>http://x/w</link><title>A</title>', '<link>http://x/w</link><title>B</title>')]);
    expect(new Set(events.map(e => e.id)).size).toBe(2);
  });

  test('ids do not depend on the order of the feed', () => {
    const a = '<link>http://x/w</link><title>A</title>';
    const b = '<link>http://x/w</link><title>B</title>';
    const ids = (xml: string) => Object.fromEntries(parseWarnings([xml]).map(e => [e.title, e.id]));
    expect(ids(feed(a, b))).toEqual(ids(feed(b, a)));
  });

  test('a page that is not RSS throws ShapeError', () => {
    expect(() => parseWarnings(['<html><body>Oops</body></html>'])).toThrow(ShapeError);
    expect(() => parseWarnings(['not xml at all'])).toThrow(ShapeError);
  });
});

describe('every parser refuses the wrong shape', () => {
  const bad = [{ error: 'x' }];
  test.each([['floods', parseFloods], ['tfl', parseTfl], ['holidays', parseHolidays], ['warnings', parseWarnings]] as const)(
    '%s throws ShapeError on an error object', (_name, parse) => {
      expect(() => parse(bad)).toThrow(ShapeError);
    });
  test.each([['floods', parseFloods], ['tfl', parseTfl], ['holidays', parseHolidays], ['warnings', parseWarnings]] as const)(
    '%s throws ShapeError on an html string', (_name, parse) => {
      expect(() => parse(['<html>Oops</html>'])).toThrow(ShapeError);
    });
});
