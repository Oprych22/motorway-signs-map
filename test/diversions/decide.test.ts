import { describe, expect, test } from 'vitest';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import { readTraffic } from '../../src/traffic/read.ts';
import { closedRun, mayShow, runKey, type Roads } from '../../src/diversions/decide.ts';
import type { Route } from '../../src/diversions/types.ts';
import type { Issue, IssuesFile, StretchIssues } from '../../src/issues/types.ts';
import type { StretchTraffic, Trouble } from '../../src/traffic/types.ts';

const [J35, J34, J33, J32] = ['M6/southbound/J35-J34', 'M6/southbound/J34-J33', 'M6/southbound/J33-J32', 'M6/southbound/J32-J31'];

const NOW = '2026-12-19T22:00:00Z';
const issue = (over: Partial<Issue>): Issue => ({
  source: 'closures', id: 'NH1/1', kind: 'closed', what: 'Closed', detail: '', start: '2026-12-19T21:00:00Z', end: '2026-12-20T05:00:00Z', confirmed: true, ...over,
});
const planned = issue({});
const onSigns = issue({ id: 'signs/a/1', end: null });
const at = (id: string, now: Issue[], more: Partial<StretchIssues> = {}): StretchIssues => ({ id, now, comingUp: [], worst: null, symbol: null, ...more });

interface Over { planned?: string[]; unplaced?: string[]; late?: boolean; naming?: string[] }
/** The signs' word on stretches, each named by two signs, and what the closures say. */
function roads(signs: Record<string, Trouble>, stretches: StretchIssues[] = [], o: Over = {}): Roads {
  const read = { readAt: NOW, late: false };
  const issues: IssuesFile = {
    generatedAt: NOW, sources: { closures: { ...read, late: o.late ?? false }, weather: read, floods: read }, stretches, floods: [],
    counts: { closed: 0, floods: 0, weather: {} }, unplaced: 0, plannedShut: { stretches: o.planned ?? [], roads: o.unplaced ?? [] },
  };
  const named = o.naming ?? ['A', 'B'];
  const traffic = Object.entries(signs).map(([id, trouble]): StretchTraffic => ({
    id, trouble, fromKm: 0, here: [], named, ...(trouble === 'closed' && named.length > 0 ? { closedBy: named } : {}), since: null, other: [],
  }));
  return { issues, traffic: { basedOn: '', readAt: '', stretches: traffic, holdUps: [], unread: 0, unplaced: 0 } };
}

describe('closedRun', () => {
  test('a stretch that two signs name as closed', () => {
    expect(closedRun(J33, roads({ [J33]: 'closed' }))).toEqual([J33]);
  });

  test('not one that a single sign names, or that is closed by a sign standing on it', () => {
    expect(closedRun(J33, roads({ [J33]: 'closed' }, [], { naming: ['A'] }))).toBeNull();
    expect(closedRun(J33, roads({ [J33]: 'closed' }, [], { naming: [] }))).toBeNull();
  });

  test('a stretch with an unplanned closure of the whole road, whatever the signs say', () => {
    expect(closedRun(J33, roads({}, [at(J33, [onSigns])]))).toEqual([J33]);
    expect(closedRun(J33, roads({ [J33]: 'closed' }, [at(J33, [onSigns])], { naming: ['A'] }))).toEqual([J33]);
  });

  test.each<[string, Roads]>([
    ['queues', roads({ [J33]: 'queue' })],
    ['has nothing', roads({})],
    ['has lanes closed on the signs', roads({}, [at(J33, [issue({ id: 'signs/a/1', kind: 'roadworks', what: 'Lane closures' })])])],
    ['is shut by plan alone', roads({}, [at(J33, [planned])], { planned: [J33] })],
  ])('not one that %s', (_what, given) => {
    expect(closedRun(J33, given)).toBeNull();
  });

  test('stretches in a row are one run, in travel order, from whichever is asked', () => {
    const given = roads({ [J33]: 'closed', [J35]: 'closed', [J34]: 'closed', 'M6/northbound/J32-J33': 'closed', 'M6/southbound/J30-J29': 'closed', [J32]: 'queue' });
    for (const id of [J35, J34, J33]) expect(closedRun(id, given)).toEqual([J35, J34, J33]);
  });

  test('one part from the signs and the next from an unplanned closure are one run too', () => {
    expect(closedRun(J34, roads({ [J34]: 'closed' }, [at(J33, [onSigns])]))).toEqual([J34, J33]);
  });

  test('nothing when the road beyond is closed by one sign only: it may be a longer closure', () => {
    const given = roads({ [J33]: 'closed', [J34]: 'closed' });
    const weak = given.traffic!.stretches.map(s => (s.id === J34 ? { ...s, closedBy: ['A'] } : s));
    expect(closedRun(J33, { ...given, traffic: { ...given.traffic!, stretches: weak } })).toBeNull();
  });

  describe('nothing when a planned closure may explain it', () => {
    const closed = { [J33]: 'closed', [J34]: 'closed' } as const;
    test.each<[string, Over]>([
      ['on the stretch', { planned: [J33] }],
      ['on another part of the run', { planned: [J34] }],
      ['at the junction where the route leaves', { planned: [J35] }],
      ['just after the run', { planned: [J32] }],
      ['somewhere on this road', { unplaced: ['M6'] }],
      ['nobody knows where', { unplaced: ['?'] }],
    ])('%s', (_what, over) => {
      expect(closedRun(J33, roads(closed, [], over))).toBeNull();
    });

    test('also beside an unplanned one', () => {
      expect(closedRun(J33, roads({}, [at(J33, [onSigns, planned])], { planned: [J33] }))).toBeNull();
    });

    test.each<[string, Over]>([
      ['the other carriageway', { planned: ['M6/northbound/J32-J33'] }],
      ['farther along', { planned: ['M6/southbound/J30-J29', 'M6/southbound/J37-J36'] }],
      ['another road', { planned: ['M61/northbound/J8-J9'], unplaced: ['M61', 'M6 Toll'] }],
    ])('but not one on %s', (_what, over) => {
      expect(closedRun(J33, roads(closed, [], over))).toEqual([J34, J33]);
    });
  });

  test('nothing when the closures are late, missing, never read, or do not say what is planned: then nobody knows', () => {
    const given = roads({ [J33]: 'closed' });
    const older = { ...given.issues! };
    delete older.plannedShut;
    const { sources } = older;
    expect(closedRun(J33, roads({ [J33]: 'closed' }, [], { late: true }))).toBeNull();
    expect(closedRun(J33, { ...given, issues: null })).toBeNull();
    expect(closedRun(J33, { ...given, issues: older })).toBeNull();
    expect(closedRun(J33, { ...given, issues: { ...given.issues!, sources: { ...sources, closures: { readAt: null, late: false } } } })).toBeNull();
  });

  test('nothing without the signs, unless an unplanned closure says it', () => {
    expect(closedRun(J33, { ...roads({ [J33]: 'closed' }), traffic: null })).toBeNull();
    expect(closedRun(J33, { ...roads({}, [at(J33, [onSigns])]), traffic: null })).toEqual([J33]);
  });

  test('nothing where the road forks, or is closed all the way round', () => {
    const fork = { 'M11/northbound/J8A-J9': 'closed', 'M11/northbound/J9-J10': 'closed', 'M11/northbound/J9-J9A': 'closed' } as const;
    expect(closedRun('M11/northbound/J8A-J9', roads(fork))).toBeNull();
    const ring = { 'M25/clockwise/J1-J2': 'closed', 'M25/clockwise/J2-J3': 'closed', 'M25/clockwise/J3-J1': 'closed' } as const;
    expect(closedRun('M25/clockwise/J1-J2', roads(ring))).toBeNull();
  });
});

describe('mayShow', () => {
  const USED = 'M61/northbound/J8-J9';
  const route: Route = { covers: [J34, J33], symbol: null, notForHgv: false, limits: {}, changed: '2026-12-01', uses: [USED], lines: [] };

  test('the route of exactly the closed run', () => {
    expect(mayShow(route, [J34, J33], roads({ [J34]: 'closed', [J33]: 'closed' }))).toBe(true);
    for (const run of [[J34], [J33], [J35, J34, J33], [J33, J34]]) expect(mayShow(route, run, roads({}))).toBe(false);
  });

  test.each<[string, Roads]>([
    ['by its signs', roads({ [USED]: 'closed' })],
    ['by a single sign', roads({ [USED]: 'closed' }, [], { naming: [] })],
    ['by plan', roads({}, [], { planned: [USED] })],
    ['by plan, somewhere', roads({}, [], { unplaced: ['M61'] })],
    ['by an unplanned closure', roads({}, [at(USED, [onSigns])])],
  ])('not one that runs along a road closed %s', (_what, given) => {
    expect(mayShow(route, [J34, J33], given)).toBe(false);
  });
});

test('runKey names the run by its two ends', () => {
  expect(runKey([J33])).toBe(J33);
  expect(runKey([J35, J34, J33])).toBe('M6/southbound/J35-J32');
  expect(runKey(['A194(M)/northbound/A1(M)-J1'])).toBe('A194(M)/northbound/A1(M)-J1');
});

describe('a closure left on a sign for over 12 hours', () => {
  const old = (given: Roads, ids: string[]): Roads => ({ ...given, traffic: { ...given.traffic!, oldClosed: ids } });
  const route: Route = { covers: [J33], symbol: null, notForHgv: false, limits: {}, changed: '2026-11-20', uses: ['M18/westbound/J3-J2'], lines: [] };

  test('no route runs along it: the sign may be right', () => {
    const given = roads({ [J33]: 'closed' });
    expect(mayShow(route, [J33], given)).toBe(true);
    expect(mayShow(route, [J33], old(given, ['M18/westbound/J3-J2']))).toBe(false);
  });

  test('beside a closed stretch it may be a longer closure, and alone it is none', () => {
    expect(closedRun(J33, old(roads({ [J33]: 'closed' }), [J34]))).toBeNull();
    expect(closedRun(J33, old(roads({}), [J33]))).toBeNull();
  });

  test('from the signs themselves to the answer', () => {
    const network = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
    const lit = (id: string, lines: string[], setAt: string) => ({ id, type: 'instructionOrMessage' as const, lines, setAt });
    const read = (m18: string) => readTraffic({
      checkedAt: NOW, changedAt: NOW, recorded: false, signsFile: '',
      lit: [lit('A', ['M6 J33-J32', 'CLOSED'], '2026-12-19T21:50:00Z'), lit('B', ['M6 J33-J32', 'CLOSED'], '2026-12-19T21:50:00Z'), lit('C', ['M18 J3-J2', 'CLOSED'], m18)],
    }, [], network, new Date(NOW));
    const uses = network.run('M18', 'J3', 'J2')!.map(s => s.id);
    for (const setAt of ['2026-12-19T21:00:00Z', '2026-12-19T09:00:00Z']) {
      const given = { ...roads({}), traffic: read(setAt) };
      expect(closedRun(J33, given)).toEqual([J33]);
      expect(mayShow({ ...route, uses }, [J33], given)).toBe(false);
    }
  });
});
