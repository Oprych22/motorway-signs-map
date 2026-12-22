// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepAddress, readLink, writeLink, type Address, type Link } from '../../web/src/link.ts';

const SPAGHETTI = { zoom: 12.5, lat: 52.5107, lon: -1.865 };

describe('a link', () => {
  it('holds the place and the sign, whose id has a slash', () => {
    const link = { view: SPAGHETTI, sign: 'M6/1234A' };
    expect(writeLink(link)).toBe('#map=12.5/52.5107/-1.8650&sign=M6%2F1234A');
    expect(readLink(writeLink(link))).toEqual(link);
  });

  it('may hold only one of them, or nothing', () => {
    expect(writeLink({ view: SPAGHETTI })).toBe('#map=12.5/52.5107/-1.8650');
    expect(writeLink({ sign: 'M6/1234A' })).toBe('#sign=M6%2F1234A');
    expect(writeLink({})).toBe('');
    expect(readLink('#map=8/52.0000/-1.0000')).toEqual({ view: { zoom: 8, lat: 52, lon: -1 } });
    expect(readLink('#sign=M6%2F1234A')).toEqual({ sign: 'M6/1234A' });
    expect(readLink('')).toEqual({});
  });

  it('brings any id back as it was', () => {
    for (const sign of ['A1(M)/1 2', 'M6&map=9/52/-1', 'M6+1', '100%', '<b>']) expect(readLink(writeLink({ sign }))).toEqual({ sign });
  });

  it.each([
    '#nonsense', '#map=', '#map=12', '#map=12/52', '#map=a/b/c', '#map=12/52/-1/3', '#map=/52/-1', '#map=1e1/52/-1', '#map=12/ 52/-1',
    '#map=99/52/-1', '#map=-3/52/-1', // no such zoom
    '#map=12/48.8566/2.3522', '#map=12/0/0', '#map=12/52/-15', '#map=12/-52/-1', // not in Great Britain
    '#sign=', '#map=%E0%A4%A&sign=',
  ])('%s is no place and no sign', hash => {
    expect(readLink(hash)).toEqual({});
  });

  it('holds a stretch or a hold-up by its stretch id', () => {
    for (const link of [{ stretch: 'M25/anti-clockwise/J7-J5' }, { holdup: 'M6 Toll/northbound/T2-T3' }, { view: SPAGHETTI, stretch: 'A1(M)/northbound/A1-J14' }]) {
      expect(readLink(writeLink(link))).toEqual(link);
    }
    expect(writeLink({ stretch: 'M25/anti-clockwise/J7-J5' })).toBe('#stretch=M25%2Fanti-clockwise%2FJ7-J5');
  });

  it.each(['#stretch=../x', '#stretch=M25', '#stretch=M25/anti-clockwise', '#stretch=m25/x/J1-J2', '#holdup=M25/Anti/J1-J2', '#holdup=M25/a/b/c', '#stretch=<b>/a/b'])(
    '%s is no stretch',
    hash => expect(readLink(hash)).toEqual({}),
  );

  it('holds a refuge area or a phone by its place', () => {
    for (const feature of ['phone/54.38193/-2.58234', 'refuge/52.5/-1.9']) {
      expect(readLink(writeLink({ view: SPAGHETTI, feature }))).toEqual({ view: SPAGHETTI, feature });
    }
  });

  it.each(['#feature=phone', '#feature=phone/54/x', '#feature=bus/54.1/-2.5', '#feature=phone/54.381931/-2.5', '#feature=<b>/54.1/-2.5'])(
    '%s is none',
    hash => expect(readLink(hash)).toEqual({}),
  );

  it('holds a past moment, first and to the minute', () => {
    const link = { at: '2026-12-18T17:42Z', view: SPAGHETTI, sign: 'M6/1234A' };
    expect(writeLink(link)).toBe('#at=2026-12-18T17:42Z&map=12.5/52.5107/-1.8650&sign=M6%2F1234A');
    expect(readLink(writeLink(link))).toEqual(link);
    expect(readLink('#at=2026-12-18T17%3A42Z')).toEqual({ at: '2026-12-18T17:42Z' });
  });

  it.each(['yesterday', '', '2026-13-40T99:99Z', '2026-02-30T10:00Z', '2026-12-18T17:42', '2026-12-18', '2026-12-18T17:42:10Z', '2026-12-18T24:00Z'])(
    '"%s" is no moment',
    at => expect(readLink(`#at=${at}&sign=x`)).toEqual({ sign: 'x' }),
  );

  it('keeps the sign when the place is nonsense', () => {
    expect(readLink('#map=12/0/0&sign=M6%2F1234A')).toEqual({ sign: 'M6/1234A' });
  });

  it('keeps places near the edge of the first view: Cornwall, Berwick and the Scottish border', () => {
    for (const [lat, lon] of [[49.96, -5.2], [55.8, -2], [52.5, 1.8]] as const) {
      expect(readLink(writeLink({ view: { zoom: 10, lat, lon } })).view).toEqual({ zoom: 10, lat, lon });
    }
  });
});

describe('keepAddress', () => {
  let view: Link['view'];
  let signs: (string | undefined)[];
  let links: Link[];
  let address: Address;
  let stop: AbortController;

  const steps = (): number => history.length;
  /** Goes through the browser's history, and waits until the page has heard of it. */
  const travel = async (go: () => void): Promise<void> => {
    const there = new Promise(heard => window.addEventListener('popstate', heard, { once: true }));
    go();
    await there;
  };
  const start = (hash = ''): void => {
    // A fresh entry without anything of ours in it, as when a link is opened.
    history.pushState(null, '', `/?measure${hash}`);
    stop = new AbortController();
    address = keepAddress({ view: () => view, onSign: id => signs.push(id), onLink: link => links.push(link) }, stop.signal);
  };

  beforeEach(() => {
    view = SPAGHETTI;
    signs = [];
    links = [];
  });
  afterEach(() => stop.abort());

  it('leaves the address alone until something happens, and keeps the rest of it', () => {
    start();
    expect(location.hash).toBe('');
    address.moved();
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650');
    expect(location.search).toBe('?measure');
  });

  it('starts with the sign in the link', () => {
    start('#sign=M6%2F1A');
    expect(address.sign()).toBe('M6/1A');
  });

  it('adds one step for a sign, and none for moving the map', async () => {
    start();
    const before = steps();
    address.moved();
    address.choose('M6/1A');
    expect(steps()).toBe(before + 1);
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650&sign=M6%2F1A');
    view = { zoom: 9, lat: 53, lon: -2 };
    address.moved();
    expect(steps()).toBe(before + 1);
    expect(location.hash).toBe('#map=9/53.0000/-2.0000&sign=M6%2F1A');
    await travel(() => history.back());
    expect(signs).toEqual([undefined]);
    expect(address.sign()).toBeUndefined();
    // Back closes the sign; the map stays where the visitor put it, and the address says so.
    expect(links).toEqual([]);
    expect(location.hash).toBe('#map=9/53.0000/-2.0000');
  });

  it('closes with one Back however many signs were picked in a row', async () => {
    start();
    const before = steps();
    address.choose('M6/1A');
    address.choose('M6/2A');
    expect(steps()).toBe(before + 1);
    expect(location.hash).toContain('M6%2F2A');
    await travel(() => history.back());
    expect(signs).toEqual([undefined]);
  });

  it('closes by taking its step back, so that Back then leaves the page, and Forward opens it again', async () => {
    start();
    address.choose('M6/1A');
    await travel(() => address.close());
    expect(address.sign()).toBeUndefined();
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650');
    await travel(() => history.forward());
    expect(signs.at(-1)).toBe('M6/1A');
    expect(address.sign()).toBe('M6/1A');
  });

  it('does not go back twice when closed twice', async () => {
    start();
    address.choose('M6/1A');
    const here = steps();
    await travel(() => {
      address.close();
      address.close();
    });
    await new Promise(done => setTimeout(done, 30));
    expect(steps()).toBe(here);
    expect(location.search).toBe('?measure');
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650');
  });

  it('stays on the page when a sign that came with the link is closed', () => {
    start('#sign=M6%2F1A');
    const before = steps();
    address.close();
    expect(steps()).toBe(before);
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650');
    expect(address.sign()).toBeUndefined();
  });

  describe.each([
    ['came with the link', () => start('#map=8/52.0000/-1.0000&sign=M6%2F1A')],
    ['was pasted while another was open', async () => {
      start();
      address.choose('M1/9A');
      await travel(() => {
        location.hash = '#sign=M6%2F1A';
      });
      signs = [];
    }],
  ] as [string, () => void | Promise<void>][])('a pick while the open sign %s', (_, arrive) => {
    it.each([
      ['Back', () => history.back()],
      ['closing', () => address.close()],
    ] as const)('adds a step, and %s leaves no sign open and stays on the page', async (_how, leave) => {
      await arrive();
      const before = steps();
      address.choose('M6/2A');
      expect(steps()).toBe(before + 1);
      expect(address.sign()).toBe('M6/2A');
      await travel(leave);
      expect(signs).toEqual([undefined]);
      expect(address.sign()).toBeUndefined();
      expect(location.search).toBe('?measure');
      expect(location.hash).toBe('#map=12.5/52.5107/-1.8650');
    });
  });

  it('follows an address that was typed or pasted over the old one', async () => {
    start();
    await travel(() => {
      location.hash = '#map=10/51.5000/-0.1000&sign=M25%2F9B';
    });
    expect(links).toEqual([{ view: { zoom: 10, lat: 51.5, lon: -0.1 }, sign: 'M25/9B' }]);
    expect(address.sign()).toBe('M25/9B');
  });

  it('works without a map', () => {
    view = undefined;
    start();
    address.choose('M6/1A');
    expect(location.hash).toBe('#sign=M6%2F1A');
  });

  it('opens a stretch with one step as for a sign; a sign picked from its card takes its place, and Back closes either', async () => {
    start();
    const before = steps();
    address.choose('M25/anti-clockwise/J7-J5', 'stretch');
    expect(address.stretch()).toBe('M25/anti-clockwise/J7-J5');
    expect(address.sign()).toBeUndefined();
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650&stretch=M25%2Fanti-clockwise%2FJ7-J5');
    address.choose('M6/1A');
    expect(steps()).toBe(before + 1);
    expect(address.stretch()).toBeUndefined();
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650&sign=M6%2F1A');
    await travel(() => history.back());
    expect(address.sign()).toBeUndefined();
    expect(address.stretch()).toBeUndefined();
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650');
  });

  it('shows a hold-up with one step, in place of a stretch or sign; Back ends it', async () => {
    start();
    const before = steps();
    address.choose('M25/anti-clockwise/J7-J5', 'stretch');
    address.choose('M25/anti-clockwise/J7-J6', 'holdup');
    expect(steps()).toBe(before + 1);
    expect(address.holdup()).toBe('M25/anti-clockwise/J7-J6');
    expect(address.stretch()).toBeUndefined();
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650&holdup=M25%2Fanti-clockwise%2FJ7-J6');
    await travel(() => history.back());
    expect(address.holdup()).toBeUndefined();
    expect(signs).toEqual([undefined]);
  });

  it('starts with the hold-up in the link, below a sign or a stretch in it', () => {
    start('#holdup=M25%2Fanti-clockwise%2FJ7-J6');
    expect(address.holdup()).toBe('M25/anti-clockwise/J7-J6');
    stop.abort();
    start('#stretch=M25%2Fanti-clockwise%2FJ7-J5&holdup=M25%2Fanti-clockwise%2FJ7-J6');
    expect(address.holdup()).toBeUndefined();
    expect(address.stretch()).toBe('M25/anti-clockwise/J7-J5');
  });

  it('starts with the stretch in the link', () => {
    start('#stretch=M25%2Fanti-clockwise%2FJ7-J5');
    expect(address.stretch()).toBe('M25/anti-clockwise/J7-J5');
    address.close();
    expect(address.stretch()).toBeUndefined();
    expect(location.hash).toBe('#map=12.5/52.5107/-1.8650');
  });
});

it('the address holds the moment of a replay, also when a sign is opened and closed, and loses it with the replay', () => {
  history.replaceState(null, '', '/');
  const listening = new AbortController();
  let at: string | undefined = '2026-12-18T17:42Z';
  const address = keepAddress({ view: () => undefined, at: () => at, onSign: () => undefined, onLink: () => undefined }, listening.signal);
  address.moved();
  expect(location.hash).toBe('#at=2026-12-18T17:42Z');
  address.choose('M6/1234A');
  expect(location.hash).toBe('#at=2026-12-18T17:42Z&sign=M6%2F1234A');
  at = undefined;
  address.moved();
  expect(location.hash).toBe('#sign=M6%2F1234A');
  listening.abort();
});
