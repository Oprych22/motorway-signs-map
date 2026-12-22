import { expect, test, vi } from 'vitest';
import points from '../../src/sources/weather-points.json';
import { checkWeather, weatherSource } from '../../src/sources/weather.ts';

function setup(body: unknown) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body)));
  return { fetch, source: weatherSource({ fetch, sleep: async () => {} }) };
}

const forecasts = points.map(([latitude, longitude]) => ({ latitude, longitude, hourly: {} }));

test('asks for every point in one request', async () => {
  const { fetch, source } = setup(forecasts);
  expect(await source.fetchPages()).toEqual([forecasts]);
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(fetch.mock.calls[0]![0]);
  expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    latitude: points.map(p => p[0]).join(','),
    longitude: points.map(p => p[1]).join(','),
    hourly: 'temperature_2m,precipitation,snowfall,visibility,wind_gusts_10m',
    models: 'ukmo_seamless',
    forecast_hours: '48',
    timezone: 'UTC',
  });
});

test('hands over whatever came, so that it can be kept', async () => {
  expect(await setup('<html>Maintenance</html>').source.fetchPages()).toEqual(['<html>Maintenance</html>']);
  expect(await setup(forecasts.slice(1)).source.fetchPages()).toEqual([forecasts.slice(1)]);
});

test('a forecast for every point passes the check', () => {
  expect(() => checkWeather([forecasts])).not.toThrow();
});

test('refuses a different number of entries than points', () => {
  expect(() => checkWeather([forecasts.slice(1)])).toThrow(`${points.length - 1} entries for ${points.length} points`);
});

test.each([
  ['no hourly forecast', {}],
  ['an hourly that is null', { hourly: null }],
  ['an hourly that is a list', { hourly: [] }],
])('refuses an entry with %s', (_name, bad) => {
  expect(() => checkWeather([[...forecasts.slice(1), bad]])).toThrow(`no hourly forecast for 1 of ${points.length} points`);
});

test('an error body shows its reason, shortened', () => {
  const check = () => checkWeather([{ error: true, reason: `Too many calls ${'x'.repeat(1_000)}` }]);
  expect(check).toThrow(/Too many calls/);
  expect(check).toThrow(expect.objectContaining({ message: expect.stringMatching(/^.{1,299}$/) }));
});

test('an answer that is not json shows its beginning', () => {
  expect(() => checkWeather(['<html>Maintenance</html>'])).toThrow('<html>Maintenance');
});
