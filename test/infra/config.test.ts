import { expect, test } from 'vitest';
import { activeSources, alertEmail, names, NO_CERTIFICATE, production, stacksOf, staging } from '../../infra/config.ts';
import { SOURCE_NAMES } from '../../src/events/registry.ts';

test('production collects the signs, closures, speed limits, floods and bank holidays, and only production reads National Highways', () => {
  expect(production).toEqual({
    name: 'production', source: 'nh', scheduleEnabled: true,
    sources: ['floods', 'holidays', 'closures-planned', 'closures-unplanned', 'speed-limits-planned', 'speed-limits-unplanned'],
    site: expect.anything(), history: true, roadworks: false,
  });
  expect(staging).toMatchObject({ name: 'staging', source: 'replay', scheduleEnabled: true, sources: SOURCE_NAMES, history: true, roadworks: true });
  expect(SOURCE_NAMES).toHaveLength(9);
});

test('closures and speed limits also wait for the signs to be switched on', () => {
  const sources = ['closures-planned', 'closures-unplanned', 'speed-limits-planned', 'speed-limits-unplanned', 'floods'] as const;
  expect(activeSources({ ...production, sources: [...sources], scheduleEnabled: false })).toEqual(['floods']);
  expect(activeSources({ ...production, sources: [...sources], scheduleEnabled: true })).toEqual(sources);
  expect(activeSources({ ...production, sources: ['floods'], scheduleEnabled: true })).toEqual(['floods']);
  expect(activeSources(staging)).toEqual(staging.sources);
});

test.each([
  // Its signs are a recording: never open, so never in a search engine either.
  ['staging', 'behind a password', staging, 'signs-staging.bromputers.co.uk', true],
  ['production', 'open to everyone', production, 'signs.bromputers.co.uk', false],
] as const)('%s has a site %s, with a certificate from us-east-1', (_name, _how, config, domain, password) => {
  expect(config.site).toMatchObject({
    domain, password, certificateArn: expect.stringMatching(/^arn:aws:acm:us-east-1:\d{12}:certificate\//),
  });
  expect(config.site?.certificateArn).not.toBe(NO_CERTIFICATE);
});

test('the site bucket carries the environment and the account', () => {
  expect(NO_CERTIFICATE).toContain(':000000000000:');
  expect(names('staging').siteBucket('123456789012')).toBe('motorway-signs-staging-site-123456789012');
});

test('the stacks of an environment, in the order they are deployed', () => {
  expect(stacksOf(staging)).toEqual(['data', 'site', 'pipeline', 'sources', 'history', 'roadworks'].map(s => `motorway-signs-staging-${s}`));
  expect(stacksOf(production)).toEqual(['data', 'site', 'pipeline', 'sources', 'history'].map(s => `motorway-signs-production-${s}`));
  expect(stacksOf({ ...production, history: false })).not.toContain('motorway-signs-production-history');
  expect(stacksOf({ ...production, roadworks: true })).toContain('motorway-signs-production-roadworks');
  // Without a site there is nowhere to show a history, whatever the switch says.
  expect(stacksOf({ ...production, site: null, roadworks: true })).toEqual(['data', 'pipeline', 'sources'].map(s => `motorway-signs-production-${s}`));
});

test('the alert address comes from ALERT_EMAIL', () => {
  expect(alertEmail({ ALERT_EMAIL: 'a@example.com' })).toBe('a@example.com');
  expect(() => alertEmail({})).toThrow(/ALERT_EMAIL/);
  expect(() => alertEmail({ ALERT_EMAIL: '' })).toThrow(/ALERT_EMAIL/);
});

test('staging has an address for Street Manager, whose form refuses the one Amazon gives', () => {
  expect(staging.site!.roadworksReceiver).toMatch(/^[a-z0-9]+\.lambda-url\.eu-north-1\.on\.aws$/);
});

test('production has none until its roadworks are switched on', () => {
  expect(production.site!.roadworksReceiver).toBeUndefined();
});
