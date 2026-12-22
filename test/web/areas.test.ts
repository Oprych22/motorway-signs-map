// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { AreasFile, WeekFile } from '../../src/history/types.ts';
import { areaRows, createAreas, gridCells, readAreas, roadsOf, sinceText } from '../../web/src/areas.ts';
import { readWeek } from '../../web/src/usual.ts';

const M25 = 'M25/anti-clockwise/J13-J12';
const M4 = 'M4/eastbound/J3-J2';
const area = (stretch: string, queuedMinutes: number, o: Partial<AreasFile['areas'][number]> = {}): AreasFile['areas'][number] => ({
  stretch, queuedMinutes, slowMinutes: 146, timesQueued: 5.5, longestMinutes: 28, longestStart: '2026-12-18T14:28:12.606Z', closedDays: 2, ...o,
});
const areasOf = (areas: AreasFile['areas'], o: Partial<AreasFile> = {}): AreasFile => ({
  generatedAt: '2027-01-05T04:30:20.000Z', since: '2026-12-18', days: 18, perWeek: true, recorded: false, areas, ...o,
});
/** 168 hours with the same number, but for some. */
const hours = (all: number, but: Record<number, number> = {}): number[] => Array.from({ length: 168 }, (_, i) => but[i] ?? all);
const zeros = (): number[] => hours(0);
/** Monday 17:00: 120 known minutes, 48 queued. Monday 18:00 is not known. */
const week = (o: Partial<WeekFile> = {}): WeekFile => ({
  generatedAt: '2027-01-05T04:30:20.000Z', since: '2026-12-18', days: 18, notUsual: [], countedDays: zeros(),
  knownMinutes: hours(120, { 18: 0 }), stretches: { [M25]: { minutes: hours(0, { 17: 48, 30: 1 }), usualDays: zeros() } }, ...o,
});

describe('the files', () => {
  it('takes what the nightly job writes', () => {
    expect(readAreas(JSON.parse(JSON.stringify(areasOf([area(M25, 550)]))))).toEqual(areasOf([area(M25, 550)]));
    expect(readWeek(JSON.parse(JSON.stringify(week())))).toEqual(week());
  });

  it.each([null, {}, { ...areasOf([]), days: '18' }, { ...areasOf([]), areas: [{ stretch: M25 }] }, { ...areasOf([]), since: 'soon' }])('refuses a ranking of another shape: %j', content => {
    expect(() => readAreas(content)).toThrow('areas.json');
  });

  it.each([null, {}, { ...week(), knownMinutes: [1] }, { ...week(), stretches: { [M25]: { minutes: [1] } } }])('refuses a week of another shape', content => {
    expect(() => readWeek(content)).toThrow('week.json');
  });
});

describe('the words', () => {
  it('say how many days the figures come from', () => {
    expect(sinceText(areasOf([]))).toBe('From 18 days of signs, since 18 December 2026');
    expect(sinceText(areasOf([], { days: 1 }))).toBe('From 1 day of signs');
  });

  it('give hours and minutes', () => {
    const rows = areaRows(areasOf([area(M25, 550, { slowMinutes: 0 }), area(M4, 120, { longestMinutes: 5, slowMinutes: 60 })]), null);
    expect(rows.map(r => [r.queued, r.longest, r.slow, r.times, r.closed])).toEqual([
      ['9 h 10 min', '28 min', '0 min', '5.5', '2'], ['2 h', '5 min', '1 h', '5.5', '2'],
    ]);
  });

  it('links to the first whole minute of the longest queue, when the map shows it', () => {
    expect(areaRows(areasOf([area(M25, 550)]), null)[0]!.replay).toBe('/#at=2026-12-18T14:29Z&stretch=M25%2Fanti-clockwise%2FJ13-J12');
    expect(areaRows(areasOf([area(M25, 5, { longestStart: null })]), null)[0]!.replay).toBeNull();
  });
});

describe('the roads', () => {
  const file = areasOf([area('M62/westbound/J23-J22', 9), area(M4, 8), area('A1(M)/northbound/J1-J2', 7), area('M4/westbound/J2-J3', 6)]);

  it('are only those with rows, motorways first, in the order of their numbers', () => {
    expect(roadsOf(file)).toEqual(['M4', 'M62', 'A1(M)']);
  });

  it('pick the rows', () => {
    expect(areaRows(file, 'M4').map(r => r.id)).toEqual([M4, 'M4/westbound/J2-J3']);
    expect(areaRows(file, null)).toHaveLength(4);
  });
});

describe('the squares of a week', () => {
  const at = (day: number, hour: number, file = week(), id = M25) => gridCells(file, id).find(c => c.day === day && c.hour === hour)!;

  it('are 7 days of 24 hours', () => {
    const cells = gridCells(week(), M25);
    expect(cells).toHaveLength(168);
    expect([cells[0]!.text, cells[167]!.text]).toEqual(['Monday 00:00 to 01:00: no queues', 'Sunday 23:00 to 00:00: no queues']);
  });

  it('hold the minutes queued in a known hour, on average', () => {
    expect(at(0, 17)).toEqual({ day: 0, hour: 17, minutes: 24, text: 'Monday 17:00 to 18:00: queued 24 minutes of the hour on average' });
    expect(at(0, 18)).toEqual({ day: 0, hour: 18, minutes: null, text: 'Monday 18:00 to 19:00: not known yet' });
    expect(at(1, 6, week({ knownMinutes: hours(2880) })).text).toBe('Tuesday 06:00 to 07:00: queued less than a minute of the hour on average');
    expect(at(0, 17, week({ knownMinutes: hours(2880) })).text).toBe('Monday 17:00 to 18:00: queued 1 minute of the hour on average');
  });

  it('of a stretch that never queued are clear, or not known', () => {
    expect(gridCells(week(), M4).filter(c => c.minutes !== 0).map(c => c.minutes)).toEqual([null]);
  });
});

describe('the page', () => {
  let box: HTMLElement;
  let moved: ((e: { matches: boolean }) => void) | undefined;
  const get = <T extends Element = HTMLElement>(selector: string): T => box.querySelector<T>(selector)!;
  const all = (selector: string): HTMLElement[] => [...box.querySelectorAll<HTMLElement>(selector)];
  const rows = (): HTMLElement[] => all('#list tbody tr.area');
  const open = (): string | undefined => get('#week h2')?.textContent;
  const many = (n: number): AreasFile['areas'] => Array.from({ length: n }, (_, i) => area(`M${i + 1}/northbound/J1-J2`, 1000 - i));
  function show(areas: AreasFile | null, o: { week?: WeekFile | null; wide?: boolean; hash?: string } = {}): void {
    history.replaceState(null, '', `/problem-areas.html${o.hash ?? ''}`);
    createAreas(box, { areas, week: o.week === undefined ? week() : o.week, wide: {
      matches: o.wide ?? false, addEventListener: (_: 'change', heard: (e: { matches: boolean }) => void) => { moved = heard; },
    } });
  }
  const choose = (road: string): void => {
    get<HTMLSelectElement>('select').value = road;
    get('select').dispatchEvent(new Event('change'));
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="areas"></div>';
    box = document.getElementById('areas')!;
  });

  it('says so when there is nothing yet', () => {
    show(null);
    expect(box.textContent).toBe('Nothing to show yet. The figures are made every night.');
  });

  it('warns of early figures under 28 days only', () => {
    const words = 'Early figures: one bad week still counts for a lot';
    show(areasOf([area(M25, 9)], { days: 27 }));
    expect(box.textContent).toContain(words);
    show(areasOf([area(M25, 9)], { days: 28 }));
    expect(box.textContent).not.toContain(words);
  });

  it('never passes a recording for the real thing', () => {
    show(areasOf([area(M25, 9)], { recorded: true }));
    expect(get('.recorded').textContent).toBe('Recorded signs, not live');
    show(areasOf([area(M25, 9)]));
    expect(get('.recorded')).toBeNull();
  });

  it('says "a week" only when the figures are', () => {
    show(areasOf([area(M25, 550)]));
    expect(get('#list thead').textContent).toContain('Queued a week');
    show(areasOf([area(M25, 550)], { perWeek: false }));
    expect(get('#list thead').textContent).not.toContain('a week');
  });

  it('shows 25 rows, then more, and goes on from the first new one', () => {
    show(areasOf(many(60)));
    expect(rows()).toHaveLength(25);
    get('#more-areas').click();
    expect(rows()).toHaveLength(50);
    expect(document.activeElement).toBe(rows()[25]!.querySelector('button'));
    get('#more-areas').click();
    expect(rows()).toHaveLength(60);
    expect(get('#more-areas').hidden).toBe(true);
  });

  it('keeps to the road that is picked', () => {
    show(areasOf([...many(30), area('M2/southbound/J2-J1', 1)]));
    choose('M2');
    expect(rows().map(r => r.querySelector('button')!.textContent)).toEqual(['M2 northbound, J1 to J2', 'M2 southbound, J2 to J1']);
    choose('');
    expect(rows()).toHaveLength(25);
  });

  it('opens a week beneath its row, keeps it in the address, and closes it again', () => {
    show(areasOf([area(M25, 550), area(M4, 381)]));
    const button = (): HTMLElement => rows()[0]!.querySelector('button')!;
    expect(open()).toBeUndefined();
    button().click();
    expect(open()).toBe('M25 anti-clockwise, J13 to J12');
    expect(rows()[0]!.nextElementSibling!.contains(get('#week'))).toBe(true);
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(location.hash).toBe('#stretch=M25%2Fanti-clockwise%2FJ13-J12');
    button().click();
    expect(open()).toBeUndefined();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(location.hash).toBe('');
  });

  it('has the links to the map in an opened week', () => {
    show(areasOf([area(M25, 550)]), { hash: '#stretch=M25%2Fanti-clockwise%2FJ13-J12' });
    expect(all('#week a').map(a => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Replay the longest', '/#at=2026-12-18T14:29Z&stretch=M25%2Fanti-clockwise%2FJ13-J12'],
      ['See it on the map', '/#stretch=M25%2Fanti-clockwise%2FJ13-J12'],
    ]);
  });

  it('opens a linked stretch that never queued above the list', () => {
    show(areasOf([area(M25, 550)]), { hash: '#stretch=M4%2Feastbound%2FJ3-J2' });
    expect(open()).toBe('M4 eastbound, J3 to J2');
    expect(get('#week').textContent).toContain('No queues in this time');
    expect(all('#week [data-shade] .spoken')).toHaveLength(168);
    expect(all('#week a').map(a => a.textContent)).toEqual(['See it on the map']);
    expect(get('#week').compareDocumentPosition(get('#list')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('follows a new address', () => {
    show(areasOf([area(M25, 550), area(M4, 381)]));
    history.replaceState(null, '', '#stretch=M4%2Feastbound%2FJ3-J2');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(open()).toBe('M4 eastbound, J3 to J2');
  });

  it('wide, stands beside the list with the first row open, and leaves the address alone', () => {
    show(areasOf([area(M25, 550), area(M4, 381)]), { wide: true });
    expect(open()).toBe('M25 anti-clockwise, J13 to J12');
    expect(location.hash).toBe('');
    expect(get('#list').contains(get('#week'))).toBe(false);
    rows()[1]!.querySelector('button')!.click();
    expect(open()).toBe('M4 eastbound, J3 to J2');
    rows()[1]!.querySelector('button')!.click();
    expect(open()).toBe('M4 eastbound, J3 to J2');
    moved!({ matches: false });
    expect(get('#list').contains(get('#week'))).toBe(true);
  });

  it('wide, a picked road opens its first stretch', () => {
    show(areasOf([area(M25, 550), area(M4, 381)]), { wide: true });
    choose('M4');
    expect(open()).toBe('M4 eastbound, J3 to J2');
  });

  it('starts at the hour with the most queueing, and arrow keys move on within the week', () => {
    show(areasOf([area(M25, 550)]), { wide: true });
    const said = (): string => get('#week .said').textContent;
    const press = (key: string): boolean => get('#week [tabindex="0"]').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    expect(said()).toBe('Monday 17:00 to 18:00: queued 24 minutes of the hour on average');
    expect(press('ArrowRight')).toBe(false); // the page must not scroll
    expect(said()).toBe('Monday 18:00 to 19:00: not known yet');
    expect(document.activeElement).toBe(get('#week [tabindex="0"]'));
    press('ArrowUp');
    expect(said()).toContain('Monday 18:00');
    press('ArrowDown');
    expect(said()).toContain('Tuesday 18:00');
    press('End');
    expect(said()).toContain('Tuesday 23:00');
    press('ArrowRight');
    expect(said()).toContain('Tuesday 23:00');
    press('Home');
    expect(said()).toContain('Tuesday 00:00');
    expect(all('#week [tabindex="0"]')).toHaveLength(1);
  });

  it('prints the minutes in a square, but no 0 where it did queue for a moment', () => {
    show(areasOf([area(M25, 550)]), { wide: true, week: week({ stretches: { [M25]: { minutes: hours(0, { 17: 48, 30: 0.5 }), usualDays: zeros() } } }) });
    expect(all('#week .number').map(n => n.textContent)).toEqual(['24']);
    expect(all('#week [data-shade="1"]').length).toBeGreaterThan(0);
  });

  it('without the weeks still has the list and the links', () => {
    show(areasOf([area(M25, 550)]), { week: null, wide: true });
    expect(rows()).toHaveLength(1);
    expect(get('#week').textContent).toContain('The week could not be loaded. Reload the page to try again.');
    expect(all('#week a')).toHaveLength(2);
  });

  it('with no queues at all says so', () => {
    show(areasOf([]), { wide: true });
    expect(get('#list').textContent).toContain('No queues in this time');
    expect(open()).toBeUndefined();
  });
});
