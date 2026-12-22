import type { FeatureKind, FeaturesFile } from '../../src/features/types.ts'; // types only
import { caption } from './list.ts';
import { drawCard } from './panel.ts';

/** A refuge area or an emergency telephone. */
export interface Feature {
  /** Its kind and place, `phone/52.51249/-1.86681`: National Highways' own ids are long, and nothing says that they last. */
  id: string;
  kind: FeatureKind;
  lat: number;
  lon: number;
  /** National Highways' words for where it is. */
  place: string;
  /** Compass direction from the road to it. */
  side: number;
  /** Phones at this very spot. */
  many: number;
  /** Phones at a refuge area: they are part of it. */
  phones: number;
}

export interface Features {
  /** The day they were read: they do not follow the live data. */
  read: string;
  /** What a link opens: for a phone at a refuge area, that refuge area. */
  byId: globalThis.Map<string, Feature>;
  /** One symbol for each. */
  drawn: Feature[];
}

/** Reads `data/road-features.json`. */
export function readFeatures(content: unknown): Features {
  const file = content as FeaturesFile;
  if (![file?.places, file?.refuge, file?.phone].every(Array.isArray)) throw new Error('road-features.json does not have the shape it should');
  const byId = new globalThis.Map<string, Feature>();
  const drawn: Feature[] = [];
  const add = (kind: FeatureKind, lat: number, lon: number, place: number, side: number, many: number, phones = 0): void => {
    const id = `${kind}/${lat}/${lon}`;
    const feature = { id, kind, lat, lon, place: file.places[place] ?? '', side, many, phones };
    byId.set(id, feature);
    drawn.push(feature);
  };
  const atRefuge = new globalThis.Map<number, Feature>();
  for (const [lat, lon, place, side, ...phones] of file.refuge) {
    add('refuge', lat, lon, place, side, 1, phones.reduce((sum, i) => sum + (file.phone[i]?.[4] ?? 1), 0));
    for (const i of phones) atRefuge.set(i, drawn.at(-1)!);
  }
  file.phone.forEach(([lat, lon, place, side, many = 1], i) => {
    const refuge = atRefuge.get(i);
    if (refuge) byId.set(`phone/${lat}/${lon}`, refuge);
    else add('phone', lat, lon, place, side, many);
  });
  return { read: file.read, byId, drawn };
}

/** Where a link to one points: `phone/52.51249/-1.86681`. */
export function linkPlace(id: string): { lat: number; lon: number } {
  const [, lat, lon] = id.split('/').map(Number);
  return { lat: lat!, lon: lon! };
}

const LINK_METRES = 30;
/** What a link opens. Read again, a place can differ by a metre, so without that very one it is the nearest of its kind within 30 m. */
export function findFeature({ byId }: Features, id: string | undefined): Feature | undefined {
  if (id === undefined || byId.has(id)) return byId.get(id ?? '');
  const from = linkPlace(id);
  let best: { metres: number; feature: Feature } | undefined;
  for (const [other, feature] of byId) {
    if (other.split('/')[0] !== id.split('/')[0]) continue;
    const { lat, lon } = linkPlace(other);
    const metres = 111_195 * Math.hypot(lat - from.lat, (lon - from.lon) * Math.cos((lat * Math.PI) / 180));
    if (metres <= (best?.metres ?? LINK_METRES)) best = { metres, feature };
  }
  return best?.feature;
}

export function titleOf({ kind, many, phones }: Feature): string {
  if (kind === 'refuge') return `Emergency refuge area${phones === 0 ? '' : phones === 1 ? ' and telephone' : ' and telephones'}`;
  return many > 1 ? `${many} emergency telephones` : 'Emergency telephone';
}

/** The data says the same of every phone, "In service and off network", so it cannot tell which ones work. */
const unsure = (many: number): string => (many > 1 ? 'We cannot tell whether they work.' : 'We cannot tell whether it works.');
function noteOf({ kind, many, phones }: Feature): string {
  if (kind === 'phone') return unsure(many);
  const here = phones > 1 ? `There are ${phones} emergency telephones here.` : 'There is an emergency telephone here.';
  return `For emergencies only.${phones > 0 ? ` ${here} ${unsure(phones)}` : ''}`;
}

const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

const placeOf = ({ place }: Feature): HTMLElement => caption(place.charAt(0).toUpperCase() + place.slice(1));

/** The card, in the close-up's place. */
export function renderFeature(el: HTMLElement, feature: Feature, read: string): void {
  const make = (tag: string, name: string, id: string, ...content: (string | Node)[]): HTMLElement => {
    const part = document.createElement(tag);
    part.className = name;
    if (id) part.id = id; // index.html names and describes the panel by these
    part.append(...content);
    return part;
  };
  drawCard(el, [
    make('h2', 'where', 'panel-heading', titleOf(feature)),
    make('p', 'place', 'panel-place', placeOf(feature)),
    make('p', 'note', 'panel-when', noteOf(feature)),
    make('p', 'source', '', `National Highways, read on ${DAY.format(new Date(read))}`),
  ]);
}

/** The small card beside its symbol under the mouse; and the same in words, for the keyboard on the map. */
export function renderSmall(el: HTMLElement, feature: Feature): void {
  const title = document.createElement('strong');
  title.textContent = titleOf(feature);
  const place = document.createElement('div');
  place.append(placeOf(feature));
  el.replaceChildren(title, place);
}
export const inWords = (feature: Feature): string => `${titleOf(feature)}: ${feature.place}`;

/** A switch in the list: on, until the visitor turns it off. The choice is kept in their browser, as the colours are. */
export function listSwitch(box: HTMLElement, key: string, onChange: () => void): { on(): boolean; show(yes: boolean): void } {
  const input = box.querySelector('input')!;
  try {
    input.checked = localStorage.getItem(key) !== 'off';
  } catch {
    input.checked = true; // storage is blocked
  }
  input.addEventListener('change', () => {
    try {
      localStorage.setItem(key, input.checked ? 'on' : 'off');
    } catch {
      // The choice lasts until the page is closed.
    }
    onChange();
  });
  return {
    on: () => input.checked,
    /** Only where there is something to switch: far out nothing is drawn. Not while it has the focus, which would be lost. */
    show(yes) {
      if (yes || document.activeElement !== input) box.hidden = !yes;
    },
  };
}
