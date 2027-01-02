/**
 * The weather as My Day says it: what an hour is like, the worst of a stretch, and the
 * stretches with rain or strong wind in them. Rain is likely from 50%; strong wind is
 * gusts from a speed each device picks. Pure; the fetching is in components/useWeather.ts.
 */
export type Sky = 'sun' | 'partly' | 'cloud' | 'rain' | 'snow';

/** One hour, as the server sends it (apps/server/src/weather.ts). */
export interface HourWeather {
  at: number;
  temp_c: number;
  rain: number;
  wind_kph: number;
  gust_kph: number;
  code: number;
}
export interface DayWeather {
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
  timezone?: string;
}

export interface WeatherPrefs {
  /** Fahrenheit and miles an hour. */
  us: boolean;
  /** Gusts from this speed (km/h) are strong wind. */
  windy: number;
}

export interface Weather {
  temp: number;
  rain: number;
  gust: number;
  sky: Sky;
  rainy: boolean;
  windy: boolean;
}

const HOUR_MS = 3_600_000;
const RAINY = 50;
export const WINDY = { from: 30, to: 110, step: 5, usual: 60 } as const;

/** WMO weather codes, in the five skies there is an icon for. */
export function skyOf(code: number): Sky {
  if (code <= 1) return 'sun';
  if (code === 2) return 'partly';
  if (code < 50) return 'cloud';
  return (code >= 71 && code <= 77) || code === 85 || code === 86 ? 'snow' : 'rain';
}

const weatherOf = (h: HourWeather, prefs: WeatherPrefs): Weather => ({ temp: h.temp_c, rain: h.rain, gust: h.gust_kph, sky: skyOf(h.code), rainy: h.rain >= RAINY, windy: h.gust_kph >= prefs.windy });

/** The hour `at` is in, or null outside the forecast. */
export function weatherAt(f: PlaceForecast | null | undefined, at: number, prefs: WeatherPrefs): Weather | null {
  const h = f?.hours.find((x) => x.at <= at && x.at + HOUR_MS > at);
  return h ? weatherOf(h, prefs) : null;
}

/** The weather from `from` to `to`: the temperature it starts at, and its worst rain and gusts. */
export function weatherOver(f: PlaceForecast | null | undefined, from: number, to: number, prefs: WeatherPrefs): Weather | null {
  const first = weatherAt(f, from, prefs);
  if (!first || !f) return null;
  const all = { ...first };
  for (const h of f.hours) {
    // (five minutes into the next hour is not in it)
    if (h.at <= from || h.at >= to - 5 * 60_000) continue;
    all.rain = Math.max(all.rain, h.rain);
    all.gust = Math.max(all.gust, h.gust_kph);
    if (h.rain >= RAINY && all.sky !== 'snow') all.sky = skyOf(h.code) === 'snow' ? 'snow' : 'rain';
  }
  return { ...all, rainy: all.rain >= RAINY, windy: all.gust >= prefs.windy };
}

export interface Stretch {
  from: number;
  to: number;
}

/** The whole hours from `from` to `to` in which `test` holds, run together. */
export function stretches(f: PlaceForecast | null | undefined, from: number, to: number, prefs: WeatherPrefs, test: (w: Weather) => boolean): Stretch[] {
  const out: Stretch[] = [];
  for (const h of f?.hours ?? []) {
    if (h.at + HOUR_MS <= from || h.at >= to || !test(weatherOf(h, prefs))) continue;
    const last = out.at(-1);
    if (last && last.to === h.at) last.to = h.at + HOUR_MS;
    else out.push({ from: h.at, to: h.at + HOUR_MS });
  }
  return out;
}

export const degrees = (c: number, prefs: WeatherPrefs): string => `${Math.round(prefs.us ? c * 1.8 + 32 : c)}°`;
export const speed = (kph: number, prefs: WeatherPrefs): string => String(Math.round(prefs.us ? kph * 0.6214 : kph));
export const speedUnit = (prefs: WeatherPrefs): string => (prefs.us ? 'mph' : 'km/h');

/** Countries that say Fahrenheit, by the browser's language. */
export const usesFahrenheit = (language: string | undefined): boolean => /-(US|BS|BZ|KY|PW|LR|FM|MH)\b/i.test(language ?? '');

/** In words, for what an icon and a colour say. */
export function weatherText(w: Weather, prefs: WeatherPrefs): string {
  const rain = w.sky === 'snow' ? 'snow' : 'rain';
  return [degrees(w.temp, prefs), w.rainy ? `${rain} ${Math.round(w.rain)}%` : null, w.windy ? `gusts ${speed(w.gust, prefs)} ${speedUnit(prefs)}` : null, !w.rainy && !w.windy ? 'dry' : null].filter(Boolean).join(', ');
}

/** One spot, as the server rounds it: two places in the same town share a forecast. */
export const spotKey = (p: { lat: number; lon: number }): string => `${Math.round(p.lat * 100) / 100},${Math.round(p.lon * 100) / 100}`;
