import { cellOf, cellsIn } from '../../src/roadworks/cells.ts';
import type { CellFile, Roadwork, RoadworkKind, RoadworksIndex } from '../../src/roadworks/types.ts'; // types only
import { ukParts } from '../../src/uk.ts';
import { caption } from './list.ts';
import { drawCard } from './panel.ts';

const TITLES: Record<RoadworkKind, string> = {
  closed: 'Road closed for works',
  lights: 'Temporary traffic lights',
  'stop-go': 'Stop and go boards',
  lane: 'Lane closed for works',
};

const SMALL = new Set(['of', 'and', 'the', 'at', 'on', 'in', 'to', 'for', 'by', 'from', 'with', 'upon', 'under', 'le']);
const AS_THEY_ARE: Record<string, string> = {
  BT: 'BT', UK: 'UK', SP: 'SP', ESP: 'ESP', GTC: 'GTC', SSEPD: 'SSEPD', TFL: 'TfL', E: 'E', S: 'S', N: 'N', W: 'W', EE: 'EE', CO: 'Co',
};

/** Street Manager writes most names in capitals. One that has small letters is left as somebody wrote it. */
function fromCapitals(name: string): string {
  if (/[a-z]/.test(name)) return name;
  return name.replace(/[^\s()/-]+/g, (word, at: number) => {
    if (/\d/.test(word)) return word; // A390, 114H, HS2
    const small = word.toLowerCase();
    if (at > 0 && SMALL.has(small)) return small;
    return AS_THEY_ARE[word] ?? small.charAt(0).toUpperCase() + small.slice(1);
  });
}

export const streetName = fromCapitals;
export const organisation = (name: string): string => fromCapitals(name.replace(/\s+(?:limited|ltd|plc)\.?$/i, ''));

const placeOf = ({ street, town }: Roadwork): string => [street, town].filter(Boolean).map(streetName).join(', ');
export const inWords = (work: Roadwork): string => `${TITLES[work.kind]}: ${placeOf(work)}`;

const UK = 'Europe/London';
const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: UK, day: 'numeric', month: 'long' });
const DAY_AND_YEAR = new Intl.DateTimeFormat('en-GB', { timeZone: UK, day: 'numeric', month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: UK, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The day in words, with its year only when that is another. */
const dayOf = (at: Date, today: string): string => (ukParts(at).date.slice(0, 4) === today.slice(0, 4) ? DAY : DAY_AND_YEAR).format(at);

function noteOf({ who, since, until }: Roadwork, now: Date): string {
  const today = ukParts(now).date;
  const start = new Date(since);
  const began = ukParts(start).date === today ? `today at ${TIME.format(start)}` : `on ${dayOf(start, today)}`;
  const end = until === today ? 'today' : dayOf(new Date(`${until}T12:00:00Z`), today);
  const doubt = until < today ? ' They may have ended: nobody has reported it.' : '';
  return `${who ? `Works by ${organisation(who)}. ` : ''}Began ${began}, planned until ${end}.${doubt}`;
}

/** The card, in the close-up's place. `ended`: gone from the files while it was open. */
export function renderWork(el: HTMLElement, work: Roadwork, now: Date, ended = false): void {
  const make = (tag: string, name: string, id: string, content: string | Node): HTMLElement => {
    const part = document.createElement(tag);
    part.className = name;
    if (id) part.id = id; // index.html names and describes the panel by these
    part.append(content);
    return part;
  };
  drawCard(el, [
    make('h2', 'where', 'panel-heading', TITLES[work.kind]),
    make('p', 'place', 'panel-place', caption(placeOf(work))),
    make('p', 'note', 'panel-when', ended ? 'These works are no longer listed as going on.' : noteOf(work, now)),
    make('p', 'source', '', 'Street Manager, Department for Transport'),
  ]);
}

/** The small card beside its mark under the mouse. */
export function renderSmallWork(el: HTMLElement, work: Roadwork): void {
  const title = document.createElement('strong');
  title.textContent = TITLES[work.kind];
  const place = document.createElement('div');
  place.append(caption(placeOf(work)));
  el.replaceChildren(title, place);
}

/** What a link holds: the cell too, as that is the file to look in. */
export const workId = ({ ref, lat, lon }: Roadwork): string => `${cellOf(lat, lon)}/${ref}`;

type Box = Parameters<typeof cellsIn>[0];

export interface Roadworks {
  /** Reads what is needed for this part of the map (null: none of it) and for a link. Cheap to call again. */
  look(box: Box | null, id?: string): Promise<void>;
  /** Everything read so far that goes on; the same list until something changes. */
  all(): Roadwork[];
  /** 'gone' only when a file that is not old says so; 'waiting' while nobody can tell. */
  find(id: string): Roadwork | 'waiting' | 'gone';
  /** Whether this site has them, and they are not too old. */
  there(): boolean;
}

/** The files are written every 15 minutes. */
const LOOK_EVERY = 5 * 60_000;
const TOO_OLD = 6 * 3_600_000;
const GIVE_UP_AFTER = 20_000;
const NONE: Roadwork[] = [];
/** A site without roadworks. */
class NotHere extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readIndex(content: unknown): RoadworksIndex {
  const file = content as Partial<RoadworksIndex> | null;
  if (Number.isNaN(Date.parse(file?.generatedAt ?? '')) || !isRecord(file?.cells)) throw new Error('The index does not have the shape it should');
  return file as RoadworksIndex;
}

function readCell(content: unknown): CellFile {
  const file = content as Partial<CellFile> | null;
  const good = typeof file?.hash === 'string' && Array.isArray(file.works)
    && file.works.every(w => w.kind in TITLES && Number.isFinite(w.lat) && Number.isFinite(w.lon) && [w.ref, w.street, w.town, w.who, w.since, w.until].every(x => typeof x === 'string'));
  if (!good) throw new Error('A cell does not have the shape it should');
  return file as CellFile;
}

/** `now` is the server's time. Without the files the rest of the page works. */
export function createRoadworks(o: { base: string; now(): Date; onChange(): void }): Roadworks {
  let index: RoadworksIndex | null | undefined; // null: there is none
  let indexReadAt = -Infinity;
  const held = new globalThis.Map<string, CellFile>();
  let list = NONE;
  let busy: Promise<void> = Promise.resolve();

  const there = (): boolean => index != null && o.now().getTime() - Date.parse(index.generatedAt) <= TOO_OLD;

  async function get(name: string): Promise<unknown> {
    const request = new AbortController();
    const giveUp = setTimeout(() => request.abort(), GIVE_UP_AFTER);
    try {
      const response = await fetch(`${o.base}${name}.json`, { cache: 'no-store', signal: request.signal });
      if (response.status === 404) throw new NotHere(`${name}: not here`);
      if (!response.ok) throw new Error(`${name}: ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(giveUp);
    }
  }

  async function read(box: Box | null, id: string | undefined): Promise<void> {
    let changed = false;
    if (o.now().getTime() - indexReadAt >= LOOK_EVERY) {
      indexReadAt = o.now().getTime();
      try {
        index = readIndex(await get('index'));
      } catch (error) {
        console.warn('The roadworks could not be read.', error);
        index ??= null; // one from before still holds, until it is too old
        if (!(error instanceof NotHere)) indexReadAt = -Infinity; // the connection: the next look tries again
      }
      changed = true;
      for (const cell of held.keys()) if (index && !(cell in index.cells)) held.delete(cell);
    }
    if (!index) return changed ? o.onChange() : undefined;
    const cells = index.cells;
    const wanted = new Set([...(box ? cellsIn(box) : []), ...(id === undefined ? [] : [id.split('/')[0]!])]);
    await Promise.all([...wanted].filter(cell => cell in cells && held.get(cell)?.hash !== cells[cell]).map(async cell => {
      try {
        const file = readCell(await get(cell));
        // A cache may still have the one from before: the next look asks again.
        if (held.get(cell)?.hash === file.hash) return;
        held.set(cell, file);
        changed = true;
      } catch (error) {
        console.warn('Some roadworks could not be read.', error);
      }
    }));
    if (!changed) return;
    list = [...held.values()].flatMap(({ works }) => works);
    o.onChange();
  }

  return {
    look: (box, id) => (busy = busy.then(() => read(box, id))),
    all: () => (there() ? list : NONE),
    find(id) {
      if (!index || !there()) return 'waiting';
      const [cell, ref] = id.split('/') as [string, string];
      if (!(cell in index.cells)) return 'gone';
      const file = held.get(cell);
      return file?.works.find(work => work.ref === ref) ?? (file?.hash === index.cells[cell] ? 'gone' : 'waiting');
    },
    there,
  };
}
