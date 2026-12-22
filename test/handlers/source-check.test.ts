import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const db = mockClient(DynamoDBDocumentClient);
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

beforeEach(() => {
  vi.resetModules();
  db.reset();
  db.on(GetCommand).resolves({});
  vi.stubEnv('ENVIRONMENT', 'production');
  vi.stubEnv('SOURCES_TABLE', 'table');
  vi.stubEnv('SOURCES', 'floods,tfl,holidays');
});
afterEach(() => { vi.unstubAllEnvs(); });

const succeeded = (source: string, okAt: string) =>
  db.on(GetCommand, { TableName: 'table', Key: { pk: source, sk: 'FRESH' } })
    .resolves({ Item: { pk: source, sk: 'FRESH', source, okAt, eventCount: 1 } });
const run = async () => (await import('../../src/handlers/source-check.ts')).handler();

test('names every late source and when it last succeeded', async () => {
  const okAt = minutesAgo(61);
  succeeded('floods', okAt);
  succeeded('tfl', minutesAgo(1));
  await expect(run()).rejects.toThrow(`Late sources: floods (last succeeded ${okAt}), holidays (never succeeded)`);
});

test('is quiet when every source is on time, and only reads', async () => {
  for (const source of ['floods', 'tfl', 'holidays']) succeeded(source, minutesAgo(1));
  await expect(run()).resolves.toBeUndefined();
  expect(db.calls()).toHaveLength(db.commandCalls(GetCommand).length);
});

test('uses the limits of its environment', async () => {
  vi.stubEnv('SOURCES', 'weather');
  succeeded('weather', minutesAgo(200));
  await expect(run()).rejects.toThrow(/weather/);
  vi.resetModules();
  vi.stubEnv('ENVIRONMENT', 'staging');
  await expect(run()).resolves.toBeUndefined();
});

test.each([
  ['SOURCES', 'floods,signs', /SOURCES.*signs/],
  ['ENVIRONMENT', 'test', /ENVIRONMENT.*test/],
])('a wrong %s fails by name', async (name, value, message) => {
  vi.stubEnv(name, value);
  await expect(run()).rejects.toThrow(message);
});
