/** Where the device is, and the timezone a place puts the account in (src/locate.ts). */
import { describe, expect, it } from 'vitest';

import { deviceSpot, sameClock, zoneForPlace } from '../src/locate';

const NOW = Date.parse('2027-01-02T12:00:00Z');

describe('the device’s spot', () => {
  it('is rounded to about a kilometre before it goes anywhere', async () => {
    const geolocation = { getCurrentPosition: (ok: PositionCallback) => ok({ coords: { latitude: 45.67931, longitude: -111.04287 } } as GeolocationPosition) };
    expect(await deviceSpot(geolocation)).toEqual({ lat: 45.68, lon: -111.04 });
  });

  it('that is not shared says so, apart from one that cannot be had', async () => {
    const failing = (code: number) => ({ getCurrentPosition: (_: PositionCallback, no?: PositionErrorCallback | null) => no?.({ code } as GeolocationPositionError) });
    await expect(deviceSpot(failing(1))).rejects.toThrow(/not sharing your location/);
    await expect(deviceSpot(failing(2))).rejects.toThrow(/could not tell/);
    await expect(deviceSpot(failing(3))).rejects.toThrow(/could not tell/);
  });
});

describe('the timezone of a place', () => {
  it('reads the same as another only if it does all year', () => {
    expect(sameClock('America/Detroit', 'America/New_York', NOW)).toBe(true);
    expect(sameClock('Asia/Kolkata', 'Asia/Calcutta', NOW)).toBe(true);
    // the same in January, not in July
    expect(sameClock('America/Phoenix', 'America/Denver', NOW)).toBe(false);
    // the same hands on the clock, a day apart
    expect(sameClock('Etc/GMT+12', 'Etc/GMT-12', NOW)).toBe(false);
  });

  it('is the device’s own where the two agree, and the account goes on following', () => {
    expect(zoneForPlace('America/Detroit', 'America/New_York', 'Europe/Madrid', NOW)).toEqual({ to: 'America/New_York', follows: true });
  });

  it('is the place’s own anywhere else, and the account stops following', () => {
    expect(zoneForPlace('Europe/Madrid', 'America/New_York', 'America/New_York', NOW)).toEqual({ to: 'Europe/Madrid', follows: false });
    expect(zoneForPlace('Europe/Madrid', null, 'America/New_York', NOW)).toEqual({ to: 'Europe/Madrid', follows: false });
  });

  it('changes nothing when the account’s clock is that already, or the zone is not known', () => {
    expect(zoneForPlace('America/Detroit', 'America/New_York', 'America/New_York', NOW)).toBeNull();
    expect(zoneForPlace(undefined, 'America/New_York', 'Europe/Madrid', NOW)).toBeNull();
    expect(zoneForPlace('Mars/Olympus', 'America/New_York', 'Europe/Madrid', NOW)).toBeNull();
  });
});
