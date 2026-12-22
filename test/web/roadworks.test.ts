// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CellFile, Roadwork, RoadworksIndex } from '../../src/roadworks/types.ts';
import { createRoadworks, inWords, organisation, renderWork, streetName, workId } from '../../web/src/roadworks.ts';

const NOW = new Date('2026-12-22T12:00:00Z');
const work = (ref: string, more: Partial<Roadwork> = {}): Roadwork => ({
  ref, kind: 'lights', lat: 52.58471, lon: -1.8383, street: 'FOUR OAKS ROAD', town: 'SUTTON COLDFIELD', who: 'CADENT GAS LIMITED',
  since: '2026-12-14T09:00:00.000Z', until: '2026-12-29', ...more,
});

describe('names', () => {
  it.each([
    ['FOUR OAKS ROAD', 'Four Oaks Road'],
    ["ST JOHN'S ROAD", "St John's Road"],
    ['A390 BETWEEN SOUTH WEST OF TREBEIGH AND SOUTHERN ROAD ROUNDABOUT', 'A390 Between South West of Trebeigh and Southern Road Roundabout'],
    ['VENTNOR FOOTPATH 114H', 'Ventnor Footpath 114H'],
    ['STOKE-ON-TRENT', 'Stoke-on-Trent'],
    ['THE STREET', 'The Street'],
    ['Market Place', 'Market Place'],
  ])('%s is written as %s', (from, to) => expect(streetName(from)).toBe(to));

  it.each([
    ['CADENT GAS LIMITED', 'Cadent Gas'],
    ['BT', 'BT'],
    ['United Utilities Water Ltd', 'United Utilities Water'],
    ['SOUTHERN GAS NETWORKS PLC', 'Southern Gas Networks'],
    ['NORTHERN POWERGRID (YORKSHIRE) PLC', 'Northern Powergrid (Yorkshire)'],
    ['TRANSPORT FOR LONDON (TFL)', 'Transport for London (TfL)'],
    ['UK POWER NETWORKS EASTERN & LONDON', 'UK Power Networks Eastern & London'],
    ['HS2 LTD', 'HS2'],
    ['AFFINITY WATER - C', 'Affinity Water - C'],
  ])('%s is %s', (from, to) => expect(organisation(from)).toBe(to));
});

describe('the card', () => {
  const card = (w: Roadwork, ended = false): string[] => {
    const el = document.createElement('div');
    renderWork(el, w, NOW, ended);
    return [...el.children].map(part => part.textContent);
  };
  it('says what it does to the road, where, whose works they are and how long', () => {
    expect(card(work('A'))).toEqual([
      'Temporary traffic lights', 'Four Oaks Road, Sutton Coldfield', 'Works by Cadent Gas. Began on 14 December, planned until 29 December.', 'Street Manager, Department for Transport',
    ]);
    expect(card(work('A', { kind: 'closed' }))[0]).toBe('Road closed for works');
    expect(card(work('A', { kind: 'stop-go' }))[0]).toBe('Stop and go boards');
    expect(card(work('A', { kind: 'lane' }))[0]).toBe('Lane closed for works');
  });
  it('says today, tomorrow night and another year in plain words', () => {
    expect(card(work('A', { since: '2026-12-22T08:15:00.000Z', until: '2026-12-22' }))[2]).toBe('Works by Cadent Gas. Began today at 08:15, planned until today.');
    expect(card(work('A', { since: '2025-03-01T08:15:00.000Z', until: '2027-01-08' }))[2]).toBe('Works by Cadent Gas. Began on 1 March 2025, planned until 8 January 2027.');
  });
  it('doubts works past their last day, and says when they are no longer listed', () => {
    expect(card(work('A', { until: '2026-12-20' }))[2]).toBe('Works by Cadent Gas. Began on 14 December, planned until 20 December. They may have ended: nobody has reported it.');
    expect(card(work('A'), true)[2]).toBe('These works are no longer listed as going on.');
  });
  it('leaves out a street or an organisation that is not given', () => {
    expect(card(work('A', { town: '', who: '' })).slice(1, 3)).toEqual(['Four Oaks Road', 'Began on 14 December, planned until 29 December.']);
    expect(inWords(work('A'))).toBe('Temporary traffic lights: Four Oaks Road, Sutton Coldfield');
  });
});

describe('the files', () => {
  let served: Record<string, unknown>;
  let asked: string[];
  let now: Date;
  const onChange = vi.fn();
  const index = (cells: Record<string, string>, generatedAt = now.toISOString()): RoadworksIndex => ({ generatedAt, heardAt: null, cells });
  const cell = (hash: string, ...works: Roadwork[]): CellFile => ({ hash, works });
  const BOX = { south: 52.51, north: 52.6, west: -1.9, east: -1.8 };
  const make = () => createRoadworks({ base: '/live/roadworks/', now: () => now, onChange });

  beforeEach(() => {
    now = NOW;
    asked = [];
    onChange.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    served = { index: index({ '52.5_-2': 'h1', '51.5_-1': 'h9' }), '52.5_-2': cell('h1', work('A'), work('B')), '51.5_-1': cell('h9') };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const name = url.replace('/live/roadworks/', '').replace('.json', '');
      asked.push(name);
      return name in served ? new Response(JSON.stringify(served[name])) : new Response('', { status: 404 });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the index and the cells in view, once', async () => {
    const works = make();
    await works.look(BOX);
    expect(asked).toEqual(['index', '52.5_-2']);
    expect(works.all().map(w => w.ref)).toEqual(['A', 'B']);
    expect(works.there()).toBe(true);
    await works.look(BOX);
    expect(asked).toHaveLength(2);
    expect(onChange).toHaveBeenCalled();
    expect(works.all()).toBe(works.all()); // the map draws again only when this is another list
  });

  it('with the switch off it asks for the index alone, and for the cell of a link', async () => {
    const works = make();
    await works.look(null);
    expect(asked).toEqual(['index']);
    const id = workId(work('B'));
    expect(id).toBe('52.5_-2/B');
    expect(works.find(id)).toBe('waiting');
    await works.look(null, id);
    expect(works.find(id)).toMatchObject({ ref: 'B' });
    expect(works.find('52.5_-2/C')).toBe('gone');
    expect(works.find('49.5_-3/C')).toBe('gone');
  });

  it('looks again after 5 minutes, and reads only what changed', async () => {
    const works = make();
    await works.look(BOX);
    now = new Date(NOW.getTime() + 6 * 60_000);
    served['index'] = index({ '52.5_-2': 'h2' });
    served['52.5_-2'] = cell('h1', work('A'), work('B')); // a cache still has the old one
    await works.look(BOX);
    expect(works.all()).toHaveLength(2);
    served['52.5_-2'] = cell('h2', work('B'));
    await works.look(BOX);
    expect(asked).toEqual(['index', '52.5_-2', 'index', '52.5_-2', '52.5_-2']);
    expect(works.all().map(w => w.ref)).toEqual(['B']);
    now = new Date(NOW.getTime() + 12 * 60_000);
    served['index'] = index({});
    await works.look(BOX);
    expect(works.all()).toEqual([]);
  });

  it('shows nothing from files over 6 hours old', async () => {
    const works = make();
    await works.look(BOX);
    now = new Date(NOW.getTime() + 6 * 3_600_000 + 60_000);
    expect(works.all()).toEqual([]);
    expect(works.there()).toBe(false);
    expect(works.find('52.5_-2/A')).toBe('waiting'); // old files do not say that anything ended
  });

  it('where there are none it says so, asks again only after 5 minutes, and throws nothing', async () => {
    served = {};
    const works = make();
    await works.look(BOX);
    await works.look(BOX);
    expect(asked).toEqual(['index']);
    expect([works.there(), works.all(), works.find('52.5_-2/A')]).toEqual([false, [], 'waiting']);
    served = { index: { message: 'no' } };
    now = new Date(NOW.getTime() + 6 * 60_000);
    await works.look(BOX);
    expect(works.there()).toBe(false);
  });

  it('a link outlives a lost connection: the next look tries again', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const works = make();
    await works.look(null, '52.5_-2/A');
    expect(works.find('52.5_-2/A')).toBe('waiting');
    await works.look(null, '52.5_-2/A');
    expect(works.find('52.5_-2/A')).toMatchObject({ ref: 'A' });
  });

  it('works are not gone while the newest file of their cell has not come', async () => {
    served['52.5_-2'] = cell('h0', work('B')); // the index names h1, a cache still has this
    const works = make();
    await works.look(BOX);
    expect(works.find('52.5_-2/A')).toBe('waiting');
    served['52.5_-2'] = cell('h1', work('B'));
    await works.look(BOX);
    expect(works.find('52.5_-2/A')).toBe('gone');
  });

  it('a look that comes while another is under way is not lost', async () => {
    const works = make();
    const first = works.look(null);
    await Promise.all([first, works.look(BOX)]);
    expect(works.all()).toHaveLength(2);
  });
});
