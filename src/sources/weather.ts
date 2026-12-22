import { at, text } from '../shape.ts';
import { httpSource } from './http.ts';
import type { SnapshotSource } from './source.ts';
// Made by scripts/pick-weather-points.ts.
import points from './weather-points.json' with { type: 'json' };

const url = new URL('https://api.open-meteo.com/v1/forecast');
url.search = new URLSearchParams({
  latitude: points.map(([lat]) => lat).join(','),
  longitude: points.map(([, lon]) => lon).join(','),
  hourly: 'temperature_2m,precipitation,snowfall,visibility,wind_gusts_10m',
  models: 'ukmo_seamless',
  forecast_hours: '48',
  timezone: 'UTC',
}).toString();

/** What came instead of the forecasts, short enough for a log line. */
function describe(page: unknown): string {
  if (Array.isArray(page)) return `${page.length} entries`;
  return (text(at(page, 'reason')) ?? JSON.stringify(page)).slice(0, 200);
}

/** The next 48 hours at every weather point, in one request. */
export function weatherSource(o: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): SnapshotSource {
  return httpSource({ ...o, url: url.href, as: 'json' });
}

/**
 * The answer has no parser, so its shape is checked here: one entry per point, each with an `hourly`
 * object. The values are not looked at. This is apart from the request so that an odd answer is kept
 * before it is refused: a past forecast cannot be asked for again.
 */
export function checkWeather(pages: unknown[]): void {
  const page = pages[0];
  if (!Array.isArray(page) || page.length !== points.length) {
    throw new Error(`Open-Meteo gave ${describe(page)} for ${points.length} points`);
  }
  const without = page.filter(entry => {
    const hourly = at(entry, 'hourly');
    return hourly === null || typeof hourly !== 'object' || Array.isArray(hourly);
  }).length;
  if (without > 0) throw new Error(`Open-Meteo gave no hourly forecast for ${without} of ${points.length} points`);
}
