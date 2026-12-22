import AxeBuilder from '@axe-core/playwright';
import type { IssuesFile } from '../src/issues/types.ts';
import { SYMBOL_DISTANCE, symbolFeatures, symbolOffset } from '../web/src/map/issues.ts';
import { issuesWith, stretchLines } from './recording.ts';
import { expect, test, type Page } from './test.ts';
import { BIRMINGHAM, openList, seeOnMap, viewAtRest, visit, type View } from './visit.ts';

/*
 * Stage 3b: what the other sources say. The test site serves the saved closures (moved onto tonight, as staging's
 * replay does), and weather and a flood warning made up here: the saved evening had neither on the motorways.
 */

/** No sign within 18 km of its symbol, so no marker is under the finger, and no closure on it. */
const GUSTS = 'M11/northbound/J9-J10';
/** Under the flood warning. */
const FLOODED = ['M1/northbound/J10-J11', 'M1/southbound/J11-J10'];
/** Closed tonight in the saved closures, and nothing else on it. */
const CLOSED = 'M65/eastbound/J4-J5';
const enc = encodeURIComponent;
const fresh = (): IssuesFile => issuesWith(new Date(), { weather: [[GUSTS, 'gusts']], flooded: FLOODED });

/** The view with the foot of the symbol of `id` in the middle, and where on the screen the symbol is then. */
function symbolOf(page: Page, file: IssuesFile, id: string, zoom: number): { view: View; spot: () => Promise<{ x: number; y: number }> } {
  const feature = symbolFeatures(file, stretchLines).features.find(f => f.properties.id === id)!;
  const [lon, lat] = feature.geometry.coordinates as [number, number];
  const [right, below] = symbolOffset(feature.properties.bin, SYMBOL_DISTANCE);
  return {
    view: { zoom, lat, lon },
    // Only with the map at rest: on a phone the header grows while the page loads, and the map moves down with it.
    spot: async () => {
      const { x, y, width, height } = (await page.locator('#map').boundingBox())!;
      return { x: x + width / 2 + right, y: y + height / 2 + below };
    },
  };
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('a closure in force is a red band, and its link opens a card that says who says so', async ({ page, site }) => {
  site.issues(fresh());
  await visit(page, `/#stretch=${enc(CLOSED)}`);
  const card = page.locator('#panel');
  await expect(card.locator('h2')).toHaveText('M65 eastbound, J4 to J5');
  await expect(card.locator('.swatch').first()).toHaveAttribute('data-trouble', 'closed');
  // The saved closures are those of the night of 17 December: from the next day on, the card names the day they began.
  await expect(card).toContainText(/Closed (Mon |Tue |Wed |Thu |Fri |Sat |Sun )?\d\d:\d\d to /);
  await expect(card).toContainText('National Highways closures, replayed from 15 December');
  await expect(card).toContainText('Signs: no warnings on the signs here');
  // No traffic here: the only red is the closure's hatch.
  await seeOnMap(page, seen => seen.alert > 20, 'the closure hatched red');
});

test('a tap on a weather symbol opens the card of its stretch, with the weather under "Also here now"', async ({ page, site, isMobile }) => {
  const file = fresh();
  site.issues(file);
  await page.goto('/');
  const { view, spot } = symbolOf(page, file, GUSTS, 11);
  await visit(page, `/#map=${view.zoom}/${view.lat}/${view.lon}`);
  await viewAtRest(page);
  const { x, y } = await spot();
  if (isMobile) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  const card = page.locator('#panel');
  await expect(card.locator('h2')).toHaveText('M11 northbound, J9 to J10');
  await expect(page).toHaveURL(new RegExp(`stretch=${enc(GUSTS)}`));
  await expect(card).toContainText('Also here now');
  await expect(card).toContainText(/Gusts up to 55 mph at \d\d:\d\d, forecast/);
  await expect(card).toContainText('Open-Meteo');
});

test('far out, "Now on the roads" counts each kind, and a line fits the map to it', async ({ page, site }) => {
  site.issues(fresh());
  await page.goto('/');
  await openList(page);
  const summary = page.locator('#summary');
  await expect(summary.locator('h3')).toHaveText('Now on the roads');
  await expect(summary.locator('button')).toHaveText([
    /^Closed: 12 stretchesNational Highways closures, replayed from 15 December$/,
    /^Floods: 2 stretchesEnvironment Agency$/,
    /^Strong gusts: 1 stretchOpen-Meteo$/,
  ]);
  await summary.getByRole('button', { name: /^Floods/ }).click();
  await expect(page).toHaveURL(/map=/);
  const after = await viewAtRest(page);
  expect(after.zoom).toBeGreaterThan(8); // from the whole country to two stretches
  // Luton, between J10 and J11 of the M1.
  expect(after.lat).toBeCloseTo(51.9, 0);
  expect(after.lon).toBeCloseTo(-0.45, 0);
});

test('an issues file 21 minutes old is not shown as now: no symbols, no summary, and the signs\' bands stay', async ({ page, site }) => {
  site.traffic();
  const file = fresh();
  await page.goto('/');
  const { view } = symbolOf(page, file, GUSTS, 11);
  const ink = async (what: string): Promise<number> => {
    await page.reload();
    await viewAtRest(page);
    return (await seeOnMap(page, () => true, what)).ink;
  };
  await visit(page, `/#map=${view.zoom}/${view.lat}/${view.lon}`);
  const without = await ink('the map with no issues');
  site.issues(file);
  // The symbol is about 85 pixels of ink (measured 2026-12-17); the map at rest varies by a few.
  expect(await ink('the map with the symbol')).toBeGreaterThan(without + 40);

  site.issues({ ...file, generatedAt: new Date(Date.now() - 21 * 60_000).toISOString() });
  expect(await ink('the map with an old issues file')).toBeLessThan(without + 15);
  await visit(page, `/#map=${BIRMINGHAM.zoom}/${BIRMINGHAM.lat}/${BIRMINGHAM.lon}`);
  await seeOnMap(page, seen => seen.alert > 300, 'the signs\' bands around Birmingham');
  await page.goto('/');
  await expect(page.locator('#summary')).toBeHidden();
});

test.describe('accessibility', () => {
  async function nothingSerious(page: Page, where: string): Promise<void> {
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
    expect(serious.map(({ id, nodes }) => `${where}: ${id} at ${nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the summary and a card with every source: nothing serious, ${colorScheme}`, async ({ page, site }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const file = fresh();
      // One stretch with all three: the closure leads, gusts and the flood are "Also here now".
      const all = issuesWith(new Date(), { weather: [[CLOSED, 'gusts'], [GUSTS, 'gusts']], flooded: [CLOSED, ...FLOODED] });
      site.issues({ ...all, sources: { ...file.sources, weather: { ...file.sources.weather, late: true } } });
      await page.goto('/');
      await openList(page);
      await expect(page.locator('#summary h3')).toBeVisible();
      await nothingSerious(page, 'summary');
      await page.goto(`/#stretch=${enc(CLOSED)}`);
      await expect(page.locator('#panel')).toContainText('Also here now');
      await expect(page.locator('#panel')).toContainText('Open-Meteo, late, last read');
      await nothingSerious(page, 'stretch card');
    });
  }
});
