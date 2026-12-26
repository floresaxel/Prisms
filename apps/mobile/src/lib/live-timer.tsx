/**
 * The running timer, outside the app, with a clock the phone ticks by itself and
 * Stop on it: a notification on Android, a Live Activity on an iPhone. On a break
 * it counts down and offers to go back.
 */
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import { useIsHydrated } from '@prisms/ui';
import { breakEndsAt } from '@prisms/ui/model/break';

import { hideLive, showLive } from '../../modules/prisms-native';
import { useTimerLine } from '../timers/sheets';
import { useTimers } from '../timers/timers';
import { askToNotifyOnce } from './notify';

export function LiveTimer() {
  const { activeBreak } = useTimers();
  const hydrated = useIsHydrated();
  const line = useTimerLine();
  const title = line?.title;
  const startedAt = line?.startedAt;
  const more = line?.more ?? 0;
  useEffect(() => {
    // nothing has been read yet: what is still shown from last time may well be right
    if (!hydrated && activeBreak === null && title === undefined) return;
    let live = true;
    const show = () => {
      if (activeBreak) {
        showLive({
          title: 'On a break',
          text: activeBreak.tasks.length > 0 ? `Then back to ${activeBreak.tasks.map((t) => t.title).join(', ')}` : 'Nothing to go back to',
          at: breakEndsAt(activeBreak),
          countdown: true,
          url: 'prisms://today',
          actionLabel: 'Clock back in',
          actionUrl: 'prisms://resume',
        });
      } else if (title !== undefined && startedAt !== undefined) {
        showLive({ title, text: more > 0 ? `and ${more} more, sharing the time` : 'Running', at: startedAt, url: 'prisms://today', actionLabel: 'Stop', actionUrl: 'prisms://clock-out' });
      } else {
        hideLive();
      }
    };
    const running = activeBreak !== null || title !== undefined;
    // an iPhone shows it without permission to notify; Android only with it
    if (Platform.OS === 'ios' || !running) show();
    if (running) void askToNotifyOnce().then(() => Platform.OS !== 'ios' && live && show());
    // iOS takes it down after some hours, and starts none while the app is away: see to it on coming back
    const sub = Platform.OS === 'ios' && running ? AppState.addEventListener('change', (state) => state === 'active' && show()) : undefined;
    return () => {
      live = false;
      sub?.remove();
    };
  }, [hydrated, activeBreak, title, startedAt, more]);
  return null;
}