// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaysFile } from '../../src/history/types.ts';
import { createTimeBar, type TimeBar } from '../../web/src/timebar.ts';

const day = (known: [from: number, to: number], queued = 3): (number | null)[] => Array<number | null>(96).fill(null).fill(queued, ...known);
const days: DaysFile = {
  first: '2026-12-18T11:14:00.000Z', last: '2026-12-20T09:20:00.000Z',
  days: { '2026-12-18': day([44, 96]), '2026-12-19': day([0, 96], 12), '2026-12-20': day([0, 38]) },
};
let box: HTMLElement;
let bar: TimeBar;
let asked: string[];
let steps: boolean[];
const iso = (at: Date): string => at.toISOString().slice(0, 16);
const get = <T extends Element = HTMLButtonElement>(selector: string): T => box.querySelector<T>(selector)!;
const range = (): HTMLInputElement => get<HTMLInputElement>('input[type=range]');
const moment = (at: string, over: object = {}) => ({ at: new Date(at), playing: false, loading: false, note: null, ...over });
const drag = (minutes: number): void => {
  range().value = String(minutes);
  range().dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (target: Element, key = ' '): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="bar" hidden></div><button id="other"></button><div id="list" tabindex="0"></div><canvas id="canvas"></canvas>';
  box = document.getElementById('bar')!;
  [asked, steps] = [[], []];
  bar = createTimeBar(box, {
    days, onSeek: (at, step) => { asked.push(iso(at)); steps.push(step); }, onPlay: () => asked.push('play'), onPause: () => asked.push('pause'), onLive: () => asked.push('live'),
  });
});
afterEach(() => {
  bar.remove();
  vi.useRealTimers();
});

describe('the day', () => {
  it('rests at the newest moment, and says Live', () => {
    expect(box.hidden).toBe(false);
    expect(get('.day').textContent).toBe('Sun 20 Dec');
    expect([range().min, range().max, range().step, range().value]).toEqual(['0', '1440', '5', '560']);
    expect(range().getAttribute('aria-valuetext')).toBe('Live');
    expect(get('.time').textContent).toBe('Live');
    expect(get('.live').hidden).toBe(true);
  });

  it('shows a past moment: its day, its place on the bar and its time in words', () => {
    bar.show(moment('2026-12-18T17:42:00Z'));
    expect(get('.day').textContent).toBe('Fri 18 Dec');
    expect(range().value).toBe('1060');
    expect(range().getAttribute('aria-valuetext')).toBe('Fri 18 Dec, 17:42');
    expect(get('.time').textContent).toBe('17:42');
    expect(get('.live').hidden).toBe(false);
  });

  it.each([
    ['2027-03-28', '2027-03-28T11:00:00Z', 1380, 660], // 23 hours; 12:00 by the clock, 11 hours after midnight
    ['2027-10-31', '2027-10-31T11:00:00Z', 1500, 720],
    ['2027-06-30', '2027-06-30T11:00:00Z', 1440, 720],
  ])('%s is true to length', (date, at, length, value) => {
    bar.days({ first: `${date}T00:00:00.000Z`, last: `${date}T20:00:00.000Z`, days: { [date]: day([0, 80]) } });
    bar.show(moment(at));
    expect([range().max, range().value]).toEqual([String(length), String(value)]);
    expect(box.querySelectorAll('.hours rect')).toHaveLength(length / 60);
    drag(value);
    expect(asked).toEqual([iso(new Date(at))]);
  });

  it('draws what is known, how many queued and what is still to come', () => {
    bar.show(moment('2026-12-18T17:42:00Z'));
    const blocks = (name: string): [number, number][] => [...box.querySelectorAll(`.${name} rect`)].map(r => [Number(r.getAttribute('x')), Number(r.getAttribute('width'))]);
    expect(blocks('known')).toEqual([[660, 780]]);
    bar.show({ at: null, playing: false, loading: false, note: null });
    expect(blocks('known')).toEqual([[0, 570]]);
    expect(blocks('later')).toEqual([[570, 870]]);
    const height = (): number => Math.max(...[...box.querySelectorAll('.queued rect')].map(r => Number(r.getAttribute('height'))));
    const quiet = height();
    bar.show(moment('2026-12-19T12:00:00Z'));
    expect(height()).toBeCloseTo(quiet * 4); // 12 against 3: one scale for all days
  });
});

describe('moving', () => {
  it('asks at most every 100 ms while dragging, and always for the last place', () => {
    bar.show(moment('2026-12-18T17:40:00Z'));
    for (const minutes of [1000, 1005, 1010]) drag(minutes);
    expect(asked).toEqual(['2026-12-18T16:40']);
    vi.advanceTimersByTime(100);
    expect(asked).toEqual(['2026-12-18T16:40', '2026-12-18T16:50']);
    vi.advanceTimersByTime(500);
    expect(asked).toHaveLength(2);
    drag(1020);
    expect(asked.at(-1)).toBe('2026-12-18T17:00');
  });

  it('a moment told while the finger is down does not move the needle away from it', () => {
    bar.show(moment('2026-12-18T17:40:00Z'));
    range().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    drag(1200);
    bar.show(moment('2026-12-18T17:40:00Z', { loading: true }));
    expect(range().value).toBe('1200');
    expect(get('.time').textContent).toBe('Loading');
    range().dispatchEvent(new Event('change', { bubbles: true }));
    bar.show(moment('2026-12-18T19:50:00Z'));
    expect(range().value).toBe('1190');
  });

  const hold = (): void => void range().dispatchEvent(new Event('pointerdown', { bubbles: true }));
  const letGo = (): void => void range().dispatchEvent(new Event('pointerup', { bubbles: true }));

  it('an hour that fails while the finger is still down: let go, the needle is back where the bar says it is', () => {
    const live = { at: null, playing: false, loading: false, note: null };
    hold();
    drag(300);
    bar.show({ ...live, loading: true });
    bar.show(live); // it could not be loaded
    expect(range().value).toBe('300');
    letGo();
    expect(get('.time').textContent).toBe('Live');
    expect(range().value).toBe('560');
  });

  it('let go while the hour is still on its way, the needle waits where it was put', () => {
    hold();
    drag(300);
    bar.show({ at: null, playing: false, loading: true, note: null });
    letGo();
    expect(range().value).toBe('300');
  });

  it('tapped, the needle waits where it was put until the hour is there, however often it is told that it loads', () => {
    const loading = { at: null, playing: false, loading: true, note: null };
    hold();
    drag(300);
    bar.show(loading); // the page says so at once, main.ts
    letGo();
    bar.show(loading);
    expect(range().value).toBe('300');
    bar.show(moment('2026-12-20T05:00:00Z'));
    expect(range().value).toBe('300');
  });

  it('let go before the last place was asked for, the needle waits there too', () => {
    hold();
    drag(300);
    drag(400); // held back for a moment, as places are asked for at most every so often
    letGo();
    expect(range().value).toBe('400');
  });

  it('pulled to its end and back, the bar stays on the day it was taken on', () => {
    bar.show(moment('2026-12-19T22:00:00Z'));
    hold();
    for (const minutes of [1400, 1440, 1435, 1430]) {
      drag(minutes);
      vi.advanceTimersByTime(100);
      bar.show(moment(`${asked.at(-1)!}:00Z`));
    }
    expect(asked).toEqual(['2026-12-19T23:20', '2026-12-19T23:55', '2026-12-19T23:55', '2026-12-19T23:50']);
    expect(get('.day').textContent).toBe('Sat 19 Dec');
  });

  it('a gap over midnight does not put another day under the finger; let go, the bar shows the day it is on', () => {
    bar.show(moment('2026-12-19T01:00:00Z'));
    hold();
    drag(20);
    bar.show(moment('2026-12-18T23:30:00Z')); // the nearest that is known
    const known = (): string | null => get('.known rect').getAttribute('x');
    expect(known()).toBe('0');
    vi.advanceTimersByTime(100);
    drag(40);
    expect(asked.at(-1)).toBe('2026-12-19T00:40');
    bar.show(moment('2026-12-18T23:30:00Z'));
    letGo();
    expect([known(), range().value]).toEqual(['660', '1410']);
  });

  it('says whether it is a step of the keyboard or a hand on the bar', () => {
    bar.show(moment('2026-12-19T12:00:00Z'));
    drag(725); // an arrow key
    vi.advanceTimersByTime(100);
    drag(300); // Home, or a page
    vi.advanceTimersByTime(100);
    hold();
    drag(725);
    expect(steps).toEqual([true, false, false]);
  });

  it('by keyboard the last step of a day goes on to the next', () => {
    bar.show(moment('2026-12-18T23:55:00Z'));
    drag(1440);
    expect(asked).toEqual(['2026-12-19T00:00']);
  });

  it.each([
    ['2027-03-27T23:30', 'after', '2027-03-28T22:30'], // 23:30 in summer time
    ['2027-03-29T22:30', 'before', '2027-03-28T22:30'],
    ['2027-03-27T01:30', 'after', '2027-03-28T01:30'], // 01:30 is not there: 02:30
    ['2027-03-29T11:00', 'before', '2027-03-28T11:00'],
    ['2027-10-30T22:30', 'after', '2027-10-31T23:30'],
    ['2027-11-01T23:30', 'before', '2027-10-31T23:30'],
    ['2027-10-30T00:30', 'after', '2027-10-31T00:30'], // 01:30 comes twice: the first
  ])('when the clocks change, %s and the day %s is %s', (from, way, to) => {
    const known = day([0, 96]);
    bar.days({ first: '2027-03-01T00:00:00.000Z', last: '2027-12-01T00:00:00.000Z', days: { '2027-03-28': known } });
    bar.show(moment(`${from}:00Z`));
    get(`.${way}`).click();
    expect(asked).toEqual([to]);
  });

  it('the day before and after keep the time, and stop at the first day and the last', () => {
    bar.show(moment('2026-12-19T15:30:00Z'));
    get('.before').click();
    get('.after').click();
    expect(asked).toEqual(['2026-12-18T15:30', '2026-12-20T15:30']);
    bar.show(moment('2026-12-18T15:30:00Z'));
    expect([get('.before').disabled, get('.after').disabled]).toEqual([true, false]);
    bar.show(moment('2026-12-20T08:00:00Z'));
    expect([get('.before').disabled, get('.after').disabled]).toEqual([false, true]);
  });

  it('a day can be picked, between the first and the last', () => {
    bar.show(moment('2026-12-18T15:30:00Z'));
    const picker = get<HTMLInputElement>('input[type=date]');
    expect([picker.min, picker.max, picker.value]).toEqual(['2026-12-18', '2026-12-20', '2026-12-18']);
    picker.value = '2026-12-19';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    picker.value = '';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    expect(asked).toEqual(['2026-12-19T15:30']);
  });

  it('back to live', () => {
    bar.show(moment('2026-12-18T15:30:00Z'));
    get('.live').click();
    expect(asked).toEqual(['live']);
  });

  it('back to live by keyboard leaves the focus in the bar, not on a button that is gone', () => {
    bar.show(moment('2026-12-18T15:30:00Z'));
    get('.live').focus();
    get('.live').click();
    expect(document.activeElement).toBe(range());
  });
});

describe('playing', () => {
  it('one button plays and pauses, and says which', () => {
    bar.show(moment('2026-12-18T15:30:00Z'));
    expect(get('.play').getAttribute('aria-label')).toBe('Play');
    get('.play').click();
    bar.show(moment('2026-12-18T15:35:00Z', { playing: true }));
    expect(get('.play').getAttribute('aria-label')).toBe('Pause');
    get('.play').click();
    expect(asked).toEqual(['play', 'pause']);
  });

  it('Space plays from the bar, the map and the page, not from a button or a list that scrolls', () => {
    bar.show(moment('2026-12-18T15:30:00Z'));
    for (const target of [range(), document.getElementById('canvas')!, document.body]) expect(press(target).defaultPrevented).toBe(true);
    expect(asked).toEqual(['play', 'play', 'play']);
    for (const target of [get('.before'), document.getElementById('other')!, document.getElementById('list')!]) expect(press(target).defaultPrevented).toBe(false);
    press(range(), 'a');
    expect(asked).toHaveLength(3);
  });

  it('while live, Space plays only from the bar itself', () => {
    press(document.body);
    expect(asked).toEqual([]);
    press(range());
    expect(asked).toEqual(['play']);
  });
});

describe('what it says', () => {
  it('a note while there is one', () => {
    bar.show(moment('2026-12-18T17:20:00Z', { note: 'Nothing is known from 17:20 to 17:40' }));
    expect([get('.note').hidden, get('.note').textContent]).toEqual([false, 'Nothing is known from 17:20 to 17:40']);
    bar.show(moment('2026-12-18T17:45:00Z'));
    expect(get('.note').hidden).toBe(true);
  });

  it('new days move Live on, and leave a replay where it is', () => {
    const later = { ...days, last: '2026-12-20T09:35:00.000Z' };
    bar.days(later);
    expect(range().value).toBe('575');
    bar.show(moment('2026-12-18T17:40:00Z'));
    bar.days({ ...days, last: '2026-12-20T09:50:00.000Z' });
    expect(range().value).toBe('1060');
  });
});
