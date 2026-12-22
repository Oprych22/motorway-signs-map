import { test as base, expect, type Page } from '@playwright/test';
import { hasPicture } from './look.ts';
import { Site } from './site.ts';

interface Fixtures {
  /** The website that this test alone talks to. Not for `@deployed` tests, which also run on the real one. */
  site: Site;
  /** Checked after every test: what the content policy refused, and errors that nobody caught. */
  faults: string[];
}

const deployed = process.env['SITE_URL'];

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads from here which fixtures are asked for
  site: async ({}, use) => {
    if (deployed) throw new Error('This test has a website of its own, so it cannot be @deployed');
    const site = await Site.start();
    await use(site);
    await site.stop();
  },
  ...(deployed ? {} : { baseURL: async ({ site }: { site: Site }, use: (url: string) => Promise<void>) => use(site.url) }),
  faults: [
    async ({ context, browserName }, use) => {
      const faults: string[] = [];
      // In WebKit, Playwright itself puts a style in the page for every picture, and the policy refuses that too.
      // "a whole visit" in map.spec.ts takes none, so a style of the page's own does not get away with it.
      const playwrights = (what: string, page: Page | null | undefined): boolean =>
        browserName === 'webkit' && Boolean(page && hasPicture(page)) && /^style-src-elem inline$|apply a stylesheet/.test(what);
      await context.exposeBinding('policyRefused', ({ page }, what: string) => {
        if (!playwrights(what, page)) faults.push(`Content policy: ${what}`);
      });
      await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', event => {
          (window as unknown as { policyRefused(what: string): void }).policyRefused(`${event.violatedDirective} ${event.blockedURI}`);
        });
      });
      context.on('weberror', error => faults.push(`Uncaught: ${error.error().message}`));
      // What is refused in the map engine's worker does not reach the document.
      context.on('console', message => {
        if (/content.security.policy/i.test(message.text()) && !playwrights(message.text(), message.page())) faults.push(message.text());
      });
      await use(faults);
      expect(faults).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect, type Page };
