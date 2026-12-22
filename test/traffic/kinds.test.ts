import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { readMessage, worst } from '../../src/traffic/kinds.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { loadFixture } from '../fixtures/load.ts';

describe('readMessage', () => {
  test('a queue, with or without symbol codes', () => {
    expect(readMessage(['QUEUE', 'CAUTION'])).toMatchObject({ kind: 'queue', trouble: 'queue', afterJunction: false });
    expect(readMessage(['Queue', 'ahead[hca1]'])).toMatchObject({ kind: 'queue', trouble: 'queue' });
  });

  test('after the junction, and on the slip road', () => {
    expect(readMessage(['QUEUE', 'AFTER JCT'])).toMatchObject({ trouble: 'queue', afterJunction: true });
    expect(readMessage(['QUEUE', 'ON SLIP ROAD'])).toMatchObject({ kind: 'queue', onSlipRoad: true, trouble: null });
  });

  test('incidents are slow', () => {
    expect(readMessage(['REPORT OF', 'OBSTRUCTION'])).toMatchObject({ kind: 'incident', trouble: 'slow' });
    expect(readMessage(['STRANDED', 'VEHICLE-SLOW'])).toMatchObject({ kind: 'incident', trouble: 'slow' });
  });

  test('congestion named on a run of junctions', () => {
    expect(readMessage(['M25 J7-J5', 'CONGESTION'])).toMatchObject({
      kind: 'slow', trouble: 'slow', named: [{ road: 'M25', from: 'J7', to: 'J5' }], elsewhere: false,
    });
  });

  test('a delay named on a run', () => {
    expect(readMessage(['A14 J55-J54', '15 MINS DELAY'])).toMatchObject({
      kind: 'delay', trouble: 'slow', named: [{ road: 'A14', from: 'J55', to: 'J54' }], times: [],
    });
  });

  test('a closed run', () => {
    expect(readMessage(['A14 J8-J3', 'closed'])).toMatchObject({ kind: 'closed', trouble: 'closed' });
  });

  test('closed, with the run on a later line: about that run', () => {
    expect(readMessage(['CLOSED', 'M6 J9-J10'])).toMatchObject({ kind: 'closed', trouble: 'closed', named: [{ road: 'M6', from: 'J9', to: 'J10' }], elsewhere: false });
    expect(readMessage(['ROAD CLOSED', 'A1M J56-J57', 'FOLLOW DIVERSION'])).toMatchObject({ named: [{ road: 'A1(M)', from: 'J56', to: 'J57' }] });
    expect(readMessage(['M6 J9-J10', 'CLOSED', 'M5 J1-J2']).named).toEqual([{ road: 'M6', from: 'J9', to: 'J10' }]);
    expect(readMessage(['EXIT CLOSED', 'M6 J9-J10'])).toMatchObject({ onSlipRoad: true, trouble: null });
  });

  test.each([
    [['A417 CLOSED', 'M5 J12-J11 DELAYS']],
    [['A417 CLOSED', 'M5 J12-J11']],
    [['M5 J12-J11 DELAYS', 'A417 CLOSED']],
    [['M5 J12-J11', 'DELAYS', 'A417 CLOSED']],
    [['CLOSED', 'M5 J12-J11', 'USE A38']],
    [['CLOSED', 'M5 J12-J11 DELAYS']],
    [['ROAD CLOSED', 'M5 J12-J11 30 MINS']],
  ])('closed, but not surely the run below: %j', lines => {
    expect(readMessage(lines).named).toEqual([]);
  });

  test.each([
    [['M5 J12-J11', 'A417 CLOSED']],
    [['M5 J12-J11 DELAYS', 'M5 CLOSED']],
    [['M5 J12-J11', 'CLOSED', 'DELAYS ON A417']],
    [['M5 J12-J11 CLOSED', 'A417 CLOSED', 'DELAYS']],
  ])('the run on the first line stays closed: %j', lines => {
    expect(readMessage(lines).named).toEqual([{ road: 'M5', from: 'J12', to: 'J11' }]);
  });

  test('a run on a later line of any other message is not read: it stays where the sign stands', () => {
    for (const lines of [['QUEUE', 'M6 J9-J10'], ['LANE CLOSED', 'M6 J9-J10'], ['DELAYS', 'M6 J9-J10']]) expect(readMessage(lines).named).toEqual([]);
  });

  test('services closed is not the road closed', () => {
    expect(readMessage(['A2 COBHAM', 'SVCS CLOSED'])).toMatchObject({ kind: 'information', trouble: null });
  });

  test('lanes or the hard shoulder closed is roadworks, not the road closed; the rest of the message still counts', () => {
    for (const words of ['LANE CLOSED', '2 LANES CLOSED', 'LANE 1 CLOSED', 'LANES 1 & 2 CLOSED', 'RIGHT LANE CLOSED', 'HARD SHOULDER CLOSED']) {
      expect(readMessage(['M6 J5-J6', words]), words).toMatchObject({ kind: 'roadworks', trouble: null });
    }
    expect(readMessage(['LANE 1 CLOSED', 'QUEUE AHEAD'])).toMatchObject({ kind: 'queue', trouble: 'queue' });
    expect(readMessage(['2 LANES CLOSED', 'ACCIDENT'])).toMatchObject({ kind: 'incident', trouble: 'slow' });
    expect(readMessage(['M6 J5-J6', 'CLOSED'])).toMatchObject({ kind: 'closed', trouble: 'closed' });
  });

  test('an exit or a junction closed marks only the slip road', () => {
    expect(readMessage(['J5 EXIT CLOSED'])).toMatchObject({ trouble: null, onSlipRoad: true });
    expect(readMessage(['M69 J1', 'CLOSED'])).toMatchObject({ trouble: null, onSlipRoad: true });
  });

  test('another road closed is about that road, not this one', () => {
    expect(readMessage(['A1 CLOSED', 'AFTER A47'])).toMatchObject({ kind: 'closed', trouble: 'closed', elsewhere: true, named: [] });
  });

  test('planned work with a date or a time range is information', () => {
    expect(readMessage(['M5 J1 18 DEC', 'DELAYS 5-8PM'])).toMatchObject({ kind: 'information', trouble: null, named: [] });
    expect(readMessage(['A303 WEST', 'STONEHENGE', '21-22 DEC', 'EXPECT DELAY'])).toMatchObject({ kind: 'information', trouble: null });
  });

  test('named roadworks', () => {
    const r = readMessage(['M62 J11-J12', 'TECH REPAIRS', 'IN PROGRESS']);
    expect(r).toMatchObject({ kind: 'roadworks', trouble: null });
    expect(r.named).toHaveLength(1);
  });

  test('slow down makes weather slow', () => {
    expect(readMessage(['FOG', 'SLOW DOWN'])).toMatchObject({ kind: 'weather', trouble: 'slow' });
  });

  test('campaigns and notices are information', () => {
    for (const lines of [['SAFE TYRES', 'SAVE LIVES'], ['DART CHARGE', 'PAY ONLINE'], ['M6 TOLL CLEAR']]) {
      expect(readMessage(lines)).toMatchObject({ kind: 'information', trouble: null });
    }
  });

  test('journey times to several junctions', () => {
    expect(readMessage(['J41 25 MINS', 'J44 36 MINS', 'J49 57 MINS'])).toMatchObject({
      kind: 'journeyTime', trouble: null,
      times: [{ to: 'J41', minutes: 25 }, { to: 'J44', minutes: 36 }, { to: 'J49', minutes: 57 }],
    });
  });

  test('a journey time with miles', () => {
    expect(readMessage(['TO J65 GATESHEAD', '20 MILES', '21 MINS']).times).toEqual([{ to: 'J65', minutes: 21, miles: 20 }]);
  });

  test('journey times to roads', () => {
    expect(readMessage(['J46 8 MINS', 'A1M 13 MINS']).times[1]).toEqual({ to: 'A1(M)', minutes: 13 });
    expect(readMessage(['TO M25', '4 MINS']).times).toEqual([{ to: 'M25', minutes: 4 }]);
  });

  test('only a symbol is unread', () => {
    expect(readMessage(['[hcd6]'])).toMatchObject({ kind: 'unread', trouble: null });
  });
});

test('worst wins: closed, then queue, then slow', () => {
  expect(worst('slow', 'queue')).toBe('queue');
  expect(worst('queue', 'closed')).toBe('closed');
  expect(worst(null, 'slow')).toBe('slow');
  expect(worst(null, null)).toBe(null);
});

test('every message in the capture of 2026-12-15 reads as recorded', () => {
  const messages = new Set(parsePages(loadFixture()).filter(s => s.lines.length > 0).map(s => JSON.stringify(s.lines)));
  expect(messages.size).toBe(659);
  const lines = [...messages]
    .map(m => {
      const said = JSON.parse(m) as string[];
      const r = readMessage(said);
      return `${r.kind} | ${r.trouble ?? '-'} | ${said.join(' / ')}`;
    })
    .sort();
  const file = new URL('./kinds-2026-12-15.txt', import.meta.url);
  const got = lines.join('\n') + '\n';
  if (!existsSync(file)) {
    writeFileSync(file, got);
    throw new Error('kinds-2026-12-15.txt written: read it before committing');
  }
  expect(got).toBe(readFileSync(file, 'utf8'));
  const unread = lines.filter(l => l.startsWith('unread')).length;
  expect(unread / lines.length).toBeLessThan(0.05);
});
