/**
 * The running timer, outside the app: a notification whose clock Android ticks
 * by itself, with Stop on it. On a break it counts down and offers to go back.
 */
import { useEffect } from 'react';

import { breakEndsAt } from '@prisms/ui/model/break';

import { hideLive, showLive } from '../../modules/prisms-native';
import { useTimerLine } from '../timers/sheets';
import { useTimers } from '../timers/timers';
import { askToNotifyOnce } from './notify';

export function LiveTimer() {
  const { activeBreak } = useTimers();
  const line = useTimerLine();
  const title = line?.title;
  const startedAt = line?.startedAt;
  const more = line?.more ?? 0;
  useEffect(() => {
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
    if (activeBreak || title !== undefined) void askToNotifyOnce().then(() => live && show());
    else show();
    return () => {
      live = false;
    };
  }, [activeBreak, title, startedAt, more]);
  return null;
}