/** The account's time zone follows the phone's when it travels (the rules: model/device-zone). */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useStatus } from '@powersync/react';

import { useIsHydrated, useUserSettings } from '@prisms/ui';
import { decideDeviceTimezone, readLastSeenZone, writeLastSeenZone } from '@prisms/ui/model/device-zone';
import { deviceTimezone } from '@prisms/ui/model/timezones';

import { useApp } from './app';

export function DeviceClock() {
  const { user, commands } = useApp();
  // before the first sync the settings here are only defaults, not the account's
  const hydrated = useIsHydrated();
  const { hasSynced } = useStatus();
  const ready = hydrated && hasSynced === true;
  const { timezone, timezoneFollowDevice } = useUserSettings();
  const account = useRef(timezone);
  account.current = timezone;
  const wasFollowing = useRef<boolean | null>(null);

  useEffect(() => {
    if (!ready) return;
    // turning it back on makes the phone's zone new again, so the account takes it at once
    if (wasFollowing.current === false && timezoneFollowDevice) writeLastSeenZone(user.id, null);
    wasFollowing.current = timezoneFollowDevice;
    const check = () => {
      const step = decideDeviceTimezone(deviceTimezone(), readLastSeenZone(user.id), account.current, timezoneFollowDevice);
      if (step.kind === 'none') return;
      writeLastSeenZone(user.id, step.device);
      if (step.kind === 'follow') void commands.changeTimezone({ from: step.from, to: step.device, cause: 'device' });
    };
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => sub.remove();
  }, [ready, user.id, commands, timezoneFollowDevice]);
  return null;
}