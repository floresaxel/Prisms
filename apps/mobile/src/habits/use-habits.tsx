/**
 * What a habit's pentagon does when it is pressed: check it off (or take that
 * back), or start the clock on it. One place for the Habits tab, a habit's page
 * and My Day.
 */
import { useCallback, useMemo } from 'react';

import { ancestorsOf, type IsoDate } from '@prisms/core';
import { useWorklist, type RunningTimer, type WorklistItem } from '@prisms/ui';
import type { PeriodMark } from '@prisms/ui/model/habit-board';
import { useLastClockInByTask } from '@prisms/ui/model/recent-projects';
import { tr } from '@prisms/ui/model/terms';
import type { BoardEntry } from '@prisms/ui/model/use-habit-board';

import { useCmd } from '../lib/app';
import { attempt, dayWord, useTaskFacts } from '../tasks/parts';
import { useTimers } from '../timers/timers';
import { haptic } from '../ui/haptics';
import { showToast } from '../ui/overlay';
import { askFirst, openChoice } from '../ui/pickers';
import { daysMet, metByClock } from './logic';

export interface HabitActs {
  /** Its open tasks, the one you last clocked into first. */
  tasksFor: (e: BoardEntry) => WorklistItem[];
  runningFor: (e: BoardEntry) => RunningTimer[];
  /** Start its clock (asking which task when that isn't clear), or stop it. */
  clock: (e: BoardEntry) => void;
  /** Start the clock on this task of it. */
  start: (taskId: string) => void;
  /** Check a period off on `day`, or take back what met it. */
  toggle: (e: BoardEntry, mark: PeriodMark | null, day: IsoDate, met: boolean) => void;
  /** The one thing its big pentagon does. */
  press: (e: BoardEntry) => void;
}

export function useHabitActs(): HabitActs {
  const commands = useCmd();
  const { now, tree, today } = useTaskFacts();
  const worklist = useWorklist(now);
  const { timers, requestClockIn, clockOut } = useTimers();
  const last = useLastClockInByTask();

  /** Time clocked on this task counts for the habit. */
  const counts = useCallback(
    (e: BoardEntry, taskId: string, habitId: string | null) => {
      const root = e.view.habit.quota_node_id;
      if (!root) return habitId === e.id;
      return taskId !== root && ancestorsOf(tree, taskId).some((a) => a.id === root);
    },
    [tree],
  );

  return useMemo(() => {
    const tasksFor = (e: BoardEntry): WorklistItem[] =>
      worklist
        .filter((i) => counts(e, i.task.id, i.task.habit_id))
        .map((item, i) => ({ item, i, at: last.get(item.task.id) ?? -1 }))
        .sort((a, b) => b.at - a.at || a.i - b.i)
        .map((x) => x.item);
    const runningFor = (e: BoardEntry) => timers.filter((t) => counts(e, t.entry.task_id, t.task?.habit_id ?? null));

    const clock = (e: BoardEntry) => {
      const running = runningFor(e);
      if (running.length > 0) return clockOut(running);
      const open = tasksFor(e);
      if (open.length > 1 && !last.has(open[0]!.task.id)) {
        // several, and none was ever started: only you know which
        openChoice({
          title: e.view.habit.title,
          text: tr('Which one are you working on?'),
          options: open.slice(0, 12).map((t) => ({ value: t.task.id, label: t.task.title, icon: 'play' as const })),
          onPick: (id) => requestClockIn(id),
        });
        return;
      }
      if (open.length > 0) return requestClockIn(open[0]!.task.id);
      if (e.kind === 'time') {
        haptic.no();
        showToast({ text: tr(`There is no open task in ${e.view.quota?.nodeTitle ?? 'it'} to time. Add one first.`), icon: 'info' });
        return;
      }
      // a habit practised for the first time: its session is named after it
      void attempt(async () => {
        const id = await commands.createHabitTask({ habitId: e.id, title: e.view.habit.title });
        requestClockIn(id);
      });
    };

    const undo = (e: BoardEntry, days: readonly IsoDate[]) =>
      void attempt(async () => {
        for (const d of days) await commands.uncheckHabit({ habitId: e.id, occurrenceDate: d });
      });
    const toggle = (e: BoardEntry, mark: PeriodMark | null, day: IsoDate, met: boolean) => {
      if (!met) {
        haptic.done();
        void attempt(() => commands.checkOffHabit({ habitId: e.id, occurrenceDate: day }));
        return;
      }
      const days = daysMet(e, mark, day);
      if (days.every((d) => d === today)) {
        haptic.tick();
        undo(e, days);
        return;
      }
      askFirst({
        title: `Take back ${e.view.habit.title}?`,
        text: `This removes ${days.length === 1 ? `the check-off of ${dayWord(days[0]!, today)}` : `${days.length} check-offs`}, and its streak is counted again.`,
        yes: 'Take it back',
        danger: true,
        onYes: () => undo(e, days),
      });
    };
    const press = (e: BoardEntry) => {
      if (e.kind !== 'habit' || e.target !== null || metByClock(e, today)) return clock(e);
      const cur = e.marks.at(-1);
      toggle(e, cur?.current ? cur : null, e.met ? (cur?.doneOn ?? today) : today, e.met);
    };
    return { tasksFor, runningFor, clock, start: (id) => requestClockIn(id), toggle, press };
  }, [worklist, counts, last, timers, clockOut, requestClockIn, commands, today]);
}
