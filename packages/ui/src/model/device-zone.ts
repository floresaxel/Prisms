/**
 * Whether the account's time zone should follow this device's (pure), and what
 * this device last saw. The web and the phone app each watch their own clock and
 * ask here what to do about it; the rules are explained in the web's
 * `device-timezone.ts`.
 */
import { isValidTimezone } from './timezones';

const keyFor = (userId: string) => `prisms.device-tz.${userId}`;

/** What one check decided. */
export type DeviceTimezoneStep =
  | { kind: 'none' } // nothing usable to read, or nothing to do
  | { kind: 'remember'; device: string } // note this device's zone; the account stays as it is
  | { kind: 'follow'; device: string; from: string }; // move the account to the device's zone

/**
 * Pure decision: the device's zone now, the zone this device last saw, the
 * account's zone, and whether the account follows the device → what to do.
 */
export function decideDeviceTimezone(device: string | null, lastSeen: string | null, account: string, follow: boolean): DeviceTimezoneStep {
  if (!device || !isValidTimezone(device)) return { kind: 'none' };
  // a zone this device has already had (and pushed, if following): leave the account be
  if (device === lastSeen) return { kind: 'none' };
  if (!follow || device === account) return { kind: 'remember', device };
  return { kind: 'follow', device, from: account };
}

export function readLastSeenZone(userId: string): string | null {
  try {
    return localStorage.getItem(keyFor(userId));
  } catch {
    return null;
  }
}

export function writeLastSeenZone(userId: string, zone: string | null): void {
  try {
    if (zone === null) localStorage.removeItem(keyFor(userId));
    else localStorage.setItem(keyFor(userId), zone);
  } catch {
    // private mode / quota: the next check simply sees a new zone again
  }
}