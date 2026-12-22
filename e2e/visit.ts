import bearings from '../data/bearings.json' with { type: 'json' };
import { markerAt, signFeatures } from '../web/src/map/signs.ts';
import { signById } from './recording.ts';
import { seenOnMap, type Seen } from './look.ts';
import { expect, type Page } from './test.ts';

export interface View {
  zoom: number;
  lat: number;
  lon: number;
}

/** Spaghetti Junction, in the middle of the small tile file. All markers are drawn at this zoom. */
export const SPAGHETTI: View = { zoom: 13, lat: 52.5107, lon: -1.865 };
/** Farther out: lit markers in plenty, also when the words are others than in the capture. */
export const BIRMINGHAM: View = { zoom: 10, lat: 52.5, lon: -1.85 };

/** Signs in the capture, both in view at Spaghetti Junction on every screen. */
export const LIT = 'M6/5825A';
export const DARK = 'M6/5840A';

export const link = (view?: View, sign?: string): string =>
  `/#${[view && `map=${view.zoom}/${view.lat}/${view.lon}`, sign && `sign=${encodeURIComponent(sign)}`].filter(Boolean).join('&')}`;

/** The list is a sheet over the map here, not a column beside it. */
export const hasSheet = (page: Page): boolean => page.viewportSize()!.width < 768;

/** Opens the page and waits for its signs. */
export async function visit(page: Page, address = '/'): Promise<void> {
  const answer = await page.goto(address); // none for another place on the same page
  if (answer && !answer.ok()) throw new Error(`${new URL(answer.url()).origin} answered ${answer.status()}${answer.status() === 401 ? ': the password is wrong' : ''}`);
  // With hold-ups on the roads, the country list starts with them.
  await expect(page.locator('#heading')).toContainText(/\d signs? lit|No signs are lit|Biggest hold-ups now/);
}

/** By the top bar. On a phone its links are behind a button. */
export async function goTo(page: Page, name: 'Map' | 'Problem areas' | 'About'): Promise<void> {
  if (await page.locator('#menu').isVisible()) await page.locator('#menu').click();
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name, exact: true }).click();
}

/** On a phone the list starts closed. Two taps open it all the way. */
export async function openList(page: Page): Promise<void> {
  if (!hasSheet(page)) return;
  for (const at of ['half', 'full']) {
    await page.locator('#handle').click();
    await expect(page.locator('#sheet')).toHaveAttribute('data-at', at);
  }
}

/** Until what can be seen of the map satisfies `enough`. */
export async function seeOnMap(page: Page, enough: (seen: Seen) => boolean, what: string, timeout?: number): Promise<Seen> {
  let seen: Seen | undefined;
  await expect
    .poll(async () => enough((seen = await seenOnMap(page))), { message: `on the map: ${what}`, intervals: [200, 500, 1000], ...(timeout && { timeout }) })
    .toBe(true)
    .catch((error: Error) => {
      throw new Error(`${error.message}\nLast seen: ${JSON.stringify(seen)}`);
    });
  return seen!;
}

export const roads = (page: Page): Promise<Seen> => seeOnMap(page, seen => seen.motorway > 2000, 'motorways');
export const roadsAndSigns = (page: Page): Promise<Seen> => seeOnMap(page, seen => seen.motorway > 2000 && seen.amber > 20, 'motorways and lit signs');

/** The live files are read again, as when a phone is back online. Every 30 seconds is tested on its own. */
export const check = (page: Page): Promise<void> => page.evaluate(() => void window.dispatchEvent(new Event('online')));

/** What an address says about the map. */
export function viewIn(address: string): View | undefined {
  const [, zoom, lat, lon] = /map=([\d.]+)\/([\d.]+)\/(-?[\d.]+)/.exec(address) ?? [];
  return zoom ? { zoom: Number(zoom), lat: Number(lat), lon: Number(lon) } : undefined;
}

/**
 * Where the map is, once it has stopped. The address does not follow a movement, only its end, so it does not tell;
 * the picture does, when it stays the same.
 */
export async function viewAtRest(page: Page): Promise<View> {
  let [last, same] = ['', 0];
  await expect
    .poll(async () => {
      const now = page.url() + JSON.stringify(await seenOnMap(page));
      same = now === last ? same + 1 : 0;
      last = now;
      return same;
    }, { message: 'the map stands still', intervals: [300] })
    .toBeGreaterThanOrEqual(3);
  return viewIn(page.url())!;
}

/** Where on the screen the marker of a sign is, worked out apart from the map engine. */
export async function markerOf(page: Page, id: string, view: View): Promise<{ x: number; y: number }> {
  const world = 512 * 2 ** view.zoom;
  const across = (lon: number): number => ((lon + 180) / 360) * world;
  const down = (lat: number): number => (0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)) * world;
  const sign = signById(id);
  const { x, y, width, height } = (await page.locator('#map').boundingBox())!;
  const side = signFeatures([{ ...sign, lit: true }], bearings).features[0]!.properties.side;
  const [right, below] = markerAt(view.zoom, side);
  return {
    x: x + width / 2 + across(sign.lon) - across(view.lon) + right,
    y: y + height / 2 + down(sign.lat) - down(view.lat) + below,
  };
}

/** The words on a board, as a screen reader says them. */
export const boardIn = (page: Page, where: '#panel' | '#boards' = '#panel') => page.locator(`${where} canvas[role=img]`);
