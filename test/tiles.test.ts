import { readFileSync } from 'node:fs';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { Compression, PMTiles, TileType, tileIdToZxy, type Entry, type RangeResponse, type Source } from 'pmtiles';
import { beforeAll, describe, expect, it } from 'vitest';
import { parsePages } from '../src/signs/parse.ts';
import { loadFixture } from './fixtures/load.ts';

const LIMIT = 100 * 1024;
const JUNCTION_6 = { lat: 52.5107, lon: -1.865 };

/** A PMTiles file held in memory. */
class FileSource implements Source {
  readonly bytes: Buffer;
  constructor(path: string) {
    this.bytes = readFileSync(new URL(path, import.meta.url));
  }
  getKey(): string {
    return 'birmingham';
  }
  getBytes(offset: number, length: number): Promise<RangeResponse> {
    return Promise.resolve({ data: new Uint8Array(this.bytes.subarray(offset, offset + length)).buffer });
  }
}

function tileAt(lat: number, lon: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n),
  };
}

describe('the Birmingham tile file', () => {
  let source: FileSource;
  let tiles: PMTiles;
  let entries: Entry[];

  beforeAll(async () => {
    source = new FileSource('./fixtures/roads-birmingham.pmtiles');
    tiles = new PMTiles(source);
    entries = await allEntries();
  });

  async function allEntries(): Promise<Entry[]> {
    const header = await tiles.getHeader();
    const found: Entry[] = [];
    const walk = async (offset: number, length: number): Promise<void> => {
      for (const entry of await tiles.cache.getDirectory(source, offset, length, header)) {
        if (entry.runLength === 0) await walk(header.leafDirectoryOffset + entry.offset, entry.length);
        else found.push(entry);
      }
    };
    await walk(header.rootDirectoryOffset, header.rootDirectoryLength);
    return found;
  }

  async function decode(z: number, x: number, y: number): Promise<VectorTile> {
    const tile = await tiles.getZxy(z, x, y);
    if (!tile) throw new Error(`No tile ${z}/${x}/${y}`);
    return new VectorTile(new PbfReader(new Uint8Array(tile.data)));
  }

  function properties(tile: VectorTile, name: string): Record<string, unknown>[] {
    const layer = tile.layers[name];
    return layer ? Array.from({ length: layer.length }, (_, i) => layer.feature(i).properties) : [];
  }

  it('holds gzipped vector tiles from zoom 4 to 13', async () => {
    const header = await tiles.getHeader();
    expect(header).toMatchObject({ minZoom: 4, maxZoom: 13, tileCompression: Compression.Gzip, tileType: TileType.Mvt });
    const zooms = new Set(entries.map(entry => tileIdToZxy(entry.tileId)[0]));
    expect([...zooms].sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  });

  it('has exactly the four layers', async () => {
    const metadata = (await tiles.getMetadata()) as { vector_layers: { id: string }[] };
    expect(metadata.vector_layers.map(layer => layer.id).sort()).toEqual(['junctions', 'land', 'places', 'roads']);

    const seen = new Set<string>();
    for (const entry of entries) {
      for (const name of Object.keys((await decode(...tileIdToZxy(entry.tileId))).layers)) seen.add(name);
    }
    expect([...seen].sort()).toEqual(['junctions', 'land', 'places', 'roads']);
  });

  it('has the motorway, its slip roads and junction 6 at Spaghetti Junction', async () => {
    const { x, y } = tileAt(JUNCTION_6.lat, JUNCTION_6.lon, 13);
    const roads: Record<string, unknown>[] = [];
    const junctions: Record<string, unknown>[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const tile = await decode(13, x + dx, y + dy);
        roads.push(...properties(tile, 'roads'));
        junctions.push(...properties(tile, 'junctions'));
      }
    }
    expect(roads).toContainEqual(expect.objectContaining({ k: 'motorway', link: false, ref: 'M6' }));
    expect(roads).toContainEqual(expect.objectContaining({ k: 'motorway', link: true }));
    expect(junctions).toContainEqual(expect.objectContaining({ ref: '6', road: 'M6' }));
  });

  it('has B roads from zoom 11, not before', async () => {
    const zooms = new Set<number>();
    const refs = new Set<unknown>();
    for (const entry of entries) {
      const [z, x, y] = tileIdToZxy(entry.tileId);
      for (const road of properties(await decode(z, x, y), 'roads')) {
        if (road['k'] !== 'secondary') continue;
        zooms.add(z);
        refs.add(road['ref']);
      }
    }
    expect([...zooms].sort((a, b) => a - b)).toEqual([11, 12, 13]);
    expect([...refs].some(ref => /^B\d+$/.test(String(ref)))).toBe(true);
  });

  it('marks England', async () => {
    const { x, y } = tileAt(JUNCTION_6.lat, JUNCTION_6.lon, 13);
    expect(properties(await decode(13, x, y), 'land')).toEqual([{ england: true }]);
  });

  it('has no tile over 100 KB', () => {
    expect(entries.length).toBeGreaterThan(50);
    expect(entries.filter(entry => entry.length > LIMIT).map(entry => tileIdToZxy(entry.tileId))).toEqual([]);
  });

  it('is under 2 MB', () => {
    expect(source.bytes.length).toBeLessThan(2 * 1024 * 1024);
  });
});

describe('the files in data/', () => {
  const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

  it('names the tile file by its hash', () => {
    const tiles = read('../data/tiles.json') as { file: string; osmDate: string; bytes: number };
    expect(Object.keys(tiles).sort()).toEqual(['bytes', 'file', 'osmDate']);
    expect(tiles.file).toMatch(/^roads-[0-9a-f]{12}\.pmtiles$/);
    expect(Date.parse(tiles.osmDate)).not.toBeNaN();
    expect(tiles.bytes).toBeGreaterThan(1024 * 1024);
  });

  it('has a heading for at least 95% of the signs', () => {
    const bearings = read('../data/bearings.json') as Record<string, number>;
    const signs = parsePages(loadFixture());
    const found = signs.filter(sign => sign.id in bearings);
    expect(found.length / signs.length).toBeGreaterThanOrEqual(0.95);
    for (const heading of Object.values(bearings)) {
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(heading).toBeLessThanOrEqual(360);
    }
  });

  it('points the headings the way the signs say', () => {
    const bearings = read('../data/bearings.json') as Record<string, number>;
    const wanted: Record<string, number> = { northBound: 0, eastBound: 90, southBound: 180, westBound: 270 };
    for (const sign of parsePages(loadFixture())) {
      const word = wanted[sign.direction];
      const heading = bearings[sign.id];
      if (word === undefined || heading === undefined) continue;
      const turn = Math.abs(((heading - word + 540) % 360) - 180);
      expect(turn, sign.id).toBeLessThanOrEqual(101); // 100, and the rounding
    }
  });
});

describe('the map font', () => {
  it.each(['0-255', '256-511'])('has characters %s', range => {
    const bytes = readFileSync(new URL(`../web/public/fonts/Overpass SemiBold/${range}.pbf`, import.meta.url));
    let name = '';
    const ids: number[] = [];
    new PbfReader(bytes).readFields((tag, _, pbf) => {
      if (tag !== 1) return;
      pbf.readMessage((field, __, stack) => {
        if (field === 1) name = stack.readString();
        if (field === 3) {
          stack.readMessage((key, ___, glyph) => {
            if (key === 1) ids.push(glyph.readVarint());
          }, null);
        }
      }, null);
    }, null);
    expect(name).toBe('Overpass SemiBold');
    const [first, last] = range.split('-').map(Number) as [number, number];
    expect(ids.length).toBeGreaterThan(90);
    expect(Math.min(...ids)).toBeGreaterThanOrEqual(first);
    expect(Math.max(...ids)).toBeLessThanOrEqual(last);
  });
});
