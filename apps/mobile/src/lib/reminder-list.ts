/** What to remind of, and when (pure; setting the alarms is `reminders.tsx`). */
import type { AgendaBlock } from '@prisms/ui';
import type { ClockFormat } from '@prisms/ui/model/clock-format';
import { isFocus } from '@prisms/ui/model/focus-session';

import { spanText } from '../today/time';

export interface Reminder {
  id: string;
  title: string;
  body: string;
  at: number;
  url: string;
}

/** A phone keeps a limited number of alarms per app (an iPhone 64); the next couple of days are what matters. */
export const MOST = 40;
export const HABITS_AT_HOUR = 20;

export interface ReminderFacts {
  now: number;
  blocks: readonly Pick<AgendaBlock, 'id' | 'taskId' | 'blockKind' | 'title' | 'status' | 'allDay' | 'startsAt' | 'endsAt' | 'focusTasks'>[];
  projectOf: (taskId: string) => string | null;
  leadMinutes: number;
  format: ClockFormat;
  /** The phone's own zone: a reminder says the time its clock will show. */
  zone: string;
  /** Daily habits not done yet today. */
  habits: readonly string[];
  wantBlocks: boolean;
  wantHabits: boolean;
}

/** Soonest first. */
export function remindersFor({ now, blocks, projectOf, leadMinutes, format, zone, habits, wantBlocks, wantHabits }: ReminderFacts): Reminder[] {
  const out: Reminder[] = [];
  if (wantBlocks) {
    for (const b of blocks) {
      // a break is not something to be called to; an all-day item has no moment
      if (b.status !== 'committed' || b.allDay || b.blockKind === 'break') continue;
      const at = b.startsAt - leadMinutes * 60_000;
      if (at <= now) continue;
      // focus time says what it is for; with all of that done it is not worth a call
      const left = isFocus(b) ? b.focusTasks.filter((t) => !t.done) : [];
      if (isFocus(b) && b.focusTasks.length > 0 && left.length === 0) continue;
      const about = b.taskId === null ? left.map((t) => t.title).join(', ') : projectOf(b.taskId);
      out.push({
        id: `block-${b.id}`,
        title: b.title,
        body: [leadMinutes > 0 ? `In ${leadMinutes} min` : 'Now', spanText(b.startsAt, b.endsAt, zone, format), about].filter(Boolean).join(' · '),
        at,
        url: b.taskId === null ? 'prisms://agenda' : `prisms://task/${b.taskId}`,
      });
    }
  }
  if (wantHabits && habits.length > 0) {
    const evening = new Date(now);
    evening.setHours(HABITS_AT_HOUR, 0, 0, 0);
    if (evening.getTime() > now) {
      out.push({
        id: 'habits-today',
        title: habits.length === 1 ? `${habits[0]} is still open today` : `${habits.length} habits are still open today`,
        body: habits.length === 1 ? 'There is time left to keep it going.' : habits.join(', '),
        at: evening.getTime(),
        url: 'prisms://habits',
      });
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, MOST);
}
