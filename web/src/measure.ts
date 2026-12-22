import type { Map } from 'maplibre-gl';
import { hasSigns } from './map/signs.ts';
import { SOURCES } from './map/style.ts';

/** The time between two frames, and whether the map was moving in it. */
export interface Frame {
  gap: number;
  moving: boolean;
}

/** From the moment the map stops to all its detail being drawn; null when that took over 15 seconds. */
export interface Stop {
  place: string;
  ms: number | null;
}

/** Pieces of the tile file read since the page opened, and the bytes of map data the server sent for them. */
export interface Reads {
  server: number;
  bytes: number;
  cache: number;
}

export interface Run {
  frames: Frame[];
  stops: Stop[];
  /** What failed to load, if anything: a map with holes is finished early, so its times mean nothing. */
  errors: string[];
  /** All of the first view was there before the run began. */
  ready: boolean;
  /** The signs and their layers were on the map, at the start and at the end. */
  signs: boolean;
  reads: Reads;
  /** The page was hidden during the run, and browsers draw nothing then. */
  interrupted: boolean;
}

export interface Summary {
  valid: boolean;
  /** Frames while the map moves; the rest would only flatter the result. */
  moving: number;
  p95: number;
  median: number;
  worst: number;
  /** 0 to 1. */
  over20: number;
  all: number;
  worstAny: number;
  worstStop: number | null;
  worstPlace: string;
}

const SLOW = 20;
const GIVE_UP = 15_000;

/** The smallest value that at least this share of the sorted list does not exceed. */
const percentile = (sorted: number[], share: number): number => sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;

export function summarise(run: Run): Summary {
  const moving = run.frames.filter(f => f.moving).map(f => f.gap).sort((a, b) => a - b);
  const slowest = run.stops.reduce<Stop | undefined>(
    (worst, stop) => (!worst || (stop.ms ?? Infinity) > (worst.ms ?? Infinity) ? stop : worst),
    undefined,
  );
  return {
    valid: moving.length > 0 && slowest !== undefined && slowest.ms !== null && problems(run).length === 0,
    moving: moving.length,
    p95: percentile(moving, 0.95),
    median: percentile(moving, 0.5),
    worst: moving.at(-1) ?? 0,
    over20: moving.length === 0 ? 0 : moving.filter(gap => gap > SLOW).length / moving.length,
    all: run.frames.length,
    worstAny: run.frames.reduce((worst, f) => Math.max(worst, f.gap), 0),
    worstStop: slowest?.ms ?? null,
    worstPlace: slowest?.place ?? '',
  };
}

/** Why a run does not count, in words; empty when it does. */
export function problems(run: Run): string[] {
  const late = run.stops.find(stop => stop.ms === null);
  const { server, cache } = run.reads;
  return [
    ...(run.interrupted ? ['The page was hidden during the run. Keep it open and the screen on.'] : []),
    ...(run.ready ? [] : [`The map was not ready ${GIVE_UP / 1000} seconds after the page opened.`]),
    ...(run.signs ? [] : ['The signs were not on the map.']),
    ...(run.errors.length > 0 ? [`${run.errors.length} failed to load: ${[...new Set(run.errors)].join('; ')}.`] : []),
    ...(server + cache === 0 ? ['No tiles were read, so there was nothing to measure.'] : []),
    ...(cache > 0 ? [`${cache} pieces of the map came out of the browser cache, so the times are too good.`] : []),
    ...(late ? [`Detail at ${late.place} took more than ${GIVE_UP / 1000} seconds.`] : []),
  ];
}

/** Counts the reads of the tile file. A read that brought nothing was called off by the map, which had moved on. */
export function readsOf(
  entries: Pick<PerformanceResourceTiming, 'name' | 'transferSize' | 'encodedBodySize'>[],
  tilesUrl: string,
): Reads {
  const pieces = entries.filter(entry => entry.name === tilesUrl && entry.encodedBodySize > 0);
  // Sent in full, the answer is larger than the piece in it. From the cache, nothing or only headers were sent.
  const sent = pieces.filter(piece => piece.transferSize >= piece.encodedBodySize);
  return { server: sent.length, bytes: sent.reduce((sum, piece) => sum + piece.encodedBodySize, 0), cache: pieces.length - sent.length };
}

type Leg = { place: string; ms: number } & ({ to: [lon: number, lat: number]; zoom: number } | { drag: [x: number, y: number] });

const ENGLAND: [number, number] = [-1.9, 52.8];
const M25_M1: [number, number] = [-0.4, 51.715];
const SPAGHETTI: [number, number] = [-1.865, 52.5107];

/** The same every time. Drags are in pixels, so a small screen is dragged as far as a large one. */
const ROUTE: Leg[] = [
  { place: 'the M25', to: [-0.3, 51.55], zoom: 9, ms: 2500 },
  { place: 'the M25, dragged west', drag: [260, 0], ms: 700 },
  { place: 'the M25, dragged back', drag: [-420, -120], ms: 900 },
  { place: 'M25 and M1', to: M25_M1, zoom: 13, ms: 2500 },
  { place: 'M25 and M1, dragged', drag: [-300, 160], ms: 700 },
  { place: 'M25 and M1, close', to: M25_M1, zoom: 15.5, ms: 1500 },
  { place: 'Birmingham', to: [-1.9, 52.5], zoom: 10, ms: 4000 },
  { place: 'Birmingham, dragged', drag: [240, 240], ms: 700 },
  { place: 'Spaghetti Junction', to: SPAGHETTI, zoom: 13.5, ms: 2500 },
  { place: 'Spaghetti Junction, dragged', drag: [320, -100], ms: 700 },
  { place: 'Spaghetti Junction, close', to: SPAGHETTI, zoom: 16, ms: 1500 },
  { place: 'England', to: ENGLAND, zoom: 5.5, ms: 4000 },
  { place: 'England, dragged', drag: [0, 160], ms: 600 },
];

/**
 * Calls back whenever the map has drawn all there is to draw. While the past plays that moment hardly comes, as new signs
 * do 4 times a second: then it is when the roads in view are loaded and drawn. Returns how to stop listening.
 */
function whenDrawn(map: Map, playing: boolean, heard: () => void): () => void {
  if (!playing) {
    map.on('idle', heard);
    return () => void map.off('idle', heard);
  }
  const render = (): void => {
    if ([SOURCES.roads, SOURCES.junctions].every(id => map.isSourceLoaded(id))) heard();
  };
  map.on('render', render);
  return () => void map.off('render', render);
}

const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

/** Starts the leg, waits for its end, then for nothing left to load, place or draw. */
function drive(map: Map, leg: Leg, playing: boolean): Promise<Stop> {
  return new Promise(done => {
    map.once('moveend', () => {
      const stopped = performance.now();
      const finish = (ms: number | null): void => {
        clearTimeout(timer);
        stop();
        done({ place: leg.place, ms });
      };
      const timer = setTimeout(() => finish(null), GIVE_UP);
      const stop = whenDrawn(map, playing, () => finish(performance.now() - stopped));
    });
    // `essential`: a phone set to reduce motion must run the same route.
    if ('to' in leg) map.flyTo({ center: leg.to, zoom: leg.zoom, duration: leg.ms, essential: true });
    else map.panBy([-leg.drag[0], -leg.drag[1]], { duration: leg.ms, easing: t => t, essential: true });
  });
}

/** True when the map, signs included, has drawn all there is to draw; false when that takes over 15 seconds. */
function settled(map: Map, playing: boolean): Promise<boolean> {
  return new Promise(done => {
    const finish = (inTime: boolean): void => {
      clearTimeout(timer);
      stop();
      done(inTime);
    };
    const timer = setTimeout(() => finish(false), GIVE_UP);
    const stop = whenDrawn(map, playing, () => {
      if (hasSigns(map)) finish(true);
    });
    map.triggerRepaint(); // it may have been idle already, and says so only after drawing
  });
}

async function measure(map: Map, tilesUrl: string, errors: string[], playing: boolean, progress: (step: number, of: number) => void): Promise<Run> {
  const run: Run = {
    frames: [],
    stops: [],
    errors,
    ready: false,
    signs: false,
    reads: { server: 0, bytes: 0, cache: 0 },
    interrupted: document.hidden,
  };
  const hidden = (): void => void (run.interrupted ||= document.hidden);
  document.addEventListener('visibilitychange', hidden);
  const entries: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(list => entries.push(...list.getEntries()));
  observer.observe({ type: 'resource', buffered: true });

  const opened = await settled(map, playing);
  map.jumpTo({ center: ENGLAND, zoom: 5.5 });
  run.ready = (await settled(map, playing)) && opened;
  await wait(500);
  const signs = hasSigns(map);

  let last: number | undefined;
  let wasMoving = false;
  let request = requestAnimationFrame(function tick(now) {
    const moving = map.isMoving();
    if (last !== undefined) run.frames.push({ gap: now - last, moving: moving || wasMoving });
    last = now;
    wasMoving = moving;
    request = requestAnimationFrame(tick);
  });
  for (const [i, leg] of ROUTE.entries()) {
    progress(i + 1, ROUTE.length);
    run.stops.push(await drive(map, leg, playing));
    await wait(300);
  }
  cancelAnimationFrame(request);
  document.removeEventListener('visibilitychange', hidden);
  await wait(200); // the browser hands over its list of reads a little late
  entries.push(...observer.takeRecords());
  observer.disconnect();
  run.reads = readsOf(entries as PerformanceResourceTiming[], tilesUrl);
  run.signs = signs && hasSigns(map);
  return run;
}

const ms = (n: number): string => `${n.toFixed(n < 100 ? 1 : 0)} ms`;

function report(run: Run, map: Map): [label: string, value: string][] {
  const s = summarise(run);
  const canvas = map.getCanvas();
  return [
    ['95% of frames within', ms(s.p95)],
    ['Worst frame', ms(s.worst)],
    ['Frames over 20 ms', `${(s.over20 * 100).toFixed(1)}%`],
    ['Worst time to detail', s.worstStop === null ? `over ${GIVE_UP / 1000} s` : ms(s.worstStop)],
    ['at', s.worstPlace],
    ['Screen', `${innerWidth} x ${innerHeight}, pixel ratio ${devicePixelRatio.toFixed(2)}`],
    ['Map drawn at', `${canvas.width} x ${canvas.height}, pixel ratio ${map.getPixelRatio()}`],
    ['Map read from the server', `${run.reads.server} pieces, ${Math.round(run.reads.bytes / 1000)} KB`],
    ['Map read from the cache', run.reads.cache === 0 ? 'none' : `${run.reads.cache} pieces`],
    ['Usual frame', ms(s.median)],
    ['Frames counted', `${s.moving} moving, ${s.all} in all`],
    ['Worst frame, standing still included', ms(s.worstAny)],
  ];
}

/** Browsers offer the clipboard only over https, and the home network page is http. */
async function copy(box: HTMLTextAreaElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(box.value);
    return true;
  } catch {
    box.focus();
    box.select();
    return document.execCommand('copy');
  }
}

/** Flies the route at once and shows the result over the map. `errors` is everything that failed since the page opened; `playing`: the past plays meanwhile. */
export async function startMeasure(map: Map, parent: HTMLElement, tilesUrl: string, errors: string[], playing: boolean): Promise<void> {
  const panel = document.createElement('section');
  panel.className = 'measure running';
  panel.setAttribute('aria-label', 'Speed check');
  const status = document.createElement('p');
  status.textContent = 'Getting ready';
  panel.append(status);
  parent.append(panel);
  const run = await measure(map, tilesUrl, errors, playing, (step, of) => {
    status.textContent = `Measuring, ${step} of ${of}. Please don't touch the screen.`;
  });
  panel.classList.remove('running');
  showResult(panel, run, map);
}

function showResult(panel: HTMLElement, run: Run, map: Map): void {
  const rows = report(run, map);
  const wrong = problems(run);
  const title = document.createElement('h2');
  title.textContent = wrong.length > 0 ? 'This run does not count' : 'Speed check finished';
  const why = document.createElement('p');
  why.textContent = wrong.join(' ');
  why.hidden = wrong.length === 0;

  const list = document.createElement('dl');
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    list.append(dt, dd);
  }

  const text = document.createElement('textarea');
  text.readOnly = true;
  text.rows = 4;
  text.setAttribute('aria-label', 'Results as text');
  text.value = [
    title.textContent,
    ...wrong,
    ...rows.map(([label, value]) => `${label}: ${value}`),
    ...run.stops.map(stop => `Detail at ${stop.place}: ${stop.ms === null ? 'not in time' : ms(stop.ms)}`),
    navigator.userAgent,
  ].join('\n');

  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.textContent = 'Copy results';
  copyButton.addEventListener('click', () => {
    void copy(text).then(ok => {
      copyButton.textContent = ok ? 'Copied' : 'Select the text below and copy it';
    });
  });
  const againButton = document.createElement('button');
  againButton.type = 'button';
  againButton.textContent = 'Run again';
  // A new page, because this one remembers the tiles it has seen.
  againButton.addEventListener('click', () => location.reload());
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.textContent = 'Show the map';
  closeButton.addEventListener('click', () => panel.remove());
  const buttons = document.createElement('div');
  buttons.className = 'buttons';
  buttons.append(copyButton, againButton, closeButton);

  panel.replaceChildren(title, why, list, buttons, text);
}
