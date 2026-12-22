import { boardDots, boardSize, boardText, drawBoard } from './board.ts';
import type { HoldUp, Trouble } from '../../src/traffic/types.ts'; // types only
import type { IssueSource, IssuesFile, Weather } from '../../src/issues/types.ts'; // types only
import type { LiveSign } from './live.ts';
import { holdUpName, plate } from './names.ts';
import { MARKERS_FROM } from './map/signs.ts';

const NEWEST = 20;
const NEAREST = 50;
/** Hold-ups at the top of the country list. */
const BIGGEST = 5;
/** How long a board that changes stays dark. */
export const BLANK_MS = 300;

const count = (n: number): string => `${n.toLocaleString('en-GB')} ${n === 1 ? 'sign' : 'signs'} lit`;

/** Signs nearest `centre` first; a degree of longitude is shorter than one of latitude. */
function nearestFirst(signs: LiveSign[], [lat, lon]: [number, number]): LiveSign[] {
  const narrower = Math.cos((lat * Math.PI) / 180);
  return signs
    .map(sign => ({ sign, far: Math.hypot(sign.lat - lat, (sign.lon - lon) * narrower) }))
    .sort((a, b) => a.far - b.far)
    .map(({ sign }) => sign);
}

/** A hold-up being shown, and where it starts. */
export interface Ripple {
  holdUp: HoldUp;
  at: [lat: number, lon: number];
}

/** The page takes only types from the reader, so its words for the weather are here too (as `WEATHER_WORDS`). */
const WEATHER: Record<Weather, string> = { snow: 'Snow', ice: 'Ice risk', fog: 'Fog', gusts: 'Strong gusts', rain: 'Heavy rain' };
const WEATHER_ORDER: Weather[] = ['snow', 'ice', 'fog', 'gusts', 'rain'];
export const SOURCE_NAMES: Record<IssueSource, string> = {
  closures: 'National Highways closures', weather: 'Open-Meteo', floods: 'Environment Agency',
};
const UK = 'Europe/London';
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: UK, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const DATE = new Intl.DateTimeFormat('en-GB', { timeZone: UK, day: 'numeric', month: 'long' });

/** One line of "Now on the roads". */
export interface SummaryLine {
  kind: 'closed' | 'floods' | Weather;
  text: string;
  source: string;
  stretches: string[];
  late: boolean;
}

/** Who says so: "National Highways closures, replayed from 15 December, late, last read 14:30". */
export function sourceWords(state: IssuesFile['sources'][IssueSource], source: IssueSource): string {
  const who = [SOURCE_NAMES[source]];
  if (state.replayOf) who.push(`replayed from ${DATE.format(new Date(state.replayOf))}`);
  if (state.late) who.push(state.readAt ? `late, last read ${TIME.format(new Date(state.readAt))}` : 'late');
  return who.join(', ');
}

/** Stretches closed, flooded and under each kind of bad weather (its worst, as the symbol), in that order. */
function summaryOf(issues: IssuesFile): SummaryLine[] {
  const stretches = (n: number): string => `${n.toLocaleString('en-GB')} ${n === 1 ? 'stretch' : 'stretches'}`;
  const line = (kind: SummaryLine['kind'], words: string, source: IssueSource, ids: string[], more = ''): SummaryLine[] =>
    ids.length === 0 && !more ? [] : [{
      kind, text: `${words}: ${[ids.length > 0 ? stretches(ids.length) : '', more].filter(Boolean).join(', ')}`,
      source: sourceWords(issues.sources[source], source), stretches: ids, late: issues.sources[source].late,
    }];
  // A flood whose area could not be had (yet) is on no stretch, but is still there: counted, not lost.
  const notDrawn = issues.floods.filter(f => f.placed === false).length;
  const areas = notDrawn === 0 ? '' : `${notDrawn.toLocaleString('en-GB')} ${notDrawn === 1 ? 'area' : 'areas'} not drawn`;
  return [
    ...line('closed', 'Closed', 'closures', issues.stretches.filter(s => s.worst === 'closed').map(s => s.id)),
    ...line('floods', 'Floods', 'floods', issues.stretches.filter(s => s.now.some(i => i.kind === 'flood')).map(s => s.id), areas),
    ...WEATHER_ORDER.flatMap(w => line(w, WEATHER[w], 'weather', issues.stretches.filter(s => s.symbol === w).map(s => s.id))),
  ];
}

/**
 * What the list shows. During a ripple, the signs that name the hold-up, nearest it first. Far out, the hold-ups named
 * on the most signs, then the newest messages in the country without journey times, which would fill it and say little
 * on their own. Closer, the lit signs in view.
 */
export function listFor(
  signs: LiveSign[],
  view: { zoom: number; contains(s: LiveSign): boolean; centre: [lat: number, lon: number] },
  o: { holdUps?: HoldUp[] | undefined; ripple?: Ripple | undefined; issues?: IssuesFile | null | undefined; past?: boolean } = {},
): { heading: string; holdUps: HoldUp[]; signs: LiveSign[]; more: boolean; summary: SummaryLine[] } {
  if (o.ripple) {
    const naming = new Set(o.ripple.holdUp.naming);
    const heading = `Named on ${naming.size.toLocaleString('en-GB')} ${naming.size === 1 ? 'sign' : 'signs'} across England`;
    return { heading, holdUps: [], signs: nearestFirst(signs.filter(sign => naming.has(sign.id)), o.ripple.at), more: false, summary: [] };
  }
  const lit = signs.filter(sign => sign.lit);
  if (view.zoom < MARKERS_FROM) {
    const newest = lit
      .filter(sign => sign.type !== 'travelTime')
      .sort((a, b) => (b.setAt ?? '').localeCompare(a.setAt ?? '') || a.id.localeCompare(b.id));
    const biggest = [...(o.holdUps ?? [])].sort((a, b) => b.naming.length - a.naming.length || a.id.localeCompare(b.id)).slice(0, BIGGEST);
    const heading = biggest.length > 0 ? `Biggest hold-ups ${o.past ? 'then' : 'now'}` : lit.length === 0 ? 'No signs are lit' : `${count(lit.length)} in England`;
    return { heading, holdUps: biggest, signs: newest.slice(0, NEWEST), more: false, summary: o.issues ? summaryOf(o.issues) : [] };
  }
  const near = nearestFirst(lit.filter(sign => view.contains(sign)), view.centre);
  if (near.length === 0) return { heading: 'No signs are lit in view. Zoom out to find some.', holdUps: [], signs: [], more: false, summary: [] };
  return { heading: `${count(near.length)} in view`, holdUps: [], signs: near.slice(0, NEAREST), more: near.length > NEAREST, summary: [] };
}

export const TROUBLE: Record<Trouble, string> = { queue: 'Queue', slow: 'Slow traffic', closed: 'Closed' };

/** A swatch drawn like the band. */
export function swatch(trouble: Trouble): HTMLElement {
  const shown = document.createElement('span');
  shown.className = 'swatch';
  shown.dataset['trouble'] = trouble;
  return shown;
}

/**
 * "Now on the roads" in `box`: a button a line that fits the map to its stretches (`onFit`), with a swatch for the
 * closures. Hidden when there are no lines.
 */
export function renderSummary(box: HTMLElement, summary: SummaryLine[], onFit: (stretches: string[]) => void, past = false): void {
  const drawn = JSON.stringify([past, summary]);
  if (box.dataset['drawn'] === drawn) return; // new data that says the same keeps the focus where it is
  box.dataset['drawn'] = drawn;
  box.hidden = summary.length === 0;
  const heading = document.createElement('h3');
  heading.textContent = past ? 'On the roads then' : 'Now on the roads';
  const list = document.createElement('ul');
  list.setAttribute('role', 'list');
  list.append(
    ...summary.map(line => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = line.late ? 'kind late' : 'kind';
      button.dataset['kind'] = line.kind;
      const what = document.createElement('span');
      what.className = 'what';
      if (line.kind === 'closed') what.append(swatch('closed'));
      what.append(line.text);
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = line.source;
      button.append(what, who);
      button.addEventListener('click', () => onFit(line.stretches));
      item.append(button);
      return item;
    }),
  );
  box.replaceChildren(heading, list);
}

/** The biggest hold-ups, each a button that shows it; `onShow` hears which, and the button. Hidden when there are none. */
export function renderHoldUps(list: HTMLOListElement, holdUps: HoldUp[], onShow: (id: string, button: HTMLElement) => void): void {
  const drawn = JSON.stringify(holdUps.map(h => [h.id, h.stretches, h.trouble, h.naming.length]));
  if (list.dataset['drawn'] === drawn) return; // new data that says the same keeps the focus where it is
  list.dataset['drawn'] = drawn;
  const focused = list.contains(document.activeElement);
  list.replaceChildren(
    ...holdUps.map(holdUp => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      const what = document.createElement('span');
      what.className = 'trouble';
      const n = holdUp.naming.length;
      what.append(swatch(holdUp.trouble), `${TROUBLE[holdUp.trouble]}, named on ${n.toLocaleString('en-GB')} ${n === 1 ? 'sign' : 'signs'}`);
      button.append(holdUpName(holdUp.stretches), what);
      button.addEventListener('click', () => onShow(holdUp.id, button));
      row.append(button);
      return row;
    }),
  );
  list.hidden = holdUps.length === 0;
  if (focused && !list.contains(document.activeElement)) list.parentElement?.focus({ preventScroll: true });
}

interface Item {
  row: HTMLLIElement;
  button: HTMLButtonElement;
  canvas: HTMLCanvasElement;
  message: string;
  place: string;
  dots: ReturnType<typeof boardDots>;
  seen: boolean;
  drawn: boolean;
  blanked?: ReturnType<typeof setTimeout> | undefined;
}

/** The road as its plate, then the rest of the place. */
export function caption(place: string): HTMLElement {
  const words = document.createElement('span');
  words.className = 'caption';
  const [, road, rest] = /^([AM]\d+(?:\(M\))?) (.+)$/.exec(place) ?? [];
  if (road === undefined || rest === undefined) words.textContent = place;
  else words.append(plate(road), ` ${rest}`);
  return words;
}

/** Screen pixels for one dot in the list, at every width: small, so the map gets the room. */
const LIST_DOT = 2;

/**
 * The boards in `list`, one for each sign. A board is drawn when it scrolls near, and again only when its words or
 * the room for it change. One that changes while in view goes dark for a moment, as the real ones do.
 * Each is a button; `onPick` hears which one, and the sign it stands for.
 */
export function createBoards(list: HTMLOListElement, onPick: (id: string, button: HTMLElement) => void = () => undefined): { show(signs: LiveSign[]): void } {
  const items = new Map<string, Item>();
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  /** Canvas pixels for one dot: 2 screen pixels, in whole canvas pixels. A board too wide for the room shrinks, never cut. */
  let dotPx = 0;
  let room = 0;

  const pxFor = (item: Item): number => Math.max(1, Math.min(dotPx, Math.floor(room / boardSize(item.dots).width)));

  function fit(item: Item): void {
    const { width, height } = boardSize(item.dots);
    const px = pxFor(item);
    item.canvas.style.width = `${(width * px) / devicePixelRatio}px`;
    item.canvas.style.aspectRatio = `${width} / ${height}`;
    item.drawn = false;
    if (item.seen) draw(item);
  }

  function draw(item: Item): void {
    drawBoard(item.canvas, item.blanked === undefined ? item.dots : { ...item.dots, lit: [] }, pxFor(item));
    item.drawn = true;
  }

  const seen = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        const item = [...items.values()].find(({ row }) => row === entry.target);
        if (!item) continue;
        item.seen = entry.isIntersecting;
        if (item.seen && !item.drawn) draw(item);
      }
    },
    { root: list.parentElement, rootMargin: '200px 0px' },
  );

  function measure(): void {
    const width = list.firstElementChild?.clientWidth;
    if (width === undefined) return;
    const now = Math.floor(width * devicePixelRatio);
    if (now === room && dotPx > 0) return;
    room = now;
    dotPx = Math.max(1, Math.floor(LIST_DOT * devicePixelRatio));
    for (const item of items.values()) fit(item);
  }
  new ResizeObserver(measure).observe(list);

  function add(sign: LiveSign): Item {
    const row = document.createElement('li');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    const button = document.createElement('button');
    button.type = 'button';
    button.append(canvas, caption(sign.place));
    button.addEventListener('click', () => onPick(sign.id, button));
    row.append(button);
    const item: Item = { row, button, canvas, message: '', place: sign.place, dots: boardDots([], sign.size), seen: false, drawn: false };
    items.set(sign.id, item);
    return item;
  }

  function write(item: Item, sign: LiveSign, blank: boolean): void {
    item.message = JSON.stringify([sign.size, sign.lines]);
    item.dots = boardDots(sign.lines, sign.size);
    item.canvas.setAttribute('aria-label', boardText(sign.lines) || 'Blank sign');
    clearTimeout(item.blanked);
    item.blanked = blank
      ? setTimeout(() => {
          item.blanked = undefined;
          draw(item);
        }, BLANK_MS)
      : undefined;
  }

  return {
    show(signs) {
      const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement) : undefined;
      const wanted = new Set(signs.map(sign => sign.id));
      for (const [id, item] of items) {
        if (wanted.has(id)) continue;
        clearTimeout(item.blanked);
        seen.unobserve(item.row);
        item.row.remove();
        items.delete(id);
      }
      const fresh: Item[] = [];
      signs.forEach((sign, i) => {
        const known = items.get(sign.id);
        const item = known ?? add(sign);
        if (list.children[i] !== item.row) list.insertBefore(item.row, list.children[i] ?? null);
        if (!known) {
          write(item, sign, false);
          fresh.push(item);
          return;
        }
        if (item.place !== sign.place) {
          item.place = sign.place;
          item.button.lastElementChild!.replaceWith(caption(sign.place));
        }
        if (item.message !== JSON.stringify([sign.size, sign.lines])) {
          write(item, sign, item.seen && !still.matches);
          fit(item);
        }
      });
      if (dotPx === 0) measure();
      for (const item of fresh) {
        fit(item);
        seen.observe(item.row);
      }
      // A row that is moved loses the focus, and one that has gone leaves the keyboard nowhere.
      if (focused && document.activeElement !== focused) (focused.isConnected ? focused : list.parentElement)?.focus({ preventScroll: true });
    },
  };
}
