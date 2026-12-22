import type { IssuesFile, SpeedLimit } from '../src/issues/types.ts';
import { symbolOffset } from '../web/src/map/issues.ts';
import { limitFeatures } from '../web/src/map/limits.ts';
import { seenOnMap } from './look.ts';
import { issuesWith, stretchLines } from './recording.ts';
import { expect, test } from './test.ts';
import { viewAtRest, visit } from './visit.ts';

/* Stage 5: temporary speed limits, on the stretch card and as a number on the map close in. */

/** Away from the signs, the tiles and the closures, so that the number is all there is to see. */
const ALONE = 'M11/northbound/J9-J10';
/** In the saved answers: roadworks, no closure. */
const ROADWORKS = 'M4/eastbound/J18-J17';
const CLOSED = 'M65/eastbound/J4-J5';
const enc = encodeURIComponent;
const now = new Date();
const limit: SpeedLimit = {
  mph: 40, advisory: false, roadworks: false, since: new Date(now.getTime() - 3_600_000).toISOString(), parts: [{ fromKm: 2, toKm: 4 }], onPart: true,
};
const advisory: SpeedLimit = { ...limit, mph: 30, advisory: true, parts: [{ fromKm: 6, toKm: 8 }] };
const without = (): IssuesFile => issuesWith(new Date());
const withLimits = (): IssuesFile => issuesWith(new Date(), { limits: [[ALONE, [limit, advisory]]] });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('the card says the limit and since when, or that it is for roadworks, and that the road has the last word', async ({ page, site }) => {
  site.issues(withLimits());
  await visit(page, `/#stretch=${enc(ALONE)}`);
  const card = page.locator('#panel');
  await expect(card.locator('.limit')).toHaveText([
    /^40 mph limit on part of this stretch, on the signs since \d\d:\d\d/, /^30 mph advisory limit on part of this stretch, on the signs since/,
  ]);
  await expect(card).toContainText('Follow the signs on the road.');
  await visit(page, `/#stretch=${enc(ROADWORKS)}`);
  await expect(card.locator('.limit')).toHaveText('50 mph limit on part of this stretch, roadworks');
});

test('no limit on a closed road, and none from an old file', async ({ page, site }) => {
  site.issues(withLimits());
  await visit(page, `/#stretch=${enc(CLOSED)}`);
  const card = page.locator('#panel');
  await expect(card).toContainText('National Highways closures');
  await expect(card.locator('.limit')).toHaveCount(0);
  // Written just now, but what it says of the signs is old.
  site.issues({ ...withLimits(), limitsReadAt: { signs: new Date(Date.now() - 16 * 60_000).toISOString(), roadworks: null } });
  await page.goto('/');
  await visit(page, `/#stretch=${enc(ALONE)}`);
  await expect(card).toContainText('M11 northbound, J9 to J10');
  await expect(card.locator('.limit')).toHaveCount(0);
  site.issues({ ...withLimits(), generatedAt: new Date(Date.now() - 21 * 60_000).toISOString() });
  await page.goto('/');
  await visit(page, `/#stretch=${enc(ALONE)}`);
  await expect(card).toContainText('M11 northbound, J9 to J10');
  await expect(card.locator('.limit')).toHaveCount(0);
});

test('close in a number stands beside the road, without red, and a tap on it opens the card', async ({ page, site, isMobile }) => {
  const file = withLimits();
  const number = limitFeatures(file, null, stretchLines).features.find(f => f.properties.id === ALONE)!;
  const [lon, lat] = number.geometry.coordinates as [number, number];
  /** A tap where the number stands at zoom 13: 2.4 letter heights of 13.8 pixels from the road. */
  const tap = async (issues: IssuesFile, zoom: number): Promise<void> => {
    site.issues(issues);
    await page.goto('/');
    await visit(page, `/#map=${zoom}/${lat}/${lon}`);
    await viewAtRest(page);
    // No closure is near, so at this zoom there is no red, and the number brings none.
    if (zoom === 13) expect((await seenOnMap(page)).alert).toBe(0);
    const { x, y, width, height } = (await page.locator('#map').boundingBox())!;
    const [right, below] = symbolOffset(number.properties.bin, 2.4 * 13.8);
    const spot = [x + width / 2 + right, y + height / 2 + below] as const;
    if (isMobile) await page.touchscreen.tap(...spot);
    else await page.mouse.click(...spot);
  };
  const panel = page.locator('#panel');
  // Nothing there without a limit, nor farther out.
  await tap(without(), 13);
  await expect(panel).toBeHidden();
  await tap(file, 11);
  await expect(panel).toBeHidden();
  await tap(file, 13);
  await expect(panel.locator('h2')).toHaveText('M11 northbound, J9 to J10');
  await expect(panel.locator('.limit').first()).toHaveText(/^40 mph limit/);
});
