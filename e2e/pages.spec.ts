import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './test.ts';
import { goTo, visit } from './visit.ts';

/* The pages of words, and what programs read of the site. */
const ABOUT = '/about.html';

test('from the map to About and back, with its questions', async ({ page }) => {
  await visit(page);
  await goTo(page, 'About');
  await expect(page.getByRole('heading', { level: 1, name: 'About this map' })).toBeVisible();
  await expect(page.locator('#questions h3')).toHaveCount(8);
  await goTo(page, 'Map');
  await expect(page.locator('#map canvas')).toBeVisible();
});

test('the key is drawn as on the map: solid, dashed, hatched', async ({ page }) => {
  await page.goto(ABOUT);
  const looks = await page.locator('.legend .swatch').evaluateAll(all => all.map(el => getComputedStyle(el).backgroundImage));
  expect(looks).toEqual(['none', expect.stringContaining('to right'), expect.stringContaining('-45deg')]);
});

test('About and the files for programs are there', { tag: '@deployed' }, async ({ page }) => {
  for (const [path, type] of [
    [ABOUT, 'text/html'], ['/robots.txt', 'text/plain'], ['/llms.txt', 'text/plain'], ['/llms-full.txt', 'text/plain'],
    ['/sitemap.xml', 'application/xml'], ['/facts.jsonld', 'application/ld+json'], ['/share.png', 'image/png'],
  ] as const) {
    const answer = await page.request.get(path);
    expect([path, answer.status()]).toEqual([path, 200]);
    expect(answer.headers()['content-type']).toContain(type);
  }
});

test('an address that does not exist says so, with status 404 and the way to the map', { tag: '@deployed' }, async ({ page }) => {
  const answer = await page.goto('/no/such/page');
  expect(answer!.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('There is no page here');
  await page.getByRole('link', { name: 'Open the map' }).click();
  await expect(page.locator('#map')).toBeVisible();
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the front page says in words what the map is', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'What this map shows' })).toBeVisible();
    await page.locator('.plain').getByRole('link', { name: 'About this map' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'About this map' })).toBeVisible();
  });
});

for (const width of [320, 1920]) {
  test(`nothing sticks out sideways at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const path of [ABOUT, '/404.html']) {
      await page.goto(path);
      expect((await page.evaluate(() => document.documentElement.scrollWidth)) - width, path).toBeLessThanOrEqual(0);
    }
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`accessibility: nothing serious, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    for (const path of [ABOUT, '/404.html']) {
      await page.goto(path);
      const { violations } = await new AxeBuilder({ page }).analyze();
      const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
      expect(serious.map(({ id, nodes }) => `${id} at ${nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
    }
  });
}

for (const width of [320, 352, 360, 384, 390, 416, 430, 560, 561, 571, 672, 673, 768]) {
  test(`the top bar is one line at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ['/', '/problem-areas.html', ABOUT, '/404.html']) {
      if (path === '/') {
        await visit(page);
        await expect(page.locator('#age')).toHaveText(/^Updated/);
        // As on the live site, with the longest that it says while the signs are fresh. A warning may take a line of its own.
        await page.evaluate(() => {
          document.getElementById('recorded')!.hidden = true;
          document.getElementById('age')!.textContent = 'Updated 5 min ago';
        });
      } else await page.goto(path);
      const bar = (await page.locator('header').boundingBox())!;
      expect(bar.height, path).toBeLessThan(56);
      expect((await page.evaluate(() => document.documentElement.scrollWidth)) - width, path).toBeLessThanOrEqual(0);
    }
  });
}

test('on a phone the pages are behind a button, which Escape and a tap elsewhere close', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page);
  const menu = page.locator('#menu');
  const links = page.getByRole('navigation', { name: 'Pages' });
  await expect(links).toBeHidden();
  await menu.click();
  await expect(links.getByRole('link')).toHaveText(['Map', 'Problem areas', 'About']);
  await page.keyboard.press('Escape');
  await expect(links).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.click();
  await expect(links).toBeVisible();
  await page.locator('#map').click({ position: { x: 100, y: 400 } });
  await expect(links).toBeHidden();
});
