import { expect, test } from './test.ts';
import { openList, seeOnMap, visit, type View } from './visit.ts';

/*
 * The A14 is an A road with junction numbers: its signs draw bands and open cards like those of a motorway. The test
 * site has no road tiles here, so all the red is bands.
 */
const J21: View = { zoom: 12, lat: 52.3146, lon: -0.2437 };
const SIGN = 'A14/0709A';
const STRETCH = 'A14/eastbound/J21-J22';
const at = (view: View, stretch?: string): string =>
  `/#map=${view.zoom}/${view.lat}/${view.lon}${stretch ? `&stretch=${encodeURIComponent(stretch)}` : ''}`;

test.beforeEach(({ site }) => site.traffic());

test('a queue on a sign of the A14 is a red band, and its card has the green plate', async ({ page, site }) => {
  site.say({ [SIGN]: ['QUEUE', 'AHEAD'] });
  await visit(page, at(J21, STRETCH));
  await seeOnMap(page, seen => seen.alert > 100, 'a red band on the A14');
  const card = page.locator('#panel');
  await expect(card.locator('h2')).toHaveText('A14 eastbound, J21 to J22');
  await expect(card.locator('h2 .plate')).toHaveCSS('background-color', 'rgb(46, 125, 79)');
  await expect(card.locator('.swatch')).toHaveAttribute('data-trouble', 'queue');
});

test('a closed A14 says to follow the signs and offers no way round', async ({ page, site }) => {
  site.say({ [SIGN]: ['A14 J21-J23', 'CLOSED'], 'A14/0755A': ['A14 J21-J23', 'CLOSED'] });
  await visit(page, at(J21, STRETCH));
  const card = page.locator('#panel');
  await expect(card.locator('.swatch')).toHaveAttribute('data-trouble', 'closed');
  await expect(card).toContainText('Follow the signs on the road.');
  await expect(card.getByRole('button', { name: /way round|route/i })).toHaveCount(0);
});

test('stretches that the open page has no line for do it no harm, as in the minutes after a new road is added', async ({ page }) => {
  await page.route('**/live/traffic.json', async route => {
    const answer = await route.fetch();
    const file = await answer.json() as { stretches: Record<string, unknown>[]; holdUps: Record<string, unknown>[] };
    const id = 'A99/eastbound/J1-J2';
    file.stretches.unshift({ ...file.stretches[0], id });
    file.holdUps.unshift({ ...file.holdUps[0], id, stretches: [id] });
    await route.fulfill({ response: answer, json: file });
  });
  await visit(page, '/');
  await openList(page);
  // The page is a hold-up short of a line for it: named all the same, and a tap must not break anything.
  await page.getByRole('button', { name: /A99 eastbound/ }).click();
  await page.goto('/#map=10/53.2/-2.39');
  await seeOnMap(page, seen => seen.alert > 100, 'the bands of the roads it knows');
});
