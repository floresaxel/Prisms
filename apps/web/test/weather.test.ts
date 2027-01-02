/** How My Day says the weather (src/weather.ts). */
import { describe, expect, it } from 'vitest';

import { degrees, skyOf, speed, speedUnit, spotKey, stretches, usesFahrenheit, weatherAt, weatherOver, weatherText, type HourWeather, type PlaceForecast } from '../src/weather';

const H = 3_600_000;
const T0 = Date.parse('2027-01-05T12:00:00Z');
const metric = { us: false, windy: 60 };
const us = { us: true, windy: 60 };
const hour = (i: number, temp: number, rain: number, gust: number, code = 3): HourWeather => ({ at: T0 + i * H, temp_c: temp, rain, wind_kph: gust / 2, gust_kph: gust, code });
const f: PlaceForecast = { hours: [hour(0, 9, 10, 30, 0), hour(1, 9, 35, 42), hour(2, 8, 65, 48, 61), hour(3, 7, 85, 68, 63), hour(4, 7, 20, 74), hour(5, 6, 55, 30, 61)], days: [] };

describe('the weather', () => {
  it('has five skies for the codes there are', () => {
    expect([0, 1, 2, 3, 45, 61, 80, 95, 71, 86].map(skyOf)).toEqual(['sun', 'sun', 'partly', 'cloud', 'cloud', 'rain', 'rain', 'rain', 'snow', 'snow']);
  });
  it('is the hour’s own, and nothing outside the forecast', () => {
    expect(weatherAt(f, T0 + 30 * 60_000, metric)).toMatchObject({ temp: 9, sky: 'sun', rainy: false, windy: false });
    expect(weatherAt(f, T0 + 3 * H, metric)).toMatchObject({ rainy: true, windy: true });
    expect(weatherAt(f, T0 - 1, metric)).toBeNull();
    expect(weatherAt(f, T0 + 6 * H, metric)).toBeNull();
    expect(weatherAt(null, T0, metric)).toBeNull();
  });
  it('of a stretch is its start’s temperature, and its worst rain and gusts', () => {
    expect(weatherOver(f, T0 + H, T0 + 3.5 * H, metric)).toEqual({ temp: 9, rain: 85, gust: 68, sky: 'rain', rainy: true, windy: true });
    // five minutes into the next hour is not in it
    expect(weatherOver(f, T0 + H, T0 + 2 * H + 5 * 60_000, metric)).toMatchObject({ rain: 35, rainy: false, sky: 'cloud' });
  });
  it('runs the hours with rain together, and those with strong wind by the speed picked', () => {
    const at = (from: number, to: number) => ({ from: T0 + from * H, to: T0 + to * H });
    expect(stretches(f, T0, T0 + 6 * H, metric, (w) => w.rainy)).toEqual([at(2, 4), at(5, 6)]);
    expect(stretches(f, T0, T0 + 5 * H, metric, (w) => w.rainy)).toEqual([at(2, 4)]);
    expect(stretches(f, T0, T0 + 6 * H, metric, (w) => w.windy)).toEqual([at(3, 5)]);
    expect(stretches(f, T0, T0 + 6 * H, { ...metric, windy: 70 }, (w) => w.windy)).toEqual([at(4, 5)]);
  });
  it('is said in the units of the device', () => {
    expect([degrees(7, metric), degrees(7, us), degrees(-0.2, metric)]).toEqual(['7°', '45°', '0°']);
    expect([speed(68, metric), speedUnit(metric), speed(68, us), speedUnit(us)]).toEqual(['68', 'km/h', '42', 'mph']);
    expect(weatherText(weatherAt(f, T0 + 3 * H, metric)!, metric)).toBe('7°, rain 85%, gusts 68 km/h');
    expect(weatherText(weatherAt(f, T0, metric)!, us)).toBe('48°, dry');
    expect([usesFahrenheit('en-US'), usesFahrenheit('en-GB'), usesFahrenheit(undefined)]).toEqual([true, false, false]);
  });
  it('is one forecast for two places in the same town', () => {
    expect(spotKey({ lat: 45.6793, lon: -111.0429 })).toBe(spotKey({ lat: 45.6812, lon: -111.0401 }));
  });
});
