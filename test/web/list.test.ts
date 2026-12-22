// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createBoards, listFor, renderHoldUps, renderSummary, type SummaryLine } from '../../web/src/list.ts';
import type { IssuesFile, StretchIssues } from '../../src/issues/types.ts';
import type { HoldUp } from '../../src/traffic/types.ts';
import type { LiveSign } from '../../web/src/live.ts';

const sign = (id: string, over: Partial<LiveSign> = {}): LiveSign => ({
  id, road: 'M5', direction: 'northBound', place: `M5 northbound at ${id}`, lat: 52, lon: -2, size: '2x12 Characters',
  lit: true, type: 'instructionOrMessage', lines: ['QUEUE'], setAt: '2026-12-16T11:00:00.00Z', ...over,
});
const dark = (id: string, over: Partial<LiveSign> = {}): LiveSign => sign(id, { lit: false, type: null, lines: [], setAt: null, ...over });
const view = (zoom: number, over = {}) => ({ zoom, contains: () => true, centre: [52, -2] as [number, number], ...over });
const ids = (signs: LiveSign[]): string[] => signs.map(s => s.id);

describe('listFor, the whole country', () => {
  it('counts all lit signs and shows the 20 newest that are not journey times', () => {
    const at = (i: number): string => `2026-12-16T11:${String(i).padStart(2, '0')}:00.00Z`;
    const signs = [
      ...Array.from({ length: 25 }, (_, i) => sign(`s${i}`, { setAt: at(i) })),
      sign('journey', { type: 'travelTime', setAt: at(59) }),
      dark('dark'),
    ];
    const list = listFor(signs, view(7.9));
    expect(list.heading).toBe('26 signs lit in England');
    expect(ids(list.signs)).toEqual(Array.from({ length: 20 }, (_, i) => `s${24 - i}`));
    expect(list.more).toBe(false);
  });

  it('writes thousands and one as people do, and none in words', () => {
    expect(listFor(Array.from({ length: 1032 }, (_, i) => sign(`${i}`)), view(5)).heading).toBe('1,032 signs lit in England');
    expect(listFor([sign('a')], view(5)).heading).toBe('1 sign lit in England');
    expect(listFor([dark('a')], view(5))).toEqual({ heading: 'No signs are lit', holdUps: [], signs: [], more: false, summary: [] });
  });
});

describe('listFor, zoomed in', () => {
  it('shows the lit signs in view, journey times too, nearest the middle first', () => {
    const signs = [
      sign('far', { lat: 52.3 }),
      sign('near', { lat: 52.1, type: 'travelTime' }),
      // A degree of longitude is shorter than one of latitude: this one is nearer than `far`.
      sign('east', { lon: -1.6 }),
      dark('dark'),
      sign('outside', { lat: 55 }),
    ];
    const list = listFor(signs, view(8, { contains: (s: LiveSign) => s.lat < 54 }));
    expect(list).toMatchObject({ heading: '3 signs lit in view', more: false });
    expect(ids(list.signs)).toEqual(['near', 'east', 'far']);
  });

  it('stops at 50 and says there are more', () => {
    const signs = Array.from({ length: 51 }, (_, i) => sign(`${i}`, { lat: 52 + i / 1000 }));
    expect(listFor(signs.slice(0, 50), view(9)).more).toBe(false);
    const list = listFor(signs, view(9));
    expect(list).toMatchObject({ heading: '51 signs lit in view', more: true });
    expect(list.signs).toHaveLength(50);
    expect(ids(list.signs)).not.toContain('50');
  });

  it('suggests zooming out when nothing in view is lit', () => {
    expect(listFor([dark('a')], view(12))).toEqual({ heading: 'No signs are lit in view. Zoom out to find some.', holdUps: [], signs: [], more: false, summary: [] });
  });
});

describe('listFor, hold-ups', () => {
  const holdUp = (id: string, naming: number): HoldUp => ({
    id: `M25/clockwise/${id}`, stretches: [`M25/clockwise/${id}`], trouble: 'queue', naming: Array.from({ length: naming }, (_, i) => `${id}/${i}`), local: [],
  });
  const holdUps = [holdUp('J1-J2', 3), holdUp('J2-J3', 9), holdUp('J3-J4', 1), holdUp('J4-J5', 5), holdUp('J5-J6', 2), holdUp('J6-J7', 7)];

  it('far out, puts the biggest hold-ups first: at most 5, named on the most signs first; then the newest messages', () => {
    const list = listFor([sign('a'), sign('b', { setAt: '2026-12-16T11:30:00.00Z' })], view(7.9), { holdUps });
    expect(list.heading).toBe('Biggest hold-ups now');
    expect(listFor([sign('a')], view(7.9), { holdUps, past: true }).heading).toBe('Biggest hold-ups then');
    expect(list.holdUps.map(h => h.naming.length)).toEqual([9, 7, 5, 3, 2]);
    expect(ids(list.signs)).toEqual(['b', 'a']);
  });

  it('without hold-ups, or zoomed in, is the list as before', () => {
    expect(listFor([sign('a')], view(7.9), { holdUps: [] }).heading).toBe('1 sign lit in England');
    const near = listFor([sign('a')], view(8), { holdUps });
    expect(near.heading).toBe('1 sign lit in view');
    expect(near.holdUps).toEqual([]);
  });

  it('during a ripple, at any zoom, holds the signs that name the hold-up, nearest the hold-up first', () => {
    const shown = { ...holdUp('J1-J2', 0), naming: ['far', 'near', 'gone'] };
    const signs = [sign('far', { lat: 53 }), sign('near', { lat: 52.1 }), sign('other', { lat: 52 })];
    for (const zoom of [5, 12]) {
      const list = listFor(signs, view(zoom, { contains: () => false }), { holdUps, ripple: { holdUp: shown, at: [52, -2] } });
      expect(list.heading).toBe('Named on 3 signs across England');
      expect(list.holdUps).toEqual([]);
      expect(ids(list.signs)).toEqual(['near', 'far']);
      expect(list.more).toBe(false);
    }
  });
});

describe('renderHoldUps', () => {
  it('is a button for each hold-up: its road, direction and ends, how far it is named; a press shows it', () => {
    const list = document.createElement('ol');
    const shown: string[] = [];
    const holdUp: HoldUp = { id: 'M25/anti-clockwise/J7-J6', stretches: ['M25/anti-clockwise/J7-J6', 'M25/anti-clockwise/J6-J5'], trouble: 'queue', naming: ['a', 'b'], local: [] };
    renderHoldUps(list, [holdUp], (id, button) => shown.push(`${id} ${button.tagName}`));
    expect(list.querySelectorAll('li button')).toHaveLength(1);
    const button = list.querySelector('button')!;
    expect(button.querySelector('.plate')!.textContent).toBe('M25');
    expect(button.textContent).toBe('M25 anti-clockwise, J7 to J5Queue, named on 2 signs');
    expect(button.querySelector('.swatch')!.getAttribute('data-trouble')).toBe('queue');
    button.click();
    expect(shown).toEqual(['M25/anti-clockwise/J7-J6 BUTTON']);
    renderHoldUps(list, [], () => undefined);
    expect(list.children).toHaveLength(0);
    expect(list.hidden).toBe(true);
  });
});

describe('createBoards', () => {
  let reduced: boolean;
  let list: HTMLOListElement;
  let getContext: Mock;
  /** Amber dots drawn on each canvas since its last redraw; a blank board has none. */
  const amber = new Map<HTMLCanvasElement, number>();
  const boards = (): { name: string | null; dots: number }[] =>
    [...list.querySelectorAll('canvas')].map(c => ({ name: c.getAttribute('aria-label'), dots: amber.get(c) ?? -1 }));

  beforeEach(() => {
    vi.useFakeTimers();
    reduced = false;
    amber.clear();
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
    vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); });
    // Everything is in view.
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private seen: (entries: object[]) => void) {}
      observe = (target: Element): void => this.seen([{ target, isIntersecting: true }]);
      unobserve = vi.fn();
    });
    getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      amber.set(this, 0);
      const count = (): void => void amber.set(this, amber.get(this)! + 1);
      return { fillRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), translate: vi.fn(), rect: count, createPattern: () => ({}) } as never;
    } as never) as Mock;
    const scroller = document.createElement('div');
    list = document.createElement('ol');
    scroller.append(list);
    document.body.replaceChildren(scroller);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('size', () => {
    /** 18 characters across, 117 dots wide with its edge. */
    const wide = (id: string) => sign(id, { size: '1x18 Characters' });
    const at = (columnWidth: number, ratio: number) => {
      vi.stubGlobal('devicePixelRatio', ratio);
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(columnWidth);
      createBoards(list).show([wide('a'), sign('b')]);
      return [...list.querySelectorAll('canvas')].map(c => c.width);
    };

    it.each([[272, 1], [600, 1], [1200, 1]])('draws 2 pixels a dot in a column %i wide at ratio %i, whatever the room', (width, ratio) => {
      expect(at(width, ratio)[0]).toBe(117 * 2);
    });

    it('draws 2 screen pixels a dot, so 4 canvas pixels at ratio 2', () => {
      expect(at(600, 2)[0]).toBe(117 * 4);
    });

    it('a smaller sign is drawn at the same size a dot', () => {
      expect(at(600, 1)[1]).toBe((12 * 6 - 1 + 10) * 2);
    });

    it('shrinks a board rather than cut it, in a column too narrow for it', () => {
      expect(at(200, 1)[0]).toBe(117);
    });
  });

  it('shows the words as text, never as HTML', () => {
    createBoards(list).show([sign('a', { lines: ['<b>M5</b>', 'A & B'], place: 'M5 <img src=x> northbound' })]);
    expect(boards()[0]!.name).toBe('<b>M5</b>, A & B');
    expect(list.textContent).toContain('<img src=x>');
    expect(list.querySelector('b, img')).toBeNull();
  });

  it('keeps the same element for the same sign, in the new order, without drawing it again', () => {
    const boardList = createBoards(list);
    boardList.show([sign('a'), sign('b')]);
    const [a, b] = list.children;
    const draws = getContext.mock.calls.length;
    boardList.show([sign('b'), sign('a')]);
    expect([...list.children]).toEqual([b, a]);
    expect(getContext.mock.calls).toHaveLength(draws);
    boardList.show([sign('a')]);
    expect([...list.children]).toEqual([a]);
  });

  it('blanks a board that changes for 300 ms, and reads out the new words at once', () => {
    const boardList = createBoards(list);
    boardList.show([sign('a'), sign('b')]);
    const still = boards()[1]!.dots;
    boardList.show([sign('a', { lines: ['FOG'] }), sign('b')]);
    expect(boards()).toEqual([{ name: 'FOG', dots: 0 }, { name: 'QUEUE', dots: still }]);
    vi.advanceTimersByTime(299);
    expect(boards()[0]!.dots).toBe(0);
    vi.advanceTimersByTime(1);
    expect(boards()[0]!.dots).toBeGreaterThan(0);
  });

  it('shows the last of two quick changes', () => {
    const boardList = createBoards(list);
    boardList.show([sign('a')]);
    boardList.show([sign('a', { lines: ['FOG'] })]);
    vi.advanceTimersByTime(200);
    boardList.show([sign('a', { lines: ['MMMMMMMM'] })]);
    vi.advanceTimersByTime(200);
    expect(boards()[0]!.dots).toBe(0);
    vi.advanceTimersByTime(100);
    expect(boards()[0]!.dots).toBeGreaterThan(0);
  });

  it('corrects the place of a sign that is already listed, without blanking its board', () => {
    const boardList = createBoards(list);
    boardList.show([sign('a', { place: 'M5 northbound within J4' })]);
    boardList.show([sign('a', { place: 'M6 southbound within J10' })]);
    expect(list.textContent).toBe('M6 southbound within J10');
    expect(boards()[0]!.dots).toBeGreaterThan(0);
  });

  it('swaps at once with reduced motion', () => {
    reduced = true;
    const boardList = createBoards(list);
    boardList.show([sign('a')]);
    boardList.show([sign('a', { lines: ['FOG'] })]);
    expect(boards()[0]!.dots).toBeGreaterThan(0);
  });

  it('makes every board a button that picks its sign', () => {
    const picked: [string, HTMLElement][] = [];
    createBoards(list, (id, button) => picked.push([id, button])).show([sign('a'), sign('b')]);
    const buttons = [...list.querySelectorAll('button')];
    expect(buttons.map(b => b.type)).toEqual(['button', 'button']);
    expect(buttons[1]!.querySelector('canvas')).not.toBeNull();
    expect(buttons[1]!.textContent).toBe('M5 northbound at b');
    buttons[1]!.click();
    expect(picked).toEqual([['b', buttons[1]]]);
  });

  it('keeps the focus on a sign that moves in the list, and on the list when its sign goes', () => {
    const boardList = createBoards(list);
    list.parentElement!.tabIndex = 0;
    boardList.show([sign('a'), sign('b'), sign('c')]);
    const c = list.querySelectorAll('button')[2]!;
    c.focus();
    boardList.show([sign('c'), sign('a'), sign('b')]);
    expect(document.activeElement).toBe(c);
    boardList.show([sign('a'), sign('b')]);
    expect(document.activeElement).toBe(list.parentElement);
  });
});

describe('listFor, now on the motorways', () => {
  const at = (n: number, over: Partial<StretchIssues>): StretchIssues => ({ id: `M1/northbound/J${n}-J${n + 1}`, now: [], comingUp: [], worst: null, symbol: null, ...over });
  const floodIssue = { source: 'floods' as const, id: 'F', kind: 'flood' as const, what: 'Flood alert', detail: 'River', start: null, end: null, confirmed: true };
  const gustIssue = { source: 'weather' as const, id: 'weather-gusts', kind: 'weather' as const, what: 'Strong gusts', detail: '', start: null, end: null, confirmed: true, weather: 'gusts' as const };
  const fresh = { readAt: '2026-12-17T22:00:00Z', late: false };
  const file = (stretches: StretchIssues[], sources: Partial<IssuesFile['sources']> = {}): IssuesFile => ({
    generatedAt: '2026-12-17T22:05:00Z', sources: { closures: fresh, weather: fresh, floods: fresh, ...sources }, stretches, floods: [],
    counts: { closed: 0, floods: 0, weather: {} }, unplaced: 0,
  });
  const busy = file([
    ...Array.from({ length: 14 }, (_, i) => at(i, { worst: 'closed' })),
    ...Array.from({ length: 4 }, (_, i) => at(100 + i, { now: [floodIssue], symbol: 'flood' })),
    ...Array.from({ length: 6 }, (_, i) => at(200 + i, { now: [gustIssue, floodIssue], symbol: 'gusts' })),
  ]);

  it('is one line per kind, closed, then floods, then the weather by priority, each naming its source', () => {
    const { summary } = listFor([sign('a')], view(7), { issues: busy });
    expect(summary.map(l => [l.kind, l.text, l.source, l.stretches.length, l.late])).toEqual([
      ['closed', 'Closed: 14 stretches', 'National Highways closures', 14, false],
      ['floods', 'Floods: 10 stretches', 'Environment Agency', 10, false],
      ['gusts', 'Strong gusts: 6 stretches', 'Open-Meteo', 6, false],
    ]);
  });

  it('has no line for a kind with nothing, says "1 stretch", and orders the weather snow first', () => {
    const { summary } = listFor([], view(7), { issues: file([at(1, { symbol: 'rain' }), at(2, { symbol: 'snow' }), at(3, { symbol: 'snow' })]) });
    expect(summary.map(l => l.text)).toEqual(['Snow: 2 stretches', 'Heavy rain: 1 stretch']);
  });

  it('says when a source is late, and that the closures are a replay', () => {
    const { summary } = listFor([], view(7), {
      issues: file([at(1, { worst: 'closed' }), at(2, { symbol: 'fog' })], {
        closures: { readAt: '2026-12-17T14:30:00Z', late: true, replayOf: '2026-12-15' },
      }),
    });
    expect(summary.map(l => [l.source, l.late])).toEqual([
      ['National Highways closures, replayed from 15 December, late, last read 14:30', true],
      ['Open-Meteo', false],
    ]);
  });

  it('counts flood areas not drawn yet, so a flood whose area could not be had is not lost', () => {
    const area = (id: string, placed: boolean) => ({ id, title: 'Flood warning', place: 'River', warning: true, outline: null, placed });
    const twoOn = file([at(1, { now: [floodIssue], symbol: 'flood' }), at(2, { now: [floodIssue], symbol: 'flood' })]);
    expect(listFor([], view(7), { issues: { ...twoOn, floods: [area('a', true), area('b', false)] } }).summary.map(l => l.text))
      .toEqual(['Floods: 2 stretches, 1 area not drawn']);
    const none = { ...file([]), floods: [area('b', false), area('c', false)] };
    expect(listFor([], view(7), { issues: none }).summary.map(l => [l.kind, l.text, l.stretches])).toEqual([['floods', 'Floods: 2 areas not drawn', []]]);
  });

  it('is not there zoomed in, during a ripple, or without issues', () => {
    expect(listFor([sign('a')], view(8), { issues: busy }).summary).toEqual([]);
    const holdUp: HoldUp = { id: 'h', stretches: ['h'], trouble: 'queue', naming: ['a'], local: [] };
    expect(listFor([sign('a')], view(7), { issues: busy, ripple: { holdUp, at: [52, -2] } }).summary).toEqual([]);
    expect(listFor([sign('a')], view(7)).summary).toEqual([]);
  });
});

describe('renderSummary', () => {
  const lines: SummaryLine[] = [
    { kind: 'closed', text: 'Closed: 2 stretches', source: 'National Highways closures', stretches: ['a', 'b'], late: false },
    { kind: 'fog', text: 'Fog: 1 stretch', source: 'Open-Meteo, late, last read 14:30', stretches: ['c'], late: true },
  ];
  let box: HTMLElement;
  beforeEach(() => {
    box = document.createElement('div');
    box.hidden = true;
    document.body.replaceChildren(box);
  });

  it('heads the lines "Now on the roads"; each is a button that fits the map to its stretches', () => {
    const fitted: string[][] = [];
    renderSummary(box, lines, stretches => fitted.push(stretches));
    expect(box.hidden).toBe(false);
    expect(box.querySelector('h3')!.textContent).toBe('Now on the roads');
    renderSummary(box, lines, () => undefined, true);
    expect(box.querySelector('h3')!.textContent).toBe('On the roads then');
    renderSummary(box, lines, stretches => fitted.push(stretches));
    const buttons = [...box.querySelectorAll('button')];
    expect(buttons.map(b => b.textContent)).toEqual(['Closed: 2 stretchesNational Highways closures', 'Fog: 1 stretchOpen-Meteo, late, last read 14:30']);
    expect(buttons[0]!.querySelector('.swatch')!.getAttribute('data-trouble')).toBe('closed');
    expect(buttons[1]!.classList.contains('late')).toBe(true);
    buttons[1]!.click();
    expect(fitted).toEqual([['c']]);
  });

  it('is hidden with no lines, and leaves the buttons alone when nothing changed', () => {
    renderSummary(box, lines, () => undefined);
    const first = box.querySelector('button');
    renderSummary(box, lines, () => undefined);
    expect(box.querySelector('button')).toBe(first);
    renderSummary(box, [], () => undefined);
    expect(box.hidden).toBe(true);
  });
});
