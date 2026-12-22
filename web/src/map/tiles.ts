import { FetchSource, SharedPromiseCache, type Entry, type Header, type RangeResponse, type Source } from 'pmtiles';

/**
 * The tile file, read in pieces by byte range, with every piece checked for length.
 *
 * Chrome's in-memory cache, the one a private window uses, sometimes hands over only the first part of
 * a piece it has seen before, without an error (385 of 2391 bytes; Chrome 155, December 2026). The tile
 * then cannot be unpacked and leaves a hole in the map. So a short piece is read again past the cache,
 * and so is everything after it. The cache on disk, in an ordinary window, stays in use.
 */
export class TileFile extends FetchSource {
  /** `pastCache` reads everything from the server: the speed check is about places not seen before. */
  constructor(url: string, { pastCache = false } = {}) {
    super(url);
    this.mustReload = pastCache;
  }

  override async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const piece = await super.getBytes(offset, length, signal, etag);
    if (piece.data.byteLength === length) return piece;
    this.mustReload = true;
    const again = await super.getBytes(offset, length, signal, etag);
    if (again.data.byteLength !== length) throw new Error(`The tile file sent ${again.data.byteLength} of ${length} bytes`);
    return again;
  }
}

/**
 * What is known about the tile file: its header, and the lists of where each tile is. PMTiles keeps these as promises, also
 * one that failed, and then no tile could ever be read again. Here a failure is forgotten, so the next read tries again.
 */
export class TileIndex extends SharedPromiseCache {
  override getHeader(source: Source): Promise<Header> {
    return this.forgetting(source.getKey(), () => super.getHeader(source));
  }

  override getDirectory(source: Source, offset: number, length: number, header: Header, signal?: AbortSignal): Promise<Entry[]> {
    const key = `${source.getKey()}|${header.etag ?? ''}|${offset}|${length}`; // as PMTiles writes it
    return this.forgetting(key, () => super.getDirectory(source, offset, length, header, signal));
  }

  private async forgetting<T>(key: string, read: () => Promise<T>): Promise<T> {
    const reading = read();
    const kept = this.cache.get(key);
    try {
      return await reading;
    } catch (error) {
      if (this.cache.get(key) === kept) this.cache.delete(key);
      throw error;
    }
  }
}

/** Long enough for a short gap in the connection, too short to notice a hole. */
const SOON = 2000;

interface Failure {
  sourceId?: string;
  tile?: { tileID: { canonical: { z: number; x: number; y: number } } };
}
type Tile = NonNullable<Failure['tile']>['tileID']['canonical'];

/**
 * The map engine asks once for each piece: one that did not come stays a hole. This remembers what failed, and reads
 * it again: once soon after it, and whenever the function it returns is called, after a good check of the signs. No
 * more often, as the server may be down for longer. Roads that are already drawn stay meanwhile.
 *
 * `whole` reads a source from the beginning, for when not even its description came. Tiles are read again by name:
 * asked for all of them, MapLibre 6.22 waits for ever for those that had failed.
 */
export function mendMap(
  map: { on(type: 'error', listener: (event: Failure) => void): unknown; refreshTiles(source: string, tiles: Tile[]): unknown },
  whole: Record<string, () => void>,
  ready: () => boolean,
): () => void {
  // By source: whether it failed whole, and its tiles that failed, once each.
  let failed: Record<string, { whole: boolean; tiles: Map<string, Tile> }> = {};
  let tried = false;
  const mend = (): void => {
    if (!ready()) return;
    const broken = Object.entries(failed);
    failed = {};
    for (const [source, { whole: all, tiles }] of broken) {
      if (all) whole[source]!();
      else map.refreshTiles(source, [...tiles.values()]);
    }
  };
  map.on('error', ({ sourceId, tile }) => {
    if (sourceId === undefined || !(sourceId in whole)) return;
    const broken = (failed[sourceId] ??= { whole: false, tiles: new Map() });
    if (tile) {
      const { z, x, y } = tile.tileID.canonical;
      broken.tiles.set(`${z}/${x}/${y}`, tile.tileID.canonical);
    } else broken.whole = true;
    if (!tried) setTimeout(mend, SOON);
    tried = true;
  });
  return () => {
    tried = false;
    mend();
  };
}
