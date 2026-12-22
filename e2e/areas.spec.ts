import AxeBuilder from '@axe-core/playwright';
import { afternoon, figures, QUEUES } from './past.ts';
import { expect, test, type Page } from './test.ts';
import { hasSheet } from './visit.ts';

/* Stage 4: the Problem areas page, on the made-up figures of past.ts. */
const rows = (page: Page) => page.locator('#list tr.area');
const week = (page: Page) => page.locator('#week');
const PAGE = '/problem-areas.html';

test.beforeEach(({ site }) => {
  site.traffic();
  site.history({ ...afternoon(), ...figures() });
});

test('the ranking: how many days, 25 rows and more, one road', async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.getByText('From 18 days of signs, since 15 December 2026')).toBeVisible();
  await expect(page.getByText('Early figures: one bad week still counts for a lot')).toBeVisible();
  await expect(page.getByText('Recorded signs, not live')).toBeVisible();
  await expect(rows(page)).toHaveCount(25);
  await expect(rows(page).first()).toContainText('15 h');
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows(page)).toHaveCount(30);
  await page.getByLabel('Road').selectOption('M4');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('M4 eastbound, J3 to J2');
});

test('the week of a stretch: every square says what it is, by mouse or finger', async ({ page }) => {
  await page.goto(PAGE);
  const first = rows(page).first().getByRole('button');
  if (hasSheet(page)) {
    await expect(week(page)).toHaveCount(0);
    await first.click();
  }
  await expect(week(page).locator('h2')).toHaveText('M25 anti-clockwise, J13 to J12');
  await expect(week(page).getByRole('gridcell')).toHaveCount(169); // and the empty corner
  const square = week(page).locator('tbody tr').nth(1).locator('td').nth(16);
  const { x, y, width, height } = (await square.boundingBox())!;
  if (hasSheet(page)) await page.touchscreen.tap(x + width / 2, y + height / 2);
  else await page.mouse.move(x + width / 2, y + height / 2);
  await expect(week(page).locator('.said')).toHaveText('Tuesday 16:00 to 17:00: queued 30 minutes of the hour on average');
  await expect(week(page).locator('[data-shade=unknown]')).toHaveCount(5); // four hours and the key
});

test('both links lead to the map: the longest queue replayed, and the stretch now with a way back', async ({ page }) => {
  const address = `${PAGE}#stretch=${encodeURIComponent(QUEUES.worst)}`;
  await page.goto(address);
  await page.getByRole('link', { name: 'Replay the longest' }).click();
  await expect(page.locator('#age')).toHaveText('Replay, not live: Tue 15 Dec, 15:30');
  await expect(page.locator('#panel h2')).toHaveText('M25 anti-clockwise, J13 to J12');

  await page.goto(address);
  await page.getByRole('link', { name: 'See it on the map' }).click();
  await expect(page.locator('#age')).toHaveText(/^Updated/);
  await page.locator('#panel').getByRole('link', { name: 'When it usually queues' }).click();
  await expect(week(page).locator('h2')).toHaveText('M25 anti-clockwise, J13 to J12');
});

test('by keyboard from start to end', async ({ page }) => {
  await page.goto(PAGE);
  await expect(rows(page)).toHaveCount(25);
  const tabTo = async (selector: string): Promise<void> => {
    const focused = page.locator(`${selector}:focus`);
    for (let i = 0; i < 45 && (await focused.count()) === 0; i += 1) await page.keyboard.press('Tab');
    await expect(focused).toHaveCount(1);
    expect(await focused.evaluate(el => getComputedStyle(el).outlineStyle), `the focus on ${selector} can be seen`).not.toBe('none');
  };
  await tabTo('#theme');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', /day|night/);
  await tabTo('#road');
  await tabTo('tr.area:nth-child(2) button');
  await page.keyboard.press('Enter');
  await expect(week(page).locator('h2')).toHaveText('M4 eastbound, J3 to J2');
  await tabTo('#week [role=grid] td');
  await expect(week(page).locator('.said')).toHaveText(/^Monday 15:00/);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await expect(week(page).locator('.said')).toHaveText(/^Tuesday 23:00/);
  await tabTo('#week .links a');
  await tabTo(':is(#more-areas, footer a)');
});

test('nothing made yet, or files that make no sense: it says so', async ({ page, site }) => {
  const words = 'Nothing to show yet. The figures are made every night.';
  site.history(null);
  await page.goto(PAGE);
  await expect(page.getByText(words)).toBeVisible();
  site.history({ 'areas.json': { areas: 'none' } });
  await page.reload();
  await expect(page.getByText(words)).toBeVisible();
});

for (const width of [320, 768, 1024, 1920]) {
  test(`nothing sticks out sideways at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${PAGE}#stretch=${encodeURIComponent(QUEUES.worst)}`);
    await expect(week(page)).toBeVisible();
    expect((await page.evaluate(() => document.documentElement.scrollWidth)) - width).toBeLessThanOrEqual(0);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`accessibility: nothing serious, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto(`${PAGE}#stretch=${encodeURIComponent(QUEUES.worst)}`);
    await expect(week(page)).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
    expect(serious.map(({ id, nodes }) => `${id} at ${nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
  });
}
