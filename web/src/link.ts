/** What an address can hold: a past moment, where the map is, and the sign or stretch that is open, or the hold-up shown. */
export interface Link {
  /** The past moment on show, to the minute in UTC: `2026-12-18T17:42Z`. */
  at?: string | undefined;
  view?: { zoom: number; lat: number; lon: number } | undefined;
  sign?: string | undefined;
  /** A stretch's id, `M25/anti-clockwise/J7-J5`. */
  stretch?: string | undefined;
  /** The id of a stretch in the hold-up. */
  holdup?: string | undefined;
  /** A refuge area or phone by its place: `phone/52.51249/-1.86681`. */
  feature?: string | undefined;
  /** Local roadworks, by the cell of the map and the reference of the permit: `52.5_-2/GP00741185620-02`. */
  roadwork?: string | undefined;
}

/** Road, direction and run: `M25/anti-clockwise/J7-J5`, `M6 Toll/northbound/T2-T3`. */
const STRETCH = /^[A-Z][A-Za-z0-9() ]*\/[a-z-]+\/[^/]+$/;

const FEATURE = /^(?:refuge|phone)\/\d\d(?:\.\d{1,5})?\/-?\d(?:\.\d{1,5})?$/;

const ROADWORK = /^\d\d(?:\.5)?_-?\d\/[\w-]{1,60}$/;

/** Great Britain with some sea around it: a link to anywhere else shows nothing. */
const BRITAIN = { south: 49.5, north: 61, west: -9, east: 2.5 };
/** What the map can zoom to. */
export const ZOOM = { min: 4.5, max: 17 };
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

/** A moment as a link holds it; nothing for a date that does not exist. */
export const linkMoment = (at: Date): string | undefined => (Number.isNaN(at.getTime()) ? undefined : `${at.toISOString().slice(0, 16)}Z`);

/** Links get cut, retyped and made up: what makes no sense is left out. */
export function readLink(hash: string): Link {
  const parts = new URLSearchParams(hash.replace(/^#/, ''));
  const link: Link = {};
  const at = parts.get('at') ?? '';
  // The second half refuses 30 February, which a Date would take for 2 March.
  if (MOMENT.test(at) && linkMoment(new Date(at)) === at) link.at = at;
  const numbers = (parts.get('map') ?? '').split('/');
  if (numbers.length === 3 && numbers.every(n => NUMBER.test(n))) {
    const [zoom, lat, lon] = numbers.map(Number) as [number, number, number];
    const there = lat >= BRITAIN.south && lat <= BRITAIN.north && lon >= BRITAIN.west && lon <= BRITAIN.east;
    if (there && zoom >= ZOOM.min && zoom <= ZOOM.max) link.view = { zoom, lat, lon };
  }
  const sign = parts.get('sign');
  if (sign) link.sign = sign;
  for (const key of ['stretch', 'holdup'] as const) {
    const id = parts.get(key);
    if (id && STRETCH.test(id)) link[key] = id;
  }
  const feature = parts.get('feature');
  if (feature && FEATURE.test(feature)) link.feature = feature;
  const roadwork = parts.get('roadwork');
  if (roadwork && ROADWORK.test(roadwork)) link.roadwork = roadwork;
  return link;
}

/** Four decimals are about 10 metres. */
export function writeLink({ at, view, ...open }: Link): string {
  const parts: string[] = [];
  if (at !== undefined) parts.push(`at=${at}`);
  if (view) parts.push(`map=${Number(view.zoom.toFixed(2))}/${view.lat.toFixed(4)}/${view.lon.toFixed(4)}`);
  for (const key of ['sign', 'stretch', 'holdup', 'feature', 'roadwork'] as const) {
    const id = open[key];
    if (id !== undefined) parts.push(`${key}=${encodeURIComponent(id)}`);
  }
  return parts.length > 0 ? `#${parts.join('&')}` : '';
}

/** Kept with each step in the browser's history that this page wrote. `added`: Back from it leads to the page without a sign. */
interface Step {
  signs: true;
  added: boolean;
}

/** What can be open in the panel. */
export type Kind = 'sign' | 'stretch' | 'holdup' | 'feature' | 'roadwork';

export interface Address {
  sign(): string | undefined;
  stretch(): string | undefined;
  /** The stretch id of the hold-up shown. */
  holdup(): string | undefined;
  /** A refuge area or a phone. */
  feature(): string | undefined;
  roadwork(): string | undefined;
  /** Each takes the place of the one before, of any kind. */
  choose(id: string, kind?: Kind): void;
  close(): void;
  /** The map has stopped somewhere else. */
  moved(): void;
}

/**
 * Keeps the address in step with the page, and knows which sign is open. Moving the map replaces the address.
 * Opening a sign adds one step, so Back closes it; picking another while one is open does not add a second. A sign that
 * came with a link has no such step: it makes way first, or Back would leave the page or open it again.
 *
 * `onSign` hears that Back or Forward closed or opened a sign. `onLink` hears a new address, typed or pasted over
 * the old one; only that may move the map.
 */
export function keepAddress(
  o: { view(): Link['view']; at?(): Link['at']; onSign(id: string | undefined): void; onLink(link: Link): void },
  signal?: AbortSignal,
): Address {
  let open = chosen(readLink(location.hash));
  const step = (): Step | undefined => {
    const state = history.state as Partial<Step> | null;
    return state?.signs ? (state as Step) : undefined;
  };
  const mark = (added: boolean): Step => ({ signs: true, added });
  const address = (): string => location.pathname + location.search + writeLink({ at: o.at?.(), view: o.view(), ...(open && { [open.kind]: open.id }) });
  const replace = (): void => history.replaceState(mark(step()?.added ?? false), '', address());

  if (!step()) history.replaceState(mark(false), '');

  window.addEventListener(
    'popstate',
    () => {
      const link = readLink(location.hash);
      open = chosen(link);
      if (step()) {
        o.onSign(open?.id);
        replace(); // the map has not moved, so an older place in this step is no longer true
      } else {
        history.replaceState(mark(false), '');
        o.onLink(link);
      }
    },
    signal && { signal },
  );

  return {
    sign: () => (open?.kind === 'sign' ? open.id : undefined),
    stretch: () => (open?.kind === 'stretch' ? open.id : undefined),
    holdup: () => (open?.kind === 'holdup' ? open.id : undefined),
    feature: () => (open?.kind === 'feature' ? open.id : undefined),
    roadwork: () => (open?.kind === 'roadwork' ? open.id : undefined),
    choose(id, kind = 'sign') {
      const ours = open !== undefined && step()?.added;
      if (open !== undefined && !ours) {
        open = undefined;
        replace();
      }
      open = { kind, id };
      if (ours) replace();
      else history.pushState(mark(true), '', address());
    },
    close() {
      if (open === undefined) return;
      open = undefined;
      if (step()?.added) history.back();
      else replace();
    },
    moved: replace,
  };
}

/** A sign in the link wins over a stretch, then a hold-up, then a refuge area or phone, then roadworks. */
function chosen(link: Link): { kind: Kind; id: string } | undefined {
  if (link.sign !== undefined) return { kind: 'sign', id: link.sign };
  if (link.stretch !== undefined) return { kind: 'stretch', id: link.stretch };
  if (link.holdup !== undefined) return { kind: 'holdup', id: link.holdup };
  if (link.feature !== undefined) return { kind: 'feature', id: link.feature };
  if (link.roadwork !== undefined) return { kind: 'roadwork', id: link.roadwork };
  return undefined;
}
