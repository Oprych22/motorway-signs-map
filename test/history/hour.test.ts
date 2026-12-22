import { describe, expect, test } from 'vitest';
import { readHour, type RawHour } from '../../src/history/hour.ts';
import { pictureAt } from '../../src/history/replay.ts';
import { liveFiles } from '../../src/live/files.ts';
import { parsePages } from '../../src/signs/parse.ts';
import type { Sign } from '../../src/signs/types.ts';
import { readTraffic } from '../../src/traffic/read.ts';
import { indexRoads, loadNetwork } from '../../src/traffic/roads.ts';
import { loadClosures, loadHour } from '../fixtures/load.ts';

const roads = indexRoads(loadNetwork(new URL('../../data/network.json.gz', import.meta.url)));
const at = (clock: string) => new Date(`2026-12-18T${clock}Z`);
const M6 = 'M6/southbound/J19-J18';
const line = roads.byId.get(M6)!.line;
const [lat, lon] = line[Math.floor(line.length / 2)]!;
const sign = (id: string, ...lines: string[]): Sign => ({
  id, road: 'M6', direction: 'southbound', place: 'M6 southbound between J19 and J18', lat, lon, size: null, type: 'x', lines,
  setAt: '2026-12-18T16:50:00Z',
});
const minutes = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => new Date(at('17:00:00').getTime() + (from + i) * 60_000));
const read = (raw: Partial<RawHour>, now = at('18:10:00')) =>
  readHour({ hour: at('17:00:00'), signs: [], checks: [], sources: {}, outlines: new Map(), ...raw }, { now, roads, env: 'production', recorded: false });
const spans = (r: ReturnType<typeof read>) => r.spans.map(s => [s.stretch, s.state, s.cause, s.start.slice(11, 16), s.end.slice(11, 16)]);
const known = (r: ReturnType<typeof read>) => r.replay.known.map(([a, b]) => [a.slice(11, 19), b.slice(11, 19)]);
const before = (...signs: Sign[]) => ({ at: at('16:40:00'), signs });

describe('what is known', () => {
  test('checks all through: the whole hour, though nothing changed', () => {
    const r = read({ signs: [before(sign('a', 'QUEUE'))], checks: minutes(-5, 60) });
    expect(known(r)).toEqual([['17:00:00', '18:00:00']]);
    expect(r.knownMinutes).toBe(60);
    expect(r.replay.start!.at).toBe('2026-12-18T17:00:00.000Z');
  });

  test('off from 17:20 to 17:40: two pieces, the first good for 5 minutes more', () => {
    const r = read({ signs: [before(sign('a', 'QUEUE'))], checks: [...minutes(-5, 20), ...minutes(40, 60)] });
    expect(known(r)).toEqual([['17:00:00', '17:24:00'], ['17:40:00', '18:00:00']]);
    expect(r.knownMinutes).toBe(44);
  });

  test('a changed snapshot is a check too', () => {
    const r = read({ signs: [{ at: at('17:10:00'), signs: [sign('a', 'QUEUE')] }] });
    expect(known(r)).toEqual([['17:10:00', '17:15:00']]);
    expect(r.replay.start!.at).toBe('2026-12-18T17:10:00.000Z');
  });

  test('nothing known: no picture, no spans', () => {
    const r = read({ signs: [before(sign('a', 'QUEUE'))] });
    expect(r.replay).toMatchObject({ start: null, steps: [], known: [] });
    expect([r.spans, r.knownMinutes, r.queued]).toEqual([[], 0, [null, null, null, null]]);
  });

  test('checks without any snapshot yet: nothing can be shown, so nothing is known', () => {
    expect(read({ checks: minutes(0, 60) })).toMatchObject({ knownMinutes: 0, spans: [], replay: { start: null, known: [] } });
  });

  test('the hour that is still going on ends now', () => {
    const r = read({ signs: [before(sign('a', 'QUEUE'))], checks: minutes(-5, 31) }, at('17:30:30'));
    expect(known(r)).toEqual([['17:00:00', '17:30:30']]);
    expect(spans(r)).toEqual([[M6, 'queue', 'queue', '17:00', '17:30']]);
  });
});

describe('spans', () => {
  test('queue, slow, clear, queue: three spans, cut at the hour', () => {
    const r = read({
      checks: minutes(-5, 60),
      signs: [
        before(sign('a', 'QUEUE')), { at: at('17:10:00'), signs: [sign('a', 'CONGESTION')] },
        { at: at('17:20:00'), signs: [sign('a')] }, { at: at('17:50:00'), signs: [sign('a', 'QUEUE')] },
      ],
    });
    expect(spans(r)).toEqual([
      [M6, 'queue', 'queue', '17:00', '17:10'], [M6, 'slow', 'slow', '17:10', '17:20'], [M6, 'queue', 'queue', '17:50', '18:00'],
    ]);
    expect(r.queued).toEqual([1, 0, 0, 1]);
  });

  test('a snapshot that leaves a stretch as it was does not cut its span', () => {
    const r = read({ checks: minutes(-5, 60), signs: [before(sign('a', 'QUEUE')), { at: at('17:10:00'), signs: [sign('a', 'QUEUE'), sign('b', 'QUEUE')] }] });
    expect(spans(r)).toEqual([[M6, 'queue', 'queue', '17:00', '18:00']]);
  });

  test('cut where nothing is known', () => {
    const r = read({ signs: [before(sign('a', 'QUEUE'))], checks: [...minutes(-5, 20), ...minutes(40, 60)] });
    expect(spans(r)).toEqual([[M6, 'queue', 'queue', '17:00', '17:24'], [M6, 'queue', 'queue', '17:40', '18:00']]);
  });

  test('the cause is the kind of the first sign with the worst trouble', () => {
    const r = read({ checks: minutes(-5, 60), signs: [before(sign('a', 'REPORT OF', 'PEDESTRIANS'), sign('b', 'DELAYS'), sign('c', 'SPRAY'))] });
    expect(spans(r)).toEqual([[M6, 'slow', 'incident', '17:00', '18:00']]);
  });

  test('slow from journey times alone has the cause speed', () => {
    const r = read({ checks: minutes(-5, 60), signs: [before(sign('a', 'J18 59 MINS'))] });
    expect(spans(r)).toEqual([[M6, 'slow', 'speed', '17:00', '18:00']]);
  });
});

test('a closure from National Highways has spans of its own, beside what the signs say', () => {
  const { planned, unplanned } = loadClosures();
  // The closures were captured on 2026-12-15 at 14:55 UTC: that hour, with every sign queueing.
  const hour = new Date('2026-12-15T14:00:00Z');
  const taken = new Date('2026-12-15T13:58:00Z');
  const checks = Array.from({ length: 65 }, (_, i) => new Date(hour.getTime() + (i - 5) * 60_000));
  const r = readHour({
    hour, checks, outlines: new Map(), signs: [{ at: taken, signs: [sign('a')] }],
    sources: { 'closures-planned': [{ at: taken, pages: planned }], 'closures-unplanned': [{ at: taken, pages: unplanned }] },
  }, { now: new Date('2026-12-15T15:10:00Z'), roads, env: 'production', recorded: false });
  const closed = r.replay.start!.issues!.stretches.filter(s => s.worst === 'closed').map(s => s.id);
  expect(closed.length).toBeGreaterThan(0);
  expect(r.spans.filter(s => s.source === 'closures').map(s => s.stretch)).toEqual(expect.arrayContaining(closed));
  expect(r.spans.every(s => s.state === 'closed' && s.cause === 'closures')).toBe(true);
  expect(r.replay.start!.issues!.sources.closures).toEqual({ readAt: taken.toISOString(), late: false });
});

test('issues are worked out again each quarter of an hour, from the newest answer by then', () => {
  const pages = [{ items: [] }];
  const r = read({
    checks: minutes(-5, 60), signs: [before(sign('a'))],
    sources: { floods: [{ at: at('16:45:00'), pages }, { at: at('17:20:00'), pages }, { at: at('17:44:00'), pages }] },
  });
  const readAts = ['17:00', '17:15', '17:30', '17:45'].map(t => pictureAt(r.replay, `2026-12-18T${t}Z`)!.issues!.sources.floods.readAt!.slice(11, 16));
  expect(readAts).toEqual(['16:45', '16:45', '17:20', '17:44']);
});

test('a raw answer that cannot be read leaves the last good one standing', () => {
  const r = read({
    checks: minutes(-5, 60), signs: [before(sign('a'))],
    sources: { floods: [{ at: at('16:45:00'), pages: [{ items: [] }] }, { at: at('17:20:00'), pages: [{ broken: true }] }] },
  });
  expect(pictureAt(r.replay, '2026-12-18T17:59Z')!.issues!.sources.floods.readAt).toBe('2026-12-18T16:45:00.000Z');
});

test('over a real hour, every picture is what the live code makes of that snapshot', () => {
  const captures = loadHour().map(c => ({ at: new Date(c.fetchedAt), signs: parsePages(c.pages) }));
  const hour = at('16:00:00');
  const checks = Array.from({ length: 65 }, (_, i) => new Date(hour.getTime() + (i - 5) * 60_000));
  const r = readHour({ hour, signs: captures, checks, sources: {}, outlines: new Map() }, { now: at('17:30:00'), roads, env: 'production', recorded: false });
  const file = JSON.parse(JSON.stringify(r.replay)) as typeof r.replay;
  expect(captures.length).toBeGreaterThan(8);
  for (const c of captures.slice(1)) {
    const iso = c.at.toISOString();
    const { latest, facts } = liveFiles(c.signs, { checkedAt: iso, changedAt: iso, recorded: false });
    const picture = pictureAt(file, iso)!;
    expect(picture.at).toBe(iso);
    expect(picture.lit).toEqual(latest.lit);
    expect(picture.signsFile).toBe(latest.signsFile);
    expect(picture.traffic).toEqual(JSON.parse(JSON.stringify(readTraffic(latest, facts, roads, c.at))));
    expect(r.facts.find(f => f.file === latest.signsFile)!.signs).toEqual(facts);
  }
  expect(r.spans.filter(s => s.state === 'queue').length).toBeGreaterThan(20);
});

test('a flood listed twice in one answer is one flood, the later one, as live', () => {
  const flood = (description: string) => ({ floodAreaID: 'F1', severity: 'Flood alert', severityLevel: 3, description });
  const r = read({
    checks: minutes(-5, 60), signs: [before(sign('a'))],
    sources: { floods: [{ at: at('16:45:00'), pages: [{ items: [flood('first'), flood('second')] }] }] },
  });
  expect(r.replay.start!.issues!.floods.map(f => f.place)).toEqual(['second']);
});

test('a queue beside an incident is caused by the queue sign, though the other comes first', () => {
  const r = read({ checks: minutes(-5, 60), signs: [before(sign('a', 'REPORT OF', 'PEDESTRIANS'), sign('b', 'QUEUE'))] });
  expect(spans(r)).toEqual([[M6, 'queue', 'queue', '17:00', '18:00']]);
});
