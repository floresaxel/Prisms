/**
 * Where this device is, asked of the browser (which asks the person), and which timezone
 * a place puts the account in.
 */
import { describeTimezone, isValidTimezone } from './timezones';

export interface Spot {
  lat: number;
  lon: number;
}

const DENIED = 1;
const TIMEOUT_MS = 15_000;
/** A town does not change in this long. */
const KNOWN_FOR_MS = 10 * 60_000;

/** About a kilometre: all the weather needs, and as much as leaves the device. */
const coarse = (v: number): number => Math.round(v * 100) / 100;

/** Rejects with words to show. It never settles while the browser's question is unanswered. */
export function deviceSpot(geolocation: Pick<Geolocation, 'getCurrentPosition'> | undefined = globalThis.navigator?.geolocation): Promise<Spot> {
  return new Promise((resolve, reject) => {
    const unknown = () => reject(new Error('This device could not tell where it is. Pick your town instead.'));
    if (!geolocation) return unknown();
    geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coarse(coords.latitude), lon: coarse(coords.longitude) }),
      (e) => (e.code === DENIED ? reject(new Error('Your browser is not sharing your location with Prisms. Allow it there, or pick your town instead.')) : unknown()),
      { enableHighAccuracy: false, timeout: TIMEOUT_MS, maximumAge: KNOWN_FOR_MS },
    );
  });
}

const WEEK_MS = 7 * 86_400_000;

/** Whether two zones read the same all through the year ahead, under whatever names. */
export function sameClock(a: string, b: string, now: number = Date.now()): boolean {
  if (a === b) return true;
  for (let week = 0; week < 53; week += 1) {
    const at = new Date(now + week * WEEK_MS);
    if (describeTimezone(a, at).offset !== describeTimezone(b, at).offset) return false;
  }
  return true;
}

/**
 * The timezone to move the account to for a place, or null to leave it. Where the place's
 * clock is this device's, the device's own name for it is used and the account can go on
 * following the device; anywhere else it has to stop (`follows` false), or the next
 * device to open would move it back.
 */
export function zoneForPlace(place: string | null | undefined, device: string | null, account: string, now: number = Date.now()): { to: string; follows: boolean } | null {
  if (!place || !isValidTimezone(place)) return null;
  const follows = device !== null && isValidTimezone(device) && sameClock(place, device, now);
  const to = follows ? device : place;
  return sameClock(to, account, now) ? null : { to, follows };
}
