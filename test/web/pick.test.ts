// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import type { Map as RoadMap } from 'maplibre-gl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSign } from '../../web/src/live.ts';
import { middleOf, pickOnMap } from '../../web/src/map/pick.ts';

const sign = (id: string, over: Partial<LiveSign> = {}): LiveSign => ({
  id, road: 'M6', direction: 'northBound', place: `M6 northbound at ${id}`, lat: 0, lon: 0, size: '2x12 Characters',
  lit: true, type: 'instructionOrMessage', lines: ['QUEUE'], setAt: '2026-12-16T11:00:00.00Z', ...over,
});

describe('middleOf, the part of the map that can be seen', () => {
  const map = { left: 0, right: 400, top: 80, bottom: 680 };

  it('is the middle of a map with nothing on it', () => {
    expect(middleOf(map, [])).toEqual({ x: 200, y: 300 });
  });

  it('is above what lies over the map: the sheet, or the close-up', () => {
    expect(middleOf(map, [{ left: 0, right: 400, top: 480, bottom: 680 }])).toEqual({ x: 200, y: 200 });
  });

  it('is not moved by what stands beside it', () => {
    expect(middleOf(map, [{ left: 400, right: 800, top: 80, bottom: 680 }, { left: 10, right: 150, top: 300, bottom: 680 }])).toEqual({ x: 200, y: 300 });
  });
});

describe('picking with the keyboard', () => {
  /** Markers on the screen. A light map of our own: it hears events and knows where the markers are. */
  let markers: { id: string; x: number; y: number }[];
  let signs: Map<string, LiveSign>;
  let drawn: boolean;
  let keyboard: boolean;
  let canvas: HTMLCanvasElement;
  let card: HTMLElement;
  let spoken: HTMLElement;
  let picked: string[];
  let pick: ReturnType<typeof pickOnMap>;
  let heard: Map<string, ((event: unknown) => void)[]>;
  const fire = (type: string, event: object = {}): void => heard.get(type)?.forEach(f => f(event));
  const enter = (): boolean => canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    document.body.innerHTML = '<canvas tabindex="0"></canvas><button></button><div id="card" hidden></div><p id="spoken"></p>';
    canvas = document.querySelector('canvas')!;
    card = document.getElementById('card')!;
    spoken = document.getElementById('spoken')!;
    keyboard = true;
    vi.spyOn(canvas, 'matches').mockImplementation(() => keyboard && document.activeElement === canvas);
    heard = new Map();
    drawn = true;
    picked = [];
    markers = [{ id: 'near', x: 210, y: 205 }, { id: 'far', x: 160, y: 200 }, { id: 'outside', x: 390, y: 10 }];
    signs = new Map(['near', 'far', 'outside'].map(id => [id, sign(id)]));
    const map = {
      on: (type: string, f: (event: unknown) => void) => heard.set(type, [...(heard.get(type) ?? []), f]),
      getCanvas: () => canvas,
      getContainer: () => ({ clientWidth: 400, clientHeight: 600 }),
      isMoving: () => false,
      getZoom: () => 12,
      getLayer: () => (drawn ? {} : undefined),
      project: ([x, y]: [number, number]) => ({ x, y }),
      queryRenderedFeatures: ([[left, top], [right, bottom]]: [[number, number], [number, number]]) =>
        markers
          .filter(({ x, y }) => x >= left && x <= right && y >= top && y <= bottom)
          .map(({ id, x, y }) => ({ geometry: { coordinates: [x, y] }, properties: { id } })),
    } as unknown as RoadMap;
    pick = pickOnMap(map, card, spoken, { sign: id => signs.get(id), middle: () => ({ x: 200, y: 200 }), onPick: id => picked.push(id) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the sign nearest the middle, says it, and opens it with Enter', () => {
    canvas.focus();
    expect(card.hidden).toBe(false);
    expect(card.textContent).toBe('M6 northbound at near');
    expect(spoken.textContent).toBe('M6 northbound at near: QUEUE');
    expect(enter()).toBe(false);
    expect(picked).toEqual(['near']);
  });

  it('takes blank signs as well', () => {
    signs.set('near', sign('near', { lit: false, lines: [], setAt: null }));
    canvas.focus();
    expect(spoken.textContent).toBe('M6 northbound at near: blank');
    enter();
    expect(picked).toEqual(['near']);
  });

  it('does nothing where no sign is near', () => {
    markers = markers.filter(({ id }) => id === 'outside');
    canvas.focus();
    expect(card.hidden).toBe(true);
    enter();
    expect(picked).toEqual([]);
  });

  it('shows and takes nothing when the map was focused with the mouse', () => {
    keyboard = false;
    canvas.focus();
    fire('idle');
    expect(card.hidden).toBe(true);
    enter();
    expect(picked).toEqual([]);
  });

  it('follows the map: gone while it moves, then the sign that is nearest there', () => {
    canvas.focus();
    fire('movestart');
    expect(card.hidden).toBe(true);
    enter();
    expect(picked).toEqual([]);
    markers = [{ id: 'far', x: 200, y: 200 }];
    fire('moveend');
    expect(card.textContent).toBe('M6 northbound at far');
    enter();
    expect(picked).toEqual(['far']);
  });

  it('goes when the focus leaves, or the graphics context; and returns with the map', () => {
    canvas.focus();
    document.querySelector('button')!.focus();
    expect(card.hidden).toBe(true);
    expect(spoken.textContent).toBe('');
    canvas.focus();
    drawn = false;
    fire('webglcontextlost');
    expect(card.hidden).toBe(true);
    fire('idle');
    expect(card.hidden).toBe(true);
    drawn = true;
    fire('idle');
    expect(card.textContent).toBe('M6 northbound at near');
  });

  it('follows new data, and says the new words', () => {
    canvas.focus();
    signs.set('near', sign('near', { lines: ['FOG'] }));
    pick.refresh();
    expect(spoken.textContent).toBe('M6 northbound at near: FOG');
  });

  it('gives way to the mouse, and comes back when that leaves the marker', () => {
    canvas.focus();
    fire('mousemove', { point: { x: 160, y: 200 } });
    expect(card.textContent).toBe('M6 northbound at far');
    fire('mousemove', { point: { x: 300, y: 500 } });
    expect(card.textContent).toBe('M6 northbound at near');
  });
});

describe('picking what else stands beside the road', () => {
  let zoom: number;
  let sign6: { id: string; x: number; y: number } | undefined;
  let other: { id: string; x: number; y: number } | undefined;
  let band: string | undefined;
  let picked: string[];
  let canvas: HTMLCanvasElement;
  const heard = new Map<string, ((event: unknown) => void)[]>();
  const tap = (x: number, y: number, pointerType = 'touch'): void =>
    heard.get('click')!.forEach(f => f({ point: { x, y }, originalEvent: { pointerType } }));
  const within = (one: { x: number; y: number } | undefined, at: { x: number; y: number }, reach: number): boolean =>
    one !== undefined && Math.abs(one.x - at.x) <= reach && Math.abs(one.y - at.y) <= reach;

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    document.body.innerHTML = '<canvas tabindex="0"></canvas><div id="card" hidden></div><p id="spoken"></p>';
    canvas = document.querySelector('canvas')!;
    vi.spyOn(canvas, 'matches').mockImplementation(() => document.activeElement === canvas);
    heard.clear();
    [zoom, picked, band] = [15, [], undefined];
    sign6 = { id: 'sign', x: 200, y: 200 };
    other = { id: 'phone', x: 215, y: 200 };
    const map = {
      on: (type: string, f: (event: unknown) => void) => heard.set(type, [...(heard.get(type) ?? []), f]),
      getCanvas: () => canvas,
      getContainer: () => ({ clientWidth: 400, clientHeight: 600 }),
      isMoving: () => false,
      getZoom: () => zoom,
      getLayer: () => ({}),
      project: ([x, y]: [number, number]) => ({ x, y }),
      queryRenderedFeatures: ([[x, y], [right]]: [[number, number], [number, number]]) => {
        const reach = (right - x) / 2;
        return within(sign6, { x: x + reach, y: y + reach }, reach) ? [{ geometry: { coordinates: [sign6!.x, sign6!.y] }, properties: { id: 'sign' } }] : [];
      },
    } as unknown as RoadMap;
    pickOnMap(map, document.getElementById('card')!, document.getElementById('spoken')!, {
      sign: id => sign(id), middle: () => ({ x: 212, y: 200 }), onPick: id => picked.push(id),
      stretchAt: () => band, onStretch: id => picked.push(id),
      others: {
        at: (at, reach) => (within(other, at, reach) ? other : undefined),
        fill: (card, id) => { card.textContent = `card of ${id}`; return `words of ${id}`; },
        onPick: id => picked.push(`other ${id}`),
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('close in, a finger takes the nearest; farther out the sign', () => {
    tap(214, 200);
    tap(202, 200);
    zoom = 13;
    tap(214, 200);
    expect(picked).toEqual(['other phone', 'sign', 'sign']);
  });

  it('a band goes before a phone, unless the finger is on the phone', () => {
    sign6 = undefined;
    band = 'M6/northbound/J5-J6';
    tap(230, 200);
    tap(217, 200);
    band = undefined;
    tap(230, 200);
    expect(picked).toEqual(['M6/northbound/J5-J6', 'other phone', 'other phone']);
  });

  it('the keyboard on the map shows it, says it and opens it', () => {
    canvas.focus();
    expect(document.getElementById('card')!.textContent).toBe('card of phone');
    expect(document.getElementById('spoken')!.textContent).toBe('words of phone');
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(picked).toEqual(['other phone']);
  });

  it('a mouse on it gets the small card, and nothing is read out', () => {
    heard.get('mousemove')!.forEach(f => f({ point: { x: 216, y: 200 } }));
    expect(document.getElementById('card')!.hidden).toBe(false);
    expect(document.getElementById('spoken')!.textContent).toBe('');
    expect(canvas.style.cursor).toBe('pointer');
  });
});

it('the panel is described by its board, place and time', () => {
  const page = new DOMParser().parseFromString(readFileSync('web/index.html', 'utf8'), 'text/html');
  expect(page.getElementById('panel')!.getAttribute('aria-describedby')).toBe('panel-board panel-place panel-when');
});
