/**
 * Reminders for what is on the agenda, and an evening word about habits still
 * open. They are set on the phone itself, so they come with the computer off.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';

import { ancestorsOf, type Instant } from '@prisms/core';
import { useAgenda, useFactContext, useHabits, type HabitView } from '@prisms/ui';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { deviceTimezone } from '@prisms/ui/model/timezones';

import { useMinute } from './clock';
import { CHANNEL, mayNotify, remindBlocks, remindHabits, remindLead } from './notify';
import { remindersFor, type Reminder } from './reminder-list';

const openToday = (v: HabitView) => v.habit.streak_mode === 'daily' && v.quota === null && !v.doneToday;

export function Reminders() {
  const now = useMinute();
  const facts = useFactContext();
  const agenda = useAgenda(now);
  const habits = useHabits(now);
  const format = useClockFormatPref();
  const wantBlocks = remindBlocks.use();
  const wantHabits = remindHabits.use();
  const lead = Number(remindLead.use());

  const list = useMemo(
    () =>
      remindersFor({
        now,
        blocks: agenda.blocks,
        projectOf: (id) => ancestorsOf(facts.tree, id).find((a) => a.node_type === 'project')?.title ?? null,
        leadMinutes: lead,
        format,
        zone: deviceTimezone() ?? facts.timezone,
        habits: habits.filter(openToday).map((v) => v.habit.title),
        wantBlocks,
        wantHabits,
      }),
    [now, agenda.blocks, facts.tree, facts.timezone, lead, format, habits, wantBlocks, wantHabits],
  );
  // the alarms only change when what they say does, not with every minute
  const signature = useMemo(() => JSON.stringify([deviceTimezone(), list]), [list]);
  const set = useRef<string | null>(null);
  useEffect(() => {
    if (set.current === signature) return;
    // a drag on the agenda moves a block many times: wait until it is quiet
    const timer = setTimeout(() => {
      set.current = signature;
      void setReminders(list);
    }, 1500);
    return () => clearTimeout(timer);
    // `list` is what `signature` was made from
  }, [signature]);
  return null;
}

let queue: Promise<void> = Promise.resolve();

async function setReminders(list: readonly Reminder[]): Promise<void> {
  queue = queue.then(async () => {
    try {
      await Notifications.cancelAllScheduledNotificationsAsync();
      if (list.length === 0 || !(await mayNotify())) return;
      await Notifications.setNotificationChannelAsync(CHANNEL, { name: 'Reminders', importance: Notifications.AndroidImportance.HIGH });
      for (const r of list) {
        // its moment has passed while this was waiting its turn: iOS refuses such a one, and the rest with it
        if (r.at <= Date.now()) continue;
        await Notifications.scheduleNotificationAsync({
          identifier: r.id,
          // on Android the channel makes the sound
          content: { title: r.title, body: r.body, data: { url: r.url }, ...(Platform.OS === 'ios' && { sound: true }) },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(r.at) as Date & Instant, channelId: CHANNEL },
        });
      }
    } catch {
      /* reminders are a help, never a reason to stop working */
    }
  });
  return queue;
}

/** Sign-out: nothing of this account goes off on the phone afterwards. */
export async function stopReminders(): Promise<void> {
  await setReminders([]);
}
