import { at } from '../shape.ts';
import { ShapeError } from '../signs/parse.ts';
import type { Hour, Weather, WeatherPoint } from './types.ts';

const MPH_PER_KMH = 0.621371;

export const WEATHER_WORDS: Record<Weather, string> = {
  snow: 'Snow', ice: 'Ice risk', fog: 'Fog', gusts: 'Strong gusts', rain: 'Heavy rain',
};

const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * Open-Meteo's answer (one entry per weather point, in the order asked) as hours in UTC. Its hours are wall-clock
 * time in the zone it was asked for (UTC today), so `utc_offset_seconds` is taken off. A value that is not a number
 * (Open-Meteo sends null for a missing reading) is no reading.
 */
export function readWeather(pages: unknown[]): WeatherPoint[] {
  const entries = pages[0];
  if (!Array.isArray(entries)) throw new ShapeError('The weather answer is not a list of points');
  return (entries as unknown[]).map((entry, i): WeatherPoint => {
    const hourly = at(entry, 'hourly');
    const times = at(hourly, 'time');
    const lat = numberOrNull(at(entry, 'latitude'));
    const lon = numberOrNull(at(entry, 'longitude'));
    if (!Array.isArray(times) || lat === null || lon === null) {
      throw new ShapeError(`Weather point ${i + 1} has no position or no hourly times`);
    }
    const offsetMs = (numberOrNull(at(entry, 'utc_offset_seconds')) ?? 0) * 1000;
    const series = (name: string) => (j: number) => numberOrNull(at(hourly, name, j));
    const temp = series('temperature_2m');
    const rain = series('precipitation');
    const snow = series('snowfall');
    const visibility = series('visibility');
    const gusts = series('wind_gusts_10m');
    return {
      lat, lon,
      hours: (times as unknown[]).map((time, j): Hour => {
        const local = Date.parse(`${String(time)}Z`);
        if (Number.isNaN(local)) throw new ShapeError(`Weather point ${i + 1} has a time that is not one: ${String(time)}`);
        const kmh = gusts(j);
        return {
          at: new Date(local - offsetMs).toISOString(),
          gustMph: kmh === null ? null : kmh * MPH_PER_KMH,
          visibilityM: visibility(j), snowCm: snow(j), rainMm: rain(j), tempC: temp(j),
        };
      }),
    };
  });
}

/** 0.10 -> '0.1', 5 -> '5' */
const short = (n: number) => String(Math.round(n * 10) / 10);

/**
 * The worst bad weather in one hour, with its value for the card; null when fine. Fixed numbers with no history
 * behind them (spec 5.5); stage 5 learns what really slows traffic.
 */
export function badWeather(h: Hour): { weather: Weather; value: string } | null {
  if (h.snowCm !== null && h.snowCm > 0) return { weather: 'snow', value: `${short(h.snowCm)} cm` };
  if (h.tempC !== null && h.tempC <= 0 && h.rainMm !== null && h.rainMm > 0) {
    return { weather: 'ice', value: `${Math.round(h.tempC)} °C` };
  }
  if (h.visibilityM !== null && h.visibilityM < 200) return { weather: 'fog', value: `${Math.round(h.visibilityM)} m` };
  if (h.gustMph !== null && h.gustMph >= 50) return { weather: 'gusts', value: `${Math.floor(h.gustMph)} mph` };
  if (h.rainMm !== null && h.rainMm >= 4) return { weather: 'rain', value: `${short(h.rainMm)} mm an hour` };
  return null;
}
