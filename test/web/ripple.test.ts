import { describe, expect, it } from 'vitest';
import { holdUpOf, readHoldUp, rippleBounds, rippleStart } from '../../web/src/map/ripple.ts';
import type { Lines } from '../../web/src/map/traffic.ts';
import type { HoldUp, TrafficFile } from '../../src/traffic/types.ts';

const J7_J6 = 'M25/anti-clockwise/J7-J6';
const J6_J5 = 'M25/anti-clockwise/J6-J5';
const holdUp: HoldUp = { id: J7_J6, stretches: [J7_J6, J6_J5], trouble: 'queue', naming: ['M25/a', 'M25/b'], local: ['M25/c'] };
const small: HoldUp = { id: 'M1/northbound/J1-J2', stretches: ['M1/northbound/J1-J2'], trouble: 'slow', naming: ['M1/a'], local: [] };
const traffic = (holdUps: HoldUp[]): TrafficFile => ({
  basedOn: '2026-12-17T15:00:00Z', readAt: '2026-12-17T15:00:10Z', stretches: [], holdUps, unread: 0, unplaced: 0,
});
const lines: Lines = new Map([
  [J7_J6, [[0.1, 51.3], [0.05, 51.32]]],
  [J6_J5, [[0.05, 51.32], [0.0, 51.3]]],
  ['M25/anti-clockwise/J8-J7', [[0.2, 51.3], [0.1, 51.3]]],
]);
const where = new Map([
  ['M25/a', { lat: 51.4, lon: 0.3 }],
  ['M25/b', { lat: 51.2, lon: -0.2 }],
  ['M25/c', { lat: 51.31, lon: 0.06 }],
]);

describe('holdUpOf', () => {
  it('finds a hold-up by any of its stretches', () => {
    expect(holdUpOf(traffic([small, holdUp]), J7_J6)).toBe(holdUp);
    expect(holdUpOf(traffic([small, holdUp]), J6_J5)).toBe(holdUp);
  });

  it('is null for a stretch in none', () => {
    expect(holdUpOf(traffic([holdUp]), 'M25/anti-clockwise/J8-J7')).toBeNull();
  });
});

describe('readHoldUp, a #holdup= link', () => {
  it('opens the hold-up the stretch is in, by any of its stretches', () => {
    expect(readHoldUp(traffic([holdUp]), J6_J5, lines)).toEqual({ kind: 'ripple', holdUp });
    // A hold-up that is in the traffic needs no stretch lines to be shown.
    expect(readHoldUp(traffic([holdUp]), J6_J5, undefined)).toEqual({ kind: 'ripple', holdUp });
  });

  it('opens a stretch in no hold-up as one that has cleared', () => {
    expect(readHoldUp(traffic([holdUp]), 'M25/anti-clockwise/J8-J7', lines)).toEqual({ kind: 'cleared' });
  });

  it('ignores a stretch that does not exist', () => {
    expect(readHoldUp(traffic([holdUp]), 'M25/anti-clockwise/J99-J98', lines)).toEqual({ kind: 'unknown' });
  });

  it('without a map, where no stretch lines come, opens a stretch in no hold-up as cleared', () => {
    expect(readHoldUp(traffic([]), J7_J6, null)).toEqual({ kind: 'cleared' });
  });

  it('waits for the traffic, and for the stretch lines to tell cleared from unknown', () => {
    expect(readHoldUp(undefined, J7_J6, lines)).toEqual({ kind: 'waiting' });
    expect(readHoldUp(traffic([]), J7_J6, undefined)).toEqual({ kind: 'waiting' });
  });
});

describe('where a hold-up is', () => {
  it('starts at the start of its first stretch, as [lat, lon]', () => {
    expect(rippleStart(holdUp, lines, where)).toEqual([51.3, 0.1]);
  });

  it('without the stretch lines, starts among the signs on it, or else those naming it', () => {
    expect(rippleStart(holdUp, undefined, where)).toEqual([51.31, 0.06]);
    const [lat, lon] = rippleStart({ ...holdUp, local: [] }, undefined, where)!;
    expect(lat).toBeCloseTo(51.3);
    expect(lon).toBeCloseTo(0.05);
    expect(rippleStart({ ...holdUp, local: [], naming: [] }, undefined, where)).toBeNull();
  });

  it('is in view with its stretches and every sign that names it', () => {
    expect(rippleBounds(holdUp, lines, where)).toEqual([[-0.2, 51.2], [0.3, 51.4]]);
    expect(rippleBounds({ ...holdUp, naming: [], local: [] }, lines, where)).toEqual([[0, 51.3], [0.1, 51.32]]);
    expect(rippleBounds({ ...holdUp, naming: [], local: [] }, undefined, where)).toBeNull();
  });
});
