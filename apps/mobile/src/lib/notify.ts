/**
 * Permission to notify, asked for once and at a moment it makes sense (a timer
 * starts, something is scheduled), and the phone's own reminder choices.
 */
import * as Notifications from 'expo-notifications';

import { boolPref, choicePref } from './prefs';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

export const CHANNEL = 'reminders';

export const remindBlocks = boolPref('prisms.phone.remind-blocks', true);
export const remindHabits = boolPref('prisms.phone.remind-habits', true);
export const LEADS = ['0', '5', '10', '15', '30'] as const;
export const remindLead = choicePref('prisms.phone.remind-lead', LEADS, '5');

const asked = boolPref('prisms.phone.asked-to-notify', false);

export async function mayNotify(): Promise<boolean> {
  return (await Notifications.getPermissionsAsync().catch(() => null))?.granted === true;
}

export async function askToNotify(): Promise<boolean> {
  asked.set(true);
  if (await mayNotify()) return true;
  return (await Notifications.requestPermissionsAsync().catch(() => null))?.granted === true;
}

/** Ask the first time only; after that, whatever was answered stands (Settings can change it). */
export async function askToNotifyOnce(): Promise<boolean> {
  return asked.get() ? mayNotify() : askToNotify();
}