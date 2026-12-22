import { describe, expect, it } from 'vitest';
import { ageOf } from '../../web/src/age.ts';

const CHECKED = '2026-12-16T12:00:00.000Z';
const after = (minutes: number, online = true) => ageOf(CHECKED, Date.parse(CHECKED) + minutes * 60_000, online);

describe('ageOf', () => {
  it('counts whole minutes since the last check', () => {
    expect(after(0.9)).toEqual({ text: 'Updated just now', state: 'fresh' });
    expect(after(2)).toEqual({ text: 'Updated 2 min ago', state: 'fresh' });
    expect(after(2.9).text).toBe('Updated 2 min ago');
  });

  it('is fresh up to five minutes, and then warns', () => {
    expect(after(5).state).toBe('fresh');
    expect(after(5.1)).toEqual({ text: 'Updated 5 min ago. These signs may be out of date', state: 'late' });
  });

  it.each([
    [60, '1 hour'],
    [185, '3 hours'],
    [26 * 60, '26 hours'],
    [50 * 60, '2 days'],
  ])('after %i minutes says %s', (minutes, words) => {
    expect(after(minutes).text).toContain(`Updated ${words} ago`);
  });

  it('says it is offline, and still how old the signs are', () => {
    expect(after(2, false)).toEqual({ text: 'Offline. Updated 2 min ago', state: 'offline' });
    expect(after(185, false)).toEqual({ text: 'Offline. Updated 3 hours ago. These signs may be out of date', state: 'offline' });
  });

  it('gives no age before the first check', () => {
    expect(ageOf(null, Date.parse(CHECKED), true)).toEqual({ text: 'Loading the signs', state: 'none' });
    expect(ageOf(null, Date.parse(CHECKED), false)).toEqual({ text: 'Offline. The signs are not loaded yet', state: 'offline' });
  });

  it('never gives a time in the future', () => expect(after(-3).text).toBe('Updated just now'));
});
