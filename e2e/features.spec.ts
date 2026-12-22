import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import type { FeaturesFile } from '../src/features/types.ts';
import type { SpeedLimit } from '../src/issues/types.ts';
import { symbolAt } from '../web/src/map/features.ts';
import { symbolOffset } from '../web/src/map/issues.ts';
import { limitFeatures } from '../web/src/map/limits.ts';
import { issuesWith, stretchLines } from './recording.ts';
import { expect, test, type Page } from './test.ts';
import { BIRMINGHAM, link, openList, roads, viewAtRest, visit, type View } from './visit.ts';

/*
 * Stage 5: refuge areas and emergency telephones, from the real file. One phone at Spaghetti
 * Junction, with no sign and nothing else within 100 m, so that a finger finds only that.
 */
// Not imported: the type checker would work out a type for each of 5,000 rows.
const file = JSON.parse(readFileSync(new URL('../data/road-features.json', import.meta.url), 'utf8')) as FeaturesFile;
const PLACE = 'M6 J6 northbound access';
const [lat, lon, , side] = file.phone.find(one => file.places[one[2]] === PLACE)!;
const PHONE = `phone/${lat}/${lon}`;
const CLOSE: View = { zoom: 15, lat, lon };
const asksFor = (asked: string[]): number => asked.filter(path => path.startsWith('/assets/road-features-')).length;
const card = (page: Page) => page.locator('#panel');
const theSwitch = (page: Page) => page.getByRole('checkbox', { name: 'Refuge areas and phones' });

/** A tap this many pixels right of and below the middle of the map. */
async function pick(page: Page, isMobile: boolean, [right, below]: readonly [number, number]): Promise<void> {
  await viewAtRest(page);
  const { x, y, width, height } = (await page.locator('#map').boundingBox())!;
  const at = [x + width / 2 + right, y + height / 2 + below] as const;
  if (isMobile) await page.touchscreen.tap(...at);
  else await page.mouse.click(...at);
}
/** With the phone's place in the middle of the map. */
const pickPhone = (page: Page, isMobile: boolean): Promise<void> => pick(page, isMobile, symbolAt(CLOSE.zoom, side));

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('a tap on a phone says what it is and where, and Back closes it', async ({ page, site, isMobile }) => {
  await visit(page, link(CLOSE));
  await expect.poll(() => asksFor(site.asked)).toBe(1);
  await pickPhone(page, isMobile);
  await expect(card(page).locator('h2')).toHaveText('Emergency telephone');
  await expect(card(page)).toContainText(PLACE);
  await expect(card(page)).toContainText('We cannot tell whether it works.');
  await expect(card(page).getByRole('button', { name: 'Close this card' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`feature=${encodeURIComponent(PHONE)}`));
  await page.goBack();
  await expect(card(page)).toBeHidden();
});

test('a phone at a refuge area is on the card of that, and its own link opens it', async ({ page, isMobile }) => {
  const refuge = file.refuge.find(one => one.length === 5)!;
  const there = file.phone[refuge[4]!]!;
  await visit(page, `/#feature=${encodeURIComponent(`phone/${there[0]}/${there[1]}`)}`);
  await expect(card(page).locator('h2')).toHaveText('Emergency refuge area and telephone');
  await expect(card(page)).toContainText('There is an emergency telephone here. We cannot tell whether it works.');
  await page.goto('about:blank');
  await visit(page, link({ zoom: 15, lat: refuge[0], lon: refuge[1] }));
  await pick(page, isMobile, symbolAt(15, refuge[3]));
  await expect(card(page).locator('h2')).toHaveText('Emergency refuge area and telephone');
});

test('a tap on a phone, on the number of a speed limit and on a band each opens its own card', async ({ page, site, isMobile }) => {
  // Slow traffic in the saved signs, and no sign near this phone.
  const stretch = 'A1(M)/southbound/J51-J50';
  const phone = file.phone.find(one => one[0] === 54.28021 && one[1] === -1.53505)!;
  const limit: SpeedLimit = { mph: 40, advisory: false, roadworks: false, since: new Date().toISOString(), parts: [{ fromKm: 4.79, toKm: 4.89 }], onPart: true };
  const issues = issuesWith(new Date(), { limits: [[stretch, [limit]]] });
  const number = limitFeatures(issues, null, stretchLines).features.find(one => one.properties.id === stretch)!;
  const [roadLon, roadLat] = number.geometry.coordinates as [number, number];
  /** Pixels on the screen from the phone's place to that of the number, at zoom 15. */
  const perDegree = (512 * 2 ** 15) / 360;
  const road = [(roadLon - phone[1]) * perDegree, ((phone[0] - roadLat) * perDegree) / Math.cos((phone[0] * Math.PI) / 180)] as const;
  /** Left of travel, so many pixels from the road: the number at 2.4 letter heights, the middle of the band at 10. */
  const aside = (pixels: number): [number, number] => {
    const [right, below] = symbolOffset(number.properties.bin, pixels);
    return [road[0] + right, road[1] + below];
  };
  site.traffic();
  site.issues(issues);
  for (const [at, heading] of [
    [symbolAt(15, phone[3]), 'Emergency telephone'],
    [aside(2.4 * 15.4), 'A1(M) southbound, J51 to J50'],
    [aside(10), 'A1(M) southbound, J51 to J50'],
  ] as const) {
    await page.goto('about:blank');
    await visit(page, link({ zoom: 15, lat: phone[0], lon: phone[1] }));
    await pick(page, isMobile, at);
    await expect(card(page).locator('h2')).toHaveText(heading);
  }
});

test('far out the file is not asked for, and there is no switch', async ({ page, site }) => {
  await visit(page, link(BIRMINGHAM));
  await roads(page);
  await viewAtRest(page);
  expect(asksFor(site.asked)).toBe(0);
  await openList(page);
  await expect(theSwitch(page)).toBeHidden();
});

test('the switch takes them off the map, also on the next visit, and without them the file is not asked for', async ({ page, site, isMobile }) => {
  await visit(page, link(CLOSE));
  await openList(page);
  await expect(theSwitch(page)).toBeChecked();
  await theSwitch(page).press('Space');
  await expect(theSwitch(page)).not.toBeChecked();
  const asked = asksFor(site.asked);
  await page.reload();
  await expect(page.locator('#heading')).toContainText('lit');
  await pickPhone(page, isMobile);
  await page.waitForTimeout(500); // long enough for a card to open
  await expect(card(page)).toBeHidden({ timeout: 1000 });
  expect(asksFor(site.asked)).toBe(asked);
});

test('a link with only a phone zooms in on it, also when the data moved a metre; one to a phone that has gone shows its place', async ({ page }) => {
  await visit(page, `/#feature=${encodeURIComponent(PHONE)}`);
  await expect(card(page).locator('h2')).toHaveText('Emergency telephone');
  await expect.poll(() => page.url()).toMatch(/map=13\//);
  await page.goto('about:blank');
  await visit(page, `/#feature=${encodeURIComponent(`phone/${(lat + 0.00001).toFixed(5)}/${lon}`)}`);
  await expect(card(page)).toContainText(PLACE);
  await page.goto('about:blank');
  await visit(page, `/#feature=${encodeURIComponent('phone/52.1/-1.1')}`);
  await expect(page).not.toHaveURL(/feature=/);
  await expect(page).toHaveURL(/map=13\/52\.\d+\/-1\.1(?:\d*)$/);
  await expect(card(page)).toBeHidden();
});

test('by keyboard: Enter on the map opens the phone in the middle, and Escape closes it', async ({ page }) => {
  // The visible middle: on a phone the closed list hides the bottom of the map.
  await visit(page, link({ ...CLOSE, zoom: 17 }));
  await page.locator('#map canvas').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#aimed')).toHaveText(`Emergency telephone: ${PLACE}`);
  await page.keyboard.press('Enter');
  await expect(card(page)).toBeFocused();
  await expect(card(page).locator('h2')).toHaveText('Emergency telephone');
  await page.keyboard.press('Escape');
  await expect(card(page)).toBeHidden();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`at 320 pixels nothing sticks out, and nothing serious for accessibility, ${colorScheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const nothingSerious = async (): Promise<void> => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.filter(({ impact }) => impact === 'serious' || impact === 'critical').map(({ id }) => id)).toEqual([]);
    };
    await visit(page, link(CLOSE));
    await page.locator('#handle').click();
    await expect(theSwitch(page)).toBeVisible();
    expect(await page.locator('#boards').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await nothingSerious();
    await visit(page, `/#feature=${encodeURIComponent(PHONE)}`);
    await expect(card(page)).toBeVisible();
    expect(await page.locator('#sign').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await nothingSerious();
  });
}
