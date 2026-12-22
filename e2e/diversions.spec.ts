import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import type { Route } from '../src/diversions/types.ts';
import type { Issue, IssuesFile } from '../src/issues/types.ts';
import { afternoon, figures } from './past.ts';
import { issuesWith } from './recording.ts';
import { seenOnMap } from './look.ts';
import { expect, test, type Page } from './test.ts';
import { hasSheet, LIT, check, seeOnMap, viewAtRest, visit } from './visit.ts';

/*
 * Stage 5: National Highways' emergency diversions, from data/diversions/. They show when signs close a road that no
 * planned closure explains. The issues here are those of the saved evening, with planned closures elsewhere.
 */

/** Has a route in the data, on the small tile file, and nothing planned in the saved closures. */
const CLOSED = 'M6/northbound/J5-J6';
const OTHER = 'M6/5480A';
const SAYS = { [LIT]: ['M6 J5-J6', 'CLOSED'], [OTHER]: ['M6 J5-J6', 'CLOSED'] };
/** Closed by a sign in the capture itself, so also in the past of past.ts; it has a route too. */
const THEN = 'M4/westbound/J11-J12';
const data = (name: string) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8')) as unknown;
const route = data(`diversions/${(data('diversions.json') as { routes: Record<string, string> }).routes[CLOSED]}`) as Route;
const link = (id: string, more = ''): string => `/#stretch=${encodeURIComponent(id)}${more}`;

const diversion = (page: Page) => page.locator('#panel .diversion');
const show = (page: Page) => diversion(page).getByRole('button', { name: 'Show the route on the map' });
const hide = (page: Page) => diversion(page).getByRole('button', { name: 'Hide the route' });

/** The saved issues, as if nothing were planned: on the saved evening half of the motorways had something. */
const unplanned = (): IssuesFile => ({ ...issuesWith(new Date()), plannedShut: { stretches: [], roads: [] } });

/** With a closure by plan on `id`. */
function plannedOn(id: string): IssuesFile {
  const file = unplanned();
  const closure: Issue = {
    source: 'closures', id: 'NH1/1', kind: 'closed', what: 'Closed', detail: 'M6 northbound Jct 5 to Jct 6 carriageway closure',
    start: new Date(Date.now() - 3_600_000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString(), confirmed: true,
  };
  const others = file.stretches.filter(s => s.id !== id);
  return { ...file, stretches: [...others, { id, now: [closure], comingUp: [], worst: 'closed', symbol: null }], plannedShut: { stretches: [id], roads: [] } };
}

test.beforeEach(async ({ site, page }) => {
  site.traffic();
  site.say(SAYS);
  site.issues(unplanned());
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('a stretch that signs close: the symbol, the warning, and the route on the map until the card closes', async ({ page }) => {
  await visit(page, link(CLOSED));
  await expect(page.locator('#panel .swatch').first()).toHaveAttribute('data-trouble', 'closed');
  await expect(diversion(page)).toContainText("National Highways' emergency diversion for this stretch");
  await expect(diversion(page)).toContainText('Symbol to follow: hollow circle');
  await expect(diversion(page).locator('svg')).toBeVisible();
  await expect(diversion(page)).toContainText('It may not be in use. Follow the signs on the road.');
  await expect(diversion(page)).toContainText(/Route last changed \d+ \w+ 20\d\d/);
  await expect(diversion(page)).toContainText(/About \d+ miles, from J5 to J6/);
  await expect(diversion(page)).toContainText('Ordnance Survey Licence: AC0000827444');
  await expect(page.locator('footer')).not.toContainText('Ordnance Survey');

  await show(page).click();
  await expect(hide(page)).toBeFocused();
  await viewAtRest(page); // fitted to the route
  await hide(page).click();
  await expect(show(page)).toBeFocused();
  await viewAtRest(page);
  // The words of the card are ink too, and it changes height. Seen through, its buttons still work.
  await page.locator('#panel').evaluate((el: HTMLElement) => { el.style.opacity = '0'; });
  // The same view without the route, with it, and without it. Counted once two looks in a row agree.
  let [last, without] = [-1, 0];
  await expect(async () => {
    [last, without] = [without, (await seenOnMap(page)).ink];
    expect(without).toBe(last);
  }).toPass({ intervals: [500] });
  await show(page).click();
  await seeOnMap(page, seen => seen.ink > without + 300, 'the route');
  await hide(page).click();
  await seeOnMap(page, seen => seen.ink < without + 100, 'the map without the route');
  await show(page).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#panel')).toBeHidden();
  await page.goto(link(CLOSED));
  await expect(show(page)).toBeVisible(); // it went with the card
});

test('the route goes by itself when the road opens', async ({ page, site }) => {
  await visit(page, link(CLOSED));
  await show(page).click();
  await expect(hide(page)).toBeVisible();
  site.say({ [LIT]: ['QUEUE', 'AHEAD'], [OTHER]: ['QUEUE', 'AHEAD'] });
  await check(page);
  await expect(diversion(page)).toHaveCount(0);
  await expect(page.locator('main')).not.toHaveAttribute('data-route');
});

test('one sign alone is not enough', async ({ page, site }) => {
  site.say({ [LIT]: SAYS[LIT] });
  await visit(page, link(CLOSED));
  await expect(diversion(page)).toHaveText('Follow the signs on the road.');
});

test('where a closure is planned, no route: only to follow the signs', async ({ page, site }) => {
  site.issues(plannedOn(CLOSED));
  await visit(page, link(CLOSED));
  await expect(diversion(page)).toHaveText('Follow the signs on the road.');
  expect(site.asked.filter(path => path.includes('diversions'))).toEqual([]);
});

test('when the route cannot be read, only to follow the signs', async ({ page, site }) => {
  site.fail('diversions', 'error');
  await visit(page, link(CLOSED));
  await expect.poll(() => site.asked.some(path => path.includes('diversions'))).toBe(true);
  await expect(diversion(page)).toHaveText('Follow the signs on the road.');
});

test('the past has closed roads, but no routes', async ({ page, site }) => {
  site.history({ ...afternoon(), ...figures() });
  await visit(page, link(THEN, '&at=2026-12-15T15:20Z'));
  await expect(page.locator('#age')).toHaveText(/^Replay, not live/);
  await expect(page.locator('#panel')).toContainText('Closed');
  await expect(diversion(page)).toHaveCount(0);
  await page.locator('#timebar').getByRole('button', { name: 'Back to live' }).click();
  await expect(diversion(page)).toHaveText('Follow the signs on the road.'); // one sign names it
});

test('the route stays in view when the lines of the roads come late', async ({ page }) => {
  let bring!: () => void;
  const late = new Promise<void>(done => { bring = done; });
  await page.route(/\/stretches[^/]*\.json/, async held => {
    await late;
    await held.fallback();
  });
  await visit(page, link(CLOSED));
  await show(page).click();
  await viewAtRest(page);
  bring();
  // The closed stretch is drawn once its line is there.
  await seeOnMap(page, seen => seen.alert > 100, 'the closed road');
  const { zoom, lon } = await viewAtRest(page);
  const map = (await page.locator('#map').boundingBox())!;
  const from = (await page.locator('#panel').boundingBox())!;
  const xs = route.lines.flat().map(([at]) => map.x + map.width / 2 + ((at - lon) / 360) * 512 * 2 ** zoom);
  expect(Math.min(...xs)).toBeGreaterThan(hasSheet(page) ? map.x : from.x + from.width);
  expect(Math.max(...xs)).toBeLessThan(hasSheet(page) ? (await page.locator('.zoom').boundingBox())!.x : map.x + map.width);
});

for (const width of [320, 390]) {
  test(`at ${width} pixels the zoom buttons hide nothing of the route`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await visit(page, link(CLOSED));
    await show(page).click();
    const { zoom, lon } = await viewAtRest(page);
    const map = (await page.locator('#map').boundingBox())!;
    const across = (at: number): number => map.x + map.width / 2 + ((at - lon) / 360) * 512 * 2 ** zoom;
    const xs = route.lines.flat().map(([at]) => across(at));
    expect(Math.max(...xs)).toBeLessThan((await page.locator('.zoom').boundingBox())!.x);
    expect(Math.min(...xs)).toBeGreaterThan(map.x);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a scan of the card with a route finds nothing serious, and it fits 320 pixels, ${colorScheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await visit(page, link(CLOSED));
    await show(page).click();
    await expect(hide(page)).toBeInViewport();
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
    expect(serious.map(({ id, nodes }) => `${id} at ${nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
    expect(await page.locator('#sign').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
