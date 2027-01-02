/** The forecast My Day asks for (src/weather.ts): what is read of it, how long it is kept, and what leaves the server. */
import { describe, expect, it, vi } from 'vitest';

import { createWeather, MAX_WEATHER_PLACES, placeSearchSchema, readForecast, weatherRequestSchema } from '../src/weather';

const body = (over: object = {}) => ({
  utc_offset_seconds: -7 * 3600,
  timezone: 'America/Denver',
  hourly: { time: [1799132400, 1799136000], temperature_2m: [7.4, null], precipitation_probability: [85, 90], wind_speed_10m: [34, 42], wind_gusts_10m: [54.2, 68], weather_code: [61, 61] },
  // midnight in the place itself: 07:00 UTC
  daily: { time: [1799132400], temperature_2m_max: [9], temperature_2m_min: [-2], precipitation_probability_max: [90], wind_gusts_10m_max: [74], weather_code: [63] },
  ...over,
});
const answers = (json: () => unknown, ok = true) => vi.fn(async (url: string) => ({ url, ok, status: ok ? 200 : 503, json: async () => json() }) as Response);
const weatherWith = (doFetch: ReturnType<typeof answers>, now = () => 0) => createWeather({ fetch: doFetch as unknown as typeof fetch, now });
const spot = { lat: 45.6793, lon: -111.0429 };

describe('a forecast', () => {
  it('has the hours as instants, and the days as the place’s own; an hour with no figures is left out', () => {
    const f = readForecast(body());
    expect(f.hours).toEqual([{ at: 1799132400000, temp_c: 7.4, rain: 85, wind_kph: 34, gust_kph: 54.2, code: 61 }]);
    expect(f.days).toEqual([{ date: new Date((1799132400 - 7 * 3600) * 1000).toISOString().slice(0, 10), high_c: 9, low_c: -2, rain: 90, gust_kph: 74, code: 63 }]);
    expect(f.timezone).toBe('America/Denver');
    expect(() => readForecast({ hourly: 'gone' })).toThrow();
  });

  it('asks about a spot to the nearest kilometre, once for everyone, for half an hour', async () => {
    const doFetch = answers(body);
    let now = 0;
    const weather = weatherWith(doFetch, () => now);
    await Promise.all([weather.forecast([spot, { lat: 45.6801, lon: -111.0401 }]), weather.forecast([spot])]);
    expect(doFetch).toHaveBeenCalledTimes(1);
    const url = new URL(doFetch.mock.calls[0]![0]);
    expect([url.searchParams.get('latitude'), url.searchParams.get('longitude')]).toEqual(['45.68', '-111.04']);
    now = 29 * 60_000;
    await weather.forecast([spot]);
    expect(doFetch).toHaveBeenCalledTimes(1);
    now = 31 * 60_000;
    await weather.forecast([spot]);
    expect(doFetch).toHaveBeenCalledTimes(2);
  });

  it('that cannot be had is null for that place only, and is asked for again the next time', async () => {
    let down = true;
    const doFetch = vi.fn(async (url: string) => ({ ok: !(down && url.includes('latitude=10&')), status: 503, json: async () => body() }) as Response);
    const errors: unknown[] = [];
    const weather = createWeather({ fetch: doFetch as unknown as typeof fetch, now: () => 0, onError: (e) => errors.push(e) });
    const [there, here] = await weather.forecast([{ lat: 10, lon: 20 }, spot]);
    expect(there).toBeNull();
    expect(here!.hours).toHaveLength(1);
    expect(errors).toHaveLength(1);
    down = false;
    expect((await weather.forecast([{ lat: 10, lon: 20 }]))[0]).not.toBeNull();
  });
});

describe('a place', () => {
  it('is found with what tells it from others of its name', async () => {
    const weather = weatherWith(answers(() => ({ results: [{ name: 'Portland', latitude: 45.52345, longitude: -122.67621, admin1: 'Oregon', country: 'United States', timezone: 'America/Los_Angeles' }, { name: 'Singapore', latitude: 1.28967, longitude: 103.85007, country: 'Singapore' }] })));
    expect(await weather.search('port')).toEqual([
      { lat: 45.52, lon: -122.68, label: 'Portland', where: 'Oregon, United States', timezone: 'America/Los_Angeles' },
      { lat: 1.29, lon: 103.85, label: 'Singapore', where: '' },
    ]);
    expect(await weatherWith(answers(() => ({}))).search('zzz')).toEqual([]);
    await expect(weatherWith(answers(() => ({}), false)).search('port')).rejects.toThrow('503');
  });

  describe('from a spot', () => {
    const near = (properties: object | null) => ({ features: properties ? [{ properties }] : [] });
    /** Photon answers `address` to the first question and `town` to the one for towns only. */
    const spotWith = (address: object | null, town: object | null = null, down: 'photon' | 'open-meteo' | null = null) => {
      const errors: unknown[] = [];
      const doFetch = vi.fn(async (url: string) => {
        const photon = url.includes('photon');
        return { ok: down !== (photon ? 'photon' : 'open-meteo'), status: 503, json: async () => (photon ? near(url.includes('layer=city') ? town : address) : body()) } as Response;
      });
      return { doFetch, errors, weather: createWeather({ fetch: doFetch as unknown as typeof fetch, now: () => 0, onError: (e) => errors.push(e) }) };
    };
    const TOWN = { type: 'city', name: 'Bozeman', state: 'Montana', country: 'United States' };

    it('is the town of the nearest address, with its timezone, asked about to the nearest kilometre', async () => {
      const { weather, doFetch } = spotWith({ type: 'house', name: 'A shop', city: 'Bozeman', state: 'Montana', country: 'United States' });
      expect(await weather.spot(spot)).toEqual({ town: { label: 'Bozeman', where: 'Montana, United States' }, timezone: 'America/Denver' });
      const asked = doFetch.mock.calls.map(([url]) => new URL(url)).filter((u) => u.hostname.includes('photon'));
      expect(asked.map((u) => [u.searchParams.get('lat'), u.searchParams.get('lon')])).toEqual([['45.68', '-111.04']]);
      // the forecast came with it, and is not fetched again
      const calls = doFetch.mock.calls.length;
      await weather.forecast([spot]);
      expect(doFetch).toHaveBeenCalledTimes(calls);
    });

    it('is the nearest town where the address has none, and nothing at sea', async () => {
      expect((await spotWith({ type: 'other', name: 'A beach' }, TOWN).weather.spot(spot)).town).toEqual({ label: 'Bozeman', where: 'Montana, United States' });
      expect((await spotWith(null).weather.spot(spot)).town).toBeNull();
    });

    it('says what it can when one of the two is down', async () => {
      const noTown = spotWith(TOWN, TOWN, 'photon');
      expect(await noTown.weather.spot(spot)).toEqual({ town: null, timezone: 'America/Denver' });
      expect(noTown.errors).toHaveLength(1);
      expect(await spotWith(TOWN, TOWN, 'open-meteo').weather.spot(spot)).toEqual({ town: { label: 'Bozeman', where: 'Montana, United States' }, timezone: null });
    });
  });

  it('asked about has to be on Earth, and there is an end to how many', () => {
    expect(weatherRequestSchema.safeParse({ places: [spot] }).success).toBe(true);
    for (const places of [[], [{ lat: 91, lon: 0 }], [{ lat: 0, lon: '5' }], [{ ...spot, label: 'x' }], Array.from({ length: MAX_WEATHER_PLACES + 1 }, () => spot)]) expect(weatherRequestSchema.safeParse({ places }).success).toBe(false);
    expect(placeSearchSchema.safeParse({ q: ' a ' }).success).toBe(false);
    expect(placeSearchSchema.parse({ q: ' Mill Lane ' })).toEqual({ q: 'Mill Lane' });
  });
});
