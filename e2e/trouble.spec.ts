import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './test.ts';
import { signs } from './recording.ts';
import { BIRMINGHAM, DARK, SPAGHETTI, boardIn, check, hasSheet, link, openList, roads, roadsAndSigns, seeOnMap, visit } from './visit.ts';

/** Where the M42 is, not in view at Spaghetti Junction. */
const ELSEWHERE = { zoom: 13, lat: 52.45, lon: -1.713 };

/** The device gives a graphics context `times` times, then no more. */
async function webGlOnly(page: Page, times: number): Promise<void> {
  await page.addInitScript(times => {
    const canvas = HTMLCanvasElement.prototype as { getContext: unknown };
    const real = canvas.getContext as (...args: unknown[]) => unknown;
    let asked = 0;
    canvas.getContext = function (this: unknown, ...args: unknown[]) {
      return args[0] === 'webgl2' && ++asked > times ? null : real.apply(this, args);
    };
  }, times);
}

test.describe('without WebGL', () => {
  for (const [when, times, words] of [
    ['a browser that has none', 0, 'The map needs WebGL 2'],
    ['a device that refuses it when the map is made', 1, 'The map could not be drawn on this device'],
  ] as const) {
    test(`${when}: a plain message, and a list that works`, async ({ page, site }) => {
      await webGlOnly(page, times);
      await visit(page);
      await expect(page.locator('#trouble')).toContainText(words);
      await expect(page.locator('#trouble')).toBeVisible();
      await expect(page.locator('#heading')).toHaveText('1,032 signs lit in England');
      const boards = page.locator('#boards li button');
      await expect(boards.first()).toBeVisible();

      await boards.first().click();
      await expect(page.locator('#panel')).toContainText('Set at');
      site.say({ [DARK]: ['QUEUE', 'AHEAD'] });
      await check(page);
      await expect(page.locator('#boards canvas[aria-label="QUEUE, AHEAD"]')).toHaveCount(1);
      await page.goBack();
      await expect(page.locator('#panel')).toBeHidden();
    });
  }
});

test.describe('the roads', () => {
  for (const fault of ['drop', 'error'] as const) {
    test(`missing when the page opens (${fault}), they fill in when the connection is back`, async ({ page, site }) => {
      site.fail('tiles', fault);
      await visit(page, link(SPAGHETTI));
      await seeOnMap(page, seen => seen.amber > 20, 'signs without roads');
      expect((await seeOnMap(page, () => true, 'anything')).motorway).toBeLessThan(500);
      site.mend('tiles');
      await check(page); // the browser says that it is online again
      await roads(page);
    });
  }

  test('get their junction numbers later, if those did not come at first', async ({ page, site }) => {
    site.fail('junctions', 'error');
    await visit(page, link({ zoom: 11, lat: 52.5, lon: -1.85 }));
    const before = await roads(page);
    site.mend('junctions');
    await check(page);
    await seeOnMap(page, seen => seen.ink > before.ink + 800, 'black boxes with junction numbers');
  });

  test('stay when the connection drops while moving, and the rest fills in later', async ({ page, site }) => {
    await visit(page, link(SPAGHETTI));
    await roads(page);
    site.fail('tiles', 'drop');
    await page.goto(link({ ...SPAGHETTI, lon: SPAGHETTI.lon + 0.003 }));
    await roads(page);
    const tries = site.asked.length;
    await page.goto(link(ELSEWHERE)); // whose roads have not been read yet
    await expect.poll(() => site.asked.slice(tries).filter(path => path.startsWith('/tiles/')).length).toBeGreaterThan(0);
    site.mend('tiles');
    await check(page);
    await roads(page);
  });

  test('fill in by themselves, also when the browser never noticed that it was offline', async ({ page, site }) => {
    site.fail('tiles', 'error');
    await visit(page, link(SPAGHETTI));
    // The second time is the quick one, two seconds later. After that the next check, half a minute on, has to do it.
    await expect.poll(() => site.asked.filter(path => path.startsWith('/tiles/')).length).toBe(2);
    site.mend('tiles');
    await seeOnMap(page, seen => seen.motorway > 2000, 'motorways', 45_000);
  });
});

test.describe('when the device takes the graphics away', () => {
  const lose = (page: Page): Promise<void> =>
    page.evaluate(async () => {
      const canvas = document.querySelector<HTMLCanvasElement>('#map canvas')!;
      const gone = new Promise(done => canvas.addEventListener('webglcontextlost', done, { once: true }));
      const graphics = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
      (window as unknown as { giveBack(): void }).giveBack = () => graphics.restoreContext();
      graphics.loseContext();
      await gone;
    });
  const giveBack = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as { giveBack(): void }).giveBack());

  test('roads and signs are drawn again when it gives them back', async ({ page }) => {
    await visit(page, link(BIRMINGHAM));
    const before = await roadsAndSigns(page);
    await lose(page);
    await giveBack(page);
    await seeOnMap(page, seen => seen.motorway > before.motorway * 0.8 && seen.amber > before.amber * 0.8, 'all that was there before');
  });

  test('the open sign and the list go on with new signs, which are on the map afterwards', async ({ page, site }) => {
    await visit(page, link(SPAGHETTI));
    const before = await roadsAndSigns(page);
    await page.goto(link(SPAGHETTI, 'M6/5846A')); // one that the panel does not cover, so the map stays where it is
    await expect(page.locator('#panel')).toContainText('This sign is blank');
    await lose(page);
    site.say({ 'M6/5846A': ['M6 CLOSED'], [DARK]: ['QUEUE', 'AHEAD'], 'M6/5840B': ['SLOW'], 'M6/5846B': ['SLOW'] });
    await check(page);
    await expect(boardIn(page)).toHaveAttribute('aria-label', 'M6 CLOSED');
    await expect(page.locator('#boards canvas[aria-label="QUEUE, AHEAD"]')).toHaveCount(1);
    await giveBack(page);
    await roads(page);
    await expect(page.locator('#panel')).toBeVisible();
    await page.locator('#close').click(); // its board is amber as well
    await seeOnMap(page, seen => seen.amber > before.amber * 1.5, 'the newly lit signs');
  });
});

test.describe('the signs', () => {
  for (const fault of ['drop', 'error'] as const) {
    test(`missing from the start (${fault}): says so above the roads, and shows them once they come`, async ({ page, site }) => {
      site.fail('live', fault);
      await page.goto(link(SPAGHETTI));
      await expect(page.getByRole('heading', { name: 'The signs could not be loaded. Trying again every 30 seconds' })).toBeVisible();
      await roads(page);
      site.mend('live');
      await expect(page.locator('#heading')).toContainText('lit in view', { timeout: 45_000 });
      await roadsAndSigns(page);
    });
  }

  test('stay when the connection is lost, under a warning', async ({ page, site, context }) => {
    await visit(page, link(SPAGHETTI));
    await roads(page); // or the map's own script is cut off as well
    site.fail('live', 'drop');
    await context.setOffline(true);
    await expect(page.locator('#age')).toHaveText(/^Offline\. Updated/);
    await expect(page.locator('#heading')).toContainText('lit in view');
    await context.setOffline(false);
    site.mend('live');
    await expect(page.locator('#age')).toHaveText(/^Updated/);
  });

  test('offline before they were loaded: the header shows no empty box', async ({ page, site, context }) => {
    site.fail('live', 'hang');
    await page.goto(link(SPAGHETTI));
    await roads(page); // or the map's own script is cut off as well
    await context.setOffline(true);
    await expect(page.locator('#heading')).toHaveText('Offline. The signs are not loaded yet');
    await expect(page.locator('#age')).toBeEmpty();
    await expect(page.locator('#age')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(page.locator('#age')).toHaveCSS('border-left-width', '0px');
  });

  test('none lit at all: the list does not promise the newest messages', async ({ page, site }) => {
    site.say(Object.fromEntries(signs.map(({ id }) => [id, []])));
    await visit(page);
    await openList(page);
    await expect(page.locator('#heading')).toHaveText('No signs are lit');
    await expect(page.getByText('These are the newest messages')).toBeHidden();
    await expect(page.getByText('Signs cover England only.')).toBeVisible();
  });

  for (const fault of ['error', 'drop', 'hang'] as const) {
    test(`without the headings of the roads (${fault}): says that they are not on the map yet, until they are`, async ({ page, site }) => {
      site.fail('headings', fault);
      await visit(page, link(SPAGHETTI));
      const message = page.getByText('The signs are not on the map yet. Trying again every 30 seconds.');
      await expect(message).toBeVisible();
      // Beside the list and the zoom buttons, not under them.
      const box = (await message.boundingBox())!;
      for (const part of [page.locator('.zoom'), page.locator('#sheet')]) {
        const other = (await part.boundingBox())!;
        const apart = box.x + box.width <= other.x || box.y + box.height <= other.y || other.y + other.height <= box.y;
        expect(apart).toBe(true);
      }
      site.mend('headings');
      await check(page);
      await roadsAndSigns(page);
      await expect(message).toBeHidden();
    });
  }
});

test('a message that still holds is not read out again at every check', async ({ page, site }) => {
  site.fail('headings', 'error');
  await visit(page, link(SPAGHETTI));
  await expect(page.locator('#trouble')).toBeVisible();
  await page.locator('#trouble').evaluate(box => {
    new MutationObserver(() => box.setAttribute('data-written-again', '')).observe(box, { childList: true, characterData: true, subtree: true });
  });
  const tries = (): number => site.asked.filter(path => path.startsWith('/assets/bearings-')).length;
  const before = tries();
  await check(page);
  await expect.poll(tries).toBeGreaterThan(before);
  await check(page);
  await expect.poll(tries).toBeGreaterThan(before + 1);
  await expect(page.locator('#trouble')).not.toHaveAttribute('data-written-again');
});

test.describe('changing the colours while the page is still loading', () => {
  for (const part of ['live', 'headings', 'tiles'] as const) {
    test(`before the ${part} have come`, async ({ page, site }) => {
      site.fail(part, 'hang');
      await page.goto(link(BIRMINGHAM));
      await expect.poll(() => site.asked.some(path => path.startsWith({ live: '/live/', headings: '/assets/bearings-', tiles: '/tiles/' }[part]))).toBe(true);
      const button = page.getByRole('button', { name: /^Switch to/ });
      await button.click();
      await button.click();
      await button.click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
      site.mend(part);
      await seeOnMap(page, seen => seen.nightMotorway > 2000 && seen.amber > 100, 'night roads with signs');
    });
  }

  test('right after it, and then new signs', async ({ page, site }) => {
    await visit(page, link(SPAGHETTI));
    await page.locator('#theme').click();
    site.say({ [DARK]: ['QUEUE', 'AHEAD'], 'M6/5840B': ['SLOW'], 'M6/5846A': ['SLOW'], 'M6/5846B': ['SLOW'] });
    await check(page);
    await seeOnMap(page, seen => seen.nightMotorway > 2000 && seen.amber > 100, 'night roads with the new signs');
  });
});

test.describe('accessibility', () => {
  async function nothingSerious(page: Page, where: string): Promise<void> {
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
    expect(serious.map(({ id, nodes }) => `${where}: ${id} at ${nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`a scan finds nothing serious, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await visit(page, link(BIRMINGHAM));
      await nothingSerious(page, 'map');
      await openList(page);
      await nothingSerious(page, 'list');
      await page.locator('#boards li button').first().click();
      await expect(page.locator('#panel')).toBeVisible();
      await nothingSerious(page, 'sign');
    });

    test(`nor when things are wrong, ${colorScheme}`, async ({ page, site }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await webGlOnly(page, 0);
      site.fail('live', 'error');
      await page.goto('/');
      await expect(page.locator('#heading')).toContainText('could not be loaded');
      await nothingSerious(page, 'no map and no signs');
    });
  }

  test('each region has a name of its own, the list is a list, and the handle says if it is open', async ({ page }) => {
    await visit(page, link(BIRMINGHAM));
    if (hasSheet(page)) await expect(page.locator('#handle')).toHaveAttribute('aria-expanded', 'false');
    await openList(page);
    if (hasSheet(page)) {
      await expect(page.locator('#handle')).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('#handle')).toHaveAttribute('aria-controls', 'boards');
    }
    await expect(page.getByRole('region', { name: 'lit in view' })).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Boards' })).toHaveCount(1);
    // Safari drops the role of a list without bullets unless it is written out.
    for (const list of ['#holdups', '#newest']) await expect(page.locator(list)).toHaveAttribute('role', 'list');
  });
});
