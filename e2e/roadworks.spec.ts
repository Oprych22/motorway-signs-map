import AxeBuilder from '@axe-core/playwright';
import type { Roadwork } from '../src/roadworks/types.ts';
import { afternoon } from './past.ts';
import { expect, test, type Page } from './test.ts';
import { BIRMINGHAM, check, link, openList, viewAtRest, visit, type View } from './visit.ts';

/* Local roadworks: marks on ordinary streets, from files that the publisher writes. Here in a corner of Birmingham without signs. */
const DAY = 86_400_000;
const works = (ref: string, more: Partial<Roadwork> = {}): Roadwork => ({
  ref, kind: 'closed', lat: 52.5302, lon: -1.8302, street: 'GRAVELLY LANE', town: 'BIRMINGHAM', who: 'CADENT GAS LIMITED',
  since: new Date(Date.now() - 2 * DAY).toISOString(), until: new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10), ...more,
});
const CLOSED = works('GP1-01');
const CLOSE: View = { zoom: 15, lat: CLOSED.lat, lon: CLOSED.lon };
const ID = encodeURIComponent(`52.5_-2/${CLOSED.ref}`);
const card = (page: Page) => page.locator('#panel');
const theSwitch = (page: Page) => page.getByRole('checkbox', { name: 'Local roadworks' });
const asksFor = (asked: string[], file: string): number => asked.filter(path => path === `/live/roadworks/${file}.json`).length;

async function pickMiddle(page: Page, isMobile: boolean): Promise<void> {
  await viewAtRest(page);
  const { x, y, width, height } = (await page.locator('#map').boundingBox())!;
  if (isMobile) await page.touchscreen.tap(x + width / 2, y + height / 2);
  else await page.mouse.click(x + width / 2, y + height / 2);
}

test.beforeEach(async ({ page, site }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  site.roadworks([CLOSED, works('FAR-01', { lat: 51.5, lon: -0.1 })]);
});

test('a tap on a closed road says what, where and whose works, and Back closes it', async ({ page, site, isMobile }) => {
  await visit(page, link(CLOSE));
  await expect.poll(() => asksFor(site.asked, '52.5_-2')).toBe(1);
  await pickMiddle(page, isMobile);
  await expect(card(page).locator('h2')).toHaveText('Road closed for works');
  await expect(card(page)).toContainText('Gravelly Lane, Birmingham');
  await expect(card(page)).toContainText('Works by Cadent Gas.');
  await expect(card(page).getByRole('button', { name: 'Close this card' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`roadwork=${ID}`));
  expect(asksFor(site.asked, '51.5_-1')).toBe(0); // only what is in view
  await page.goBack();
  await expect(card(page)).toBeHidden();
});

test('a link alone opens the card and goes there; one to works that have ended opens the map', async ({ page }) => {
  await visit(page, `/#roadwork=${ID}`);
  await expect(card(page).locator('h2')).toHaveText('Road closed for works');
  await expect.poll(() => page.url()).toMatch(/map=13\//);
  await page.goto('about:blank');
  await visit(page, `/#roadwork=${encodeURIComponent('52.5_-2/GONE-01')}`);
  await expect(page).not.toHaveURL(/roadwork=/);
  await expect(card(page)).toBeHidden();
});

test('far out nothing is asked for, and there is no switch', async ({ page, site }) => {
  await visit(page, link(BIRMINGHAM));
  await viewAtRest(page);
  expect(site.asked.filter(path => path.startsWith('/live/roadworks/'))).toEqual([]);
  await openList(page);
  await expect(theSwitch(page)).toBeHidden();
});

test('the switch takes them off the map, also on the next visit', async ({ page, site, isMobile }) => {
  await visit(page, link(CLOSE));
  await openList(page);
  await expect(theSwitch(page)).toBeChecked();
  await theSwitch(page).press('Space');
  await expect(theSwitch(page)).not.toBeChecked();
  const asked = asksFor(site.asked, '52.5_-2');
  await page.reload();
  await expect(page.locator('#heading')).toContainText('lit');
  await pickMiddle(page, isMobile);
  await page.waitForTimeout(500); // long enough for a card to open
  await expect(card(page)).toBeHidden({ timeout: 1000 });
  expect(asksFor(site.asked, '52.5_-2')).toBe(asked);
});

test('the past has none: going there closes the card and hides the switch', async ({ page, site }) => {
  site.history(afternoon());
  await visit(page, `${link(CLOSE)}&roadwork=${ID}`);
  await expect(card(page)).toBeVisible();
  await page.goto('about:blank');
  await visit(page, `/#at=2026-12-15T15:15Z&map=15/${CLOSE.lat}/${CLOSE.lon}&roadwork=${ID}`);
  await expect(page.locator('#age')).toContainText('Replay');
  await expect(card(page)).toBeHidden();
  await expect(page).not.toHaveURL(/roadwork=/);
  await openList(page);
  await expect(theSwitch(page)).toBeHidden();
});

test('a site without the files works as before, without a switch', async ({ page, site }) => {
  site.roadworks(null);
  await visit(page, link(CLOSE));
  await viewAtRest(page);
  await check(page);
  await openList(page);
  await expect(theSwitch(page)).toBeHidden();
});

test('by keyboard: Enter on the map opens the works in the middle, and Escape closes it', async ({ page }) => {
  await visit(page, link({ ...CLOSE, zoom: 17 }));
  await page.locator('#map canvas').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#aimed')).toHaveText('Road closed for works: Gravelly Lane, Birmingham');
  await page.keyboard.press('Enter');
  await expect(card(page)).toBeFocused();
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
    await visit(page, `/#roadwork=${ID}`);
    await expect(card(page)).toBeVisible();
    expect(await page.locator('#sign').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await nothingSerious();
  });
}
