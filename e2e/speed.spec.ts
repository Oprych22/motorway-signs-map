import { expect, test, type Page } from './test.ts';
import type { Weather } from '../src/issues/types.ts';
import { afternoon, busyDays, SAID } from './past.ts';
import { issuesWith, stretchLines } from './recording.ts';
import { CI_LIMIT, CI_LIMIT_PLAYING, judge, readResult, type Limit, type Result } from './speed-limit.ts';
import { boardIn, LIT, visit } from './visit.ts';

const RUNS = 3;
const SLOWER = 4;

// Alone, after all the others: playwright.config.ts sees to that.
/** The capture's biggest hold-up, on the measure's path: its bands stay red and every other one is faded. */
const RIPPLE = `#holdup=${encodeURIComponent('M25/anti-clockwise/J8-J7')}`;

/** Bad weather on every third stretch, of every kind in turn, and a flood area: far more than a real night. */
const KINDS: Weather[] = ['snow', 'ice', 'fog', 'gusts', 'rain'];
const crowded = () => issuesWith(new Date(), {
  weather: [...stretchLines.keys()].filter((_, i) => i % 3 === 0).map((id, i) => [id, KINDS[i % KINDS.length]!] as [string, Weather]),
  flooded: ['M1/northbound/J10-J11', 'M1/southbound/J11-J10'],
});

/** The speed check three times, the processor slowed, against a limit for CI. */
async function judged(page: Page, address: string, limit: Limit | null, before: () => void, after: () => Promise<void> = () => Promise.resolve()): Promise<void> {
  const chrome = await page.context().newCDPSession(page);
  await chrome.send('Emulation.setCPUThrottlingRate', { rate: SLOWER });
  const runs: Result[] = [];
  for (let i = 0; i < RUNS; i += 1) {
    before();
    // From another page: to a new place on the same page, the browser would not load it again.
    await page.goto('about:blank');
    await page.goto(address);
    const result = page.getByRole('textbox', { name: 'Results as text' });
    await expect(result).toBeVisible({ timeout: 4 * 60_000 });
    await after();
    runs.push(readResult(await result.inputValue()));
  }
  const inCi = Boolean(process.env['CI']);
  const { verdict, words } = judge(runs, limit, inCi);
  // GitHub shows a line like this above the log, where it is not missed.
  console.log(verdict === 'not judged' ? `::warning title=Speed not judged::${words.replaceAll('\n', '%0A')}` : `Speed: ${words}`);
  test.skip(verdict === 'not judged', words);
  expect(verdict, words).toBe('good');
}

test('no slower than before: the speed check, with bands, closures, symbols, a flood area and a ripple on, the processor slowed 4 times', async ({ page, site }) => {
  test.setTimeout(15 * 60_000);
  site.traffic();
  // Fresh for each run: a file over 20 minutes old is not drawn.
  await judged(page, `/?measure${RIPPLE}`, CI_LIMIT, () => site.issues(crowded()));
});

test('no slower than before while the past plays, 4 pictures a second', async ({ page, site }) => {
  test.setTimeout(15 * 60_000);
  site.history(busyDays(crowded()));
  await judged(page, '/?measure#at=2026-12-15T00:00Z', CI_LIMIT_PLAYING, () => undefined, async () => {
    // Still at it: a history that ended before the check did would flatter the result.
    await expect(page.locator('#timebar .play')).toHaveAttribute('aria-label', 'Pause');
    expect(site.asked.filter(path => path.startsWith('/history/replay/')).length).toBeGreaterThan(1);
  });
});

test('a moment in an hour not loaded yet is there within a second', async ({ page, site }) => {
  site.history(afternoon());
  await visit(page, `/#at=2026-12-15T15:10Z&sign=${encodeURIComponent(LIT)}`);
  await expect(boardIn(page)).toHaveAttribute('aria-label', SAID.before);
  expect(site.asked).not.toContain('/history/replay/2026-12-15/17.json');
  const ms = await page.evaluate(async words => {
    const slider = document.querySelector<HTMLInputElement>('#timebar input[type=range]')!;
    const board = (): string | null | undefined => document.querySelector('#panel canvas[role=img]')?.getAttribute('aria-label');
    const started = performance.now();
    slider.value = String(17.5 * 60);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    while (board() !== words && performance.now() - started < 20_000) await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame); // and drawn
    return performance.now() - started;
  }, SAID.clear);
  console.log(`A new hour within ${Math.round(ms)} ms`);
  expect(ms).toBeLessThan(1000);
});
