import { describe, expect, test } from 'vitest';
import { liveFiles, type LatestFile, type SignFacts } from '../../src/live/files.ts';
import { parsePages } from '../../src/signs/parse.ts';
import { readTraffic } from '../../src/traffic/read.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import { loadFixture } from '../fixtures/load.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const readAt = new Date('2026-12-15T15:00:00Z');
const M6 = 'M6/southbound/J19-J18';
const stretch = roads.byId.get(M6)!;
const [lat, lon] = stretch.line[Math.floor(stretch.line.length / 2)]!;

/** A sign standing half-way along M6 southbound J19-J18. */
const onM6 = (id: string): SignFacts => ({
  id, road: 'M6', direction: 'southbound', place: 'M6 southbound between J19 and J18', lat, lon, size: null,
});
/** A sign on no motorway, so only what it names counts. */
const offRoad = (id: string): SignFacts => ({ id, road: 'A1', direction: 'northbound', place: 'A1 northbound', lat: 52, lon: -1, size: null });

function read(signs: { facts: SignFacts; lines: string[]; setAt?: string }[]) {
  const latest: LatestFile = {
    checkedAt: '2026-12-15T15:00:00Z', changedAt: '2026-12-15T14:59:00Z', recorded: false, signsFile: 'signs-x.json',
    lit: signs.map(s => ({ id: s.facts.id, type: 'instructionOrMessage', lines: s.lines, setAt: s.setAt ?? '2026-12-15T14:30:00Z' })),
  };
  return readTraffic(latest, signs.map(s => s.facts), roads, readAt);
}
const on = (t: ReturnType<typeof read>, id: string) => t.stretches.find(s => s.id === id);

test('a queue on an A14 sign is on the A14, from the sign on', () => {
  const { line, km } = roads.byId.get('A14/eastbound/J21-J22')!;
  const [lat, lon] = line[Math.floor(line.length / 2)]!;
  const facts = { id: 'A14/0699A', road: 'A14', direction: 'eastBound', place: 'A14 eastbound between J21 and J22', lat, lon, size: null };
  const found = on(read([{ facts, lines: ['Queue', 'ahead[hca1]'] }]), 'A14/eastbound/J21-J22')!;
  expect(found).toMatchObject({ trouble: 'queue', here: ['A14/0699A'] });
  expect(found.fromKm).toBeGreaterThan(0);
  expect(found.fromKm).toBeLessThan(km);
});

describe('local trouble', () => {
  test('a queue applies from the sign forward, on its own carriageway only', () => {
    const t = read([{ facts: onM6('a'), lines: ['QUEUE', 'CAUTION'] }]);
    const s = on(t, M6)!;
    expect(s).toMatchObject({ trouble: 'queue', here: ['a'], named: [] });
    expect(s.fromKm).toBeGreaterThan(0);
    expect(s.fromKm).toBeLessThan(stretch.km);
    expect(t.stretches.some(x => x.id.startsWith('M6/northbound'))).toBe(false);
    expect(t.basedOn).toBe('2026-12-15T14:59:00Z');
    expect(t.readAt).toBe(readAt.toISOString());
  });

  test('after the junction, the next stretch from its start', () => {
    const t = read([{ facts: onM6('a'), lines: ['QUEUE', 'AFTER JCT'] }]);
    const next = roads.after(M6)!;
    expect(on(t, next.id)).toMatchObject({ trouble: 'queue', fromKm: 0, here: ['a'] });
    expect(on(t, M6)).toBeUndefined();
  });

  test('on the slip road, nothing on the main road; the card still lists it', () => {
    const t = read([{ facts: onM6('a'), lines: ['QUEUE', 'ON SLIP ROAD'] }]);
    expect(on(t, M6)).toMatchObject({ trouble: null, here: [], other: ['a'] });
  });
});

describe('named runs and hold-ups', () => {
  const run = roads.run('M25', 'J7', 'J5')!;

  test('two signs naming M25 J7-J5 paint the whole run and make one hold-up', () => {
    const t = read([{ facts: offRoad('x'), lines: ['M25 J7-J5', 'CONGESTION'] }, { facts: offRoad('y'), lines: ['M25 J7-J5', 'CONGESTION'] }]);
    for (const s of run) expect(on(t, s.id)).toMatchObject({ trouble: 'slow', fromKm: 0, named: ['x', 'y'] });
    expect(t.holdUps).toHaveLength(1);
    expect(t.holdUps[0]).toMatchObject({ id: run[0]!.id, trouble: 'slow', naming: ['x', 'y'], stretches: run.map(s => s.id) });
  });

  test('touching runs are one hold-up', () => {
    const t = read([{ facts: offRoad('x'), lines: ['M25 J7-J6', 'CONGESTION'] }, { facts: offRoad('y'), lines: ['M25 J6-J5', 'QUEUE'] }]);
    expect(t.holdUps).toHaveLength(1);
    expect(t.holdUps[0]).toMatchObject({ id: 'M25/anti-clockwise/J7-J6', trouble: 'queue', naming: ['x', 'y'] });
    expect(t.holdUps[0]!.stretches).toEqual(run.map(s => s.id));
  });

  test('a local queue inside a hold-up: worst wins, and the sign is local to it', () => {
    const inside = run[0]!;
    const [la, lo] = inside.line[1]!;
    const local: SignFacts = { id: 'q', road: 'M25', direction: 'anti-clockwise', place: `M25 anti-clockwise between ${inside.from} and ${inside.to}`, lat: la, lon: lo, size: null };
    const t = read([{ facts: offRoad('x'), lines: ['M25 J7-J5', 'CONGESTION'] }, { facts: local, lines: ['QUEUE', 'AHEAD'] }]);
    expect(on(t, inside.id)).toMatchObject({ trouble: 'queue', fromKm: 0, here: ['q'], named: ['x'] });
    expect(t.holdUps[0]).toMatchObject({ trouble: 'queue', local: ['q'] });
  });

  test('named roadworks are no hold-up and no trouble', () => {
    const t = read([{ facts: offRoad('x'), lines: ['M62 J11-J12', 'TECH REPAIRS'] }]);
    expect(t.holdUps).toEqual([]);
    expect(on(t, 'M62/eastbound/J11-J12')).toMatchObject({ trouble: null, other: ['x'] });
  });

  test('a run not in the network counts as unplaced', () => {
    const t = read([{ facts: offRoad('x'), lines: ['A12 J25-J22', '15 MINS DELAY'] }]);
    expect(t).toMatchObject({ unplaced: 1, holdUps: [], stretches: [] });
  });

  test('another road closed is unplaced, not painted where the sign stands', () => {
    const t = read([{ facts: onM6('a'), lines: ['A1 CLOSED', 'AFTER A47'] }]);
    expect(t).toMatchObject({ unplaced: 1, stretches: [] });
  });

  test('who names a stretch as closed: only signs set in the last 12 hours', () => {
    const closed = ['M25 J7-J5', 'CLOSED'];
    const old = { facts: offRoad('old'), lines: closed, setAt: '2026-12-14T09:00:00Z' };
    const t = read([old, { facts: offRoad('new'), lines: closed }, { facts: offRoad('z'), lines: ['M25 J7-J5', 'QUEUE'] }]);
    for (const s of run) expect(on(t, s.id)).toMatchObject({ trouble: 'closed', closedBy: ['new'], named: ['new', 'z'] });
    const left = read([old, { ...old, facts: offRoad('older') }, { facts: offRoad('y'), lines: ['QUEUE'] }]);
    expect(left.stretches).toEqual([]);
    expect(on(read([{ facts: onM6('a'), lines: ['ROAD', 'CLOSED'] }]), M6)).not.toHaveProperty('closedBy');
  });

  test('closed, with the run below: that run, not where the sign stands', () => {
    const t = read([{ facts: onM6('a'), lines: ['CLOSED', 'M25 J7-J5'] }]);
    expect(on(t, M6)).toBeUndefined();
    expect(on(t, run[0]!.id)).toMatchObject({ trouble: 'closed', named: ['a'], here: [] });
  });

  test('since is the earliest set time of the signs that set it', () => {
    const t = read([
      { facts: offRoad('x'), lines: ['M25 J7-J5', 'CONGESTION'], setAt: '2026-12-15T14:40:00Z' },
      { facts: offRoad('y'), lines: ['M25 J7-J5', 'CONGESTION'], setAt: '2026-12-15T14:20:00Z' },
    ]);
    expect(on(t, run[0]!.id)!.since).toBe('2026-12-15T14:20:00Z');
  });
});

test('unread messages are counted', () => {
  expect(read([{ facts: onM6('a'), lines: ['[hcd6]'] }]).unread).toBe(1);
});

test('the capture of 2026-12-15 has a hold-up named by many signs, and reads the same every time', () => {
  const { latest, facts } = liveFiles(parsePages(loadFixture()), { checkedAt: 'c', changedAt: 'x', recorded: false });
  const a = readTraffic(latest, facts, roads, readAt);
  const b = readTraffic(latest, [...facts].reverse(), roads, readAt);
  expect(a.holdUps[0]!.naming.length).toBeGreaterThanOrEqual(5);
  expect(a.unread / latest.lit.length).toBeLessThan(0.05);
  expect(b).toEqual(a);
});

describe('a sign nobody switched off', () => {
  /** A sign far away, set at 14:30: the newest, which the others' age is measured from. */
  const fresh = { facts: offRoad('fresh'), lines: ['THINK BIKE'], setAt: '2026-12-15T14:30:00Z' };

  test('a queue set over 12 hours before the newest message paints nothing', () => {
    const t = read([fresh, { facts: onM6('a'), lines: ['QUEUE', 'AHEAD'], setAt: '2026-12-15T02:29:00Z' }]);
    expect(on(t, M6)).toBeUndefined();
  });

  test('one set 11 hours 59 minutes before it still does', () => {
    const t = read([fresh, { facts: onM6('a'), lines: ['QUEUE', 'AHEAD'], setAt: '2026-12-15T02:31:00Z' }]);
    expect(on(t, M6)).toMatchObject({ trouble: 'queue', here: ['a'] });
  });

  test('a stuck named run paints nothing and is no hold-up', () => {
    const t = read([fresh, { facts: offRoad('x'), lines: ['M6 J19-J18', 'DELAYS'], setAt: '2026-12-10T08:00:00Z' }]);
    expect(t.stretches).toEqual([]);
    expect(t.holdUps).toEqual([]);
    expect(t.unplaced).toBe(0);
  });

  test('nor a closure: A14 J8-J3 was still "closed" on two signs 3 months after 2026-09-21', () => {
    const old = { facts: offRoad('x'), lines: ['A14 J8-J3', 'closed'], setAt: '2026-09-21T18:52:27Z' };
    const t = read([fresh, old, { ...old, facts: offRoad('y') }]);
    expect(t).toMatchObject({ stretches: [], holdUps: [], unplaced: 0 });
    const standing = read([fresh, { facts: onM6('a'), lines: ['ROAD', 'CLOSED'], setAt: '2026-12-15T02:29:00Z' }]);
    expect(standing.stretches).toEqual([]);
  });

  test('an old closure is kept apart, for the diversions: named, standing there, or after the next junction', () => {
    const setAt = '2026-12-15T02:29:00Z';
    const t = read([
      fresh,
      { facts: offRoad('x'), lines: ['M25 J7-J5', 'CLOSED'], setAt },
      { facts: onM6('a'), lines: ['ROAD', 'CLOSED'], setAt },
      { facts: onM6('b'), lines: ['QUEUE', 'AHEAD'], setAt },
    ]);
    expect(t.stretches).toEqual([]);
    expect(t.oldClosed).toEqual([M6, ...roads.run('M25', 'J7', 'J5')!.map(s => s.id)].sort());
    expect(read([fresh])).not.toHaveProperty('oldClosed');
  });

  test('a closure of 11 hours 59 minutes is one', () => {
    const t = read([fresh, { facts: offRoad('x'), lines: ['A14 J8-J3', 'closed'], setAt: '2026-12-15T02:31:00Z' }]);
    for (const id of ['J8-J7', 'J7-J6', 'J6-J5', 'J5-J4', 'J4-J3']) {
      expect(on(t, `A14/westbound/${id}`)).toMatchObject({ trouble: 'closed', named: ['x'], closedBy: ['x'] });
    }
  });

  test('a recording played back days later keeps its queues', () => {
    const { latest, facts } = liveFiles(parsePages(loadFixture()), { checkedAt: '', changedAt: '2026-12-15T14:55:00Z', recorded: true });
    const queues = (at: string) => readTraffic(latest, facts, roads, new Date(at)).stretches.filter(s => s.trouble === 'queue').map(s => s.id);
    expect(queues('2026-12-18T15:00:00Z')).toEqual(queues('2026-12-15T15:00:00Z'));
    expect(queues('2026-12-18T15:00:00Z').length).toBeGreaterThan(5);
  });

  test('a message set in the future does not make the others look old', () => {
    const t = read([{ ...fresh, setAt: '2027-12-15T14:30:00Z' }, { facts: onM6('a'), lines: ['QUEUE', 'AHEAD'] }]);
    expect(on(t, M6)).toMatchObject({ trouble: 'queue' });
  });

  test('a set time that cannot be read is not old', () => {
    const t = read([fresh, { facts: onM6('a'), lines: ['QUEUE', 'AHEAD'], setAt: 'sometime' }]);
    expect(on(t, M6)).toMatchObject({ trouble: 'queue' });
  });
});

describe('journey times of a sign that nobody changes any more', () => {
  const times = (minutes: number): string[] => [`J18 ${minutes} MINS`];
  const other = { facts: offRoad('other'), lines: ['CAUTION'], setAt: '2026-12-15T14:55:00Z' };

  test('count up to 6 hours after they were set: at night they can rightly stay the same', () => {
    const t = read([{ facts: onM6('a'), lines: times(40), setAt: '2026-12-15T09:00:00Z' }, other]);
    expect(on(t, M6)).toMatchObject({ trouble: 'slow', speed: { at: '2026-12-15T09:00:00Z' } });
  });

  test('say nothing after that, no speed and no slow traffic (M62 J21-J22, 54 days, seen 2026-12-20)', () => {
    const t = read([{ facts: onM6('a'), lines: times(40), setAt: '2026-12-15T08:50:00Z' }, other]);
    expect(on(t, M6)).toBeUndefined();
  });

  test('leave the stretch to a sign that is still changed', () => {
    const t = read([
      { facts: onM6('a'), lines: times(40), setAt: '2026-10-27T08:50:00Z' },
      { facts: onM6('b'), lines: times(5), setAt: '2026-12-15T14:50:00Z' }, other,
    ]);
    expect(on(t, M6)).toMatchObject({ speed: { at: '2026-12-15T14:50:00Z' } });
  });
});
