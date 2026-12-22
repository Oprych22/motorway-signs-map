import type { Locator } from '@playwright/test';
import { expect, test, type Page } from './test.ts';
import {
  BIRMINGHAM, DARK, LIT, SPAGHETTI, boardIn, check, hasSheet, link, markerOf, openList, roads, roadsAndSigns, seeOnMap, viewAtRest, viewIn, visit,
} from './visit.ts';

/*
 * What a visitor does. `@deployed` tests also run on the real site after it is deployed: they only read, and take
 * nothing for granted about what the signs say.
 */
const panel = (page: Page): Locator => page.locator('#panel');
const boards = (page: Page): Locator => page.locator('#boards li button');
/** "M6 northbound between J5 and J6", the same in the list and in the panel. */
const plain = (words: string): string => words.replace(/\s+/g, ' ').trim().toLowerCase();
const placeInPanel = async (page: Page): Promise<string> =>
  plain(`${await page.locator('#sign .where').innerText()} ${await page.locator('#sign .place').innerText()}`);

test('the roads and the lit signs are drawn', { tag: '@deployed' }, async ({ page }) => {
  await visit(page, link(BIRMINGHAM));
  await roadsAndSigns(page);
});

test('it opens on all of England, with boards in the list', { tag: '@deployed' }, async ({ page }) => {
  await visit(page);
  await expect(page.locator('#heading')).toHaveText(/^([\d,]+ signs? lit in England|No signs are lit|Biggest hold-ups now)$/);
  await expect(page.locator('#age')).toHaveText(/^Updated/);
  await openList(page);
  await expect(boards(page).first()).toBeVisible();
  await expect(boardIn(page, '#boards').first()).toHaveAttribute('aria-label', /\S/);
});

test('a recording says that it is one', async ({ page }) => {
  await visit(page);
  await expect(page.getByText('Recorded signs, not live')).toBeVisible();
  await expect(page.locator('#heading')).toHaveText('1,032 signs lit in England');
  await expect(page.locator('#boards li')).toHaveCount(20);
});

test('picking a board opens its sign, and Back closes it', { tag: '@deployed' }, async ({ page }) => {
  await visit(page, link(BIRMINGHAM));
  await openList(page);
  // This very board: on staging another may be the first by the time of the click.
  const board = (await boards(page).first().elementHandle());
  const place = plain(await board.innerText());
  await board.click();
  await expect(panel(page)).toBeFocused();
  expect(await placeInPanel(page)).toBe(place);
  await expect(page).toHaveURL(/sign=/);

  await page.goBack();
  await expect(panel(page)).toBeHidden();
  await expect(page).not.toHaveURL(/sign=/);
  await expect(boards(page).first()).toBeVisible();
});

test('a shared link opens the same sign in the same place', { tag: '@deployed' }, async ({ page, context }) => {
  await visit(page, link(BIRMINGHAM));
  await openList(page);
  await boards(page).first().click();
  await expect(page).toHaveURL(/sign=/);
  await expect(panel(page)).toBeVisible();
  const place = await placeInPanel(page);
  const ours = await viewAtRest(page); // the map may have moved the sign away from under the panel

  const friend = await context.newPage();
  await visit(friend, `/${new URL(page.url()).hash}`);
  await expect(panel(friend)).toBeVisible();
  expect(await placeInPanel(friend)).toBe(place);
  const theirs = await viewAtRest(friend);
  expect(theirs.zoom).toBeCloseTo(ours.zoom, 1);
  expect(theirs.lat).toBeCloseTo(ours.lat, 2);
  expect(theirs.lon).toBeCloseTo(ours.lon, 2);
});

test('new signs arrive by themselves within half a minute, in the list and on the map', async ({ page, site }) => {
  await visit(page, link(SPAGHETTI));
  const before = await roadsAndSigns(page);
  await page.evaluate(() => void (document.title = 'still the same page'));
  await expect(page.locator(`#boards canvas[aria-label="QUEUE, AHEAD"]`)).toHaveCount(0);

  site.say({ [DARK]: ['QUEUE', 'AHEAD'] });
  await expect(page.locator(`#boards canvas[aria-label="QUEUE, AHEAD"]`)).toHaveCount(1, { timeout: 45_000 });
  await seeOnMap(page, seen => seen.amber > before.amber * 1.2, 'one more lit sign');
  expect(await page.title()).toBe('still the same page');
});

test('a sign on the map can be picked', async ({ page, isMobile }) => {
  await visit(page, link(SPAGHETTI));
  await roadsAndSigns(page);
  const { x, y } = await markerOf(page, DARK, SPAGHETTI);
  if (isMobile) {
    await page.touchscreen.tap(x + 12, y); // a finger is not that precise
  } else {
    await page.mouse.move(x, y);
    await expect(page.locator('#card')).toContainText('Blank');
    await page.mouse.click(x, y);
  }
  await expect(panel(page)).toContainText('This sign is blank');
  await expect(page).toHaveURL(new RegExp(encodeURIComponent(DARK)));
});

test.describe('by keyboard', () => {
  /** Presses Tab until something that matches has the focus, as someone without a mouse has to. */
  async function tabTo(page: Page, selector: string): Promise<Locator> {
    const focused = page.locator(`${selector}:focus`);
    for (let i = 0; i < 12 && (await focused.count()) === 0; i += 1) await page.keyboard.press('Tab');
    await expect(focused).toHaveCount(1);
    expect(await focused.evaluate(el => getComputedStyle(el).outlineStyle), `the focus on ${selector} can be seen`).not.toBe('none');
    return focused;
  }

  test('colours, map, zoom buttons, list and sign', { tag: '@deployed' }, async ({ page }) => {
    await visit(page, link(BIRMINGHAM));
    await roads(page);

    await tabTo(page, '#theme');
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', /day|night/);

    await tabTo(page, '#map canvas');
    const before = viewIn(page.url())!;
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => viewIn(page.url())!.lon).toBeGreaterThan(before.lon);

    await tabTo(page, '#zoom-in');
    await page.keyboard.press('Enter');
    await expect.poll(() => viewIn(page.url())!.zoom).toBeCloseTo(before.zoom + 1, 1);
    await tabTo(page, '#zoom-out');
    await page.keyboard.press('Enter');
    await expect.poll(() => viewIn(page.url())!.zoom).toBeCloseTo(before.zoom, 1);

    if (hasSheet(page)) {
      await tabTo(page, '#handle');
      await page.keyboard.press('ArrowUp');
      await expect(page.locator('#sheet')).toHaveAttribute('data-at', 'half');
    }
    const place = plain(await (await tabTo(page, '#boards li button')).innerText());
    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeFocused();
    expect(await placeInPanel(page)).toBe(place);

    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('#boards li button:focus, #boards:focus')).toHaveCount(1);
  });

  test('Enter on the map opens the sign nearest the middle, also a blank one', async ({ page }) => {
    // The visible middle is the marker's place: on a phone the closed list hides the bottom of the map.
    await visit(page, link(SPAGHETTI));
    await roadsAndSigns(page);
    await tabTo(page, '#map canvas');
    await expect(page.locator('#aimed')).toHaveText(/: blank$/);
    const said = (await page.locator('#aimed').innerText()).replace(/: blank$/, '').toLowerCase();
    await page.keyboard.press('Enter');
    await expect(panel(page)).toContainText('This sign is blank');
    expect(await placeInPanel(page)).toContain(said);
  });
});

for (const width of [320, 1920]) {
  test(`nothing sticks out sideways at ${width} pixels`, { tag: '@deployed' }, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await visit(page, link(BIRMINGHAM));
    // Not against innerWidth: a phone widens that for a page that sticks out.
    const sideways = async (): Promise<number> => (await page.evaluate(() => document.documentElement.scrollWidth)) - width;
    expect(await sideways()).toBeLessThanOrEqual(0);
    const inList = (): Promise<number> => page.locator('#boards').evaluate(el => el.scrollWidth - el.clientWidth);
    await openList(page);
    expect(await inList()).toBeLessThanOrEqual(0);
    await boards(page).first().click();
    await expect(panel(page)).toBeVisible();
    expect(await sideways()).toBeLessThanOrEqual(0);
    expect(await page.locator('#sign').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test.describe('links', () => {
  test('after a link with a sign, Back closes the next one and stays on the page', async ({ page }) => {
    await visit(page, link(SPAGHETTI, LIT));
    await expect(panel(page)).toContainText('Between J5 and J6');
    if (hasSheet(page)) {
      // The sign covers the list, so the next one is picked on the map.
      const { x, y } = await markerOf(page, 'M6/5820B', await viewAtRest(page));
      await roadsAndSigns(page);
      await page.touchscreen.tap(x, y);
    } else {
      await page.locator('#boards li', { hasText: 'between J7 and J6' }).getByRole('button').click();
    }
    await expect(panel(page)).not.toContainText('Between J5 and J6');

    await page.goBack();
    await expect(panel(page)).toBeHidden();
    await expect(page).not.toHaveURL(/sign=/);
    await expect(page.locator('#heading')).toContainText('lit in view');
  });

  test('a link pasted into the open page moves the map and opens its sign', async ({ page }) => {
    await visit(page);
    await page.goto(link(SPAGHETTI, DARK));
    await expect(panel(page)).toContainText('This sign is blank');
    expect((await viewAtRest(page)).zoom).toBeCloseTo(13, 1);
    await roads(page);

    await page.goto(link(BIRMINGHAM));
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('#heading')).toHaveText(/^\d{2,3} signs lit in view$/);
  });

  test('a link with only a sign zooms in on it', async ({ page }) => {
    await visit(page, link(undefined, LIT));
    await expect(panel(page)).toContainText('Between J5 and J6');
    await expect.poll(() => viewIn(page.url())?.zoom).toBeCloseTo(13, 1);
    await roadsAndSigns(page);
  });

  test('a link to a sign that has gone says so, and shows the map', async ({ page }) => {
    await visit(page, link(SPAGHETTI, 'M6/0000X'));
    await expect(panel(page)).toContainText('This sign is no longer in the feed');
    await roadsAndSigns(page);
  });
});

test('the open sign follows the feed: other words, blank, gone and back, and never closes', async ({ page, site }) => {
  await visit(page, link(SPAGHETTI, LIT));
  await expect(boardIn(page)).toHaveAttribute('aria-label', 'Caution, symbol');
  const heard = page.locator('#sign [role=status]');

  site.say({ [LIT]: ['M6 CLOSED', 'AFTER J7'] });
  await check(page);
  await expect(boardIn(page)).toHaveAttribute('aria-label', 'M6 CLOSED, AFTER J7');
  await expect(heard).toHaveText('The sign now says: M6 CLOSED, AFTER J7');
  await expect(page.locator('#sign .when')).toHaveText(/^Set at \d\d:\d\d$/);

  site.say({ [LIT]: [] });
  await check(page);
  await expect(page.locator('#sign .when')).toHaveText('This sign is blank');

  site.say({ [LIT]: null });
  await check(page);
  await expect(page.locator('#sign .where')).toHaveText('This sign is no longer in the feed');
  await expect(page.locator('#sign .gantry')).toBeHidden();

  site.say({});
  await check(page);
  await expect(boardIn(page)).toHaveAttribute('aria-label', 'Caution, symbol');
  await expect(panel(page)).toBeVisible();
});

test.describe('the sheet on a phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'A wide screen has a column instead');

  const sheet = (page: Page): Locator => page.locator('#sheet');

  async function drag(page: Page, by: number, end: 'let go' | 'cancelled' = 'let go'): Promise<void> {
    const { x, y, width, height } = (await page.locator('#grip').boundingBox())!;
    const [left, top] = [x + width / 2, y + height / 2];
    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(left, top + by / 2, { steps: 4 });
    await page.mouse.move(left, top + by, { steps: 4 });
    await expect(sheet(page)).toHaveClass(/dragging/);
    if (end === 'cancelled') {
      // The system takes the finger away, for a call or a gesture of its own. No tool can do that to a mouse, whose button
      // stays down here: WebKit would make a click of letting go, which a finger that was taken away never does.
      await page.locator('#grip').evaluate(grip => grip.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
      return;
    }
    await page.mouse.up();
    await expect(sheet(page)).not.toHaveClass(/dragging/);
  }

  test('opens and closes by dragging, and stays where it was let go', async ({ page }) => {
    await visit(page, link(BIRMINGHAM));
    await drag(page, -600);
    await expect(sheet(page)).toHaveAttribute('data-at', 'full');
    await expect(boards(page).first()).toBeInViewport();
    await drag(page, 600);
    await expect(sheet(page)).toHaveAttribute('data-at', 'peek');
    await expect(page.locator('#boards')).toBeHidden();
  });

  test('a tap with an unsteady finger is still a tap', async ({ page }) => {
    await visit(page, link(BIRMINGHAM));
    const { x, y, width, height } = (await page.locator('#grip').boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 3, y + height / 2 - 8, { steps: 4 });
    await page.mouse.up();
    await expect(sheet(page)).toHaveAttribute('data-at', 'half');
  });

  test('a cancelled drag leaves it usable', async ({ page }) => {
    await visit(page, link(BIRMINGHAM));
    await drag(page, -600, 'cancelled');
    await expect(sheet(page)).not.toHaveClass(/dragging/);
    await expect(sheet(page)).toHaveAttribute('data-at', 'full');
    await expect(sheet(page)).not.toHaveAttribute('style', /transform/);
    await page.locator('#handle').press('ArrowDown');
    await expect(sheet(page)).toHaveAttribute('data-at', 'half');
  });

  test('a finger drags it too', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Playwright can only tap in WebKit, not drag with a finger');
    await visit(page, link(BIRMINGHAM));
    const touch = await page.context().newCDPSession(page);
    const { x, y, width } = (await page.locator('#grip').boundingBox())!;
    const at = (down: number) => [{ x: x + width / 2, y: y + 20 + down }];
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    for (let down = -40; down >= -640; down -= 40) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(down) });
    await expect(sheet(page)).toHaveClass(/dragging/);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(sheet(page)).not.toHaveClass(/dragging/);
    await expect(sheet(page)).toHaveAttribute('data-at', 'full');
  });

  test('the arrow keys move it', async ({ page }) => {
    await visit(page, link(BIRMINGHAM));
    await page.locator('#handle').focus();
    for (const [key, at] of [['ArrowUp', 'half'], ['ArrowUp', 'full'], ['ArrowDown', 'half'], ['ArrowDown', 'peek']] as const) {
      await page.keyboard.press(key);
      await expect(sheet(page)).toHaveAttribute('data-at', at);
    }
  });
});

test('a whole visit, without anything that the browser complains about', { tag: '@deployed' }, async ({ page }) => {
  // No pictures here: see the content policy in test.ts.
  const complaints: string[] = [];
  let recoloured = false;
  page.on('console', message => {
    // MapLibre's workers may still ask for the images of the colours that just went, and the new ones are not there yet.
    // Nobody waits for that answer: the map ends up the same. Before the change, a missing image is a fault.
    if (recoloured && /^Image ".+" could not be loaded/.test(message.text())) return;
    if (['warning', 'error'].includes(message.type())) complaints.push(message.text());
  });
  page.on('response', response => {
    if (response.status() >= 400) complaints.push(`${response.status()} ${response.url()}`);
  });
  const tiles = page.waitForResponse(response => response.url().endsWith('.pmtiles') && response.status() === 206);
  const letters = page.waitForResponse(response => response.url().endsWith('.pbf'));
  await visit(page, link(BIRMINGHAM));
  await Promise.all([tiles, letters]);
  recoloured = true;
  await page.locator('#theme').click();
  await openList(page);
  await boards(page).first().click();
  await expect(panel(page)).toBeVisible();
  await page.locator('#close').click();
  await expect(panel(page)).toBeHidden();
  expect(complaints).toEqual([]);
});
