import type { AreasFile, WeekFile } from '../../src/history/types.ts'; // types only
import { linkMoment, readLink, writeLink } from './link.ts';
import { plate, stretchName } from './names.ts';

const HOURS = 24;
const ROWS = 25;
/** Below this, one bad week can put a stretch at the top. */
const ENOUGH_DAYS = 28;
const MINUTE = 60_000;
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** Minutes of the hour from which a square is a shade darker. */
const SHADES = [5, 15, 30, 45];

const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isTime = (value: unknown): boolean => isText(value) && !Number.isNaN(Date.parse(value));

export function readAreas(content: unknown): AreasFile {
  const file = (content ?? {}) as Partial<AreasFile>;
  const good = isTime(file.generatedAt) && isTime(file.since) && Number.isFinite(file.days) && typeof file.perWeek === 'boolean' && Array.isArray(file.areas) &&
    file.areas.every(a => isText(a?.stretch) && [a.queuedMinutes, a.slowMinutes, a.timesQueued, a.longestMinutes, a.closedDays].every(Number.isFinite) &&
      (a.longestStart === null || isTime(a.longestStart)));
  if (!good) throw new Error('areas.json does not have the shape it should');
  return file as AreasFile;
}

/** "9 h 10 min". */
function hoursText(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours > 0 ? `${hours} h` : '', rest > 0 || hours === 0 ? `${rest} min` : ''].filter(Boolean).join(' ');
}

export function sinceText({ days, since }: Pick<AreasFile, 'days' | 'since'>): string {
  return days === 1 ? 'From 1 day of signs' : `From ${days} days of signs, since ${date.format(new Date(since))}`;
}

export interface AreaRow {
  id: string;
  queuedMinutes: number;
  queued: string;
  times: string;
  longest: string;
  slow: string;
  closed: string;
  /** The map at the start of the longest queue. */
  replay: string | null;
}

const roadOf = (id: string): string => stretchName(id)?.road ?? '';

/** The rows of one road, or all, the most hours queued first, as the file has them. */
export function areaRows(file: AreasFile, road: string | null): AreaRow[] {
  return file.areas.filter(a => road === null || roadOf(a.stretch) === road).map(a => ({
    id: a.stretch, queuedMinutes: a.queuedMinutes, queued: hoursText(a.queuedMinutes), times: String(a.timesQueued),
    longest: hoursText(a.longestMinutes), slow: hoursText(a.slowMinutes), closed: String(a.closedDays),
    // A link holds whole minutes, and in the minute that the queue began the map still shows the picture before it.
    replay: a.longestStart === null ? null
      : `/${writeLink({ at: linkMoment(new Date(Math.ceil(Date.parse(a.longestStart) / MINUTE) * MINUTE)), stretch: a.stretch })}`,
  }));
}

export function roadsOf(file: AreasFile): string[] {
  const motorwaysFirst = (road: string): number => (road.startsWith('M') ? 0 : 1);
  return [...new Set(file.areas.map(a => roadOf(a.stretch)))].filter(Boolean)
    .sort((a, b) => motorwaysFirst(a) - motorwaysFirst(b) || a.localeCompare(b, 'en-GB', { numeric: true }));
}

export interface Cell {
  /** 0 is Monday. */
  day: number;
  hour: number;
  /** Minutes queued in the hour, on average over the hours known; null when none is. */
  minutes: number | null;
  text: string;
}

/** The week of a stretch, Monday 00:00 first. One that is not in the file did not queue. */
export function gridCells(file: WeekFile, stretch: string): Cell[] {
  const queued = file.stretches[stretch]?.minutes;
  return file.knownMinutes.map((known, slot) => {
    const [day, hour] = [Math.floor(slot / HOURS), slot % HOURS];
    const minutes = known > 0 ? ((queued?.[slot] ?? 0) * 60) / known : null;
    const oClock = (h: number): string => `${String(h % HOURS).padStart(2, '0')}:00`;
    const whole = Math.round(minutes ?? 0);
    const words = minutes === null ? 'not known yet' : minutes === 0 ? 'no queues'
      : `queued ${whole === 0 ? 'less than a minute' : whole === 1 ? '1 minute' : `${whole} minutes`} of the hour on average`;
    return { day, hour, minutes, text: `${DAYS[day]} ${oClock(hour)} to ${oClock(hour + 1)}: ${words}` };
  });
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, o: { className?: string; id?: string; text?: string } = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (o.className !== undefined) made.className = o.className;
  if (o.id !== undefined) made.id = o.id;
  if (o.text !== undefined) made.textContent = o.text;
  made.append(...children);
  return made;
}

function link(href: string, text: string, className = ''): HTMLAnchorElement {
  const made = make('a', { className, text });
  made.href = href;
  return made;
}

/** "M25 anti-clockwise, J13 to J12", the road as its plate. */
function named(id: string): (Node | string)[] {
  const name = stretchName(id);
  return name ? [plate(name.road), ` ${name.direction}, `, make('span', { className: 'ends', text: `${name.from} to ${name.to}` })] : [id];
}

const shadeOf = (minutes: number): number => (minutes === 0 ? 0 : 1 + SHADES.filter(from => minutes >= from).length);

/** The squares, one of them picked; what it says stands under them. Mouse, finger and arrow keys pick another. */
function weekGrid(cells: Cell[], labelledBy: string): HTMLElement[] {
  const said = make('p', { className: 'said' });
  const grid = make('table', { className: 'grid' });
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-labelledby', labelledBy);
  const hours = make('tr', {}, make('td'));
  for (let hour = 0; hour < HOURS; hour += 1) {
    const head = make('th', {}, make('span', { text: String(hour) }));
    head.scope = 'col';
    hours.append(head);
  }
  const squares: HTMLTableCellElement[] = [];
  const body = make('tbody');
  DAYS.forEach((day, d) => {
    const head = make('th', { text: day.slice(0, 3) });
    head.scope = 'row';
    const row = make('tr', {}, head);
    for (const { minutes, text } of cells.slice(d * HOURS, (d + 1) * HOURS)) {
      const square = make('td', {}, make('span', { className: 'spoken', text }));
      square.dataset['shade'] = minutes === null ? 'unknown' : String(shadeOf(minutes));
      square.tabIndex = -1;
      if (minutes !== null && Math.round(minutes) > 0) {
        const number = make('span', { className: 'number', text: String(Math.round(minutes)) });
        number.setAttribute('aria-hidden', 'true');
        square.append(number);
      }
      squares.push(square);
      row.append(square);
    }
    body.append(row);
  });
  grid.append(make('thead', {}, hours), body);

  let picked = cells.reduce((most, cell, i) => ((cell.minutes ?? -1) > (cells[most]!.minutes ?? -1) ? i : most), 0);
  const pick = (next: number): void => {
    for (const [i, on] of [[picked, false], [next, true]] as const) {
      squares[i]!.tabIndex = on ? 0 : -1;
      squares[i]!.classList.toggle('picked', on);
    }
    picked = next;
    said.textContent = cells[next]!.text;
  };
  pick(picked);

  body.addEventListener('keydown', event => {
    const [day, hour] = [Math.floor(picked / HOURS), picked % HOURS];
    const to = {
      ArrowLeft: [day, hour - 1], ArrowRight: [day, hour + 1], ArrowUp: [day - 1, hour], ArrowDown: [day + 1, hour], Home: [day, 0], End: [day, HOURS - 1],
    }[event.key];
    if (!to || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    if (to[0]! < 0 || to[0]! >= DAYS.length || to[1]! < 0 || to[1]! >= HOURS) return;
    pick(to[0]! * HOURS + to[1]!);
    squares[picked]!.focus();
  });
  // By place, as a finger that moves on still belongs to the square it came down on.
  const point = (event: PointerEvent): void => {
    const under = document.elementFromPoint(event.clientX, event.clientY)?.closest('td');
    const i = squares.indexOf(under as HTMLTableCellElement);
    if (i >= 0 && i !== picked) pick(i);
  };
  body.addEventListener('pointerdown', point);
  body.addEventListener('pointermove', point);

  const key = make('ul', { className: 'key' });
  const from = [0, ...SHADES];
  from.forEach((minutes, i) => {
    const square = make('span', { className: 'square' });
    square.dataset['shade'] = String(i + 1);
    key.append(make('li', {}, square, i === from.length - 1 ? `${minutes} to 60 minutes` : i === 0 ? `Under ${from[1]}` : `${minutes} to ${from[i + 1]}`));
  });
  const unknown = make('span', { className: 'square' });
  unknown.dataset['shade'] = 'unknown';
  key.append(make('li', {}, unknown, 'Not known yet'));
  return [grid, said, make('p', { className: 'key-words', text: 'Minutes of the hour queued, on average' }), key];
}

export interface Wide {
  matches: boolean;
  addEventListener(type: 'change', heard: (event: { matches: boolean }) => void): void;
}

/** The page under its heading: the list, and the week of the stretch that is open. `wide`: the week stands beside the list. */
export function createAreas(el: HTMLElement, o: { areas: AreasFile | null; week: WeekFile | null; wide: Wide }): void {
  const { areas, week } = o;
  if (!areas) {
    el.replaceChildren(make('p', { text: 'Nothing to show yet. The figures are made every night.' }));
    return;
  }
  const file = areas;
  const per = file.perWeek ? ' a week' : '';
  const most = file.areas[0]?.queuedMinutes ?? 1;
  let wide = o.wide.matches;
  let road: string | null = null;
  let shown = ROWS;
  let open = readLink(location.hash).stretch;

  const about = make('div', { className: 'about' });
  if (file.recorded) about.append(make('p', { className: 'recorded', text: 'Recorded signs, not live' }));
  about.append(make('p', { text: sinceText(file) }));
  if (file.days < ENOUGH_DAYS) about.append(make('p', { text: 'Early figures: one bad week still counts for a lot' }));

  const picker = make('select', { id: 'road' }, new Option('All roads', ''), ...roadsOf(file).map(name => new Option(name, name)));
  const label = make('label', { text: 'Road' });
  label.htmlFor = picker.id;
  const body = make('tbody');
  const heads = ['Stretch', `Queued${per}`, `Times${per}`, 'Longest', `Slow${per}`, 'Days closed'].map(text => {
    const head = make('th', { text });
    head.scope = 'col';
    return head;
  });
  const table = make('table', {}, make('thead', {}, make('tr', {}, ...heads)), body);
  table.setAttribute('aria-label', 'Stretches that queue most');
  const none = make('p', { text: 'No queues in this time' });
  const more = make('button', { id: 'more-areas', text: 'Show more' });
  more.type = 'button';
  const list = make('div', { id: 'list' }, table, none, more);
  const card = make('section', { id: 'week' });
  card.setAttribute('aria-labelledby', 'week-name');
  const made = `Last added up on ${date.format(new Date(file.generatedAt))} at ${clock.format(new Date(file.generatedAt))}.`;
  const how = make('p', { className: 'how', text: `Read from what the signs said. Queue messages older than 12 hours are left out. ${made}` });
  const columns = make('div', { className: 'columns' }, list);
  el.replaceChildren(about, make('p', { className: 'picker' }, label, picker), columns, how);

  const rowOf = (id: string | undefined): HTMLTableRowElement | undefined =>
    [...body.querySelectorAll<HTMLTableRowElement>('tr.area')].find(row => row.dataset['stretch'] === id);

  function renderRows(): void {
    const rows = areaRows(file, road);
    card.remove(); // it may lie under a row that goes
    body.replaceChildren(...rows.slice(0, shown).map(row => {
      const button = make('button', {}, ...named(row.id));
      button.type = 'button';
      button.addEventListener('click', () => choose(open === row.id && !wide ? undefined : row.id));
      const bar = make('span', { className: 'bar' });
      bar.style.width = `${(100 * row.queuedMinutes) / most}%`;
      const name = make('th', {}, button, bar);
      name.scope = 'row';
      const tr = make('tr', { className: 'area' }, name, ...[row.queued, row.times, row.longest, row.slow, row.closed].map(text => make('td', { text })));
      tr.dataset['stretch'] = row.id;
      return tr;
    }));
    table.hidden = rows.length === 0;
    none.hidden = rows.length > 0;
    more.hidden = rows.length <= shown;
    place();
  }

  /** Puts the open week beside the list, under its row, or above the list when that has no row for it. */
  function place(): void {
    card.remove();
    body.querySelector('tr.opened')?.remove();
    for (const row of body.querySelectorAll<HTMLElement>('tr.area')) {
      row.querySelector('button')!.setAttribute('aria-expanded', String(row.dataset['stretch'] === open));
    }
    if (open === undefined) return;
    const row = rowOf(open);
    if (wide) columns.append(card);
    else if (row) {
      const cell = make('td', {}, card);
      cell.colSpan = heads.length;
      row.after(make('tr', { className: 'opened' }, cell));
    } else columns.prepend(card);
  }

  function renderWeek(id: string): void {
    const row = areaRows(file, null).find(r => r.id === id);
    const facts = !row ? 'No queues in this time.'
      : `Queued ${row.queued}${per}, ${row.times} ${row.times === '1' ? 'time' : 'times'}${per}, the longest ${row.longest}. ` +
        `Slow for ${row.slow}${per}.${row.closed === '0' ? '' : ` Closed on ${row.closed} ${row.closed === '1' ? 'day' : 'days'}.`}`;
    const heading = make('h3', { id: 'week-grid', text: 'When it usually queues' });
    card.replaceChildren(
      make('h2', { id: 'week-name' }, ...named(id)),
      make('p', { text: facts }),
      heading,
      ...(week ? weekGrid(gridCells(week, id), heading.id) : [make('p', { text: 'The week could not be loaded. Reload the page to try again.' })]),
      make('p', { className: 'links' }, ...(row?.replay ? [link(row.replay, 'Replay the longest', 'show')] : []), link(`/${writeLink({ stretch: id })}`, 'See it on the map')),
    );
  }

  function show(id: string | undefined): void {
    open = id;
    if (id !== undefined) renderWeek(id);
    place();
  }

  function choose(id: string | undefined): void {
    show(id);
    history.replaceState(history.state, '', location.pathname + location.search + writeLink({ stretch: id }));
  }

  /** Beside the list there is always a week: the first of the rows, when none is asked for. */
  const first = (): string | undefined => (wide ? rowOf(open)?.dataset['stretch'] ?? areaRows(file, road)[0]?.id : open);

  picker.addEventListener('change', () => {
    road = picker.value || null;
    shown = ROWS;
    renderRows();
    if (wide && first() !== open) choose(first());
  });
  more.addEventListener('click', () => {
    const from = shown;
    shown += ROWS;
    renderRows();
    body.querySelectorAll<HTMLElement>('tr.area')[from]?.querySelector('button')?.focus();
  });
  window.addEventListener('hashchange', () => {
    show(readLink(location.hash).stretch ?? first());
    bringIntoView();
  });
  o.wide.addEventListener('change', event => {
    wide = event.matches;
    if (open === undefined) show(first());
    else place();
  });

  /** A link may name a row far down the list. */
  function bringIntoView(): void {
    if (open === undefined) return;
    const target = wide ? rowOf(open) : rowOf(open) ?? card;
    target?.scrollIntoView?.({ block: wide ? 'center' : 'start' });
  }

  renderRows();
  if (open === undefined) show(first());
  else {
    show(open);
    bringIntoView();
  }
}
