import { kmBetween } from '../../src/network/geo.ts';
import { closedRun, mayShow, runKey, type Roads } from '../../src/diversions/decide.ts';
import type { Route, RouteIndex, RouteSymbol } from '../../src/diversions/types.ts'; // types only
import { stretchName } from './names.ts';

/** After a failure, not asked for again sooner than this. */
const AGAIN_MS = 60_000;

const isText = (value: unknown): value is string => typeof value === 'string';

function readIndex(content: unknown): RouteIndex {
  const file = (content ?? {}) as Partial<RouteIndex>;
  if (!isText(file.version) || !/^\w+$/.test(file.version) || typeof file.routes !== 'object' || file.routes === null) {
    throw new Error('diversions.json does not have the shape it should');
  }
  return file as RouteIndex;
}

function readRoute(content: unknown): Route {
  const file = (content ?? {}) as Partial<Route>;
  const good = Array.isArray(file.covers) && Array.isArray(file.uses) && Array.isArray(file.lines) && file.lines.length > 0 &&
    typeof file.limits === 'object' && file.limits !== null && typeof file.notForHgv === 'boolean' && isText(file.changed);
  if (!good) throw new Error('A diversion does not have the shape it should');
  return file as Route;
}

/**
 * National Highways' emergency routes, read when a card first needs them. `around` gives the route that may be shown for
 * the closed road around a stretch, as far as is known now; `onRead` hears when more is known.
 */
export function createDiversions(indexUrl: string, onRead: () => void): { around(id: string, roads: Roads): Route | null } {
  const files = new Map<string, { content: unknown; failedAt: number }>();
  /** The file at `url`; null while it is on its way, and after a failure. */
  const file = <T>(url: string, read: (content: unknown) => T): T | null => {
    const known = files.get(url);
    if (known && (known.content !== null || performance.now() - known.failedAt < AGAIN_MS)) return known.content as T | null;
    files.set(url, { content: null, failedAt: Infinity }); // on its way
    void fetch(url)
      .then(async response => {
        if (!response.ok) throw new Error(`${url}: ${response.status}`);
        files.set(url, { content: read(await response.json()), failedAt: 0 });
        onRead();
      })
      .catch((error: unknown) => {
        files.set(url, { content: null, failedAt: performance.now() });
        console.warn('A diversion could not be read.', error);
      });
    return null;
  };
  return {
    around(id, roads) {
      const run = closedRun(id, roads);
      const index = run && file(indexUrl, readIndex);
      const name = index && index.routes[runKey(run)];
      const route = name ? file(`/diversions/${index.version}/${name}`, readRoute) : null;
      return route && mayShow(route, run!, roads) ? route : null;
    },
  };
}

const SVG = 'http://www.w3.org/2000/svg';
/** In a box of 24 by 24, as on the yellow patches beside the road. */
const SHAPES: Record<RouteSymbol['shape'], string> = {
  square: 'M4 4h16v16H4z',
  triangle: 'M12 3.5L21.5 20h-19z',
  circle: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z',
  diamond: 'M12 2l10 10-10 10L2 12z',
};

export const symbolWords = ({ shape, solid }: RouteSymbol): string => `${solid ? 'solid' : 'hollow'} ${shape}`;

function drawSymbol({ shape, solid }: RouteSymbol): SVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', solid ? 'solid' : 'hollow');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', SHAPES[shape]);
  svg.append(path);
  return svg;
}

/** In the words that the publisher asks for (the data's page on ArcGIS, "Credits"). */
const CREDIT = 'Data derived from Ordnance Survey Highway Network, Subject to Crown copyright and database rights 2024. Ordnance Survey Licence: AC0000827444.';
const LICENCE = 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';

const KM_A_MILE = 1.609344;
/** "About 11 miles". The data names none of the roads on the way, so its length is what there is to say. */
export function lengthWords({ lines }: Route): string {
  const km = lines.reduce((sum, line) => sum + line.slice(1).reduce((part, [lon, lat], i) => part + kmBetween([line[i]![1], line[i]![0]], [lat, lon]), 0), 0);
  const miles = Math.max(1, Math.round(km / KM_A_MILE));
  return `About ${miles} ${miles === 1 ? 'mile' : 'miles'}`;
}

const CHANGED = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

/** "4.4 m high, 7.5 tonnes", or nothing: no limit in the data does not mean that there is none. */
export function limitWords({ height, width, length, weight }: Route['limits']): string {
  return [
    height !== undefined && `${height} m high`, width !== undefined && `${width} m wide`,
    length !== undefined && `${length} m long`, weight !== undefined && `${weight} tonnes`,
  ].filter(Boolean).join(', ');
}

/**
 * What the card of a closed stretch says about the way round: the emergency route, or only to follow the signs. `toggle`
 * shows the route on the map and hides it again; without it (no map) there is no button.
 */
export function renderDiversion(route: Route | null, shown = false, toggle?: () => void): HTMLElement {
  const box = document.createElement('div');
  box.className = 'diversion';
  const line = (text: string, name = ''): HTMLParagraphElement => {
    const p = document.createElement('p');
    if (name) p.className = name;
    p.textContent = text;
    box.append(p);
    return p;
  };
  if (!route) {
    line('Follow the signs on the road.', 'warning');
    return box;
  }
  const heading = document.createElement('h3');
  heading.textContent = 'Diversion';
  box.append(heading);
  const [first, last] = [stretchName(route.covers[0]!), stretchName(route.covers.at(-1)!)];
  const where = route.covers.length === 1 || !first || !last ? 'this stretch' : `all of the closed road, ${first.from} to ${last.to}`;
  line(`National Highways' emergency diversion for ${where}`);
  line(first && last ? `${lengthWords(route)}, from ${first.from} to ${last.to}` : lengthWords(route));
  if (route.symbol) line(`Symbol to follow: ${symbolWords(route.symbol)}`, 'symbol').prepend(drawSymbol(route.symbol));
  else line('The data names no symbol to follow');
  if (route.notForHgv) line('Not for heavy goods vehicles', 'restriction');
  const limits = limitWords(route.limits);
  if (limits) line(`Limits on the way: ${limits}`, 'restriction');
  line('It may not be in use. Follow the signs on the road.', 'warning');
  if (toggle) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset['keep'] = 'diversion';
    button.textContent = shown ? 'Hide the route' : 'Show the route on the map';
    button.addEventListener('click', toggle);
    box.append(button);
  }
  line(`Route last changed ${CHANGED.format(new Date(route.changed))}`, 'changed');
  const credit = line(`${CREDIT} `, 'changed');
  const licence = document.createElement('a');
  licence.href = LICENCE;
  licence.textContent = 'Open Government Licence v3.0';
  credit.append(licence);
  return box;
}
