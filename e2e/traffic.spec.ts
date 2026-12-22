import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './test.ts';
import { seenOnMap } from './look.ts';
import { BIRMINGHAM, check, hasSheet, openList, seeOnMap, visit, type View } from './visit.ts';

/*
 * Stage 3a: what the signs say about the roads. The test site serves the traffic reader's picture of the capture,
 * which has bands all over Birmingham and its biggest hold-up on the M25.
 */

/** Two hold-ups side by side at M6 J18: a queue northbound, slow traffic southbound. No road tiles there, only bands. */
const J18: View = { zoom: 10, lat: 53.2, lon: -2.39 };
const NORTHBOUND = 'M6/northbound/J18-J19';
const at = (view: View, more = ''): string => `/#map=${view.zoom}/${view.lat}/${view.lon}${more}`;
const enc = encodeURIComponent;

/** Red pixels of bands at full strength, once the map stands still with them. */
async function redOnMap(page: Page, enough: (red: number) => boolean, what: string): Promise<number> {
  return (await seeOnMap(page, seen => enough(seen.alert), what)).alert;
}

test.beforeEach(async ({ site, page }) => {
  site.traffic();
  // The fit to a hold-up is then a jump, so the picture settles at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('bands of trouble lie along the roads', async ({ page }) => {
  await visit(page, at(BIRMINGHAM));
  await redOnMap(page, red => red > 300, 'red bands around Birmingham');
});

test('a stretch link opens its card: the trouble, where it is, and how far a hold-up on it is named', async ({ page }) => {
  await visit(page, at(J18, `&stretch=${enc(NORTHBOUND)}`));
  const card = page.locator('#panel');
  await expect(card).toBeVisible();
  await expect(card.locator('h2')).toHaveText('M6 northbound, J18 to J19');
  // The stretch itself is slow; the queue of its hold-up is farther on.
  await expect(card.locator('.swatch')).toHaveAttribute('data-trouble', 'slow');
  await expect(card).toContainText('Slow traffic');
  await expect(card).toContainText(/Named on \d+ signs? across England/);

  await card.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`holdup=${enc(NORTHBOUND)}`));
  await expect(page.locator('#heading')).toHaveText(/^Named on \d+ signs? across England$/);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(page).not.toHaveURL(/holdup=/);
  await expect(page.locator('#heading')).toHaveText(/signs? lit in view/);
});

test('a hold-up link fades every other band, and Back ends it', async ({ page }) => {
  await visit(page, at(J18));
  // The bands come in over several frames: counted once two looks in a row agree.
  let last = 0;
  let both = await redOnMap(page, red => red > 100, 'both hold-ups in red');
  await expect(async () => {
    [last, both] = [both, (await seenOnMap(page)).alert];
    expect(both).toBe(last);
  }).toPass({ intervals: [250] });
  await page.goto(at(J18, `&holdup=${enc(NORTHBOUND)}`));
  await expect(page.locator('#heading')).toHaveText(/^Named on \d+ signs? across England$/);
  await redOnMap(page, red => red > 20 && red < both * 0.9, `the northbound one red, the southbound one faded (both: ${both})`);
  await page.goBack();
  await expect(page.locator('#heading')).toHaveText(/signs? lit in view/);
  await redOnMap(page, red => red > both * 0.9, 'both red again');
});

test('new data while a hold-up is shown leaves the focus and the card where they were', async ({ page }) => {
  await page.goto(at(J18, `&holdup=${enc(NORTHBOUND)}`));
  await expect(page.locator('#heading')).toHaveText(/^Named on/);
  // On a phone the card takes the sheet's place: the focus is in the card there.
  const board = hasSheet(page) ? page.locator('#close') : page.locator('#newest li button').first();
  await board.focus();
  await expect(board).toBeFocused();
  for (let i = 0; i < 2; i += 1) {
    await check(page);
    await page.waitForTimeout(500);
    await expect(board).toBeFocused();
  }
  await expect(page.locator('#panel')).toBeVisible();
});

test('far out, the biggest hold-ups come first, and one tap shows the ripple', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#heading')).toHaveText('Biggest hold-ups now');
  await openList(page);
  const rows = page.locator('#holdups li button');
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText(/^M25 anti-clockwise, J7 to J\d+Queue, named on \d+ signs$/);
  await rows.first().click();
  await expect(page).toHaveURL(/holdup=M25/);
  await expect(page.locator('#heading')).toHaveText(/^Named on \d+ signs across England$/);
  // Back ends the ripple; the map stays where the ripple took it, zoomed in or not, so either list may follow.
  await page.goBack();
  await expect(page).not.toHaveURL(/holdup=/);
  await expect(page.locator('#heading')).toHaveText(/^(Biggest hold-ups now|[\d,]+ signs? lit in view)$/);
});

test('traffic read more than 5 minutes before the signs on show is grey, and says so', async ({ page, site }) => {
  site.traffic(6 * 60_000);
  await visit(page, at(BIRMINGHAM));
  await expect(page.locator('#traffic-age')).toHaveText(/^Traffic last read at \d\d:\d\d$/);
  // Grey hatching in place of red: never newer than it is.
  await expect.poll(async () => (await seeOnMap(page, () => true, 'the map')).alert).toBe(0);
});

test('boards in the list are 2 screen pixels a dot, in whole pixels of the device', async ({ page }) => {
  await visit(page, at(BIRMINGHAM));
  await openList(page);
  await expect(page.locator('#newest canvas').first()).toBeVisible();
  // Boards not yet scrolled near are sized but not drawn: their width on screen is what counts.
  const dots = await page.locator('#newest canvas').evaluateAll(canvases =>
    canvases.slice(0, 8).map(canvas => (canvas.getBoundingClientRect().width * devicePixelRatio) / Math.floor(2 * devicePixelRatio)),
  );
  expect(dots.length).toBeGreaterThan(0);
  for (const across of dots) {
    expect(across).toBeGreaterThan(20);
    expect(Math.abs(across - Math.round(across)), `${across} dots across`).toBeLessThan(0.01);
  }
});

test.describe('accessibility', () => {
  async function nothingSerious(page: Page, where: string): Promise<void> {
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
    expect(serious.map(({ id, nodes }) => `${where}: ${id} at ${nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`hold-ups, a stretch card and a ripple: nothing serious, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto('/');
      await expect(page.locator('#heading')).toHaveText('Biggest hold-ups now');
      await openList(page);
      await nothingSerious(page, 'hold-ups');
      await page.goto(at(J18, `&stretch=${enc(NORTHBOUND)}`));
      await expect(page.locator('#panel h2')).toHaveText('M6 northbound, J18 to J19');
      await nothingSerious(page, 'stretch card');
      await page.locator('#panel').getByRole('button', { name: 'Show', exact: true }).click();
      await expect(page.locator('#heading')).toHaveText(/^Named on/);
      await nothingSerious(page, 'ripple');
    });
  }
});
