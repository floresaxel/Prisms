/**
 * The forecast My Day shows, hour by hour and for the days after, and looking up a place
 * by its name. Both come from Open-Meteo, as the daily forecast blocker rules read does
 * (jobs/weather-poll.ts). It has no names for a spot, so the town a device is in comes from
 * Photon (OpenStreetMap's data). Asked for when a page needs it rather than kept in the
 * database: a place picked a moment ago has its weather at once, and nothing syncs.
 *
 * What leaves this server is a spot rounded to about a kilometre, or the words typed to
 * find one: never whose it is. Answers are shared by everyone asking about the same spot
 * and kept for half an hour.
 */
import { z } from 'zod';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const SEARCH_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const TOWN_URL = 'https://photon.komoot.io/reverse';
/** How far a spot in the country may be from the town it is named after. */
const TOWN_KM = 100;
const TIMEOUT_MS = 10_000;
const KEEP_MS = 30 * 60_000;
/** Spots kept at most; the one asked for longest ago goes first. */
const KEEP_MAX = 500;
/** Places one page may ask about at once. */
export const MAX_WEATHER_PLACES = 12;
const FORECAST_DAYS = 6;

export interface HourWeather {
  /** The instant the hour starts, epoch ms. */
  at: number;
  temp_c: number;
  /** Chance of rain, 0 to 100. */
  rain: number;
  wind_kph: number;
  gust_kph: number;
  /** WMO weather code. */
  code: number;
}

export interface DayWeather {
  /** 'YYYY-MM-DD', the place's own day. */
  date: string;
  high_c: number;
  low_c: number;
  rain: number;
  gust_kph: number;
  code: number;
}

export interface PlaceForecast {
  hours: HourWeather[];
  days: DayWeather[];
  /** The place's timezone, an IANA name. */
  timezone?: string | undefined;
}

export interface FoundPlace {
  lat: number;
  lon: number;
  label: string;
  /** What tells it from others of the same name: "Maine, United States". */
  where: string;
  /** Its timezone, an IANA name. */
  timezone?: string | undefined;
}

/** What could be found out about a spot. Either may be missing: the spot is good without. */
export interface SpotFacts {
  town: { label: string; where: string } | null;
  timezone: string | null;
}

export const spotSchema = z.strictObject({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) });
export const weatherRequestSchema = z.strictObject({ places: z.array(spotSchema).min(1).max(MAX_WEATHER_PLACES) });
export const placeSearchSchema = z.strictObject({ q: z.string().trim().min(2).max(100) });
type Spot = z.infer<typeof spotSchema>;

// What the provider answers is checked like anything else from outside. A figure it does
// not have for an hour is null there; the hour is then left out rather than made up.
const numbers = z.array(z.number().nullable()).max(1_000);
const zone = z.string().max(100).optional();
const forecastSchema = z.object({
  utc_offset_seconds: z.number(),
  timezone: zone,
  hourly: z.object({ time: z.array(z.number()).max(1_000), temperature_2m: numbers, precipitation_probability: numbers, wind_speed_10m: numbers, wind_gusts_10m: numbers, weather_code: numbers }),
  daily: z.object({ time: z.array(z.number()).max(40), temperature_2m_max: numbers, temperature_2m_min: numbers, precipitation_probability_max: numbers, wind_gusts_10m_max: numbers, weather_code: numbers }),
});
const searchSchema = z.object({
  results: z
    .array(z.object({ name: z.string(), latitude: z.number(), longitude: z.number(), admin1: z.string().optional(), country: z.string().optional(), timezone: zone }))
    .optional(),
});
const word = z.string().optional();
const townSchema = z.object({
  features: z.array(z.object({ properties: z.object({ type: word, name: word, city: word, state: word, country: word }) })).max(50),
});

/** About a kilometre: near enough for the weather, and not anyone's front door. */
const coarse = (v: number): number => Math.round(v * 100) / 100;

export function readForecast(body: unknown): PlaceForecast {
  const { hourly: h, daily: d, utc_offset_seconds: offset, timezone } = forecastSchema.parse(body);
  const hours = h.time.flatMap((t, i): HourWeather[] => {
    const temp = h.temperature_2m[i];
    const code = h.weather_code[i];
    if (temp == null || code == null) return [];
    return [{ at: t * 1000, temp_c: temp, rain: h.precipitation_probability[i] ?? 0, wind_kph: h.wind_speed_10m[i] ?? 0, gust_kph: h.wind_gusts_10m[i] ?? 0, code }];
  });
  const days = d.time.flatMap((t, i): DayWeather[] => {
    const high = d.temperature_2m_max[i];
    const low = d.temperature_2m_min[i];
    if (high == null || low == null) return [];
    return [{ date: new Date((t + offset) * 1000).toISOString().slice(0, 10), high_c: high, low_c: low, rain: d.precipitation_probability_max[i] ?? 0, gust_kph: d.wind_gusts_10m_max[i] ?? 0, code: d.weather_code[i] ?? 3 }];
  });
  return { hours, days, timezone };
}

const whereText = (label: string, ...parts: (string | undefined)[]): string => parts.filter((x) => x && x !== label).join(', ').slice(0, 200);

export interface WeatherService {
  /** The forecast of each spot, in the order asked; null where it could not be had. */
  forecast: (places: readonly Spot[]) => Promise<(PlaceForecast | null)[]>;
  search: (q: string) => Promise<FoundPlace[]>;
  /** The town a spot is in or near, and its timezone. */
  spot: (spot: Spot) => Promise<SpotFacts>;
}

export function createWeather(options: { fetch?: typeof fetch; now?: () => number; onError?: (error: unknown) => void } = {}): WeatherService {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const kept = new Map<string, { until: number; answer: Promise<PlaceForecast> }>();

  const get = async (url: string, query: Record<string, string>): Promise<unknown> => {
    const res = await doFetch(`${url}?${new URLSearchParams(query)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`open-meteo ${res.status}`);
    return res.json();
  };

  const ask = (spot: Spot): Promise<PlaceForecast> => {
    const lat = coarse(spot.lat);
    const lon = coarse(spot.lon);
    const key = `${lat},${lon}`;
    const had = kept.get(key);
    if (had && had.until > now()) return had.answer;
    const answer = get(FORECAST_URL, {
      latitude: String(lat),
      longitude: String(lon),
      hourly: 'temperature_2m,precipitation_probability,wind_speed_10m,wind_gusts_10m,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_gusts_10m_max',
      forecast_days: String(FORECAST_DAYS),
      timeformat: 'unixtime',
      timezone: 'auto',
    }).then(readForecast);
    kept.delete(key); // so that it counts as the newest
    kept.set(key, { until: now() + KEEP_MS, answer });
    // one that failed is asked for again the next time, not half an hour later
    answer.catch(() => {
      if (kept.get(key)?.answer === answer) kept.delete(key);
    });
    for (const old of kept.keys()) {
      if (kept.size <= KEEP_MAX) break;
      kept.delete(old);
    }
    return answer;
  };

  const missed = (error: unknown): null => {
    options.onError?.(error);
    return null;
  };

  /** The town of the nearest address; out in the country, where that has none, the nearest town. */
  const townOf = async (spot: Spot): Promise<SpotFacts['town']> => {
    const at = { lat: String(coarse(spot.lat)), lon: String(coarse(spot.lon)), lang: 'en', limit: '1' };
    for (const query of [at, { ...at, layer: 'city', radius: String(TOWN_KM) }]) {
      const p = townSchema.parse(await get(TOWN_URL, query)).features[0]?.properties;
      const label = p?.type === 'city' ? p.name : p?.city;
      if (label) return { label: label.slice(0, 200), where: whereText(label, p?.state, p?.country) };
    }
    return null;
  };

  return {
    forecast: (places) =>
      Promise.all(
        places.map((spot) => ask(spot).catch(missed)),
      ),
    spot: async (spot) => {
      // (the forecast is what the page asks for next, and is kept for it)
      const [town, forecast] = await Promise.all([townOf(spot).catch(missed), ask(spot).catch(missed)]);
      return { town, timezone: forecast?.timezone ?? null };
    },
    search: async (q) => {
      const { results = [] } = searchSchema.parse(await get(SEARCH_URL, { name: q, count: '6', language: 'en', format: 'json' }));
      return results.map((r) => ({ lat: coarse(r.latitude), lon: coarse(r.longitude), label: r.name.slice(0, 200), where: whereText(r.name, r.admin1, r.country), timezone: r.timezone }));
    },
  };
}
