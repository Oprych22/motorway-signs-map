import '@fontsource/overpass/latin-400.css';
import '@fontsource/overpass/latin-600.css';
import '@fontsource/overpass/latin-800.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import './page.css';
import { LngLatBounds, Map, addProtocol, setWorkerUrl, type GeoJSONSource, type VectorTileSource } from 'maplibre-gl';
import { PMTiles, Protocol } from 'pmtiles';
import workerUrl from 'virtual:map-worker-url';
import bearingsUrl from '../../data/bearings.json?url';
import diversionsUrl from '../../data/diversions.json?url';
import featuresUrl from '../../data/road-features.json?url';
import stretchesUrl from '../../data/stretches.json?url';
import tiles from '../../data/tiles.json';
import type { Age } from './age.ts';
import { createDiversions, renderDiversion } from './diversions.ts';
import { findFeature, inWords, linkPlace, listSwitch, readFeatures, renderFeature, renderSmall, type Feature, type Features } from './features.ts';
import { createBoards, listFor, renderHoldUps, renderSummary, type SummaryLine } from './list.ts';
import { ZOOM, keepAddress, linkMoment, readLink, writeLink, type Link } from './link.ts';
import { createRoadworks, inWords as workInWords, renderSmallWork, renderWork } from './roadworks.ts';
import { startLive, type LiveSign, type LiveState } from './live.ts';
import { FEATURES_FROM, LOAD_FROM, addFeatures, featureAt, updateFeatures } from './map/features.ts';
import { keepSigns } from './map/keeper.ts';
import { middleOf, pickOnMap } from './map/pick.ts';
import { readHoldUp, rippleBounds, rippleStart, setRipple } from './map/ripple.ts';
import { LOAD_WORKS_FROM, ROADWORKS_FROM, addRoadworks, updateRoadworks, workAt } from './map/roadworks.ts';
import { MARKERS_FROM, addSigns, hasSigns, nearest, showChosen, signFeatures, updateSigns } from './map/signs.ts';
import { addRoute, updateRoute } from './map/route.ts';
import { BELOW_LABELS, SOURCES, addPlates, junctionsAddress, mapStyle, roadsAddress, type Theme } from './map/style.ts';
import { addIssues, symbolAt, updateIssues } from './map/issues.ts';
import { addLimits, limitAt, updateLimits } from './map/limits.ts';
import { addBands, bandAt, bandFeatures, isStale, readLines, updateBands, type Lines } from './map/traffic.ts';
import { TileFile, TileIndex, mendMap } from './map/tiles.ts';
import { withoutOldLimits } from './limits.ts';
import { createPanel, renderStretch, type Shown } from './panel.ts';
import { loadDays, momentText, startReplay, type Moment, type ReplaySource } from './replay.ts';
import { createSheet } from './sheet.ts';
import { menuButton } from './menu.ts';
import { themeSwitch } from './theme.ts';
import { createTimeBar, type Shown as BarMoment, type TimeBar } from './timebar.ts';
import { readWeek, usualLine } from './usual.ts';
import type { Route } from '../../src/diversions/types.ts';
import type { DaysFile, WeekFile } from '../../src/history/types.ts';
import type { Roadwork } from '../../src/roadworks/types.ts';
import type { HoldUp } from '../../src/traffic/types.ts';
import { ukDay, ukParts } from '../../src/uk.ts';

const ENGLAND: [number, number, number, number] = [-5.9, 49.9, 1.9, 55.9];
/** The list waits this long after the map stops, so that a new drag right away is not held up by it. */
const SETTLE_MS = 100;
/** How close a link without a place goes to its sign: near enough for all markers and the junction around it. */
const SIGN_ZOOM = 13;
/** A sign closer than this to the edge of the map, or to the panel, is moved to where it can be seen. */
const EDGE = 24;
/** The headings of the roads are one small file: after this long without them, something is wrong. */
const GIVE_UP_AFTER = 20_000;
/** The history grows every 15 minutes, and the time bar with it. */
const DAYS_EVERY = 15 * 60_000;
const WEEK_EVERY = 60 * 60_000;
/** The list is a column beside the map, not a sheet over it; as in page.css. */
const WIDE = '(min-width: 64rem), (min-width: 48rem) and (orientation: landscape)';
/** What the time bar will cover of the first view. It comes too late to frame England for it then. */
const BAR_TO_COME = 72;
const NO_WORKS: Roadwork[] = [];
const LIVE: BarMoment = { at: null, playing: false, loading: false, note: null };
const NO_HEADINGS = 'The signs are not on the map yet. Trying again every 30 seconds.';

const root = document.documentElement;
const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function trouble(words: string): void {
  const box = element('trouble');
  if (!box.hidden && box.textContent === words) return; // written again, it would be read out again
  box.textContent = words;
  box.hidden = false;
}

/** Takes the message away again, unless another has taken its place. */
function solved(words: string): void {
  const box = element('trouble');
  if (box.textContent === words) box.hidden = true;
}

function createMap(theme: Theme, tilesUrl: string, covered: number, view: Link['view']): Map {
  return new Map({
    container: 'map',
    style: mapStyle(theme, tilesUrl),
    ...(view ? { center: [view.lon, view.lat] as [number, number], zoom: view.zoom } : { bounds: ENGLAND }),
    // The bounds have their own margin at the sides. City names start at zoom 5, which a phone 360 wide only just opens at.
    fitBoundsOptions: { padding: { top: 12, bottom: 12 + covered, left: 0, right: 0 } },
    minZoom: ZOOM.min,
    maxZoom: ZOOM.max,
    // Beyond twice the dots the eye gains little, and the graphics chip pays for every one of them.
    pixelRatio: Math.min(devicePixelRatio, 2),
    fadeDuration: 0,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    maxPitch: 0,
    renderWorldCopies: false,
    locale: { 'Map.Title': 'Map of the signs. Arrow keys move it, plus and minus zoom. Enter opens the sign, refuge area, phone or roadworks nearest the middle' },
    attributionControl: false, // the footer has it, always in full
  });
}

function showAge(age: Age, loaded: boolean): void {
  const box = element('age');
  const before = box.dataset['state'];
  box.dataset['state'] = age.state;
  // Until there are signs, the list is the place that says why not.
  box.textContent = loaded ? age.text : '';
  if (!loaded) element('heading').textContent = age.text;
  // Read out only when it starts or stops being trouble, not every minute.
  const bad = (state: string | undefined): boolean => state === 'late' || state === 'offline';
  const changed = age.state !== before && (bad(age.state) || bad(before));
  const failed = age.state === 'none' && before === 'none';
  if (changed || failed) element('spoken').textContent = age.text;
}

function start(): void {
  const measuring = new URLSearchParams(location.search).has('measure');
  let linked = readLink(location.hash);
  const tilesUrl = new URL(`/tiles/${tiles.file}`, location.href).href;
  const sheet = createSheet(element('sheet'), element('grip'), element<HTMLButtonElement>('handle'));
  const scroller = element('boards');
  const boards = createBoards(scroller.querySelector<HTMLOListElement>('#newest')!, (id, button) => pick(id, button));
  const holdUpList = element<HTMLOListElement>('holdups');

  let state: LiveState | undefined;
  let signs: LiveSign[] = [];
  let map: Map | undefined;
  let card: ReturnType<typeof pickOnMap> | undefined;
  let mendRoads = (): void => undefined;
  let bearings: Record<string, number> | undefined;
  /** Stretch lines to paint trouble on: loaded once the map is drawn, as they are not needed for the first look. */
  let lines: Lines | undefined;
  /** Refuge areas and phones: loaded when the map comes close, or for a link to one. */
  let features: Features | undefined;
  let askingFeatures = false;
  /** The bands' colours follow the theme; a change of theme loads a new style, and the bands with it. */
  let shownTheme: Theme = 'day';
  let asking = false;
  let first: string | undefined;
  /** The sign in the link waits for the first signs, and its place for a visitor who has not moved the map yet. */
  let arriving = true;
  let untouched = true;
  /** Where the picture comes from: the live files or, while there is a `replay`, the past. */
  let feed: { now(): Date; stop(): void } | undefined;
  let replay: ReplaySource | undefined;
  /** A replay still waiting for its first picture. */
  let coming: ReplaySource | undefined;
  let bar: TimeBar | undefined;
  let daysReadAt = -Infinity;
  /** The signs on show are old: the collector or the connection has stopped. */
  let signsLate = false;
  /** The part of the map under the closed sheet and the time bar. */
  const covers = (): number => sheet.covers() + (bar?.covers() ?? 0);
  /** Counts the changes between live and the past: what an older one was waiting for no longer counts. */
  let turn = 0;
  /** The moment shown: the server's time, or the past. */
  const now = (): Date => feed?.now() ?? new Date();

  /** What is on show is the past: also after "Back to live", until the first live answer. */
  const isPast = (): boolean => 'replay' in document.body.dataset;

  function showList(stay: boolean): void {
    if (!state) return;
    const holdUp = rippling();
    const at = holdUp && rippleStart(holdUp, lines, state.signs);
    const ripple = holdUp && at ? { holdUp, at } : undefined;
    const { heading, holdUps, signs: shown, more, summary } = listFor(signs, map ? viewOf(map, covers()) : COUNTRY, {
      holdUps: state.traffic?.holdUps, ripple, issues: state.issues, past: isPast(),
    });
    element('heading').textContent = heading;
    renderSummary(element('summary'), summary, stretches => fitSummary(summary.find(line => line.stretches === stretches)), isPast());
    renderHoldUps(holdUpList, holdUps, (id, button) => showHoldUp(id, button));
    element('which').hidden = shown.length === 0 || ripple !== undefined || (map !== undefined && map.getZoom() >= MARKERS_FROM);
    element('more').hidden = !more;
    boards.show(shown);
    // Another place has another list, which starts at its top. New words on the same signs leave it where it was read.
    const top = holdUps[0]?.id ?? shown[0]?.id;
    if (top !== first && !stay) scroller.scrollTop = 0;
    first = top;
  }

  const onFault = (): void => trouble('The signs could not be shown on the map. Reload the page to try again.');
  const onMap = keepSigns(() => {
    if (!map || !state || !bearings) return false;
    const features = signFeatures(signs, bearings);
    if (hasSigns(map)) updateSigns(map, features);
    else {
      addSigns(map, features, BELOW_LABELS);
      setRipple(map, rippling()); // a new style starts with every sign bright
    }
    return true;
  }, onFault);
  // Apart from the rest: one point can be drawn at once, also while the map moves.
  const chosenOnMap = keepSigns(() => {
    if (!map || !state || !bearings) return false;
    showChosen(map, state.signs.get(address.sign() ?? ''), bearings);
    return true;
  }, onFault);
  const styled = (yes: boolean): void => {
    onMap.styled(yes);
    chosenOnMap.styled(yes);
  };
  function frameChosen(): void {
    chosenOnMap.changed();
    chosenOnMap.sync();
  }

  const featuresOn = listSwitch(element('features'), 'features', () => {
    followFeatures();
  });
  /** The one that the address names, or the nearest to there. */
  const openFeature = (): Feature | undefined => features && findFeature(features, address.feature());
  /** Loads them when they are needed, and shows what the switch, the address and the colours say. */
  function followFeatures(): void {
    const close = map !== undefined && map.getZoom() >= LOAD_FROM;
    if (address.feature() !== undefined || (close && featuresOn.on())) void loadFeatures();
    featuresOn.show(map !== undefined && map.getZoom() >= FEATURES_FROM);
    if (map && onMap.isStyled()) updateFeatures(map, features, featuresOn.on(), openFeature()?.id);
  }

  /** Without them the rest works. The next time that the map stops tries again. */
  async function loadFeatures(): Promise<void> {
    if (features || askingFeatures) return;
    askingFeatures = true;
    try {
      const response = await fetch(new URL(featuresUrl, location.href).href);
      if (!response.ok) throw new Error(`${featuresUrl}: ${response.status}`);
      features = readFeatures(await response.json());
      followFeatures();
      if (address.feature() !== undefined) openLink();
    } catch (error) {
      console.warn('The refuge areas and phones could not be read.', error);
    }
    askingFeatures = false;
  }

  const roadworks = createRoadworks({ base: '/live/roadworks/', now, onChange: () => {
    drawRoadworks();
    const id = address.roadwork();
    if (id === undefined) return;
    if (openWork(id)) openLinkedWork(id);
    else if (roadworks.find(id) === 'gone') showChoice(); // which closes it
  } });
  const worksOn = listSwitch(element('works'), 'roadworks', () => followRoadworks());
  /** The one that was opened last: it can end while its card is read. */
  let lastWork: { id: string; work: Roadwork } | undefined;
  /** What the address says is open, if it goes on or did when it was opened. */
  function openWork(id = address.roadwork()): { work: Roadwork; ended: boolean } | undefined {
    if (id === undefined || isPast()) return undefined;
    const found = roadworks.find(id);
    if (typeof found === 'object') lastWork = { id, work: found };
    return lastWork?.id === id ? { work: lastWork.work, ended: found === 'gone' } : undefined;
  }

  /** Reads what the map and the address need, and shows it. Never in the past: there is no history of these. */
  function followRoadworks(): void {
    const id = address.roadwork();
    const close = map !== undefined && map.getZoom() >= LOAD_WORKS_FROM;
    if (state && !isPast() && !measuring && (close || id !== undefined)) {
      const box = map && close && worksOn.on() ? map.getBounds() : null;
      void roadworks.look(box && { south: box.getSouth(), north: box.getNorth(), west: box.getWest(), east: box.getEast() }, id);
    }
    drawRoadworks();
  }

  function drawRoadworks(): void {
    const live = !isPast();
    worksOn.show(live && roadworks.there() && map !== undefined && map.getZoom() >= ROADWORKS_FROM);
    if (map && onMap.isStyled()) updateRoadworks(map, live ? roadworks.all() : NO_WORKS, worksOn.on(), address.roadwork());
  }

  /** A link's card waits for its file; one that is open follows the news. */
  let openedWork: string | undefined;
  function openLinkedWork(id: string): void {
    if (openedWork === id) followChoice();
    else openLink();
  }

  function pickWork(id: string, from: HTMLElement): void {
    address.choose(id, 'roadwork');
    showChoice(from);
    reveal('seen');
  }

  function pickFeature(id: string, from: HTMLElement): void {
    address.choose(id, 'feature');
    showChoice(from);
    reveal('seen');
  }

  const panelBox = element('panel');
  const panel = createPanel(panelBox, element('sign'), element('close'), {
    onClose: () => {
      address.close();
      showChoice();
    },
    fallbacks: () => [scroller, element('handle'), ...(map ? [map.getCanvas()] : [])],
    holdUpOf: sign => {
      const holdUp = state?.traffic?.holdUps.find(h => h.naming.includes(sign.id));
      return holdUp && (() => showHoldUp(holdUp.id));
    },
  });
  const address = keepAddress({
    at: () => replay && linkMoment(replay.now()),
    view: () => {
      if (!map || measuring) return undefined;
      const { lat, lng } = map.getCenter();
      return { zoom: map.getZoom(), lat, lon: lng };
    },
    onSign: () => {
      showChoice();
      reveal('seen');
    },
    onLink: link => {
      linked = link;
      untouched = true;
      if (link.view) map?.jumpTo({ center: [link.view.lon, link.view.lat], zoom: link.view.zoom });
      openLink();
      if (link.at === undefined) {
        if (replay || coming) goLive();
      } else if (replay) replay.seek(new Date(link.at));
      else void goBack(new Date(link.at));
    },
  });

  /** What the hold-up in the address is now: waiting, shown, cleared, unknown; undefined without one. */
  const holdUpState = (): string | undefined => {
    const id = address.holdup();
    return id === undefined ? undefined : readHoldUp(state?.traffic, id, linesFor()).kind;
  };
  /** The state the panel last opened the hold-up in. */
  let shownHoldUp: string | undefined;

  /** Opens the panel on the sign, the stretch or the hold-up in the address, or closes it. */
  function showChoice(from?: HTMLElement): void {
    const holdup = address.holdup();
    // A link to a stretch that does not exist is left out, as a place that makes no sense is.
    if (holdup !== undefined && readHoldUp(state?.traffic, holdup, linesFor()).kind === 'unknown') address.close();
    if (features && address.feature() !== undefined && !openFeature()) address.close(); // one that has gone since: openLink goes to its place
    const work = address.roadwork();
    if (work !== undefined && (isPast() || (!openWork() && roadworks.find(work) === 'gone'))) address.close();
    openedWork = openWork() && address.roadwork();
    followFeatures();
    followRoadworks();
    const shown = chosen();
    if (shown === undefined) panel.close();
    else if (state) panel.open(shown, now(), from, address.feature() === undefined && address.roadwork() === undefined ? undefined : 'card');
    frameChosen();
    showRipple();
    drawRoute();
    shownHoldUp = holdUpState();
  }

  /** The stretch lines; null without a map, which never loads them. */
  const linesFor = (): Lines | null | undefined => lines ?? (map ? undefined : null);

  /** The hold-up being shown, if the address has one that is still there. */
  function rippling(): HoldUp | null {
    const id = address.holdup();
    const link = id === undefined ? undefined : readHoldUp(state?.traffic, id, linesFor());
    return link?.kind === 'ripple' ? link.holdUp : null;
  }

  /** The map and the list follow the hold-up shown, or its end. */
  let rippled: string | undefined;
  function showRipple(): void {
    const holdUp = rippling();
    if (map && onMap.isStyled()) setRipple(map, holdUp);
    const now = holdUp ? JSON.stringify([holdUp.stretches, holdUp.naming]) : undefined;
    if (now === rippled) return;
    rippled = now;
    showList(false);
  }

  /** What the address has open, as the panel draws it. */
  function chosen(): Shown | undefined {
    const sign = address.sign();
    if (sign !== undefined) return state?.signs.get(sign) ?? 'missing';
    const feature = openFeature();
    if (feature) return el => renderFeature(el, feature, features!.read);
    const works = openWork();
    if (works) return el => renderWork(el, works.work, now(), works.ended);
    const traffic = state?.traffic;
    const issues = withoutOldLimits(state?.issues ?? null, now());
    const card = (id: string, holdUp: HoldUp | null, onShow?: (id: string) => void, cleared = false): Shown => el =>
      renderStretch(
        el,
        id,
        traffic?.stretches.find(stretch => stretch.id === id) ?? null,
        holdUp,
        state?.signs ?? new globalThis.Map<string, LiveSign>(),
        traffic?.basedOn ?? '',
        now(),
        onShow,
        cleared,
        issues ? { stretch: issues.stretches.find(stretch => stretch.id === id) ?? null, sources: issues.sources } : undefined,
        usual(id),
        diversionCard(id),
      );
    const holdup = address.holdup();
    if (holdup !== undefined) {
      const link = readHoldUp(traffic, holdup, linesFor());
      if (link.kind === 'ripple') return card(link.holdUp.id, link.holdUp);
      return link.kind === 'cleared' ? card(holdup, null, undefined, true) : undefined;
    }
    const id = address.stretch();
    if (id === undefined) return undefined;
    return card(id, traffic?.holdUps.find(holdUp => holdUp.stretches.includes(id)) ?? null, holdUp => showHoldUp(holdUp));
  }

  let week: WeekFile | null = null;
  let weekReadAt = -Infinity;
  /** It changes once a night. Without it the card only says nothing about what is usual. */
  async function readUsual(): Promise<void> {
    if (performance.now() - weekReadAt < WEEK_EVERY) return;
    weekReadAt = performance.now();
    try {
      const response = await fetch('/history/week.json');
      if (!response.ok) throw new Error(`week.json: ${response.status}`);
      week = readWeek(await response.json());
      followChoice();
    } catch (error) {
      console.warn('What is usual could not be read.', error);
    }
  }

  /** For a stretch card: "usual" is about now, so not in a replay, and it says nothing when the traffic is not of now. */
  function usual(id: string): { text: string | null; link: string } | undefined {
    if (!bar || replay || isPast()) return undefined;
    void readUsual();
    const traffic = state?.traffic;
    const closed = state?.issues?.stretches.some(stretch => stretch.id === id && stretch.worst === 'closed');
    const trouble = closed ? 'closed' : traffic?.stretches.find(stretch => stretch.id === id)?.trouble ?? null;
    const known = week && traffic && !signsLate && !isStale(traffic, state!.changedAt);
    return { text: known ? usualLine(week!, id, trouble, now()) : null, link: `/problem-areas.html${writeLink({ stretch: id })}` };
  }

  const diversions = createDiversions(diversionsUrl, () => followChoice());
  /** The stretch whose emergency route is on the map. It goes with the card, as the card says what it is worth. */
  let routeOf: string | undefined;
  /** The emergency route that may be shown for a closed stretch. Never for the past, and not from signs that are late. */
  function routeFor(id: string): Route | null {
    if (!state || replay || isPast() || signsLate) return null;
    const { traffic, issues } = state;
    return diversions.around(id, { traffic: traffic && !isStale(traffic, state.changedAt) ? traffic : null, issues });
  }

  /** What the card of a closed stretch says about the way round. */
  function diversionCard(id: string): HTMLElement | undefined {
    const closed = state?.traffic?.stretches.some(s => s.id === id && s.trouble === 'closed') || state?.issues?.stretches.some(s => s.id === id && s.worst === 'closed');
    if (!closed || replay || isPast()) return undefined;
    return renderDiversion(routeFor(id), routeOf === id, map && (() => {
      routeOf = routeOf === id ? undefined : id;
      followChoice();
      fitRoute();
    }));
  }

  /** The route on the map, or none: it goes when its card closes or says something else, and when the road opens. */
  function drawRoute(): void {
    const open = address.holdup() === undefined ? address.stretch() : rippling()?.id;
    const route = routeOf !== undefined && routeOf === open ? routeFor(routeOf) : null;
    if (!route) routeOf = undefined;
    main.toggleAttribute('data-route', route !== null);
    if (map && onMap.isStyled()) updateRoute(map, route);
  }

  /** All of the route in view, beside the card or above it. */
  function fitRoute(): void {
    const route = routeOf === undefined ? null : routeFor(routeOf);
    if (!map || !route) return;
    element('sign').querySelector('.diversion')?.scrollIntoView({ block: 'nearest' }); // on phones the card has become lower
    const points = [...route.lines.flat(), ...route.covers.flatMap(id => lines?.get(id) ?? [])];
    const box = points.reduce((b, at) => b.extend(at), new LngLatBounds(points[0], points[0]));
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const beside = matchMedia(WIDE).matches;
    // On phones the zoom buttons stand in the corner where the route would be.
    const buttons = beside ? 0 : map.getContainer().getBoundingClientRect().right - element('zoom-in').getBoundingClientRect().left;
    const padding = {
      top: EDGE, right: EDGE + buttons, left: EDGE + (beside ? panelBox.offsetLeft + panelBox.offsetWidth : 0),
      bottom: EDGE + (bar?.covers() ?? 0) + (beside ? 0 : panelBox.offsetHeight),
    };
    map.fitBounds(box, { padding, maxZoom: SIGN_ZOOM, animate: !still && onMap.isStyled() }, { forPanel: true });
  }

  /** "Show": the hold-up takes the panel's place in the address, so Back, Escape and the close button end it. */
  function showHoldUp(id: string, from?: HTMLElement): void {
    address.choose(id, 'holdup');
    showChoice(from);
    fitRipple();
  }

  /** The hold-up, its stretches and every sign naming it, in view above the panel; it waits for the stretch lines. */
  let rippleWaits = false;
  function fitRipple(): void {
    const holdUp = rippling();
    const box = holdUp && state ? rippleBounds(holdUp, lines, state.signs) : null;
    rippleWaits = holdUp !== null && box === null;
    if (!map || !box) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const padding = { top: EDGE, left: EDGE, right: EDGE, bottom: panelBox.offsetHeight + (bar?.covers() ?? 0) + EDGE };
    map.fitBounds(box, { padding, maxZoom: SIGN_ZOOM, animate: !still && onMap.isStyled() }, { forPanel: true });
  }

  /** A line of "Now on the roads": its stretches, and the flood areas with the floods, in view above the sheet. No fading. */
  function fitSummary(line: SummaryLine | undefined): void {
    if (!map || !line) return;
    const points = line.stretches.flatMap(id => lines?.get(id) ?? []);
    if (line.kind === 'floods') points.push(...(state?.issues?.floods ?? []).flatMap(f => f.outline ?? []).flat());
    if (!points[0]) return;
    const box = points.reduce((b, at) => b.extend(at), new LngLatBounds(points[0], points[0]));
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const padding = { top: EDGE, left: EDGE, right: EDGE, bottom: covers() + EDGE };
    map.fitBounds(box, { padding, maxZoom: SIGN_ZOOM, animate: !still && onMap.isStyled() });
  }

  function pickStretch(id: string, from: HTMLElement): void {
    address.choose(id, 'stretch');
    showChoice(from);
  }

  /** A link with only a stretch brings it into view, above the panel; it waits for the stretch lines. */
  let stretchWaits = false;
  function revealStretch(): void {
    const line = lines?.get(address.stretch() ?? '');
    stretchWaits = !line;
    if (!map || !line?.[0]) return;
    const bounds = line.reduce((box, at) => box.extend(at), new LngLatBounds(line[0], line[0]));
    map.fitBounds(bounds, { padding: { top: EDGE, left: EDGE, right: EDGE, bottom: panelBox.offsetHeight + (bar?.covers() ?? 0) + EDGE }, maxZoom: SIGN_ZOOM, animate: false }, { forPanel: true });
  }

  function pick(id: string, from: HTMLElement): void {
    address.choose(id);
    showChoice(from);
    reveal('seen');
  }

  /** Where the link says, the map stays; a link with only a sign brings that into view. */
  function openLink(): void {
    const gone = features && !openFeature() ? address.feature() : undefined;
    showChoice();
    if (gone !== undefined) {
      const { lat, lon } = linkPlace(gone);
      if (!linked.view && untouched) map?.easeTo({ center: [lon, lat], zoom: SIGN_ZOOM, offset: [0, -covers() / 2], animate: false });
    } else if (address.holdup() !== undefined) {
      // The speed check flies its own path; it ignores a link's place, and so the fit too.
      if (!linked.view && untouched && !measuring) fitRipple();
    } else if (address.stretch() !== undefined && !linked.view && untouched) revealStretch();
    else reveal(linked.view || !untouched ? 'uncovered' : 'close');
  }

  /**
   * Moves the map if the chosen sign, or phone, is under the panel; with `seen` also if it is outside the map, and with `close`
   * the map zooms in on it too.
   */
  function reveal(how: 'uncovered' | 'seen' | 'close'): void {
    const sign = state?.signs.get(address.sign() ?? '') ?? openFeature() ?? openWork()?.work;
    if (!map || !sign) return;
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const { offsetLeft: left, offsetTop: top, offsetWidth, offsetHeight } = panelBox;
    const zoom = how === 'close' ? Math.max(map.getZoom(), SIGN_ZOOM) : map.getZoom();
    const { x, y } = map.project([sign.lon, sign.lat]);
    const inside = x > EDGE && x < width - EDGE && y > EDGE && y < height - EDGE;
    const covered = x > left - EDGE && x < left + offsetWidth + EDGE && y > top - EDGE && y < top + offsetHeight + EDGE;
    if (!covered && (how === 'uncovered' || (inside && zoom === map.getZoom()))) return;
    // Without a graphics context no frame is drawn, so a movement would never end.
    const animate = how !== 'close' && onMap.isStyled();
    map.easeTo({ center: [sign.lon, sign.lat], zoom, offset: [0, Math.max(EDGE, top / 2) - height / 2], animate }, { forPanel: true });
  }

  /** Without headings the markers would stand on the road, so the signs wait for them; every check tries again. */
  async function loadBearings(): Promise<void> {
    if (bearings || asking) return;
    asking = true;
    const request = new AbortController();
    const giveUp = setTimeout(() => request.abort(), GIVE_UP_AFTER);
    try {
      const response = await fetch(bearingsUrl, { signal: request.signal });
      if (!response.ok) throw new Error(`${bearingsUrl}: ${response.status}`);
      bearings = (await response.json()) as Record<string, number>;
      solved(NO_HEADINGS);
    } catch (error) {
      console.warn('The headings could not be read.', error);
      trouble(NO_HEADINGS);
    }
    clearTimeout(giveUp);
    asking = false;
    onMap.sync();
    chosenOnMap.sync();
  }

  /**
   * The bands follow the traffic and the closures in force; the signs' grey when the traffic is more than 5 minutes
   * behind the signs on show. Weather and flood symbols and flood areas with them.
   */
  function showLimits(): void {
    if (map && lines && state && onMap.isStyled()) updateLimits(map, withoutOldLimits(state.issues ?? null, now()), state.traffic ?? null, lines);
  }

  let drawnPast = false;
  function drawBands(): void {
    const traffic = state?.traffic;
    const stale = traffic ? isStale(traffic, state!.changedAt) : false;
    const box = element('traffic-age');
    box.hidden = !stale;
    box.textContent = stale ? `Traffic last read at ${ukTime(traffic!.basedOn)}` : '';
    const issues = state?.issues ?? null;
    if (!map || !lines || (!traffic && !issues) || !onMap.isStyled()) return;
    // From one moment of the past to another the bands melt; between the past and now they change at once.
    const melt = isPast() && drawnPast && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    drawnPast = isPast();
    updateBands(map, bandFeatures(traffic ?? null, issues, lines, stale), melt);
    updateIssues(map, issues, lines);
    showLimits();
    setRipple(map, rippling());
    drawRoute();
  }

  async function loadLines(): Promise<void> {
    try {
      const response = await fetch(new URL(stretchesUrl, location.href).href);
      if (!response.ok) throw new Error(`${stretchesUrl}: ${response.status}`);
      lines = readLines(await response.json());
      drawBands();
      // A hold-up link can be told from a stretch that does not exist only now.
      if (holdUpState() !== shownHoldUp) showChoice();
      // Asked for meanwhile, the route is what to look at, and it has the closed stretch in view too.
      if (routeOf !== undefined && untouched) fitRoute();
      else if (stretchWaits && untouched) revealStretch();
      if (rippleWaits && untouched && !measuring) fitRipple();
    } catch (error) {
      // Only the bands are missing; the signs and the list work. The next load of the page tries again.
      console.warn('The stretches could not be read.', error);
    }
  }

  menuButton();
  const theme = themeSwitch(changed => {
    shownTheme = changed;
    styled(false);
    map?.setStyle(mapStyle(changed, tilesUrl), { diff: false });
  });

  shownTheme = theme;
  if (!root.hasAttribute('data-no-map')) {
    setWorkerUrl(workerUrl);
    const protocol = new Protocol();
    protocol.add(new PMTiles(new TileFile(tilesUrl, { pastCache: measuring }), new TileIndex()));
    addProtocol('pmtiles', protocol.tile);
    try {
      map = createMap(theme, tilesUrl, sheet.covers() + (matchMedia(WIDE).matches && !measuring ? BAR_TO_COME : 0), measuring ? undefined : linked.view);
    } catch (error) {
      console.error(error);
      root.setAttribute('data-no-map', '');
      trouble('The map could not be drawn on this device. The list below works without it.');
    }
  }

  if (map) {
    const drawn = map;
    const whole = {
      [SOURCES.roads]: () => void drawn.getSource<VectorTileSource>(SOURCES.roads)?.setUrl(roadsAddress(tilesUrl)),
      [SOURCES.junctions]: () => void drawn.getSource<GeoJSONSource>(SOURCES.junctions)?.setData(junctionsAddress(tilesUrl)),
    };
    mendRoads = mendMap(drawn, whole, () => onMap.isStyled());
    drawn.touchZoomRotate.disableRotation();
    drawn.keyboard.disableRotation();
    // Runs again after a change of colours: a new style starts without plates and signs.
    drawn.on('style.load', () => {
      styled(true);
      try {
        addPlates(drawn);
      } catch (error) {
        console.error(error);
        trouble('The road numbers could not be shown on the map. Reload the page to try again.');
      }
      // The way round is the lowest: it hides no refuge area and no trouble.
      addRoute(drawn, BELOW_LABELS, shownTheme);
      addRoadworks(drawn, BELOW_LABELS, shownTheme);
      addFeatures(drawn, BELOW_LABELS, shownTheme);
      // Before the signs, so that the bands lie under them.
      addBands(drawn, BELOW_LABELS, shownTheme);
      addLimits(drawn, BELOW_LABELS, shownTheme);
      addIssues(drawn, BELOW_LABELS, shownTheme);
      drawBands();
      followFeatures();
      followRoadworks();
      onMap.sync();
      chosenOnMap.sync();
    });
    // Phones take the graphics context from pages in the background. The style goes with it and loads again on its return.
    drawn.on('webglcontextlost', () => styled(false));
    let settling: ReturnType<typeof setTimeout> | undefined;
    drawn.on('movestart', ({ originalEvent }) => {
      clearTimeout(settling);
      if (originalEvent) untouched = false;
    });
    drawn.on('moveend', event => {
      clearTimeout(settling);
      settling = setTimeout(() => {
        onMap.sync();
        // Moved for the panel: whoever is going through the list is not sent back to its top.
        showList('forPanel' in event);
        followFeatures();
        followRoadworks();
        address.moved();
      }, SETTLE_MS);
    });
    card = pickOnMap(drawn, element('card'), element('aimed'), {
      sign: id => state?.signs.get(id),
      // Not under the close-up or the sheet, however far that is open.
      middle: () => {
        const over = [panelBox, element('timebar'), element('sheet')].filter(box => getComputedStyle(box).visibility !== 'hidden');
        return middleOf(drawn.getContainer().getBoundingClientRect(), over.map(box => box.getBoundingClientRect()));
      },
      onPick: id => pick(id, drawn.getCanvas()),
      // A marker beats a band, a band a symbol, a symbol a speed limit, under the finger.
      stretchAt: (at, reach) => bandAt(drawn, at, reach) ?? symbolAt(drawn, at, reach) ?? limitAt(drawn, at, reach),
      onStretch: id => pickStretch(id, drawn.getCanvas()),
      others: {
        at: (at, reach) => nearest(at, [featureAt(drawn, at, reach), workAt(drawn, at, reach)].filter(found => found !== undefined)),
        fill(box, id) {
          const work = roadworks.find(id);
          if (typeof work === 'object') {
            renderSmallWork(box, work);
            return workInWords(work);
          }
          const feature = features?.byId.get(id);
          if (!feature) return '';
          renderSmall(box, feature);
          return inWords(feature);
        },
        onPick: id => (features?.byId.has(id) ? pickFeature : pickWork)(id, drawn.getCanvas()),
      },
    });
    element('zoom-in').addEventListener('click', originalEvent => drawn.zoomIn({}, { originalEvent }));
    element('zoom-out').addEventListener('click', originalEvent => drawn.zoomOut({}, { originalEvent }));
    void loadBearings();
    drawn.once('idle', () => void loadLines());

    if (measuring) {
      // Listening from the first moment: a tile that fails before the run starts is a hole in it too.
      const errors: string[] = [];
      drawn.on('error', ({ error }) => errors.push(error.message));
      void import('./measure.ts').then(({ startMeasure }) => startMeasure(drawn, drawn.getContainer().parentElement!, tilesUrl, errors, linked.at !== undefined));
    }
  }

  function followChoice(): void {
    const shown = chosen();
    if (state && shown !== undefined) panel.follow(shown, now());
    drawRoute();
  }

  /** A new picture, of now or of the past. */
  function show(next: LiveState, changed: Set<string>): void {
    state = next;
    signs = [...next.signs.values()];
    element('recorded').hidden = !next.recorded;
    if (map) void loadBearings();
    mendRoads(); // the connection works again
    if (changed.size > 0) onMap.changed();
    // The panel comes first, and waits for nothing: not for the list, nor for a map that moves or is gone.
    if (arriving) {
      arriving = false;
      openLink();
    } else {
      followChoice();
      if (changed.has(address.sign() ?? '')) frameChosen();
      // A hold-up shown before the traffic was read, or that has now cleared, opens again; one that stays the same
      // only follows, so the focus and the card stay where the visitor left them.
      if (holdUpState() !== shownHoldUp) showChoice();
      else showRipple();
    }
    if (isPast() && address.roadwork() !== undefined) showChoice(); // which closes it
    else followRoadworks();
    card?.refresh();
    drawBands();
    // The map stops first, then both follow. One that lost its graphics context may never say that it stopped.
    if (map?.isMoving() && onMap.isStyled()) return;
    showList(true);
    onMap.sync();
  }

  function goLive(): void {
    const past = replay !== undefined || linked.at !== undefined;
    turn += 1;
    coming?.stop();
    replay = coming = wanted = undefined;
    feed?.stop();
    feed = startLive({
      base: '/live/',
      onState(next, changed) {
        if (isPast()) backToLive();
        show(next, changed);
        if (!measuring && performance.now() - daysReadAt > DAYS_EVERY) void readPast();
      },
      onAge(age) {
        signsLate = age.state === 'late' || age.state === 'offline';
        // What is on the map stays the past until the first live answer, and is not to pass for now.
        if (isPast()) element('age').textContent = `Going back to live. ${age.text}`;
        else showAge(age, state !== undefined);
        followChoice(); // "today" may have become yesterday
        showLimits(); // and the limits too old, when nothing new comes
      },
    });
    if (past) address.moved(); // the moment goes from the address
    bar?.show({ ...LIVE, loading: isPast() });
  }

  /** The first live answer after a replay. */
  function backToLive(): void {
    const inBar = element('timebar').contains(document.activeElement);
    delete document.body.dataset['replay'];
    if (!coming && !wanted) bar?.show(LIVE);
    element('spoken').textContent = 'Live again';
    if (inBar && bar?.covers() === 0) past.focus(); // on small screens the bar has gone behind its button
  }

  let daysRead: DaysFile | null = null;
  /** How far the history reaches, and the bar to move through it; without a history there is no bar. */
  async function readPast(): Promise<DaysFile | null> {
    daysReadAt = performance.now();
    const days = await loadDays('/history/');
    if (!days) return daysRead; // those of before still do
    daysRead = days;
    if (bar) bar.days(days);
    else {
      bar = createTimeBar(element('timebar'), {
        days,
        onSeek: (at, step) => (replay ? replay.seek(at, step) : void goBack(at)),
        onPlay: () => {
          // From live, the day plays from its start.
          if (replay) replay.play();
          else void goBack(new Date(Math.max(ukDay(ukParts(now()).date).start.getTime(), Date.parse(days.first))), true);
        },
        onPause: () => replay?.pause(),
        onLive: goLive,
      });
      past.hidden = false;
      element('to-areas').hidden = false; // that page is made of the history
      followChoice(); // a card opened before now gets its link
      main.dataset['history'] = '';
      if (replay === undefined) showList(true); // the bar covers part of the map
    }
    return days;
  }

  /** The moment wanted while the first picture of a replay is on its way; a finger on the bar changes it many times. */
  let wanted: { at: Date; play: boolean } | undefined;

  /** What a replay that could not start said. */
  let failed = '';

  /** Shows the past. The page stays as it was until the first picture is there, so the two are never mixed. */
  async function goBack(at: Date, play = false): Promise<void> {
    const asked = wanted !== undefined;
    wanted = { at, play };
    if (coming) coming.seek(at);
    if (coming || asked) return;
    const mine = (turn += 1);
    bar?.show({ ...LIVE, loading: true });
    const days = await readPast();
    if (mine !== turn) return;
    const given = wanted;
    if (!days) {
      wanted = undefined;
      if (feed) bar?.show(LIVE);
      else goLive(); // no history here: a link to a moment opens the live map
      return;
    }
    let arrived = false;
    const source = startReplay({
      base: '/history/', at: given.at, days,
      onState(next, changed) {
        if (!arrived) {
          arrived = true;
          feed?.stop();
          feed = replay = source;
          coming = undefined;
          document.body.dataset['replay'] = '';
          solved(failed);
        }
        show(next, changed);
      },
      onMoment(moment) {
        if (arrived) {
          tellMoment(moment);
          const play = wanted?.play;
          wanted = undefined;
          if (play) source.play();
        } else if (moment.loading) bar?.show(moment);
        else {
          source.stop();
          coming = wanted = undefined;
          if (moment.note) trouble(failed = `${moment.note}.`);
          if (feed) bar?.show(LIVE);
          else goLive();
        }
      },
    });
    coming = source;
  }

  let toldNote: string | null = null;
  function tellMoment(moment: Moment): void {
    const { at, playing, loading, note } = moment;
    const box = element('age');
    const before = box.dataset['state'];
    box.dataset['state'] = 'replay';
    box.textContent = `Replay, not live: ${momentText(at)}`;
    bar?.show(moment);
    // Read out when the replay starts and when it is not where it was asked to be, not at every step.
    if (before !== 'replay' || (note !== null && note !== toldNote)) element('spoken').textContent = note ? `${box.textContent}. ${note}` : box.textContent;
    toldNote = note;
    if (!playing && !loading) address.moved(); // browsers refuse a page that changes its address many times a second
    followChoice();
  }

  // On small screens the bar is behind a button, until the past is on show.
  const past = element<HTMLButtonElement>('past');
  const main = past.closest('main')!;
  past.addEventListener('click', () => {
    const open = main.dataset['bar'] !== 'open';
    if (open) main.dataset['bar'] = 'open';
    else delete main.dataset['bar'];
    past.setAttribute('aria-expanded', String(open));
    showList(true);
  });
  // There the bar lies above the close-up, which is as high as what is in it.
  new ResizeObserver(() => main.style.setProperty('--panel-height', `${panelBox.offsetHeight}px`)).observe(panelBox);

  // The speed check of a past moment plays on from there while it measures.
  if (linked.at !== undefined) void goBack(new Date(linked.at), measuring);
  else goLive();
}

const ukClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const ukTime = (iso: string): string => ukClock.format(new Date(iso));

/** Without a map, the list is about the whole country. */
const COUNTRY = { zoom: 0, contains: () => true, centre: [52.5, -1.9] as [number, number] };

/** The part of the map that can be seen: not what is under the closed sheet. */
function viewOf(map: Map, covered: number): Parameters<typeof listFor>[1] {
  const { clientWidth: width, clientHeight } = map.getContainer();
  const height = clientHeight - covered;
  const northWest = map.unproject([0, 0]);
  const southEast = map.unproject([width, height]);
  const middle = map.unproject([width / 2, height / 2]);
  return {
    zoom: map.getZoom(),
    contains: ({ lat, lon }) => lat <= northWest.lat && lat >= southEast.lat && lon >= northWest.lng && lon <= southEast.lng,
    centre: [middle.lat, middle.lng],
  };
}

// public/supported.js has already told the visitor why.
if (!root.hasAttribute('data-unsupported')) start();
