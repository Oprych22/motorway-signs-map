// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { HoldUp, StretchTraffic } from '../../src/traffic/types.ts';
import type { LiveSign } from '../../web/src/live.ts';
import { createPanel, issueTime, renderCard, renderPanel, renderStretch, setAtText, whereOf } from '../../web/src/panel.ts';
import { stretchName } from '../../web/src/names.ts';
import type { Issue, IssuesFile, StretchIssues } from '../../src/issues/types.ts';

const NOW = new Date('2026-12-16T18:00:00Z');
const sign = (over: Partial<LiveSign> = {}): LiveSign => ({
  id: 'M6/1A', road: 'M6', direction: 'northBound', place: 'M6 northbound between J5 and J6', lat: 52.5, lon: -1.9, size: '2x12 Characters',
  lit: true, type: 'instructionOrMessage', lines: ['QUEUE', 'AHEAD'], setAt: '2026-12-16T15:47:10.10Z', ...over,
});
const dark = (over: Partial<LiveSign> = {}): LiveSign => sign({ lit: false, type: null, lines: [], setAt: null, ...over });

describe('setAtText', () => {
  it.each([
    ['2026-12-16T15:47:10.10Z', '2026-12-16T18:00:00Z', 'Set at 15:47'], // winter
    ['2026-07-03T14:47:10.10Z', '2026-07-03T18:00:00Z', 'Set at 15:47'], // summer: an hour ahead
    ['2026-09-03T14:47:10.10Z', '2026-12-16T18:00:00Z', 'Set at 15:47 on 3 September'],
    ['2026-12-15T23:59:00Z', '2026-12-16T00:01:00Z', 'Set at 23:59 on 15 December'],
    ['2026-07-02T23:30:00Z', '2026-07-03T08:00:00Z', 'Set at 00:30'], // the same day here, though not in UTC
    ['2026-12-16T00:05:00Z', '2026-12-16T08:00:00Z', 'Set at 00:05'], // never 24:05
    ['2025-12-16T15:47:00Z', '2026-12-16T18:00:00Z', 'Set at 15:47 on 16 December 2025'],
  ])('%s, read at %s: %s', (setAt, now, words) => {
    expect(setAtText(setAt, new Date(now))).toBe(words);
  });

  it('says nothing about a time it cannot read', () => {
    expect(setAtText('soon', NOW)).toBe('');
  });
});

describe('whereOf', () => {
  it.each([
    ['M6', 'northBound', 'M6 northbound between J5 and J6', { road: 'M6', direction: 'northbound', place: 'Between J5 and J6' }],
    ['M25', 'anticlockwise', 'M25 anti-clockwise between J8 and J7', { road: 'M25', direction: 'anti-clockwise', place: 'Between J8 and J7' }],
    ['A1M', 'southBound', 'A1(M) southbound at J6', { road: 'A1(M)', direction: 'southbound', place: 'At J6' }],
    // Where the two disagree the place is right: there is no M600.
    ['M600', 'southBound', 'M42 southbound within J8', { road: 'M42', direction: 'southbound', place: 'Within J8' }],
    ['A1M', 'southBound', 'link road from A64 to A1(M) J44', { road: 'A1(M)', direction: 'southbound', place: 'Link road from A64 to A1(M) J44' }],
    ['M4', 'westBound', 'M4 J8 westbound exit', { road: 'M4', direction: 'westbound', place: 'M4 J8 westbound exit' }],
    ['M60', 'anticlockwise', 'connector at M60 J12', { road: 'M60', direction: 'anti-clockwise', place: 'Connector at M60 J12' }],
  ])('%s %s, %s', (road, direction, place, words) => {
    expect(whereOf(sign({ road, direction, place }))).toEqual(words);
  });
});

/** Amber dots on each canvas since its last redraw; a dark board has none. */
const amber = new Map<HTMLCanvasElement, number>();
let reduced: boolean;
let getContext: Mock;

beforeEach(() => {
  vi.useFakeTimers();
  reduced = false;
  amber.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); });
  getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    amber.set(this, 0);
    const count = (): void => void amber.set(this, amber.get(this)! + 1);
    return { fillRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), translate: vi.fn(), rect: count, createPattern: () => ({}) } as never;
  } as never) as Mock;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('renderPanel size', () => {
  const canvasAt = (room: number, ratio: number, size: string): number => {
    vi.stubGlobal('devicePixelRatio', ratio);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(room);
    const el = document.createElement('div');
    renderPanel(el, sign({ size }), NOW);
    return el.querySelector('canvas')!.width;
  };

  it('draws at most 3 pixels a dot, however wide the inset', () => {
    expect(canvasAt(1200, 1, '1x18 Characters')).toBe(117 * 3);
    expect(canvasAt(1200, 1, '2x12 Characters')).toBe(81 * 3);
  });

  it('3 screen pixels a dot are 6 canvas pixels at ratio 2', () => {
    expect(canvasAt(1200, 2, '1x18 Characters')).toBe(117 * 6);
  });

  it('shrinks to fit a narrow inset, in whole canvas pixels', () => {
    expect(canvasAt(300, 1, '1x18 Characters')).toBe(117 * 2);
  });
});

describe('renderPanel', () => {
  let el: HTMLElement;
  const board = () => {
    const canvas = el.querySelector('canvas')!;
    return { name: canvas.getAttribute('aria-label'), dots: amber.get(canvas) ?? -1 };
  };
  const heading = (): string => el.querySelector('h2')!.textContent;
  const spoken = (): string => el.querySelector('[role=status]')!.textContent;

  beforeEach(() => {
    el = document.createElement('div');
    document.body.replaceChildren(el);
  });

  it('shows the board, the road, the direction, the place and the time', () => {
    renderPanel(el, sign(), NOW);
    expect(board().name).toBe('QUEUE, AHEAD');
    expect(board().dots).toBeGreaterThan(0);
    expect(heading()).toBe('M6 northbound');
    expect(el.textContent).toContain('Between J5 and J6');
    expect(el.textContent).toContain('Set at 15:47');
  });

  it('says that a blank sign is blank, and gives no time', () => {
    renderPanel(el, dark(), NOW);
    expect(board()).toEqual({ name: 'Blank sign', dots: 0 });
    expect(heading()).toBe('M6 northbound');
    expect(el.textContent).toContain('This sign is blank');
    expect(el.textContent).not.toContain('Set at');
  });

  it('says that an unknown sign is no longer in the feed, and shows no board', () => {
    renderPanel(el, 'missing', NOW);
    expect(heading()).toBe('This sign is no longer in the feed');
    expect(el.querySelector('canvas')!.closest('[hidden]')).not.toBeNull();
    expect(el.textContent).not.toContain('blank');
  });

  it('shows feed text as text, never as HTML', () => {
    renderPanel(el, sign({ place: 'M6 northbound at <img src=x> & more', lines: ['<b>M5</b>'] }), NOW);
    expect(el.querySelector('b, img')).toBeNull();
    expect(el.textContent).toContain('At <img src=x> & more');
    expect(board().name).toBe('<b>M5</b>');
  });

  it('names its parts, so that the panel can be read out whole; a sign that is gone leaves nothing to read', () => {
    const described = (): string[] =>
      ['panel-board', 'panel-place', 'panel-when'].map(id => {
        const part = document.getElementById(id)!;
        return part.getAttribute('aria-label') ?? part.textContent;
      });
    renderPanel(el, sign(), NOW);
    expect(described()).toEqual(['QUEUE, AHEAD', 'Between J5 and J6', 'Set at 15:47']);
    renderPanel(el, 'missing', NOW);
    expect(described()).toEqual(['', '', '']);
  });

  it('follows the open sign when it changes: dark for 300 ms, and read out', () => {
    renderPanel(el, sign(), NOW);
    expect(spoken()).toBe(''); // the focus reads the panel out on opening
    const canvas = el.querySelector('canvas');
    renderPanel(el, sign({ lines: ['FOG'], setAt: '2026-12-16T17:59:00Z' }), NOW);
    expect(el.querySelector('canvas')).toBe(canvas);
    expect(board()).toEqual({ name: 'FOG', dots: 0 });
    expect(el.textContent).toContain('Set at 17:59');
    expect(spoken()).toBe('The sign now says: FOG');
    vi.advanceTimersByTime(300);
    expect(board().dots).toBeGreaterThan(0);
  });

  it('follows a sign that goes blank, leaves and comes back', () => {
    renderPanel(el, sign(), NOW);
    renderPanel(el, dark(), NOW);
    expect(spoken()).toBe('This sign is blank');
    expect(el.textContent).not.toContain('Set at');
    renderPanel(el, 'missing', NOW);
    expect(spoken()).toBe('This sign is no longer in the feed');
    vi.advanceTimersByTime(300);
    renderPanel(el, sign(), NOW);
    vi.advanceTimersByTime(300);
    expect(heading()).toBe('M6 northbound');
    expect(el.querySelector('canvas')!.closest('[hidden]')).toBeNull();
    expect(board()).toMatchObject({ name: 'QUEUE, AHEAD' });
    expect(board().dots).toBeGreaterThan(0);
  });

  it('does not draw or read out anything when nothing changed', () => {
    renderPanel(el, sign(), NOW);
    const draws = getContext.mock.calls.length;
    renderPanel(el, sign(), NOW);
    expect(getContext.mock.calls).toHaveLength(draws);
    expect(spoken()).toBe('');
  });

  it('shows another sign at once, without the dark moment', () => {
    renderPanel(el, sign(), NOW);
    renderPanel(el, sign({ id: 'M6/2A', lines: ['FOG'] }), NOW);
    expect(board().dots).toBeGreaterThan(0);
    expect(spoken()).toBe('');
  });

  it('a change that was still dark does not darken the next sign', () => {
    renderPanel(el, sign(), NOW);
    renderPanel(el, sign({ lines: ['FOG'] }), NOW);
    renderPanel(el, dark({ id: 'M6/2A' }), NOW);
    vi.advanceTimersByTime(300);
    expect(board()).toEqual({ name: 'Blank sign', dots: 0 });
  });

  it('swaps at once with reduced motion', () => {
    reduced = true;
    renderPanel(el, sign(), NOW);
    renderPanel(el, sign({ lines: ['FOG'] }), NOW);
    expect(board().dots).toBeGreaterThan(0);
  });
});

describe('renderPanel, a sign that names a hold-up', () => {
  let el: HTMLElement;
  beforeEach(() => {
    el = document.createElement('div');
    document.body.replaceChildren(el);
  });
  const button = (): HTMLButtonElement | null => [...el.querySelectorAll('button')].find(b => !b.hidden) ?? null;

  it('has "Show the hold-up", which shows it', () => {
    const onShow = vi.fn<() => void>();
    renderPanel(el, sign(), NOW, onShow);
    expect(button()!.textContent).toBe('Show the hold-up');
    button()!.click();
    expect(onShow).toHaveBeenCalledOnce();
  });

  it('has no such button when it names none, or has gone', () => {
    const onShow = vi.fn<() => void>();
    renderPanel(el, sign(), NOW, onShow);
    renderPanel(el, sign(), NOW);
    expect(button()).toBeNull();
    renderPanel(el, sign(), NOW, onShow);
    renderPanel(el, 'missing', NOW, onShow);
    expect(button()).toBeNull();
  });

  it('is offered by the panel for the signs it is asked about', () => {
    document.body.innerHTML = '<section id="panel" tabindex="-1" hidden><div></div><button id="close"></button></section>';
    const box = document.getElementById('panel')!;
    const content = box.querySelector('div')!;
    const onShow = vi.fn<() => void>();
    const panel = createPanel(box, content, document.getElementById('close')!, {
      onClose: () => undefined, fallbacks: () => [], holdUpOf: s => (s.id === 'M6/1A' ? onShow : undefined),
    });
    panel.open(sign(), NOW);
    [...content.querySelectorAll('button')].find(b => !b.hidden)!.click();
    expect(onShow).toHaveBeenCalledOnce();
    panel.follow(sign({ id: 'M6/2B' }), NOW);
    expect([...content.querySelectorAll('button')].filter(b => !b.hidden)).toHaveLength(0);
  });
});

describe('renderCard', () => {
  it('shows the board and where it is, and says so when it is blank', () => {
    const el = document.createElement('div');
    renderCard(el, sign({ place: 'M6 <b>northbound</b>' }));
    expect(el.querySelector('canvas')).not.toBeNull();
    expect(el.querySelector('b')).toBeNull();
    expect(el.textContent).toBe('M6 <b>northbound</b>');
    renderCard(el, dark());
    expect(el.textContent).toBe('M6 northbound between J5 and J6. Blank');
    expect(el.querySelectorAll('canvas')).toHaveLength(1);
  });
});

describe('createPanel', () => {
  let box: HTMLElement;
  let from: HTMLButtonElement;
  let fallback: HTMLButtonElement;
  let onClose: ReturnType<typeof vi.fn<() => void>>;
  let panel: ReturnType<typeof createPanel>;

  beforeEach(() => {
    document.body.innerHTML = '<button id="from"></button><button id="fallback"></button><section id="panel" tabindex="-1" hidden><div></div><button id="close"></button></section>';
    const get = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
    box = get('panel');
    from = get('from');
    fallback = get('fallback');
    onClose = vi.fn<() => void>();
    panel = createPanel(box, box.querySelector('div')!, get('close'), { onClose, fallbacks: () => [fallback] });
  });

  it('takes the focus when it opens and gives it back when it closes', () => {
    from.focus();
    panel.open(sign(), NOW);
    expect(box.hidden).toBe(false);
    expect(document.activeElement).toBe(box);
    panel.close();
    expect(box.hidden).toBe(true);
    expect(document.activeElement).toBe(from);
  });

  it('remembers the last place it was opened from', () => {
    fallback.focus();
    panel.open(sign(), NOW);
    panel.open(sign({ id: 'M6/2A' }), NOW, from);
    panel.close();
    expect(document.activeElement).toBe(from);
  });

  it('gives the focus to the next best place when the first has gone', () => {
    panel.open(sign(), NOW, from);
    from.remove();
    panel.close();
    expect(document.activeElement).toBe(fallback);
  });

  it('leaves the focus where the visitor has put it since', () => {
    panel.open(sign(), NOW, from);
    fallback.focus();
    panel.close();
    expect(document.activeElement).toBe(fallback);
  });

  it('does not take the focus when new data comes, and stays open whatever it is', () => {
    panel.open(sign(), NOW, from);
    document.getElementById('close')!.focus();
    for (const next of [sign({ lines: ['FOG'] }), dark(), 'missing'] as const) {
      panel.follow(next, NOW);
      expect(box.hidden).toBe(false);
      expect(document.activeElement?.id).toBe('close');
    }
    expect(onClose).not.toHaveBeenCalled();
  });

  it('announces nothing for a link to an unknown sign: the focus reads it out', () => {
    panel.open(sign(), NOW, from);
    panel.open('missing', NOW);
    expect(box.querySelector('h2')!.textContent).toBe('This sign is no longer in the feed');
    expect(box.querySelector('[role=status]')!.textContent).toBe('');
  });

  it('opens a stretch card in the same place, and names its close button for what is open', () => {
    panel.open(sign(), NOW, from);
    expect(document.getElementById('close')!.getAttribute('aria-label')).toBe('Close this sign');
    panel.open(el => renderStretch(el, 'M25/anti-clockwise/J7-J5', null, null, new Map(), '2026-12-16T17:58:00Z', NOW), NOW);
    expect(box.querySelector('h2')!.textContent).toBe('M25 anti-clockwise, J7 to J5');
    expect(document.getElementById('close')!.getAttribute('aria-label')).toBe('Close this stretch');
    expect(document.activeElement).toBe(box);
    panel.close();
    expect(document.activeElement).toBe(from);
  });

  it('asks to close on Escape and on its button, but only while open', () => {
    const escape = (): boolean => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    escape();
    expect(onClose).not.toHaveBeenCalled();
    panel.open(sign(), NOW);
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    document.getElementById('close')!.click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('opens the same sign again as a new one, though it changed while closed', () => {
    const dots = (): number => amber.get(box.querySelector('canvas')!)!;
    panel.open(sign(), NOW, from);
    panel.follow(sign({ lines: ['FOG'] }), NOW);
    panel.close();
    panel.open(sign({ lines: ['M'] }), NOW, from);
    expect(dots()).toBeGreaterThan(0);
    expect(box.querySelector('[role=status]')!.textContent).toBe('');
  });
});

describe('renderStretch, a hold-up that has cleared', () => {
  it('says so first, and still says what the signs say about the stretch', () => {
    const el = document.createElement('div');
    renderStretch(el, 'M25/anti-clockwise/J7-J5', null, null, new Map(), '2026-12-16T17:58:00Z', NOW, undefined, true);
    expect([...el.querySelectorAll('p')].map(p => p.textContent)).toEqual(['This hold-up has cleared', 'No warnings on the signs here', 'Checked at 17:58']);
  });
});

describe('stretchName', () => {
  it.each([
    ['M25/anti-clockwise/J7-J5', { road: 'M25', direction: 'anti-clockwise', from: 'J7', to: 'J5' }],
    ['A1(M)/northbound/A1-J14', { road: 'A1(M)', direction: 'northbound', from: 'A1', to: 'J14' }],
    ['M6 Toll/southbound/M6-T8', { road: 'M6 Toll', direction: 'southbound', from: 'M6', to: 'T8' }],
    ['M180/eastbound/M180-A1077(M)', { road: 'M180', direction: 'eastbound', from: 'M180', to: 'A1077(M)' }],
  ])('%s', (id, name) => expect(stretchName(id)).toEqual(name));

  it.each(['M25', 'M25/anti-clockwise', 'M25/anti-clockwise/J7', 'M25/anti-clockwise/J7-J6-J5'])('%s is no stretch', id => {
    expect(stretchName(id)).toBeNull();
  });
});

describe('renderStretch', () => {
  const ID = 'M25/anti-clockwise/J7-J5';
  const CHECKED = '2026-12-16T17:58:00Z';
  let el: HTMLElement;
  const many = (n: number, from = 1): Map<string, LiveSign> =>
    new Map(Array.from({ length: n }, (_, i) => sign({ id: `M25/${i + from}`, lines: ['QUEUE', `J${i}`] })).map(s => [s.id, s]));
  const queue = (over: Partial<StretchTraffic> = {}): StretchTraffic => ({
    id: ID, trouble: 'queue', fromKm: 0, here: ['M25/1', 'M25/2', 'M25/3', 'M25/4'],
    named: ['M25/5', 'M25/6', 'M25/7', 'M25/8', 'M25/9', 'M25/10', 'M25/11', 'M25/12'], since: '2026-12-16T15:32:00Z', other: [], ...over,
  });
  const texts = (): string[] => [...el.querySelectorAll('h2, p')].map(p => p.textContent).filter(Boolean);
  const render = (traffic: StretchTraffic | null, holdUp: HoldUp | null = null, signs = many(12), onShow?: (id: string) => void): void =>
    renderStretch(el, ID, traffic, holdUp, signs, CHECKED, NOW, onShow);

  beforeEach(() => {
    el = document.createElement('div');
    document.body.replaceChildren(el);
  });

  it('says whether that is usual, and links to its week; the link also without the words', () => {
    const usual = (text: string | null): void => renderStretch(el, ID, queue(), null, many(12), CHECKED, NOW, undefined, false, undefined, { text, link: '/problem-areas.html#stretch=x' });
    const link = (): HTMLAnchorElement => el.querySelector('a')!;
    usual('Busier than usual: queued on 1 of the last 5 Mondays at 17:00');
    expect(texts()).toContain('Busier than usual: queued on 1 of the last 5 Mondays at 17:00');
    // Above the boards, or a phone shows it only after scrolling.
    expect(el.querySelector('.usual')!.compareDocumentPosition(el.querySelector('.boards')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([link().textContent, link().getAttribute('href')]).toEqual(['When it usually queues', '/problem-areas.html#stretch=x']);
    usual(null);
    expect(el.querySelector('.usual')).toBeNull();
    expect(link()).not.toBeNull();
    render(queue());
    expect(link()).toBeNull();
  });

  it('names the stretch as the signs do, says what is on it and since when, and who says so', () => {
    render(queue());
    expect(el.querySelector('h2')!.textContent).toBe('M25 anti-clockwise, J7 to J5');
    expect(el.querySelector('h2 .plate')!.textContent).toBe('M25');
    expect(el.querySelector('.swatch')!.getAttribute('data-trouble')).toBe('queue');
    expect(texts()).toContain('Queue');
    expect(texts()).toContain('4 signs here, named on 8 more, since 15:32');
  });

  it.each([
    [{ here: ['M25/1'], named: [] }, '1 sign here, since 15:32'],
    [{ here: [], named: ['M25/5', 'M25/6'] }, 'Named on 2 signs, since 15:32'],
    [{ here: [], named: ['M25/5'], since: null }, 'Named on 1 sign'],
    [{ here: [], named: [], since: null, trouble: 'slow' as const, speed: { mph: 23, at: '2026-12-16T15:47:00Z' } }, 'No sign warns of it: read from journey times'],
    [{ since: '2026-12-15T15:32:00Z' }, '4 signs here, named on 8 more, since 15:32 on 15 December'],
  ])('counts the signs: %j', (over, words) => {
    render(queue(over));
    expect(texts()).toContain(words);
  });

  it.each([['slow', 'Slow traffic'], ['closed', 'Closed']] as const)('%s: %s', (trouble, words) => {
    render(queue({ trouble }));
    expect(el.querySelector('.swatch')!.getAttribute('data-trouble')).toBe(trouble);
    expect(texts()).toContain(words);
  });

  it('shows the boards of the signs here, at most 4, then how many more', () => {
    render(queue({ here: ['M25/1', 'M25/2', 'M25/3', 'M25/4', 'M25/5', 'M25/6'] }));
    const boards = [...el.querySelectorAll('canvas')];
    expect(boards.map(b => b.getAttribute('aria-label'))).toEqual(['QUEUE, J0', 'QUEUE, J1', 'QUEUE, J2', 'QUEUE, J3']);
    expect(texts()).toContain('and 2 more');
  });

  it('shows the boards of the signs naming it when none stands on it, and leaves out signs no longer in the feed', () => {
    render(queue({ here: [], named: ['M25/gone', 'M25/5'] }));
    expect([...el.querySelectorAll('canvas')].map(b => b.getAttribute('aria-label'))).toEqual(['QUEUE, J4']);
    expect(texts()).not.toContain('and 1 more');
  });

  it('gives the speed from journey times, with its time', () => {
    render(queue({ speed: { mph: 23.4, at: '2026-12-16T15:47:00Z' } }));
    expect(texts()).toContain('About 23 mph, from journey times at 15:47');
  });

  it('says how far the warning spreads, with a button that shows it', () => {
    const shown: string[] = [];
    const holdUp: HoldUp = { id: 'M25/anti-clockwise/J8-J7', stretches: ['M25/anti-clockwise/J8-J7', ID], trouble: 'queue', naming: [...many(66).keys()], local: [] };
    render(queue(), holdUp, many(12), id => shown.push(id));
    expect(texts()).toContain('Named on 66 signs across England');
    const button = el.querySelector('button')!;
    expect(button.textContent).toBe('Show');
    button.click();
    expect(shown).toEqual(['M25/anti-clockwise/J8-J7']);
  });

  it('has no button where there is nothing for it to do yet', () => {
    const holdUp: HoldUp = { id: ID, stretches: [ID], trouble: 'queue', naming: ['M25/5'], local: [] };
    render(queue(), holdUp);
    expect(texts()).toContain('Named on 1 sign across England');
    expect(el.querySelector('button')).toBeNull();
  });

  it('says so when the signs warn of nothing here, with the time of the last check and the speed if known', () => {
    render(null);
    expect(texts()).toEqual(['M25 anti-clockwise, J7 to J5', 'No warnings on the signs here', 'Checked at 17:58']);
    expect(el.querySelector('.swatch')).toBeNull();
    render({ ...queue({ trouble: null, here: [], named: [], since: null }), speed: { mph: 61, at: '2026-12-16T17:50:00Z' } });
    expect(texts()).toContain('About 61 mph, from journey times at 17:50');
  });

  it('shows the boards with other news when there is no trouble: roadworks, weather', () => {
    render(queue({ trouble: null, here: [], named: [], since: null, other: ['M25/3'] }));
    expect([...el.querySelectorAll('canvas')].map(b => b.getAttribute('aria-label'))).toEqual(['QUEUE, J2']);
  });

  it('leaves the card as it is when new data says the same, so the focus stays on its button', () => {
    const holdUp: HoldUp = { id: ID, stretches: [ID], trouble: 'queue', naming: ['M25/5'], local: [] };
    render(queue(), holdUp, many(12), () => undefined);
    const button = el.querySelector('button')!;
    button.focus();
    render(queue(), holdUp, many(12), () => undefined);
    expect(el.querySelector('button')).toBe(button);
    expect(document.activeElement).toBe(button);
    render(queue({ trouble: 'slow' }), holdUp, many(12), () => undefined);
    expect(el.querySelector('button')).not.toBe(button);
  });

  it('says when the traffic has not been read', () => {
    renderStretch(el, ID, null, null, many(1), '', NOW);
    expect(texts()).toEqual(['M25 anti-clockwise, J7 to J5', 'The traffic has not been read yet']);
  });

  it('names its parts for the panel, and a sign can follow it in the same place', () => {
    render(queue());
    expect(el.querySelector('#panel-heading')).not.toBeNull();
    expect(el.querySelector('#panel-place')!.textContent).toBe('Queue');
    expect(el.querySelector('#panel-when')!.textContent).toBe('4 signs here, named on 8 more, since 15:32');
    renderPanel(el, sign(), NOW);
    expect(el.querySelector('h2')!.textContent).toBe('M6 northbound');
    expect(el.querySelectorAll('h2')).toHaveLength(1);
    render(queue());
    expect(el.querySelector('h2')!.textContent).toBe('M25 anti-clockwise, J7 to J5');
  });
});

describe('issueTime', () => {
  const at = (start: string | null, end: string | null): Issue =>
    ({ source: 'closures', id: 'C', kind: 'closed', what: 'Closed', detail: '', start, end, confirmed: true });
  const THU = new Date('2026-12-17T22:10:00Z');
  it.each([
    ['tonight into tomorrow morning', '2026-12-17T21:00:00Z', '2026-12-18T06:00:00Z', THU, '21:00 to 06:00'],
    ['another night', '2026-12-18T21:00:00Z', '2026-12-19T06:00:00Z', THU, 'Fri 21:00 to Sat 06:00'],
    ['no end', '2026-12-18T03:00:00Z', null, THU, 'from 03:00'],
    ['no start', null, '2026-12-18T03:00:00Z', THU, 'until 03:00'],
    ['long ago, far ahead', '2026-09-11T20:00:00Z', '2027-12-23T06:00:00Z', THU, '11 September 21:00 to 23 December 2027 06:00'],
    ['in summer, UK time', '2026-07-01T20:00:00Z', '2026-07-02T05:00:00Z', new Date('2026-07-01T12:00:00Z'), '21:00 to 06:00'],
  ])('%s', (_, start, end, now, words) => {
    expect(issueTime(at(start, end), now)).toBe(words);
  });

  it('says nothing without times', () => {
    expect(issueTime(at(null, null), THU)).toBe('');
  });
});

describe('renderStretch, with the other sources', () => {
  const ID = 'M4/westbound/J12-J11';
  const NOW3B = new Date('2026-12-17T22:10:00Z');
  const CHECKED = '2026-12-17T22:09:00Z';
  let el: HTMLElement;
  const closure = (over: Partial<Issue> = {}): Issue => ({
    source: 'closures', id: 'C1', kind: 'closed', what: 'Closed', detail: 'Resurfacing, carriageway closed.',
    start: '2026-12-17T21:00:00Z', end: '2026-12-18T06:00:00Z', confirmed: true, ...over,
  });
  const gusts: Issue = {
    source: 'weather', id: 'weather-gusts', kind: 'weather', what: 'Strong gusts', detail: 'Gusts up to 55 mph, forecast',
    start: '2026-12-17T22:00:00Z', end: '2026-12-17T23:00:00Z', confirmed: true, weather: 'gusts',
  };
  const flood: Issue = {
    source: 'floods', id: 'F1', kind: 'flood', what: 'Flood alert', detail: 'River Kennet at Theale', start: '2026-12-17T08:00:00Z',
    end: null, confirmed: true,
  };
  const stretch = (over: Partial<StretchIssues> = {}): StretchIssues => ({ id: ID, now: [], comingUp: [], worst: null, symbol: null, ...over });
  const sources = (over: Partial<IssuesFile['sources']> = {}): IssuesFile['sources'] => ({
    closures: { readAt: '2026-12-17T22:00:00Z', late: false },
    weather: { readAt: '2026-12-17T22:00:00Z', late: false },
    floods: { readAt: '2026-12-17T22:00:00Z', late: false },
    ...over,
  });
  const queue: StretchTraffic = { id: ID, trouble: 'queue', fromKm: 0, here: [], named: ['M4/5'], since: '2026-12-17T21:50:00Z', other: [] };
  const texts = (): string[] => [...el.querySelectorAll('h2, h3, p')].map(p => p.textContent).filter(Boolean);
  const render = (s: StretchIssues | null, traffic: StretchTraffic | null = null, src = sources()): void =>
    renderStretch(el, ID, traffic, null, new Map(), CHECKED, NOW3B, undefined, false, { stretch: s, sources: src });

  beforeEach(() => {
    el = document.createElement('div');
    document.body.replaceChildren(el);
  });

  it('leads with a closure in force, says who says so, then what the signs say', () => {
    render(stretch({ now: [closure()], worst: 'closed' }));
    expect(texts()).toEqual([
      'M4 westbound, J12 to J11',
      'Closed 21:00 to 06:00',
      'Resurfacing, carriageway closed.',
      'National Highways closures',
      'Signs: no warnings on the signs here, checked at 22:09',
    ]);
    expect(el.querySelector('.swatch')!.getAttribute('data-trouble')).toBe('closed');
    expect(el.querySelector('#panel-place')!.textContent).toBe('Closed 21:00 to 06:00');
  });

  it('a closure beats a queue on the signs: the hatched swatch leads, the signs follow with who says so', () => {
    render(stretch({ now: [closure()], worst: 'closed' }), queue);
    expect([...el.querySelectorAll('.swatch')].map(s => s.getAttribute('data-trouble'))).toEqual(['closed', 'queue']);
    const t = texts();
    expect(t.indexOf('Closed 21:00 to 06:00')).toBeLessThan(t.indexOf('Signs: queue'));
    expect(t).toContain('Named on 1 sign, since 21:50');
  });

  it('reads as the signs say when they say the worst, with the closure under "Also here now"', () => {
    render(stretch({ now: [closure()], worst: 'closed' }), { ...queue, trouble: 'closed' });
    const t = texts();
    expect(el.querySelector('.swatch')!.getAttribute('data-trouble')).toBe('closed');
    expect(t[1]).toBe('Closed');
    expect(t.slice(t.indexOf('Also here now'))).toEqual([
      'Also here now', 'Closed 21:00 to 06:00', 'Resurfacing, carriageway closed.', 'National Highways closures',
    ]);
  });

  it('lists everything else in force under "Also here now": weather, floods, a closure not yet confirmed', () => {
    render(stretch({ now: [gusts, flood, closure({ id: 'C2', confirmed: false })] }));
    const t = texts();
    expect(t.slice(0, 3)).toEqual(['M4 westbound, J12 to J11', 'No warnings on the signs here', 'Checked at 22:09']);
    expect(t.slice(3)).toEqual([
      'Also here now',
      'Gusts up to 55 mph at 22:00, forecast', 'Open-Meteo',
      'Flood alert: River Kennet at Theale', 'Environment Agency',
      'Closed. Due now, 21:00 to 06:00, not yet confirmed', 'Resurfacing, carriageway closed.', 'National Highways closures',
    ]);
  });

  it('lists what starts in the next 12 hours, soonest first, and has no such part when nothing does', () => {
    const lanes = closure({ id: 'C3', kind: 'roadworks', what: 'Lane closures', detail: 'Lane 1 closed.', start: '2026-12-18T06:00:00Z', end: '2026-12-18T09:30:00Z' });
    const later = { ...gusts, detail: 'Gusts up to 60 mph, forecast', start: '2026-12-18T03:00:00Z', end: '2026-12-18T05:00:00Z' };
    render(stretch({ comingUp: [lanes, later] }));
    const t = texts();
    expect(t.slice(t.indexOf('Coming up, next 12 hours'))).toEqual([
      'Coming up, next 12 hours',
      'Gusts up to 60 mph from 03:00, forecast', 'Open-Meteo',
      'Lane closures 06:00 to 09:30', 'Lane 1 closed.', 'National Highways closures',
    ]);
    render(stretch({ now: [gusts] }));
    expect(texts()).not.toContain('Coming up, next 12 hours');
  });

  it('says when a source is late, and that staging\'s closures are a replay', () => {
    render(stretch({ now: [closure()], worst: 'closed', comingUp: [{ ...gusts, start: '2026-12-18T01:00:00Z' }] }), null, sources({
      closures: { readAt: '2026-12-17T14:30:00Z', late: true, replayOf: '2026-12-15' },
      weather: { readAt: '2026-12-17T14:30:00Z', late: true },
    }));
    expect(texts()).toContain('National Highways closures, replayed from 15 December, late, last read 14:30');
    expect(texts()).toContain('Open-Meteo, late, last read 14:30');
    expect(el.querySelector('.source.late')).not.toBeNull();
  });

  describe('a temporary speed limit', () => {
    const limit = { mph: 40, advisory: false, roadworks: false, since: '2026-12-17T20:13:00Z', parts: [{ fromKm: 0, toKm: 1 }], onPart: false };
    const FOLLOW = 'Follow the signs on the road.';

    it.each([
      [limit, '40 mph limit, on the signs since 20:13'],
      [{ ...limit, advisory: true }, '40 mph advisory limit, on the signs since 20:13'],
      [{ ...limit, since: '2026-12-16T23:40:00Z' }, '40 mph limit, on the signs since 23:40 on 16 December'],
      [{ ...limit, since: null }, '40 mph limit, on the signs'],
      [{ ...limit, mph: 50, roadworks: true, since: null }, '50 mph limit, roadworks'],
      [{ ...limit, onPart: true }, '40 mph limit on part of this stretch, on the signs since 20:13'],
    ])('%j is said in words, and the road has the last one', (given, words) => {
      render(stretch({ limits: [given] }));
      expect(texts()).toEqual(['M4 westbound, J12 to J11', 'No warnings on the signs here', 'Checked at 22:09', words, FOLLOW]);
    });

    it('stands with a queue, but not where the signs or a closure say that the road is shut', () => {
      render(stretch({ limits: [limit] }), queue);
      expect(texts()).toContain(FOLLOW);
      render(stretch({ limits: [limit] }), { ...queue, trouble: 'closed' });
      expect(texts()).not.toContain(FOLLOW);
      render(stretch({ limits: [limit], now: [closure()], worst: 'closed' }));
      expect(texts().join()).not.toMatch(/mph|Follow/);
    });

    it('the lowest mandatory one first, and an advisory one on its own line only when it is lower', () => {
      const advisory = { ...limit, mph: 30, advisory: true };
      const works = { ...limit, mph: 50, roadworks: true, since: null };
      render(stretch({ limits: [advisory, works] }));
      expect(texts()).toEqual(expect.arrayContaining(['50 mph limit, roadworks', '30 mph advisory limit, on the signs since 20:13']));
      expect(texts().indexOf('50 mph limit, roadworks')).toBeLessThan(texts().indexOf('30 mph advisory limit, on the signs since 20:13'));
      expect(texts().filter(t => t === FOLLOW)).toHaveLength(1);
      render(stretch({ limits: [{ ...advisory, mph: 50 }, works, limit] }));
      expect(texts().filter(t => t.includes('mph'))).toEqual(['40 mph limit, on the signs since 20:13']);
    });

    it('beside a way round it comes below that, and to follow the signs is said once', () => {
      const diversion = document.createElement('div');
      diversion.textContent = 'Follow the signs on the road.';
      renderStretch(el, 'M25/anti-clockwise/J7-J6', null, null, new Map(), '', NOW3B, undefined, false, { stretch: stretch({ limits: [limit] }), sources: sources() }, undefined, diversion);
      const said = [...el.children].map(part => part.textContent);
      expect(said.filter(text => text?.includes('Follow the signs'))).toHaveLength(1);
      expect(said.indexOf('40 mph limit, on the signs since 20:13')).toBe(said.indexOf(diversion.textContent) + 1);
    });

    it('without one the card says nothing of limits: none known is not none there', () => {
      render(stretch({ now: [gusts] }));
      expect(texts().join()).not.toMatch(/limit/);
    });
  });

  it('is the 3a card when the stretch has nothing from the other sources', () => {
    render(null);
    expect(texts()).toEqual(['M4 westbound, J12 to J11', 'No warnings on the signs here', 'Checked at 22:09']);
  });
});
