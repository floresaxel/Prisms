/**
 * The forecast of some places, fetched through Prisms' own server and kept on this device,
 * so that it is there at once the next time and still there offline. Asked for again after
 * half an hour, when the page is looked at. And how each device wants it said: units, and
 * what counts as strong wind.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';

import type { Place } from '@prisms/core';
import { onAccountCleared } from '@prisms/ui/model/account-state';

import { config } from '../config';
import { spotKey, usesFahrenheit, WINDY, type PlaceForecast, type WeatherPrefs } from '../weather';

/** Where someone goes belongs to their account: cleared as they sign out (account-state.ts). */
const KEY = 'prisms.weather';
const PREFS_KEY = 'prisms.weather_prefs';
const FRESH_MS = 30 * 60_000;
/** After a failure, and not sooner. */
const RETRY_MS = 5 * 60_000;
/** A forecast this old says nothing about today. */
const STALE_MS = 2 * 86_400_000;
/** As many as the server answers at once. */
const ASK_MAX = 12;

interface Kept {
  at: number;
  forecast: PlaceForecast;
}

// ── what is kept ──

let kept: ReadonlyMap<string, Kept> | null = null;
const tried = new Map<string, number>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of [...listeners]) l();
};
const watch = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

function read(): ReadonlyMap<string, Kept> {
  if (kept) return kept;
  let stored: [string, Kept][] = [];
  try {
    const now = Date.now();
    stored = Object.entries(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Kept>).filter(([, k]) => typeof k?.at === 'number' && now - k.at < STALE_MS && Array.isArray(k.forecast?.hours) && Array.isArray(k.forecast?.days));
  } catch {
    /* nothing kept, or not readable: it is fetched again */
  }
  return (kept = new Map(stored));
}
function keep(next: ReadonlyMap<string, Kept>): void {
  kept = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(next)));
  } catch {
    /* kept for as long as the page lives */
  }
  tell();
}
onAccountCleared(() => {
  kept = null;
  tried.clear();
  tell();
});

/** Fetch what is missing or has had its half hour. Another tab's answer is not waited for. */
async function refresh(places: readonly { lat: number; lon: number }[]): Promise<void> {
  const now = Date.now();
  const want = [...new Map(places.map((p) => [spotKey(p), p])).entries()].filter(([key]) => now - (read().get(key)?.at ?? 0) > FRESH_MS && now - (tried.get(key) ?? 0) > RETRY_MS).slice(0, ASK_MAX);
  if (want.length === 0) return;
  for (const [key] of want) tried.set(key, now);
  let answer: { places: (PlaceForecast | null)[] };
  try {
    const res = await fetch(`${config.apiBaseUrl}/api/weather`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ places: want.map(([, { lat, lon }]) => ({ lat, lon })) }) });
    if (!res.ok) return;
    answer = (await res.json()) as typeof answer;
  } catch {
    return; // offline: what is kept still stands
  }
  const next = new Map([...read()].filter(([, k]) => now - k.at < STALE_MS));
  want.forEach(([key], i) => {
    const forecast = answer.places?.[i];
    if (!forecast) return;
    next.set(key, { at: now, forecast });
    tried.delete(key);
  });
  keep(next);
}

/** A place's forecast, or null while there is none. `places`: every one the page shows. */
export function useForecasts(places: readonly { lat: number; lon: number }[]): (place: { lat: number; lon: number } | null | undefined) => PlaceForecast | null {
  const all = useSyncExternalStore(watch, read, read);
  const key = [...new Set(places.map(spotKey))].sort().join(' ');
  useEffect(() => {
    if (key === '') return undefined;
    const spots = key.split(' ').map((k) => {
      const [lat, lon] = k.split(',').map(Number) as [number, number];
      return { lat, lon };
    });
    const look = () => {
      if (document.visibilityState !== 'hidden') void refresh(spots);
    };
    look();
    const timer = window.setInterval(look, 60_000);
    document.addEventListener('visibilitychange', look);
    window.addEventListener('online', look);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('online', look);
    };
  }, [key]);
  return useMemo(() => (place) => (place ? (all.get(spotKey(place))?.forecast ?? null) : null), [all]);
}

// ── looking a place up ──

export interface FoundPlace extends Place {
  /** What tells it from others of the same name. */
  where: string;
  /** An IANA name. */
  timezone?: string;
}

export async function searchPlaces(q: string, signal: AbortSignal): Promise<FoundPlace[]> {
  const res = await fetch(`${config.apiBaseUrl}/api/places`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q }), signal });
  if (!res.ok) throw new Error(res.status === 429 ? 'Too many searches in a minute. Wait a little.' : 'Places could not be looked up right now.');
  return ((await res.json()) as { places: FoundPlace[] }).places;
}

/** The town a spot is in, and its timezone. With no town to name it after, it is good all the same. */
export async function placeAt({ lat, lon }: { lat: number; lon: number }): Promise<{ place: Place; timezone: string | null }> {
  let found: { town: { label: string } | null; timezone: string | null } = { town: null, timezone: null };
  try {
    const res = await fetch(`${config.apiBaseUrl}/api/places/here`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lat, lon }) });
    if (res.ok) found = (await res.json()) as typeof found;
  } catch {
    /* offline: the spot is known, its name is not */
  }
  return { place: { lat, lon, label: found.town?.label ?? 'Where you are' }, timezone: found.timezone };
}

// ── how it is said on this device ──

let prefs: WeatherPrefs | null = null;
const prefListeners = new Set<() => void>();
function readPrefs(): WeatherPrefs {
  if (prefs) return prefs;
  const usual: WeatherPrefs = { us: usesFahrenheit(typeof navigator === 'undefined' ? undefined : navigator.language), windy: WINDY.usual };
  try {
    const own = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<WeatherPrefs>;
    prefs = { us: typeof own.us === 'boolean' ? own.us : usual.us, windy: typeof own.windy === 'number' && own.windy >= WINDY.from && own.windy <= WINDY.to ? own.windy : usual.windy };
  } catch {
    prefs = usual;
  }
  return prefs;
}
const watchPrefs = (cb: () => void) => {
  prefListeners.add(cb);
  return () => void prefListeners.delete(cb);
};
export function setWeatherPrefs(patch: Partial<WeatherPrefs>): void {
  prefs = { ...readPrefs(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* remembered best-effort */
  }
  for (const l of [...prefListeners]) l();
}
export const useWeatherPrefs = (): WeatherPrefs => useSyncExternalStore(watchPrefs, readPrefs, readPrefs);
