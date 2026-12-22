import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { production, stacksOf, staging } from '../../infra/config.ts';

const read = (file: string) => readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');
const steps = (file: string) => read(file).split(/\n {6}- /).slice(1);
const step = (file: string, name: string) => steps(file).find(s => s.startsWith(`name: ${name}\n`)) ?? '';
const job = (name: string) => new RegExp(`\\n  ${name}:\\n(?: {4}.*\\n|\\n)+`).exec(`${read('ci.yml')}\n`)?.[0] ?? '';

describe.each([
  ['ci.yml', staging],
  ['deploy-production.yml', production],
])('%s', (file, config) => {
  test('takes its stacks from infra/config.ts', () => {
    expect(read(file)).not.toMatch(/motorway-signs-(staging|production)-/);
    const script = step(file, 'Stacks').split('run: |\n')[1]!;
    const GITHUB_ENV = join(mkdtempSync(join(tmpdir(), 'workflow-')), 'env');
    const run = spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8', env: { ...process.env, GITHUB_ENV } });
    expect(run.stderr).toBe('');
    const site = file === 'deploy-production.yml' ? `SITE=${config.site ? 'yes' : 'no'}\n` : '';
    expect(readFileSync(GITHUB_ENV, 'utf8')).toBe(`STACKS=${stacksOf(config).join(' ')}\n${site}`);
  });

  test('stops when the config cannot be read', () => {
    const script = `npx() { return 1; }\n${step(file, 'Stacks').split('run: |\n')[1]!}`;
    expect(spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, GITHUB_ENV: '/dev/null' } }).status).not.toBe(0);
  });
});

test('staging gets its stacks, then the page, then the smoke test, then the browser tests', () => {
  const names = steps('ci.yml').map(s => /^name: (.*)/.exec(s)?.[1]).filter(Boolean);
  expect(names).toEqual(['Browser tests', 'What went wrong', 'Stacks', 'Diff', 'Deploy', 'Page', 'Smoke test', 'Address', 'Browser tests on staging']);
  expect(step('ci.yml', 'Page')).toContain('run: scripts/deploy-site.sh staging');
});

test('one push to master at a time, from its deploy to the end of its browser tests on staging', () => {
  expect(read('ci.yml')).toMatch(
    /\nconcurrency:\n {2}group: \$\{\{ github\.event_name == 'push' && 'staging' \|\| format\('pull-request-\{0\}', github\.run_id\) \}\}\n {2}cancel-in-progress: false\n/,
  );
});

test('nothing goes to staging before both kinds of tests have passed', () => {
  expect(job('deploy-staging')).toContain('needs: [check, browser]');
  expect(job('browser-staging')).toContain('needs: deploy-staging');
});

test('only two steps know the password of staging, and nothing is kept of what they did', () => {
  const knowing = [step('ci.yml', 'Smoke test'), step('ci.yml', 'Browser tests on staging')];
  expect(steps('ci.yml').filter(s => s.includes('SITE_PASSWORD'))).toEqual(knowing);
  for (const s of knowing) expect(s).toContain('SITE_PASSWORD: ${{ secrets.STAGING_SITE_PASSWORD }}');
  expect(job('browser-staging')).not.toMatch(/upload-artifact|id-token/);
  expect(job('browser')).not.toMatch(/secrets\.|id-token/);
});

test('the browser tests run on the address in infra/config.ts', () => {
  const script = step('ci.yml', 'Address').split('run: |\n')[1]!;
  const GITHUB_ENV = join(mkdtempSync(join(tmpdir(), 'workflow-')), 'env');
  const run = spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8', env: { ...process.env, GITHUB_ENV } });
  expect(run.stderr).toBe('');
  expect(readFileSync(GITHUB_ENV, 'utf8')).toBe(`SITE_URL=https://${staging.site?.domain}\n`);
});

test('the browsers are those of the installed Playwright, in an image pinned by its content', () => {
  const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')) as { packages: Record<string, { version: string }> };
  const { version } = lock.packages['node_modules/@playwright/test']!;
  const images = [...read('ci.yml').matchAll(/image: (\S+)/g)].map(([, image]) => image);
  expect(images).toHaveLength(2);
  expect(new Set(images).size).toBe(1);
  expect(images[0]).toMatch(new RegExp(`^mcr\\.microsoft\\.com/playwright:v${version}-noble@sha256:[0-9a-f]{64}$`));
});

test('production puts up the page only when infra/config.ts gives it a site, and only the smoke test knows its password', () => {
  const names = steps('deploy-production.yml').map(s => /^name: (.*)/.exec(s)?.[1]).filter(Boolean);
  expect(names.slice(-5)).toEqual(['Stacks', 'Diff', 'Deploy', 'Page', 'Smoke test']);
  expect(step('deploy-production.yml', 'Page')).toContain("if: env.SITE == 'yes'\n");
  expect(step('deploy-production.yml', 'Page')).toContain('run: scripts/deploy-site.sh production');
  // Its own secret, never staging's; empty once launch opens the site to everyone.
  expect(step('deploy-production.yml', 'Smoke test')).toContain('SITE_PASSWORD: ${{ secrets.PRODUCTION_SITE_PASSWORD }}\n');
  expect(read('deploy-production.yml').match(/SITE_PASSWORD/g)).toHaveLength(2);
  expect(read('deploy-production.yml')).not.toContain('STAGING_SITE_PASSWORD');
});
