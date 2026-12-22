// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Roads } from '../../src/diversions/decide.ts';
import type { Route } from '../../src/diversions/types.ts';
import type { IssuesFile } from '../../src/issues/types.ts';
import { createDiversions, limitWords, renderDiversion } from '../../web/src/diversions.ts';
import { routeFeatures } from '../../web/src/map/route.ts';
import { renderStretch } from '../../web/src/panel.ts';

const J33 = 'M6/southbound/J33-J32';
const J34 = 'M6/southbound/J34-J33';
const route: Route = {
  covers: [J33], symbol: { shape: 'diamond', solid: false }, notForHgv: false, limits: {}, changed: '2026-11-20', uses: [], lines: [[[-2.7, 53.8], [-2.8, 53.9]]],
};
const read = { readAt: '2026-12-19T22:00:00Z', late: false };
const issues: IssuesFile = {
  generatedAt: '2026-12-19T22:00:00Z', sources: { closures: read, weather: read, floods: read }, stretches: [], floods: [], counts: { closed: 0, floods: 0, weather: {} }, unplaced: 0, plannedShut: { stretches: [], roads: [] },
};
const closed = (...ids: string[]): Roads => ({
  issues,
  traffic: {
    basedOn: '', readAt: '', holdUps: [], unread: 0, unplaced: 0,
    stretches: ids.map(id => ({ id, trouble: 'closed', fromKm: 0, here: [], named: ['A', 'B'], closedBy: ['A', 'B'], since: null, other: [] })),
  },
});

describe('createDiversions', () => {
  const files: Record<string, unknown> = {};
  let fetched: Mock;
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    Object.assign(files, { '/index.json': { version: 'abc', routes: { [J33]: 'one.json' } }, '/diversions/abc/one.json': route });
    fetched = vi.fn((url: string) => Promise.resolve({ ok: url in files, status: 404, json: () => Promise.resolve(files[url]) }));
    vi.stubGlobal('fetch', fetched);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reads the list and then the route, once each, and tells when it knows more', async () => {
    const onRead = vi.fn(() => void diversions.around(J33, closed(J33)));
    const diversions = createDiversions('/index.json', onRead);
    expect(diversions.around(J33, closed(J33))).toBeNull();
    await vi.waitFor(() => expect(onRead).toHaveBeenCalledTimes(2));
    expect(diversions.around(J33, closed(J33))).toEqual(route);
    expect(fetched.mock.calls.map(([url]) => url as string)).toEqual(['/index.json', '/diversions/abc/one.json']);
  });

  it('asks for nothing while the road is open, and gives nothing for a longer closure than the route is for', async () => {
    const onRead = vi.fn();
    const diversions = createDiversions('/index.json', onRead);
    expect(diversions.around(J33, closed())).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
    diversions.around(J33, closed(J34, J33));
    await vi.waitFor(() => expect(onRead).toHaveBeenCalled());
    expect(diversions.around(J33, closed(J34, J33))).toBeNull();
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('a file that says it is for another road is not believed', async () => {
    files['/diversions/abc/one.json'] = { ...route, covers: [J34] };
    const onRead = vi.fn(() => void diversions.around(J33, closed(J33)));
    const diversions = createDiversions('/index.json', onRead);
    diversions.around(J33, closed(J33));
    await vi.waitFor(() => expect(onRead).toHaveBeenCalledTimes(2));
    expect(diversions.around(J33, closed(J33))).toBeNull();
  });

  it('after a failure it gives no route, and tries again a minute later', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    delete files['/index.json'];
    const diversions = createDiversions('/index.json', vi.fn());
    diversions.around(J33, closed(J33));
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    expect(diversions.around(J33, closed(J33))).toBeNull();
    expect(fetched).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    diversions.around(J33, closed(J33));
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

describe('renderDiversion', () => {
  const words = (over: Partial<Route> = {}): string[] => [...renderDiversion({ ...route, ...over }).children].map(part => part.textContent ?? '');

  it('whose route it is, the symbol drawn and in words, the warning and the date', () => {
    expect(words()).toEqual([
      'Diversion', "National Highways' emergency diversion for this stretch", 'About 8 miles, from J33 to J32', 'Symbol to follow: hollow diamond',
      'It may not be in use. Follow the signs on the road.', 'Route last changed 20 November 2026',
      'Data derived from Ordnance Survey Highway Network, Subject to Crown copyright and database rights 2024. Ordnance Survey Licence: AC0000827444. Open Government Licence v3.0',
    ]);
    const svg = renderDiversion(route).querySelector('svg')!;
    expect(svg.getAttribute('class')).toBe('hollow');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('limits and class 2 are said; nothing is ever said to be suitable', () => {
    const all = words({ notForHgv: true, limits: { height: 4.4, weight: 7.5 }, symbol: null, covers: [J34, J33] });
    expect(all).toContain('Not for heavy goods vehicles');
    expect(all).toContain('Limits on the way: 4.4 m high, 7.5 tonnes');
    expect(all).toContain('The data names no symbol to follow');
    expect(all).toContain("National Highways' emergency diversion for all of the closed road, J34 to J32");
    expect([...all, ...words()].join()).not.toMatch(/suitable|all vehicles/i);
    expect(limitWords({})).toBe('');
  });

  it('without a route only to follow the signs', () => {
    const box = renderDiversion(null, false, vi.fn());
    expect(box.textContent).toBe('Follow the signs on the road.');
    expect(box.querySelector('button')).toBeNull();
  });

  it('in a card, the button that shows the route keeps the focus when it becomes the one that hides it', () => {
    const el = document.body.appendChild(document.createElement('div'));
    let shown = false;
    const draw = (): void => renderStretch(el, J33, null, null, new Map(), '', new Date(), undefined, false, undefined, undefined,
      renderDiversion(route, shown, () => {
        shown = !shown;
        draw();
      }));
    draw();
    el.querySelector<HTMLElement>('.diversion button')!.focus();
    for (const label of ['Hide the route', 'Show the route on the map']) {
      (document.activeElement as HTMLElement).click();
      expect(document.activeElement?.textContent).toBe(label);
    }
  });
});

it('the route as the map draws it', () => {
  expect(routeFeatures(route).features.map(f => f.geometry.coordinates)).toEqual(route.lines);
  expect(routeFeatures(null).features).toEqual([]);
});
