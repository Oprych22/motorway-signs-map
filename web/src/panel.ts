import { boardDots, boardSize, boardText, drawBoard } from './board.ts';
import { BLANK_MS, SOURCE_NAMES, TROUBLE, caption, swatch } from './list.ts';
import { limitsOf } from './limits.ts';
import { plate, stretchName } from './names.ts';
import type { Issue, IssuesFile, SpeedLimit, StretchIssues } from '../../src/issues/types.ts';
import type { HoldUp, StretchTraffic } from '../../src/traffic/types.ts';

import type { LiveSign } from './live.ts';

const UK = 'Europe/London';
const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: UK, day: 'numeric', month: 'long' });
const YEAR = new Intl.DateTimeFormat('en-GB', { timeZone: UK, year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: UK, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: UK, weekday: 'short' });

const BLANK = 'This sign is blank';
const MISSING = 'This sign is no longer in the feed';

/** In UK time, whatever the device's own. Some messages are months old, so the date is there when it was not today. */
function clock(iso: string, now: Date): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const year = YEAR.format(then) === YEAR.format(now) ? '' : ` ${YEAR.format(then)}`;
  const day = year === '' && DAY.format(then) === DAY.format(now) ? '' : ` on ${DAY.format(then)}${year}`;
  return `${TIME.format(then)}${day}`;
}

/** Within this of now a time needs no day: the card's times are tonight's and tomorrow morning's. */
const NEAR_MS = 12 * 3_600_000;
/** Within this, the weekday names the day; further, the date does. */
const WEEK_MS = 6 * 86_400_000;

/** "21:00", "Fri 21:00", "11 September 21:00", in UK time. */
function issueClock(iso: string, now: Date): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const time = TIME.format(then);
  const away = Math.abs(then.getTime() - now.getTime());
  const today = DAY.format(then) === DAY.format(now) && YEAR.format(then) === YEAR.format(now);
  if (today || away <= NEAR_MS) return time;
  if (away < WEEK_MS) return `${WEEKDAY.format(then)} ${time}`;
  const year = YEAR.format(then) === YEAR.format(now) ? '' : ` ${YEAR.format(then)}`;
  return `${DAY.format(then)}${year} ${time}`;
}

/** An issue's window: "21:00 to 06:00", "Fri 21:00 to Sat 06:00", "from 03:00", "until 03:00". */
export function issueTime(i: Pick<Issue, 'start' | 'end'>, now: Date): string {
  const start = i.start ? issueClock(i.start, now) : '';
  let end = i.end ? issueClock(i.end, now) : '';
  // Overnight: an end within a day of a start that needs no day needs none either ("21:00 to 06:00").
  const length = Date.parse(i.end ?? '') - Date.parse(i.start ?? '');
  if (end && start && !start.includes(' ') && length > 0 && length < 86_400_000) end = TIME.format(new Date(i.end!));
  if (start && end) return `${start} to ${end}`;
  if (start) return `from ${start}`;
  return end ? `until ${end}` : '';
}

export function setAtText(setAt: string, now: Date): string {
  const at = clock(setAt, now);
  return at && `Set at ${at}`;
}

const ROAD_AND_DIRECTION = /^([AM]\d+(?:\(M\))?) ((?:north|south|east|west)bound|(?:anti-)?clockwise) (.+)$/;

/**
 * Road and direction on their own, then the rest of the place. Most places begin with both, and are believed over
 * the separate fields: those say "M600" for part of the M42.
 */
export function whereOf(sign: Pick<LiveSign, 'road' | 'direction' | 'place'>): { road: string; direction: string; place: string } {
  const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
  const [, road, direction, rest] = ROAD_AND_DIRECTION.exec(sign.place) ?? [];
  if (road !== undefined && direction !== undefined && rest !== undefined) return { road, direction, place: sentence(rest) };
  return {
    road: sign.road.replace(/^(A\d+)M$/, '$1(M)'),
    direction: sign.direction.toLowerCase().replace(/^anticlockwise$/, 'anti-clockwise'),
    place: sentence(sign.place),
  };
}

/** Screen pixels for one dot, at most: the close-up stays small, so the map gets the room. Narrower insets shrink it. */
const DOT = 3;
/** Some of the gantry must show on both sides. */
const ASIDE = 12;

/** What is in the panel, and what it was last told. */
interface View {
  gantry: HTMLElement;
  canvas: HTMLCanvasElement;
  heading: HTMLElement;
  place: HTMLElement;
  when: HTMLElement;
  spoken: HTMLElement;
  show: HTMLButtonElement;
  id: string | undefined;
  message: string;
  dots: ReturnType<typeof boardDots>;
  blanked: ReturnType<typeof setTimeout> | undefined;
}
const views = new WeakMap<HTMLElement, View>();

function build(el: HTMLElement): View {
  const make = <T extends HTMLElement>(tag: string, name: string): T => {
    const part = document.createElement(tag) as T;
    part.className = name;
    return part;
  };
  const gantry = make('div', 'gantry');
  const canvas = make<HTMLCanvasElement>('canvas', 'board');
  canvas.setAttribute('role', 'img');
  gantry.append(canvas);
  const heading = make('h2', 'where');
  // index.html names the panel by the first of these and describes it by the others.
  heading.id = 'panel-heading';
  const place = make('p', 'place');
  const when = make('p', 'when');
  canvas.id = 'panel-board';
  place.id = 'panel-place';
  when.id = 'panel-when';
  const spoken = make('p', 'spoken');
  spoken.setAttribute('role', 'status');
  const show = make<HTMLButtonElement>('button', 'show');
  show.type = 'button';
  show.textContent = 'Show the hold-up';
  show.hidden = true;
  el.replaceChildren(gantry, heading, place, when, show, spoken);
  cards.delete(el); // a stretch shown here next draws its card again
  const view: View = { gantry, canvas, heading, place, when, spoken, show, id: undefined, message: '', dots: boardDots([], null), blanked: undefined };
  views.set(el, view);
  new ResizeObserver(() => {
    if (!gantry.hidden) draw(view);
  }).observe(gantry);
  return view;
}

function draw({ gantry, canvas, dots, blanked }: View): void {
  const room = gantry.clientWidth - 2 * ASIDE;
  const px = Math.max(1, Math.floor(Math.min(DOT, room / boardSize(dots).width) * devicePixelRatio));
  drawBoard(canvas, blanked === undefined ? dots : { ...dots, lit: [] }, px);
  canvas.style.width = `${canvas.width / devicePixelRatio}px`;
}

/**
 * The chosen sign in `el`: its board on a gantry, where it is and since when it says this. Called again with new data,
 * the same panel follows. A changed board goes dark for a moment, as in the list, and the change is read out.
 * `onShowHoldUp`, for a sign that names a hold-up, gives it a button that shows the hold-up.
 */
export function renderPanel(el: HTMLElement, sign: LiveSign | 'missing', now = new Date(), onShowHoldUp?: () => void): void {
  const view = views.get(el) ?? build(el);
  const { gantry, canvas, heading, place, when, spoken, show } = view;
  show.hidden = sign === 'missing' || onShowHoldUp === undefined;
  show.onclick = show.hidden ? null : () => onShowHoldUp!();
  const missing = sign === 'missing';
  const message = missing ? '' : JSON.stringify([sign.size, sign.lines]);
  // A sign that has left has no id here; if it comes back it is the same one.
  const same = view.id !== undefined && (missing || sign.id === view.id);
  const left = same && gantry.hidden;
  const changed = missing !== gantry.hidden || message !== view.message || (!missing && sign.id !== view.id);

  gantry.hidden = place.hidden = missing;
  if (missing) {
    heading.textContent = MISSING;
    place.textContent = when.textContent = '';
    canvas.removeAttribute('aria-label');
  } else {
    const where = whereOf(sign);
    heading.replaceChildren(plate(where.road), ` ${where.direction}`);
    place.textContent = where.place;
    when.textContent = sign.lit ? setAtText(sign.setAt ?? '', now) : BLANK;
    view.id = sign.id;
  }
  if (!changed) return;

  const words = missing ? MISSING : sign.lit ? `The sign now says: ${boardText(sign.lines)}` : BLANK;
  spoken.textContent = same ? words : '';
  view.message = message;
  clearTimeout(view.blanked);
  view.blanked = undefined;
  if (missing) return;
  view.dots = boardDots(sign.lines, sign.size);
  canvas.setAttribute('aria-label', boardText(sign.lines) || 'Blank sign');
  if (same && !left && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    view.blanked = setTimeout(() => {
      view.blanked = undefined;
      draw(view);
    }, BLANK_MS);
  }
  draw(view);
}

/** Boards in the card; the rest are counted. */
const CARD_BOARDS = 4;
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * The card of one stretch, in `el` (the close-up's place): what the signs say about it, the boards of those that say so,
 * its speed from journey times, and how far a hold-up on it is named. `checkedAt` is when the traffic was read ('' if
 * never). `onShow` shows the hold-up; without it there is no button. `cleared`: opened from a link to a hold-up that has
 * cleared. `usual`: whether this is usual, if that can be said, and where its week is; only where there is a history.
 * `diversion`: what a closed stretch says about the way round (diversions.ts).
 */
export function renderStretch(
  el: HTMLElement,
  id: string,
  traffic: StretchTraffic | null,
  holdUp: HoldUp | null,
  signs: globalThis.Map<string, LiveSign>,
  checkedAt: string,
  now = new Date(),
  onShow?: (holdUp: string) => void,
  cleared = false,
  issues?: { stretch: StretchIssues | null; sources: IssuesFile['sources'] },
  usual?: { text: string | null; link: string },
  diversion?: HTMLElement,
): void {
  const line = (name: string, text = ''): HTMLParagraphElement => {
    const p = document.createElement('p');
    p.className = name;
    p.textContent = text;
    return p;
  };
  const heading = document.createElement('h2');
  heading.className = 'where';
  heading.id = 'panel-heading';
  const name = stretchName(id);
  if (name) heading.replaceChildren(plate(name.road), ` ${name.direction}, ${name.from} to ${name.to}`);
  else heading.textContent = id;
  const parts: HTMLElement[] = [heading];
  if (cleared) parts.push(line('cleared', 'This hold-up has cleared'));

  const what = line('place');
  what.id = 'panel-place';
  const when = line('when');
  when.id = 'panel-when';
  const trouble = traffic?.trouble ?? null;
  const stretchIssues = issues?.stretch ?? null;
  // The worst leads, wherever it came from: a closure in force, unless the signs say closed too (spec 5.2).
  const lead = stretchIssues?.worst === 'closed' && trouble !== 'closed'
    ? stretchIssues.now.find(i => i.kind === 'closed' && i.confirmed) ?? null
    : null;
  const others = (stretchIssues?.now ?? []).filter(i => i !== lead);
  if (lead) {
    const shown = issueParts(lead, issues!.sources, now, 'now');
    shown[0]!.id = 'panel-place';
    shown[0]!.prepend(swatch('closed'));
    shown.at(-1)!.id = 'panel-when';
    parts.push(...shown);
    if (checkedAt === '') parts.push(line('signs', 'Signs: the traffic has not been read yet'));
    else if (trouble === null) parts.push(line('signs', `Signs: no warnings on the signs here, checked at ${clock(checkedAt, now)}`));
    else {
      const says = line('signs', `Signs: ${TROUBLE[trouble].toLowerCase()}`);
      says.prepend(swatch(trouble));
      parts.push(says, line('when', whoSays(traffic!, now)));
    }
  } else {
    if (checkedAt === '') what.textContent = 'The traffic has not been read yet';
    else if (trouble === null) {
      what.textContent = 'No warnings on the signs here';
      when.textContent = `Checked at ${clock(checkedAt, now)}`;
    } else {
      what.replaceChildren(swatch(trouble), TROUBLE[trouble]);
      when.textContent = whoSays(traffic!, now);
    }
    parts.push(what);
    if (when.textContent) parts.push(when);
  }

  if (diversion) parts.push(diversion);
  const { mandatory, advisory } = limitsOf(trouble === 'closed' ? null : stretchIssues);
  const limits = [mandatory, advisory].filter(limit => limit !== undefined);
  if (limits.length > 0) {
    parts.push(...limits.map(limit => line('limit', limitText(limit, now))));
    // Once on a card: what is said about the way round has it already.
    if (!diversion) parts.push(line('follow', 'Follow the signs on the road.'));
  }

  if (usual && usual.text !== null) parts.push(line('usual', usual.text));

  if (traffic) {
    const shown = [traffic.here, traffic.named, traffic.other].find(ids => ids.some(sign => signs.has(sign))) ?? [];
    const boards = shown.flatMap(sign => signs.get(sign) ?? []);
    if (boards.length > 0) {
      const row = document.createElement('div');
      row.className = 'boards';
      for (const sign of boards.slice(0, CARD_BOARDS)) {
        const canvas = document.createElement('canvas');
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', boardText(sign.lines) || 'Blank sign');
        drawBoard(canvas, boardDots(sign.lines, sign.size), Math.max(1, Math.floor(2 * devicePixelRatio)));
        canvas.style.width = `${canvas.width / devicePixelRatio}px`;
        row.append(canvas);
      }
      parts.push(row);
      if (boards.length > CARD_BOARDS) parts.push(line('more', `and ${boards.length - CARD_BOARDS} more`));
    }
    if (traffic.speed) parts.push(line('speed', `About ${Math.round(traffic.speed.mph)} mph, from journey times at ${clock(traffic.speed.at, now)}`));
  }

  if (usual) {
    const week = document.createElement('a');
    week.href = usual.link;
    week.textContent = 'When it usually queues';
    const row = line('week');
    row.append(week);
    parts.push(row);
  }

  if (holdUp && holdUp.naming.length > 0) {
    const spread = document.createElement('div');
    spread.className = 'spread';
    spread.append(line('', `Named on ${count(holdUp.naming.length, 'sign', 'signs')} across England`));
    if (onShow) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Show';
      button.addEventListener('click', () => onShow(holdUp.id));
      spread.append(button);
    }
    parts.push(spread);
  }
  if (issues && others.length > 0) parts.push(section('Also here now', others, issues.sources, now, 'now'));
  const coming = [...(stretchIssues?.comingUp ?? [])].sort((a, b) => Date.parse(a.start ?? '') - Date.parse(b.start ?? ''));
  if (issues && coming.length > 0) parts.push(section('Coming up, next 12 hours', coming, issues.sources, now, 'coming'));
  drawCard(el, parts);
}

/** Puts a card in the close-up's place. New data that says the same leaves it alone: its button keeps the focus. */
export function drawCard(el: HTMLElement, parts: HTMLElement[]): void {
  views.delete(el); // a sign shown here next builds its own parts again
  const drawn = parts.map(part => part.outerHTML).join('');
  if (cards.get(el) === drawn) return;
  cards.set(el, drawn);
  const at = document.activeElement;
  const kept = at instanceof HTMLElement && el.contains(at) ? at.dataset['keep'] : undefined;
  el.replaceChildren(...parts);
  // A button that did something to the card it is on is still the same button.
  if (kept) el.querySelector<HTMLElement>(`[data-keep="${kept}"]`)?.focus();
}
const cards = new WeakMap<HTMLElement, string>();

/** One issue's lines: what and when, the closure's own words, and who says so (grey and "late" when the source is). */
function issueParts(i: Issue, sources: IssuesFile['sources'], now: Date, part: 'now' | 'coming'): HTMLParagraphElement[] {
  const p = (name: string, text: string): HTMLParagraphElement => {
    const el = document.createElement('p');
    el.className = name;
    el.textContent = text;
    return el;
  };
  const time = issueTime(i, now);
  let words: string;
  if (i.source === 'weather') {
    const at = i.start ? `${part === 'now' ? 'at' : 'from'} ${issueClock(i.start, now)}` : '';
    words = at ? i.detail.replace(/(, forecast)?$/, ` ${at}$1`) : i.detail;
  } else if (i.source === 'floods') words = `${i.what}: ${i.detail}`;
  else if (part === 'now' && !i.confirmed) words = time ? `${i.what}. Due now, ${time}, not yet confirmed` : `${i.what}. Due now, not yet confirmed`;
  else words = time ? `${i.what} ${time}` : i.what;

  const state = sources[i.source];
  const who = [SOURCE_NAMES[i.source]];
  if (state.replayOf) who.push(`replayed from ${DAY.format(new Date(state.replayOf))}`);
  if (state.late) who.push(state.readAt ? `late, last read ${clock(state.readAt, now)}` : 'late');
  const shown = [p('issue', words)];
  if (i.source === 'closures' && i.detail) shown.push(p('detail', i.detail));
  shown.push(p('source', who.join(', ')));
  if (state.late) for (const part of shown) part.classList.add('late');
  return shown;
}

function section(title: string, issues: Issue[], sources: IssuesFile['sources'], now: Date, part: 'now' | 'coming'): HTMLElement {
  const box = document.createElement('div');
  box.className = 'issues';
  const heading = document.createElement('h3');
  heading.textContent = title;
  box.append(heading, ...issues.flatMap(i => issueParts(i, sources, now, part)));
  return box;
}

/** "40 mph limit on part of this stretch, on the signs since 20:13", "50 mph advisory limit, roadworks" */
function limitText({ mph, advisory, roadworks, since, onPart }: SpeedLimit, now: Date): string {
  const at = since === null ? '' : clock(since, now);
  return `${mph} mph ${advisory ? 'advisory ' : ''}limit${onPart ? ' on part of this stretch' : ''}, ${roadworks ? 'roadworks' : `on the signs${at && ` since ${at}`}`}`;
}

/** Who says there is trouble, and since when. */
function whoSays({ here, named, since }: StretchTraffic, now: Date): string {
  const words =
    here.length > 0
      ? count(here.length, 'sign here', 'signs here') + (named.length > 0 ? `, named on ${named.length} more` : '')
      : named.length > 0
        ? `Named on ${count(named.length, 'sign', 'signs')}`
        : 'No sign warns of it: read from journey times';
  const at = since === null ? '' : clock(since, now);
  return at ? `${words}, since ${at}` : words;
}

/** The small card beside a marker under the mouse. */
export function renderCard(el: HTMLElement, sign: LiveSign): void {
  const canvas = document.createElement('canvas');
  drawBoard(canvas, boardDots(sign.lines, sign.size), Math.max(1, Math.floor(2 * devicePixelRatio)));
  canvas.style.width = `${canvas.width / devicePixelRatio}px`;
  const words = caption(sign.place);
  if (!sign.lit) words.append('. Blank');
  el.replaceChildren(canvas, words);
}

/** A sign, one that has gone, or something else to draw in the panel: a stretch card. */
export type Shown = LiveSign | 'missing' | ((el: HTMLElement) => void);

export interface Panel {
  /** For a choice of the visitor's: takes the focus, and gives it back to `from` on closing. `what` a card is about, for the close button. */
  open(shown: Shown, now: Date, from?: HTMLElement, what?: string): void;
  /** For new data. */
  follow(shown: Shown, now: Date): void;
  close(): void;
}

/** Opens and closes `box`. Only the visitor closes it: `onClose` is asked, and then calls `close`. */
export function createPanel(
  box: HTMLElement,
  content: HTMLElement,
  button: HTMLElement,
  o: { onClose(): void; fallbacks(): HTMLElement[]; holdUpOf?(sign: LiveSign): (() => void) | undefined },
): Panel {
  const showFor = (sign: LiveSign | 'missing'): (() => void) | undefined => (sign === 'missing' ? undefined : o.holdUpOf?.(sign));
  let opener: HTMLElement | undefined;
  button.addEventListener('click', () => o.onClose());
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !box.hidden) o.onClose();
  });
  return {
    open(sign, now, from, what = 'stretch') {
      const at = document.activeElement;
      if (from) opener = from;
      else if (box.hidden) opener = at instanceof HTMLElement && at !== document.body ? at : undefined;
      box.hidden = false;
      button.setAttribute('aria-label', `Close this ${typeof sign === 'function' ? what : 'sign'}`);
      if (typeof sign === 'function') {
        sign(content);
        content.scrollTop = 0;
        box.focus();
        return;
      }
      // A choice is a new reading, also of the same sign: nothing to blank or to announce. The focus reads it out.
      const view = views.get(content);
      if (view) view.id = undefined;
      renderPanel(content, sign, now, showFor(sign));
      if (view) view.spoken.textContent = '';
      content.scrollTop = 0;
      box.focus();
    },
    follow(sign, now) {
      if (box.hidden) return;
      if (typeof sign === 'function') sign(content);
      else renderPanel(content, sign, now, showFor(sign));
    },
    close() {
      if (box.hidden) return;
      const at = document.activeElement;
      const elsewhere = at !== null && at !== document.body && !box.contains(at);
      box.hidden = true;
      if (elsewhere) return;
      // The place it was opened from may have left the list, or be out of sight; then it does not take the focus.
      for (const place of [...(opener ? [opener] : []), ...o.fallbacks()]) {
        place.focus();
        if (document.activeElement === place) return;
      }
    },
  };
}
