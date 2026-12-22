import AxeBuilder from '@axe-core/playwright';
import { afternoon, figures, SAID } from './past.ts';
import { expect, test, type Page } from './test.ts';
import { BIRMINGHAM, LIT, boardIn, goTo, hasSheet, seeOnMap, visit } from './visit.ts';

/* Stage 4: the map at a past moment, on the afternoon of past.ts. */
const enc = encodeURIComponent;
const PLACE = `map=${BIRMINGHAM.zoom}/${BIRMINGHAM.lat}/${BIRMINGHAM.lon}`;
const past = (time: string, more = `&${PLACE}`): string => `/#at=2026-12-15T${time}Z${more}`;
const bar = (page: Page) => page.locator('#timebar');
const slider = (page: Page) => bar(page).getByRole('slider');
const clock = (page: Page) => bar(page).locator('.time');
const button = (page: Page, name: string) => bar(page).getByRole('button', { name, exact: true });

/** On a phone the bar is behind the clock button. */
async function openBar(page: Page): Promise<void> {
  if (hasSheet(page)) await page.locator('#past').click();
  await expect(bar(page)).toBeVisible();
}

/** Takes the needle where it is and pulls it to a time of the day, as a hand does. */
async function drag(page: Page, hour: number): Promise<void> {
  const { x, y, width, height } = (await slider(page).boundingBox())!;
  const now = Number(await slider(page).inputValue()) / 1440;
  const thumb = 12;
  const along = (share: number): number => x + thumb / 2 + share * (width - thumb);
  await page.mouse.move(along(now), y + height / 2);
  await page.mouse.down();
  await page.mouse.move(along(hour / 24), y + height / 2, { steps: 12 });
  await page.mouse.up();
}

test.beforeEach(async ({ site, page }) => {
  site.traffic();
  site.history({ ...afternoon(), ...figures() });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('dragging the bar shows the boards and the bands of then, and "Back to live" ends it', async ({ page, site }) => {
  await visit(page, `/#${PLACE}&sign=${enc(LIT)}`);
  await openBar(page);
  await expect(clock(page)).toHaveText('Live');
  await drag(page, 15.25);
  await expect(page.locator('#age')).toHaveText(/^Replay, not live: Tue 15 Dec, 15:[012]\d$/);
  await expect(boardIn(page)).toHaveAttribute('aria-label', SAID.before);
  const queueing = (await seeOnMap(page, seen => seen.alert > 300, 'the bands of then')).alert;

  await drag(page, 17.5);
  await expect(boardIn(page)).toHaveAttribute('aria-label', SAID.clear);
  await seeOnMap(page, seen => seen.alert < queueing / 10, 'no bands after they cleared');
  await expect(page).toHaveURL(/at=2026-12-15T17:/);

  const asked = site.asked.filter(path => path === '/live/latest.json').length;
  await button(page, 'Back to live').click();
  await expect(page.locator('#age')).toHaveText(/^Updated/);
  expect(site.asked.filter(path => path === '/live/latest.json').length).toBeGreaterThan(asked);
  await expect(page).not.toHaveURL(/at=/);
  await expect(page).toHaveURL(new RegExp(`sign=${enc(LIT)}`)); // what was open stays open
});

test('play moves on over the gap, pause holds, and nothing ever says it is live', async ({ page, site }) => {
  await visit(page, past('15:50'));
  await expect(clock(page)).toHaveText('15:50');
  await page.evaluate(() => {
    const said = ((window as unknown as { said: string[] }).said = [document.getElementById('age')!.textContent]);
    new MutationObserver(() => said.push(document.getElementById('age')!.textContent)).observe(document.getElementById('age')!, { childList: true, characterData: true, subtree: true });
  });
  await button(page, 'Play').click();
  await expect(clock(page)).toHaveText(/^16:[45]\d$/); // the gap ends at 16:40
  await button(page, 'Pause').click();
  await expect(button(page, 'Play')).toBeVisible();
  const held = await clock(page).innerText();
  await page.waitForTimeout(1000);
  await expect(clock(page)).toHaveText(held);
  const said = await page.evaluate(() => (window as unknown as { said: string[] }).said);
  expect(said.length).toBeGreaterThan(5);
  expect(said.filter(words => !words.startsWith('Replay, not live: Tue 15 Dec, '))).toEqual([]);
  expect(said.filter(words => /16:(2[1-9]|3\d)$/.test(words))).toEqual([]);
  expect(site.asked).not.toContain('/live/latest.json');
});

test('a link to a moment in the gap goes to the nearest that is known, and says so', async ({ page }) => {
  await visit(page, past('16:35'));
  await expect(clock(page)).toHaveText('16:40');
  await expect(bar(page).getByText('Nothing is known from 16:20 to 16:40')).toBeVisible();
});

test('a link with a moment and a sign opens both, with the times of then', async ({ page }) => {
  await visit(page, past('15:45', `&sign=${enc(LIT)}`));
  await expect(clock(page)).toHaveText('15:45');
  await expect(boardIn(page)).toHaveAttribute('aria-label', SAID.after);
  await expect(page.locator('#panel-when')).toHaveText('Set at 15:30'); // without a date: it was that day
});

test('a link with a moment and a stretch opens both, and says nothing about what is usual', async ({ page }) => {
  const id = 'M6/northbound/J18-J19';
  await visit(page, past('15:45', `&stretch=${enc(id)}`));
  await expect(page.locator('#panel h2')).toHaveText('M6 northbound, J18 to J19');
  await expect(page.locator('#panel')).toContainText('Slow traffic');
  await expect(page.locator('#panel').getByRole('link')).toHaveCount(0);
  await button(page, 'Back to live').click();
  await expect(page.locator('#panel').getByRole('link', { name: 'When it usually queues' })).toBeVisible();
});

test('Back leaves the page, and does not step through the moments', async ({ page }) => {
  await page.goto('/problem-areas.html');
  await goTo(page, 'Map');
  await expect(page.locator('#age')).toHaveText(/^Updated/);
  await openBar(page);
  for (const hour of [15.5, 17, 16]) await drag(page, hour);
  await expect(page).toHaveURL(/at=2026-12-15T1[56]/);
  await page.goBack();
  await expect(page).toHaveURL(/problem-areas/);
});

test('by keyboard: arrows step 5 minutes, Space plays and pauses', async ({ page }) => {
  await visit(page, past('15:30'));
  await expect(clock(page)).toHaveText('15:30');
  await slider(page).focus();
  await page.keyboard.press('ArrowRight');
  await expect(clock(page)).toHaveText('15:35');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(clock(page)).toHaveText('15:25');
  await expect(slider(page)).toHaveAttribute('aria-valuetext', 'Tue 15 Dec, 15:25');
  await page.keyboard.press('Space');
  await expect(button(page, 'Pause')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(button(page, 'Play')).toBeVisible();
});

test('on the way back to live without a connection, the past is not called now', async ({ page, site }) => {
  await page.goto(past('15:30', '')); // the whole country: zoomed in, the heading names no time
  await expect(page.locator('#heading')).toContainText('then');
  const then = await page.locator('#heading').innerText();
  site.fail('live', 'hang');
  await button(page, 'Back to live').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#age')).toHaveText(/^Going back to live/);
  await expect(clock(page)).toHaveText('Loading');
  await expect(slider(page)).toBeFocused();
  await page.locator('#map canvas').first().focus();
  await page.keyboard.press('Equal'); // closer by one: the list is made again for what is in view
  await page.waitForTimeout(500);
  await expect(page.locator('#heading')).toHaveText(then);
  site.mend('live');
  await expect(page.locator('#age')).toHaveText(/^Updated/);
  await expect(clock(page)).toHaveText('Live');
  await expect(page.locator('#spoken')).toHaveText('Live again');
  await expect(page.locator('#heading')).not.toHaveText(then);
});

test('an hour that did not load says so, until one does', async ({ page, site }) => {
  await visit(page, `/#${PLACE}`);
  await openBar(page);
  site.fail('history', 'error');
  await drag(page, 15.5);
  await expect(page.locator('#trouble')).toHaveText('This hour could not be loaded.');
  await expect(clock(page)).toHaveText('Live');
  site.mend('history');
  await drag(page, 15.5);
  await expect(page.locator('#age')).toHaveText(/^Replay, not live/);
  await expect(page.locator('#trouble')).toBeHidden();
});

test('an hour that fails before the needle is let go: it goes back to live, and the same place can be asked for again', async ({ page, site }) => {
  await visit(page, `/#${PLACE}`);
  await openBar(page);
  const live = await slider(page).inputValue();
  site.fail('history', 'error');
  const { x, y, width, height } = (await slider(page).boundingBox())!;
  const along = (minutes: number): number => x + 6 + (minutes / 1440) * (width - 12);
  await page.mouse.move(along(Number(live)), y + height / 2);
  await page.mouse.down();
  await page.mouse.move(along(15.5 * 60), y + height / 2, { steps: 12 });
  await expect(page.locator('#trouble')).toHaveText('This hour could not be loaded.');
  await expect(clock(page)).toHaveText('Live');
  await page.mouse.up();
  await expect(slider(page)).toHaveValue(live);
  site.mend('history');
  await drag(page, 15.5);
  await expect(page.locator('#age')).toHaveText(/^Replay, not live/);
});

test('a tap on the bar over a slow connection: it says that it is loading, and the needle stays there', async ({ page, site }) => {
  await visit(page, `/#${PLACE}`);
  await openBar(page);
  site.fail('history', 'hang');
  const { x, y, width, height } = (await slider(page).boundingBox())!;
  await page.mouse.click(x + 6 + (15.5 / 24) * (width - 12), y + height / 2);
  await expect(clock(page)).toHaveText('Loading');
  const put = Number(await slider(page).inputValue());
  expect(Math.abs(put - 15.5 * 60)).toBeLessThanOrEqual(10);
});

test('without a history there is no bar and no way to the other page, also not from a link', async ({ page, site }) => {
  site.history(null);
  const complaints: string[] = [];
  // A browser itself reports every file that is not there.
  page.on('console', message => void (message.type() === 'error' && !/404/.test(message.text()) && complaints.push(message.text())));
  await visit(page, past('15:45'));
  await expect(page.locator('#age')).toHaveText(/^Updated/);
  await expect(bar(page)).toBeHidden();
  await expect(page.locator('#past')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Problem areas' })).toHaveCount(0);
  await expect(page).not.toHaveURL(/at=/);
  expect(complaints).toEqual([]);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`accessibility in a replay: nothing serious, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await visit(page, past('16:35', `&stretch=${enc('M6/northbound/J18-J19')}`));
    await expect(clock(page)).toHaveText('16:40');
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
    expect(serious.map(({ id, nodes }) => `${id} at ${nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
  });
}
