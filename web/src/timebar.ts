import type { DaysFile } from '../../src/history/types.ts'; // types only
import { nextDate, ukDay, ukParts } from '../../src/uk.ts';
import { dayText, momentText, timeText, type Moment } from './replay.ts';

/** `at` is null while the page is live. */
export type Shown = Omit<Moment, 'at'> & { at: Date | null };

export interface TimeBar {
  show(m: Shown): void;
  days(d: DaysFile): void;
  /** Pixels of the map that the bar hides. */
  covers(): number;
  remove(): void;
}

const MINUTE = 60_000;
const QUARTER = 15;
const STEP = 5;
/** While dragging, a new place is asked for at most this often. */
const SEEK_EVERY = 100;
/** The profile's full height is at least this many stretches, so that three queues in a quiet week do not look like a jam. */
const AT_LEAST = 10;
const SVG = 'http://www.w3.org/2000/svg';

const PARTS = `
  <p class="note" hidden></p>
  <div class="controls">
    <button type="button" class="play"><svg viewBox="0 0 20 20" aria-hidden="true"><path class="to-play" d="M5 3l12 7-12 7z" /><path class="to-pause" d="M4 3h4v14H4zM12 3h4v14h-4z" /></svg></button>
    <button type="button" class="before" aria-label="The day before"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13 3l-7 7 7 7" /></svg></button>
    <span class="pick"><input type="date" tabindex="-1" aria-hidden="true" /><button type="button" class="day"></button></span>
    <button type="button" class="after" aria-label="The day after"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 3l7 7-7 7" /></svg></button>
  </div>
  <div class="track">
    <svg class="profile" preserveAspectRatio="none" aria-hidden="true"><g class="known"></g><g class="later"></g><g class="queued"></g></svg>
    <svg class="hours" preserveAspectRatio="none" aria-hidden="true"></svg>
    <div class="labels" aria-hidden="true"></div>
    <input type="range" min="0" step="${STEP}" aria-label="Time of day" />
  </div>
  <p class="time"></p>
  <button type="button" class="live" hidden>Back to live</button>
`;

/** The moment at which a clock in the UK shows this; in the hour that a day does not have, an hour later. */
function atClock(date: string, hour: number, minute: number): Date {
  const wanted = Date.parse(`${date}T00:00:00Z`) + (hour * 60 + minute) * MINUTE;
  /** How far the clock at this moment is from the one wanted. */
  const off = (moment: number): number => {
    const shows = ukParts(new Date(moment));
    return wanted - (Date.parse(`${shows.date}T00:00:00Z`) + (shows.hour * 60 + shows.minute) * MINUTE);
  };
  const plain = ukDay(date).start.getTime() + (hour * 60 + minute) * MINUTE;
  const put = plain + off(plain);
  return new Date(off(put) === 0 ? put : plain);
}

/** One UK day as a scale of hours, with the queues of the day above it. Dragging, playing and picking a day only ask: `show` moves it. */
export function createTimeBar(el: HTMLElement, o: {
  days: DaysFile; /** `step`: one step of the keyboard, not a place pointed at. */ onSeek(at: Date, step: boolean): void; onPlay(): void; onPause(): void; onLive(): void;
}): TimeBar {
  el.innerHTML = PARTS;
  const get = <T extends Element = HTMLButtonElement>(selector: string): T => el.querySelector<T>(selector)!;
  const [play, before, day, after, live] = ['.play', '.before', '.day', '.after', '.live'].map(s => get(s)) as [
    HTMLButtonElement, HTMLButtonElement, HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
  const [range, picker] = [get<HTMLInputElement>('input[type=range]'), get<HTMLInputElement>('input[type=date]')];
  const [note, time] = [get<HTMLElement>('.note'), get<HTMLElement>('.time')];
  let days = o.days;
  let shown: Shown = { at: null, playing: false, loading: false, note: null };
  let drawn = '';
  /** The day under the finger while it holds the needle: the bar stays on it, whatever moment is shown meanwhile. */
  let held: string | undefined;
  const listening = new AbortController();

  /** Live, the needle stands where the history ends: that is the newest the bar can know. */
  const at = (): Date => shown.at ?? new Date(days.last);
  const dateOf = (moment: Date | string): string => ukParts(new Date(moment)).date;

  function blocks(group: Element, list: { from: number; to: number; top?: number; kind?: string }[]): void {
    group.replaceChildren(...list.map(({ from, to, top = 0, kind }) => {
      const rect = document.createElementNS(SVG, 'rect');
      for (const [name, value] of Object.entries({ x: from, width: to - from, y: top, height: 100 - top })) rect.setAttribute(name, String(value));
      if (kind) rect.setAttribute('class', kind);
      return rect;
    }));
  }

  function draw(date: string): void {
    const { start, end } = ukDay(date);
    const length = (end.getTime() - start.getTime()) / MINUTE;
    const most = Math.max(AT_LEAST, ...Object.values(days.days).flat().map(n => n ?? 0));
    const known: { from: number; to: number }[] = [];
    const queued: { from: number; to: number; top: number }[] = [];
    for (let from = 0; from < length; from += QUARTER) {
      const utc = new Date(start.getTime() + from * MINUTE).toISOString();
      const count = days.days[utc.slice(0, 10)]?.[Number(utc.slice(11, 13)) * 4 + Number(utc.slice(14, 16)) / QUARTER] ?? null;
      if (count === null) continue;
      const last = known.at(-1);
      if (last?.to === from) last.to += QUARTER;
      else known.push({ from, to: from + QUARTER });
      if (count > 0) queued.push({ from, to: from + QUARTER, top: 100 - (count / most) * 100 });
    }
    const ends = Math.ceil((Date.parse(days.last) - start.getTime()) / MINUTE / QUARTER) * QUARTER;
    for (const name of ['.profile', '.hours']) get(name).setAttribute('viewBox', `0 0 ${length} 100`);
    blocks(get('.known'), known);
    blocks(get('.later'), ends < length ? [{ from: Math.max(0, ends), to: length }] : []);
    blocks(get('.queued'), queued);
    const hours = Array.from({ length: length / 60 }, (_, i) => i);
    blocks(get('.hours'), hours.map(i => ({ from: i * 60, to: i * 60 + 60, kind: i % 2 ? 'odd' : 'even' })));
    get('.labels').replaceChildren(...hours.flatMap(i => {
      const { hour } = ukParts(new Date(start.getTime() + i * 60 * MINUTE));
      if (hour % 3 !== 0) return [];
      const label = document.createElement('span');
      label.textContent = String(hour);
      label.className = hour % 6 === 0 ? 'six' : 'three';
      label.style.left = `${((i * 60) / length) * 100}%`;
      return [label];
    }));
    range.max = String(length);
  }

  function render(): void {
    const moment = at();
    const date = dateOf(moment);
    const [first, last] = [dateOf(days.first), dateOf(days.last)];
    const scale = held ?? date;
    const key = `${scale} ${days.last}`;
    if (key !== drawn) {
      draw(scale);
      drawn = key;
    }
    const minutes = (moment.getTime() - ukDay(date).start.getTime()) / MINUTE;
    // While an hour is on its way the needle waits where it was put.
    if (held === undefined && !shown.loading) range.value = String(Math.floor(minutes / STEP) * STEP);
    range.setAttribute('aria-valuetext', shown.at ? momentText(moment) : 'Live');
    day.textContent = dayText(moment);
    day.setAttribute('aria-label', `Pick a day, now ${dayText(moment)}`);
    [picker.min, picker.max, picker.value] = [first, last, date];
    before.disabled = date <= first;
    after.disabled = date >= last;
    time.textContent = shown.loading ? 'Loading' : shown.at ? timeText(moment) : 'Live';
    live.hidden = shown.at === null;
    play.setAttribute('aria-label', shown.playing ? 'Pause' : 'Play');
    play.classList.toggle('playing', shown.playing);
    note.hidden = shown.note === null;
    note.textContent = shown.note;
  }

  let resting: ReturnType<typeof setTimeout> | undefined;
  let next: [moment: Date, step: boolean] | undefined;
  function seek(moment: Date, step: boolean): void {
    if (resting !== undefined) {
      next = [moment, step];
      return;
    }
    o.onSeek(moment, step);
    resting = setTimeout(() => {
      resting = undefined;
      const waiting = next;
      next = undefined;
      if (waiting) seek(...waiting);
    }, SEEK_EVERY);
  }
  /** The same time by the clock on another day. */
  function toDay(date: string): void {
    const { hour, minute } = ukParts(at());
    o.onSeek(atClock(date, hour, minute), false);
  }
  const toggle = (): void => (shown.playing ? o.onPause() : o.onPlay());

  const on = (target: EventTarget, type: string, hear: (event: Event) => void): void => target.addEventListener(type, hear, { signal: listening.signal });
  on(range, 'input', () => {
    // Midnight at the end is the next day: a key goes on to it, a hand stays on the day it holds.
    const minutes = held === undefined ? Number(range.value) : Math.min(Number(range.value), Number(range.max) - STEP);
    const moment = new Date(ukDay(held ?? dateOf(at())).start.getTime() + minutes * MINUTE);
    // The needle stands on a whole step, up to one before the moment itself.
    seek(moment, held === undefined && Math.abs(moment.getTime() - at().getTime()) < 2 * STEP * MINUTE);
  });
  on(range, 'pointerdown', () => { held = dateOf(at()); });
  for (const end of ['change', 'pointerup', 'pointercancel']) {
    on(range, end, () => {
      const day = held;
      held = undefined;
      if (day === undefined) return;
      // Over a gap at midnight the moment is on another day. And an hour that failed while the needle was held left it
      // there, with the bar on the moment before. What is still on its way moves the needle when it comes.
      if (day !== dateOf(at()) || (!shown.loading && next === undefined)) render();
    });
  }
  on(play, 'click', toggle);
  on(before, 'click', () => toDay(nextDate(dateOf(at()), -1)));
  on(after, 'click', () => toDay(nextDate(dateOf(at()), 1)));
  on(live, 'click', () => {
    if (document.activeElement === live) range.focus(); // the button goes away
    o.onLive();
  });
  on(picker, 'change', () => { if (picker.value) toDay(picker.value); });
  on(day, 'click', () => {
    try {
      picker.showPicker();
    } catch {
      picker.focus(); // a browser from before showPicker: the days can be typed
    }
  });
  // Space plays from the map and the page too, but only once the past is on show: live, it would come as a surprise.
  on(document, 'keydown', event => {
    const { key, target } = event as KeyboardEvent;
    const elsewhere = shown.at !== null && (target === document.body || target instanceof HTMLCanvasElement);
    if (key !== ' ' || (target !== range && !elsewhere)) return;
    event.preventDefault();
    toggle();
  });

  el.hidden = false;
  render();
  return {
    show(m) {
      shown = m;
      render();
    },
    days(d) {
      days = d;
      render();
    },
    covers: () => (el.offsetParent === null ? 0 : el.offsetHeight),
    remove() {
      listening.abort();
      clearTimeout(resting);
      el.replaceChildren();
      el.hidden = true;
    },
  };
}
