import type { PlaywrightTestConfig } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function config(env: Record<string, string>): Promise<PlaywrightTestConfig> {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return ((await import('../../playwright.config.ts'))).default;
}

const REAL = { SITE_URL: 'https://signs-staging.example.com/', SITE_PASSWORD: 'secret words' };

beforeEach(() => {
  vi.resetModules();
  for (const name of ['CI', 'SITE_URL', 'SITE_PASSWORD']) vi.stubEnv(name, undefined);
});
afterEach(() => void vi.unstubAllEnvs());

describe('the browser tests on a real site', () => {
  it('are only those marked for it', async () => {
    const { grep, globalSetup, projects } = await config(REAL);
    expect(grep).toEqual(/@deployed/);
    expect(globalSetup).toBeUndefined();
    expect(projects!.map(({ name }) => name)).not.toContain('speed');
  });

  it('give the password to that site alone, and leave nothing behind that holds it', async () => {
    const { use, reporter } = await config({ ...REAL, CI: 'true' });
    expect(use!.httpCredentials).toEqual({ username: 'signs', password: 'secret words', origin: 'https://signs-staging.example.com' });
    expect(use).toMatchObject({ trace: 'off', screenshot: 'off', video: 'off' });
    expect(reporter).toEqual([['list']]);
  });

  it('give WebKit the login without the origin, which it does not match over https', async () => {
    const { use, projects } = await config(REAL);
    for (const project of projects!) {
      // As Playwright does: a project's option replaces the whole of the shared one.
      const credentials = project.use?.httpCredentials ?? use!.httpCredentials;
      const webkit = project.use?.browserName === 'webkit';
      expect(credentials).toEqual({
        username: 'signs', password: 'secret words', ...(webkit ? {} : { origin: 'https://signs-staging.example.com' }),
      });
    }
    expect(projects!.filter(project => project.use?.browserName === 'webkit')).toHaveLength(2);
  });

  it('need no password for a site that infra/config.ts opens to everyone, and send none there', async () => {
    for (const password of ['', 'left over']) {
      vi.resetModules();
      const { grep, use, projects } = await config({ SITE_URL: 'https://signs.bromputers.co.uk', SITE_PASSWORD: password });
      expect(grep).toEqual(/@deployed/);
      expect(use).toMatchObject({ baseURL: 'https://signs.bromputers.co.uk', trace: 'off' });
      expect([use, ...projects!.map(project => project.use)].every(one => one?.httpCredentials === undefined)).toBe(true);
    }
  });

  it.each([
    ['on staging without its password', { SITE_URL: 'https://signs-staging.bromputers.co.uk', SITE_PASSWORD: '' }, 'SITE_PASSWORD'],
    ['without a password', { ...REAL, SITE_PASSWORD: '' }, 'SITE_PASSWORD'],
    ['with the password in the address', { ...REAL, SITE_URL: 'https://signs:pw@example.com' }, 'not in SITE_URL'],
    ['over plain http', { ...REAL, SITE_URL: 'http://example.com' }, 'https'],
  ])('do not start %s', async (_how, env, words) => {
    await expect(config(env)).rejects.toThrow(words);
  });
});

describe('the browser tests on this machine', () => {
  it('build the page, keep a recording of what fails, and never try twice', async () => {
    const { globalSetup, use, retries, grep, projects } = await config({});
    expect(globalSetup).toBe('./e2e/build.ts');
    expect(use!.trace).toBe('retain-on-failure');
    expect(use!.httpCredentials).toBeUndefined();
    expect(projects!.every(project => project.use?.httpCredentials === undefined)).toBe(true);
    expect(retries).toBe(0);
    expect(grep).toBeUndefined();
  });

  it('measure the speed after all the others', async () => {
    const { projects } = await config({});
    const speed = projects!.find(({ name }) => name === 'speed')!;
    expect(speed.dependencies).toEqual(projects!.filter(project => project !== speed).map(({ name }) => name));
  });
});
