import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import type { Hour } from '../../src/issues/types.ts';
import { badWeather, readWeather, WEATHER_WORDS } from '../../src/issues/weather.ts';
import { ShapeError } from '../../src/signs/parse.ts';
import points from '../../src/sources/weather-points.json' with { type: 'json' };

const capture = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/weather.json.gz', import.meta.url))).toString('utf8')) as {
  fetchedAt: string; pages: unknown[];
};

const fine: Hour = { at: '2026-12-17T22:00:00.000Z', gustMph: null, visibilityM: null, snowCm: null, rainMm: null, tempC: null };
const hour = (over: Partial<Hour>): Hour => ({ ...fine, ...over });

/** One made-up point of Open-Meteo's answer, one hour long. */
const answer = (hourly: Record<string, unknown[]>) => [[{
  latitude: 52, longitude: -1, utc_offset_seconds: 0,
  hourly: { time: ['2026-12-17T22:00'], temperature_2m: [5], precipitation: [0], snowfall: [0], visibility: [20_000], wind_gusts_10m: [10], ...hourly },
}]];

describe('readWeather', () => {
  test('the real answer gives every point, 48 hours each, in UTC', () => {
    const read = readWeather(capture.pages);
    expect(read).toHaveLength(points.length);
    expect(read.every(p => p.hours.length === 48)).toBe(true);
    expect(read[0]!.hours[0]!.at).toBe('2026-12-17T18:00:00.000Z');
    expect(read[0]!.lat).toBeCloseTo(50.37, 1);
  });

  test('gusts come in km/h and are kept in mph: 81 km/h is 50 mph', () => {
    const [point] = readWeather(answer({ wind_gusts_10m: [81] }));
    expect(point!.hours[0]!.gustMph).toBeCloseTo(50.33, 2);
    expect(badWeather(point!.hours[0]!)).toEqual({ weather: 'gusts', value: '50 mph' });
  });

  test('a null is no reading, never 0 °C or 0 m', () => {
    const [point] = readWeather(answer({ temperature_2m: [null], visibility: [null], precipitation: [null], snowfall: [null], wind_gusts_10m: [null] }));
    expect(point!.hours[0]).toEqual(fine);
    expect(badWeather(point!.hours[0]!)).toBeNull();
  });

  test('an hour in another zone is turned into UTC', () => {
    const shifted = [[{ ...(answer({})[0]![0] as object), utc_offset_seconds: 3600 }]];
    expect(readWeather(shifted)[0]!.hours[0]!.at).toBe('2026-12-17T21:00:00.000Z');
  });

  test.each<[string, unknown[]]>([
    ['no list', [{ reason: 'Oops' }]],
    ['a point without hourly', [[{ latitude: 52, longitude: -1 }]]],
    ['a point without times', [[{ latitude: 52, longitude: -1, hourly: {} }]]],
  ])('%s is a ShapeError', (_name, pages) => {
    expect(() => readWeather(pages)).toThrow(ShapeError);
  });
});

describe('badWeather', () => {
  test.each<[string, Partial<Hour>, ReturnType<typeof badWeather>]>([
    ['gusts of 55 mph', { gustMph: 55 }, { weather: 'gusts', value: '55 mph' }],
    ['gusts of 49 mph', { gustMph: 49 }, null],
    ['visibility of 150 m', { visibilityM: 150 }, { weather: 'fog', value: '150 m' }],
    ['visibility of 200 m', { visibilityM: 200 }, null],
    ['snow with gusts', { snowCm: 0.1, gustMph: 60 }, { weather: 'snow', value: '0.1 cm' }],
    ['frost with rain', { tempC: -1, rainMm: 0.2 }, { weather: 'ice', value: '-1 °C' }],
    ['frost, dry', { tempC: -1, rainMm: 0 }, null],
    ['heavy rain, no temperature', { tempC: null, rainMm: 5 }, { weather: 'rain', value: '5 mm an hour' }],
    ['4 mm of rain', { rainMm: 4 }, { weather: 'rain', value: '4 mm an hour' }],
    ['3.9 mm of rain', { rainMm: 3.9 }, null],
    ['fog with gusts', { visibilityM: 100, gustMph: 70 }, { weather: 'fog', value: '100 m' }],
    ['ice with fog', { tempC: 0, rainMm: 1, visibilityM: 100 }, { weather: 'ice', value: '0 °C' }],
    ['nothing at all', {}, null],
  ])('%s', (_name, over, expected) => {
    expect(badWeather(hour(over))).toEqual(expected);
  });

  test('every kind has words', () => {
    expect(WEATHER_WORDS).toEqual({ snow: 'Snow', ice: 'Ice risk', fog: 'Fog', gusts: 'Strong gusts', rain: 'Heavy rain' });
  });
});
