/**
 * weather.poll (§11, cron 30 min): fetch a 7-day forecast per user location
 * and upsert `external_facts(kind='weather_forecast')`. Blocker rules read
 * these rows offline (§9.2); a long-offline client just sees stale/absent
 * facts and degrades to "weather unverified".
 *
 * The HTTP fetch is injected so tests never hit the network; the default
 * adapter calls Open-Meteo (the server tier may do IO, unlike core).
 */
import { randomUUID } from 'node:crypto';

import { isNotNull, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { external_facts, user_settings } from '@prisms/db';

import { errorSummary } from '../storable';

import type { JobClock } from './clock';

export interface DailyForecast {
  /** 'YYYY-MM-DD' (local to the location). */
  date: string;
  high_c: number;
  low_c: number;
  /** precipitation probability as a fraction 0–1 (§9.2 weather.precip_prob). */
  precip_prob: number;
  wind_kph: number;
}

/** Injected forecast source. */
export type ForecastFetcher = (lat: number, lon: number) => Promise<DailyForecast[]>;

const WEATHER_KIND = 'weather_forecast';

/** Open-Meteo adapter (default). 7-day daily forecast, no API key. */
export const openMeteoFetcher: ForecastFetcher = async (lat, lon) => {
  // V-11: the place is read out of a jsonb column, whose TypeScript type is only a promise
  const within = (v: unknown, max: number): boolean => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
  if (!within(lat, 90) || !within(lon, 180)) throw new Error('weather location is not a place on Earth');
  const query = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max',
    forecast_days: '7',
    timezone: 'auto',
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  const body = (await res.json()) as {
    daily: {
      time: string[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
      precipitation_probability_max: (number | null)[];
      wind_speed_10m_max: number[];
    };
  };
  const d = body.daily;
  return d.time.map((date, i) => ({
    date,
    high_c: d.temperature_2m_max[i]!,
    low_c: d.temperature_2m_min[i]!,
    precip_prob: (d.precipitation_probability_max[i] ?? 0) / 100,
    wind_kph: d.wind_speed_10m_max[i]!,
  }));
};

/** '<label> ...' → 'label-...': the slug half of the §6.0 weather key. */
export function locationSlug(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'location'
  );
}

export interface WeatherPollResult {
  users: number;
  facts: number;
  /** SEC-6/F9: users whose forecast could not be fetched/stored this cycle. */
  failed: number;
}

export async function runWeatherPoll(
  db: PostgresJsDatabase,
  clock: JobClock,
  fetchForecast: ForecastFetcher = openMeteoFetcher,
): Promise<WeatherPollResult> {
  const now = new Date(clock.now()).toISOString();
  const rows = await db
    .select({ user_id: user_settings.user_id, weather_location: user_settings.weather_location })
    .from(user_settings)
    .where(isNotNull(user_settings.weather_location));

  // Users in the same place share one request; if it fails, it fails for each of them.
  const asked = new Map<string, Promise<DailyForecast[]>>();
  const forecastFor: ForecastFetcher = (lat, lon) => {
    const place = `${lat},${lon}`;
    let forecast = asked.get(place);
    if (forecast === undefined) {
      forecast = (async () => fetchForecast(lat, lon))();
      asked.set(place, forecast);
    }
    return forecast;
  };

  let users = 0;
  let facts = 0;
  let failed = 0;
  for (const row of rows) {
    const loc = row.weather_location;
    if (!loc) continue;
    users += 1;
    // SEC-6/F9: isolate per user. `fetchForecast` is a network call to a third
    // party — a timeout, a rate-limit or one malformed response used to abort
    // the whole cycle, so every user after this one silently got no forecast.
    try {
      facts += await pollOneUser(db, row.user_id, loc, now, forecastFor);
    } catch (error) {
      failed += 1;
      console.error(
        JSON.stringify({
          msg: 'weather.poll failed for one user; continuing',
          job: 'weather.poll',
          user_id: row.user_id,
          error: errorSummary(error),
        }),
      );
    }
  }
  return { users, facts, failed };
}

/** One user's forecast fetch + upsert; returns the number of facts written. */
async function pollOneUser(
  db: PostgresJsDatabase,
  userId: string,
  loc: { lat: number; lon: number; label?: string },
  now: string,
  fetchForecast: ForecastFetcher,
): Promise<number> {
  const slug = locationSlug(loc.label ?? 'location');
  const forecast = await fetchForecast(loc.lat, loc.lon);
  // by key, so a day given twice keeps its last forecast (one statement cannot write a row twice)
  const byKey = new Map(
    forecast.map((day) => {
      const key = `${slug}/${day.date}`;
      const payload = { high_c: day.high_c, low_c: day.low_c, precip_prob: day.precip_prob, wind_kph: day.wind_kph };
      return [key, { id: randomUUID(), user_id: userId, kind: WEATHER_KIND, key, payload, computed_at: now, updated_at: now }];
    }),
  );
  if (byKey.size > 0) {
    await db
      .insert(external_facts)
      .values([...byKey.values()])
      .onConflictDoUpdate({
        target: [external_facts.user_id, external_facts.kind, external_facts.key],
        set: { payload: sql`excluded.payload`, computed_at: now, updated_at: now, deleted_at: null },
      });
  }
  return forecast.length;
}
