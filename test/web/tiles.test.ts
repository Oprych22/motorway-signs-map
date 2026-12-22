import { readFileSync } from 'node:fs';
import type { Source } from 'pmtiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TileFile, TileIndex, mendMap } from '../../web/src/map/tiles.ts';

/** Answers each request in turn with this many bytes, whatever was asked for. */
function answers(...sizes: number[]): ReturnType<typeof vi.fn<typeof fetch>> {
  const fetched = vi.fn<typeof fetch>(() => Promise.resolve(new Response(new Uint8Array(sizes.shift() ?? 0), { status: 206 })));
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

const cacheModes = (fetched: ReturnType<typeof answers>): unknown[] => fetched.mock.calls.map(([, init]) => init?.cache);

afterEach(() => vi.unstubAllGlobals());

describe('TileFile', () => {
  it('reads a piece once, through the browser cache, when all of it arrives', async () => {
    const fetched = answers(2391);
    const { data } = await new TileFile('https://example.com/roads.pmtiles').getBytes(100, 2391);
    expect(data.byteLength).toBe(2391);
    expect(cacheModes(fetched)).toEqual([undefined]);
  });

  it('reads a piece again from the server when the browser cache cuts it short, and stays off that cache', async () => {
    const fetched = answers(385, 2391, 10);
    const file = new TileFile('https://example.com/roads.pmtiles');
    expect((await file.getBytes(100, 2391)).data.byteLength).toBe(2391);
    await file.getBytes(0, 10);
    expect(cacheModes(fetched)).toEqual([undefined, 'reload', 'reload']);
  });

  it('never reads from the browser cache when asked not to, for the speed check', async () => {
    const fetched = answers(2391, 10);
    const file = new TileFile('https://example.com/roads.pmtiles', { pastCache: true });
    await file.getBytes(100, 2391);
    await file.getBytes(0, 10);
    expect(cacheModes(fetched)).toEqual(['reload', 'reload']);
  });

  it('fails when the server too sends less than was asked for', async () => {
    answers(385, 385);
    await expect(new TileFile('https://example.com/roads.pmtiles').getBytes(100, 2391)).rejects.toThrow('385 of 2391 bytes');
  });
});

describe('TileIndex', () => {
  const file = readFileSync(new URL('../fixtures/roads-birmingham.pmtiles', import.meta.url));
  function source(): Source & { broken: boolean; reads: number } {
    return {
      broken: false,
      reads: 0,
      getKey: () => 'birmingham',
      getBytes(offset, length) {
        this.reads += 1;
        return this.broken
          ? Promise.reject(new Error('no connection'))
          : Promise.resolve({ data: new Uint8Array(file.subarray(offset, offset + length)).buffer });
      },
    };
  }

  it('reads the header again after it could not be read, and then once for all', async () => {
    const tiles = source();
    const index = new TileIndex();
    tiles.broken = true;
    await expect(index.getHeader(tiles)).rejects.toThrow('no connection');
    tiles.broken = false;
    expect((await index.getHeader(tiles)).maxZoom).toBe(13);
    const { reads } = tiles;
    await Promise.all([index.getHeader(tiles), index.getHeader(tiles)]);
    expect(tiles.reads).toBe(reads);
  });

  it('does the same for the lists of tiles, and shares a read that is under way', async () => {
    const tiles = source();
    const header = await new TileIndex().getHeader(tiles);
    const index = new TileIndex();
    const list = () => index.getDirectory(tiles, header.rootDirectoryOffset, header.rootDirectoryLength, header);
    tiles.broken = true;
    await expect(list()).rejects.toThrow('no connection');
    tiles.broken = false;
    tiles.reads = 0;
    const [one, other] = await Promise.all([list(), list()]);
    expect(one.length).toBeGreaterThan(200);
    expect(other).toBe(one);
    expect(tiles.reads).toBe(1);
  });
});

describe('mendMap', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const tile = (x: number) => ({ tileID: { canonical: { z: 13, x, y: 1 } } });

  function map() {
    const reloads: unknown[] = [];
    let ready = true;
    let error!: (event: { sourceId?: string; tile?: ReturnType<typeof tile> }) => void;
    const mend = mendMap(
      {
        on: (_type: 'error', listener: typeof error) => (error = listener),
        refreshTiles: (source: string, tiles: { x: number }[]) => reloads.push([source, tiles.map(({ x }) => x)]),
      },
      { roads: () => reloads.push('roads'), junctions: () => reloads.push('junctions') },
      () => ready,
    );
    return { error, reloads, mend, setReady: (yes: boolean) => (ready = yes) };
  }

  it('reads again what has failed, once for each time that something did', () => {
    const { error, reloads, mend } = map();
    mend();
    expect(reloads).toEqual([]);
    error({ sourceId: 'roads' });
    error({ sourceId: 'roads' });
    mend();
    mend();
    expect(reloads).toEqual(['roads']);
    error({ sourceId: 'junctions' });
    mend();
    expect(reloads).toEqual(['roads', 'junctions']);
  });

  it('reads only the tiles that failed: the map engine leaves those empty when all are read again', () => {
    const { error, reloads, mend } = map();
    error({ sourceId: 'roads', tile: tile(1) });
    error({ sourceId: 'roads', tile: tile(2) });
    mend();
    mend();
    expect(reloads).toEqual([['roads', [1, 2]]]);
  });

  it('reads a tile that failed twice only once', () => {
    const { error, reloads, mend } = map();
    for (const x of [1, 2, 1, 1]) error({ sourceId: 'roads', tile: tile(x) });
    mend();
    expect(reloads).toEqual([['roads', [1, 2]]]);
  });

  it('reads a source whole when it failed whole, even if some of its tiles failed too', () => {
    for (const order of [['tile', 'whole'], ['whole', 'tile']]) {
      const { error, reloads, mend } = map();
      for (const kind of order) error(kind === 'tile' ? { sourceId: 'roads', tile: tile(1) } : { sourceId: 'roads' });
      mend();
      expect(reloads).toEqual(['roads']);
    }
  });

  it('also tries again soon by itself, but only once between two checks: the server may be down for longer', () => {
    const { error, reloads, mend } = map();
    error({ sourceId: 'roads' });
    error({ sourceId: 'junctions' });
    vi.advanceTimersByTime(2000);
    expect(reloads).toEqual(['roads', 'junctions']);
    error({ sourceId: 'roads' });
    vi.advanceTimersByTime(20_000);
    expect(reloads).toHaveLength(2);
    mend();
    expect(reloads).toHaveLength(3);
    error({ sourceId: 'roads' });
    vi.advanceTimersByTime(2000);
    expect(reloads).toHaveLength(4);
  });

  it('waits while there is no style on the map', () => {
    const { error, reloads, mend, setReady } = map();
    error({ sourceId: 'roads', tile: tile(1) });
    setReady(false);
    mend();
    expect(reloads).toEqual([]);
    setReady(true);
    mend();
    expect(reloads).toHaveLength(1);
  });

  it('leaves faults of anything else alone', () => {
    const { error, reloads, mend } = map();
    error({});
    error({ sourceId: 'signs', tile: tile(1) });
    mend();
    vi.advanceTimersByTime(2000);
    expect(reloads).toEqual([]);
  });
});
