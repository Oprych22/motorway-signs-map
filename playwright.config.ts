import { defineConfig } from '@playwright/test';
import { production, SITE_USER, staging } from './infra/config.ts';

/*
 * npm run e2e:container                            the next line in the image of CI: WebKit needs libraries that a laptop may lack
 * npm run e2e                                      builds the page and tests it with saved signs, all on this machine
 * SITE_URL=... SITE_PASSWORD=... npm run e2e       only the tests that suit a real site (@deployed). They only read.
 *                                                  No SITE_PASSWORD for a site that infra/config.ts says is open.
 */
const { CI, SITE_URL, SITE_PASSWORD } = process.env;

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const desktop = { viewport: { width: 1440, height: 900 } };

const visitors = [
  ['chromium-phone', { browserName: 'chromium', ...phone }],
  ['chromium-desktop', { browserName: 'chromium', ...desktop }],
  ['webkit-phone', { browserName: 'webkit', ...phone }],
  ['webkit-desktop', { browserName: 'webkit', ...desktop }],
] as const;

/** Open to everyone, by infra/config.ts. Any other address needs a password, so that a closed site is never mistaken for an open one. */
const isOpen = (address: string): boolean => [staging, production].some(({ site }) => site?.password === false && site.domain === new URL(address).host);

/** The password goes to that site only. Nothing that is kept may hold it, and a trace would: it records every request. */
function realSite(address: string) {
  const url = new URL(address);
  const open = isOpen(address);
  if (!open && !SITE_PASSWORD) throw new Error('SITE_URL also needs SITE_PASSWORD');
  if (url.username || url.password) throw new Error('Give the password in SITE_PASSWORD, not in SITE_URL');
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') throw new Error('SITE_URL must begin with https://');
  return {
    baseURL: url.origin,
    ...(open ? {} : { httpCredentials: { username: SITE_USER, password: SITE_PASSWORD!, origin: url.origin } }),
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  } as const;
}

/*
 * WebKit in Playwright 1.66 sends no login over https when it is tied to an origin: every page answers 401 (found on
 * staging's first run, 2026-12-17; the same on httpbin.org, and with `send: 'always'`). So for WebKit it is not tied.
 * It then answers any server that asks for a password, but the page's content policy lets it ask our site alone, and
 * Chromium keeps the origin. Try the origin again after a Playwright upgrade.
 */
function webkitLogin() {
  return { httpCredentials: { username: SITE_USER, password: SITE_PASSWORD! } };
}

export default defineConfig({
  testDir: 'e2e',
  outputDir: '.local/e2e/results',
  ...(SITE_URL ? { grep: /@deployed/ } : { globalSetup: './e2e/build.ts' }),
  fullyParallel: true,
  forbidOnly: Boolean(CI),
  retries: 0, // a test that fails now and then shows a fault too, in the page or in the test
  workers: CI ? 2 : 3,
  // There is no graphics chip: the processor draws every frame, with several browsers at once.
  timeout: 90_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  use: {
    locale: 'en-GB',
    trace: 'retain-on-failure',
    ...(SITE_URL ? realSite(SITE_URL) : {}),
  },
  projects: [
    ...visitors.map(([name, use]) => ({ name, use: { ...use, ...(SITE_URL && !isOpen(SITE_URL) && use.browserName === 'webkit' && webkitLogin()) }, testIgnore: 'speed.spec.ts' })),
    // After the others and one at a time, or they would slow each other down.
    ...(SITE_URL
      ? []
      : [{ name: 'speed', fullyParallel: false, use: { browserName: 'chromium' as const, ...desktop }, testMatch: 'speed.spec.ts', dependencies: visitors.map(([name]) => name) }]),
  ],
});
