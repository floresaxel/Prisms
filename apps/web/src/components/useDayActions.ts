/**
 * What can be done to a task or a stop on My Day. One object that never changes for as long
 * as the screen is up (each action reads the newest data when it is pressed), so a row is
 * only drawn again for its own data.
 *
 * Whatever moves something says so in a toast, with an Undo that puts back all of it: a
 * task's dates, its pick for the day, its blocks on the Agenda and its place in a focus session.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { addDays, epochMillisToIso, initialSortOrder, pickedDayOf, sortOrderBetween, withPickedDay, withTaskPlace, type IsoDate, type Node, type Place } from '@prisms/core';
import type { AgendaBlock, PrismsCommands, RunningTimer } from '@prisms/ui';

import { blockAgain } from '../block-again';
import type { ClockFormat } from '../clock-format';
import { MAX_FOCUS_TASKS } from '../focus-session';
import { takesOf, type DayStop } from '../myday-door';
import { clockText, isPinnedToday, withDayPin, type DayTask, type Span } from '../myday-page';
import { markCompleted, markReopened } from '../row-exit';
import { shortMinutes, sortOrderAtEnd } from '../tasks-page';
import type { TaskDetailApi } from './TaskDetail';
import type { TimersApi } from './Timers';
import type { MyDayData } from './useMyDay';

export type Say = (message: string, undo?: () => void) => void;

interface Latest {
  day: MyDayData;
  /** The Inbox, in its order. */
  captures: readonly Node[];
  commands: PrismsCommands;
  timers: TimersApi;
  detail: TaskDetailApi;
  format: ClockFormat;
}

/** Something new on the hours, from the card beside the stretch it was given. */
export type NewStop = Span & ({ kind: 'task'; title: string } | { kind: 'focus'; tasks: readonly string[] } | { kind: 'event'; title: string; place: Place | null });

export interface DayActions {
  commands: PrismsCommands;
  toggle: (id: string) => void;
  details: (id: string) => void;
  check: (t: DayTask) => void;
  reopen: (id: string) => void;
  start: (t: DayTask) => void;
  today: (t: DayTask) => void;
  tomorrow: (t: DayTask) => void;
  pin: (t: DayTask) => void;
  plan: (t: DayTask, date: IsoDate | null) => void;
  estimate: (t: DayTask, minutes: number | null) => void;
  /** Put it on the day at `minute`, for what it takes (or `minutes`). */
  add: (t: DayTask, minute: number, minutes?: number) => void;
  /** Another time for a stop, or another length. */
  move: (stop: DayStop, to: Span) => void;
  /** Off the day: a task waits under Could be added again, for today. */
  off: (stop: DayStop) => void;
  /** Into a focus session. */
  join: (t: DayTask, session: DayStop) => void;
  /** What a focus session holds from now on. */
  hold: (session: DayStop, ids: readonly string[]) => void;
  /** Where a stop is: kept on the task, or on the event. */
  place: (stop: DayStop, place: Place | null) => void;
  placeTask: (t: DayTask, place: Place | null) => void;
  make: (stop: NewStop) => void;
  assign: (task: Node, parentId: string) => void;
  note: (t: DayTask, text: string) => void;
  remove: (t: DayTask) => void;
  /** The running task is finished: its timer stops, and the session is accepted as it was. */
  finish: (timer: RunningTimer) => void;
}

/** A title as a toast says it. */
export const short = (title: string, most = 42): string => (title.length > most ? `${title.slice(0, most).trimEnd()}…` : title);

/** An Inbox capture due that day, last in its order; `minutes` is how long it takes. */
export async function captureFor(commands: PrismsCommands, captures: readonly Node[], title: string, dueDate: IsoDate, minutes: number | null): Promise<string> {
  const last = captures.at(-1)?.sort_order ?? null;
  const id = await commands.createActivity({ title, sortOrder: last === null ? initialSortOrder() : sortOrderBetween(last, null), dueDate });
  if (minutes) await commands.setEstimate(id, minutes);
  return id;
}

export function useDayActions(
  latestNow: Latest,
  screen: {
    say: Say;
    /** Run a write and show what went wrong with it, if anything did. */
    attempt: (run: Promise<unknown>) => void;
    toggle: (id: string) => void;
    /** Close the task if it is the open one. */
    shut: (id: string) => void;
    complete: (capture: Node) => void;
  },
): DayActions {
  const latest = useRef(latestNow);
  latest.current = latestNow;
  const ui = useRef(screen);
  ui.current = screen;

  const fresh = useCallback((id: string, fallback: Node) => latest.current.day.facts.tree.byId.get(id) ?? fallback, []);

  // A task started here is one of today's from then on, so that stopping it does not lose it. It is
  // picked once its timer runs: before that it would be next in line for a moment.
  const starting = useRef(new Set<string>());
  const { timers, clock } = latestNow.day;
  useEffect(() => {
    for (const { entry, task } of timers) {
      if (!starting.current.delete(entry.task_id) || !task) continue;
      const { attributes } = fresh(task.id, task);
      ui.current.attempt(latest.current.commands.setNodeAttributes(task.id, withPickedDay(attributes, clock.date)));
    }
  }, [timers, clock, fresh]);

  return useMemo<DayActions>(() => {
    const cmds = () => latest.current.commands;
    const attempt = (run: Promise<unknown>) => ui.current.attempt(run);
    const say: Say = (message, undo) => ui.current.say(message, undo);
    const today = () => latest.current.day.clock.date;
    const iso = (minute: number) => epochMillisToIso(latest.current.day.clock.at(minute));
    const at = (minute: number) => clockText(latest.current.day.clock, minute, latest.current.format);

    /** Pick a task for a day, or take the pick off. The bag is replaced whole: it starts from the freshest copy. */
    const pick = async (id: string, fallback: Node, day: IsoDate | null) => {
      const { attributes } = fresh(id, fallback);
      if (pickedDayOf(attributes) !== day) await cmds().setNodeAttributes(id, withPickedDay(attributes, day));
    };
    const setDue = async (id: string, fallback: Node, due: IsoDate | null) => {
      if (fresh(id, fallback).due_date !== due) await cmds().setDates(id, { dueDate: due });
    };
    /** Take a task out of today's focus sessions; what comes back puts it where it was, in those that still have room. */
    const offFocus = async (id: string): Promise<() => Promise<void>> => {
      const idsOf = (s: { tasks: readonly { id: string }[] }) => s.tasks.map((x) => x.id);
      const held = latest.current.day.focus.filter((s) => idsOf(s).includes(id)).map((s) => ({ block: s.block.id, at: idsOf(s).indexOf(id), rest: idsOf(s).filter((x) => x !== id) }));
      for (const h of held) await cmds().updateBlock({ id: h.block, focusTasks: h.rest });
      return async () => {
        for (const h of held) {
          const now = latest.current.day.focus.find((s) => s.block.id === h.block);
          if (!now || idsOf(now).includes(id) || now.tasks.length >= MAX_FOCUS_TASKS) continue;
          const ids = idsOf(now);
          await cmds().updateBlock({ id: h.block, focusTasks: [...ids.slice(0, h.at), id, ...ids.slice(h.at)] });
        }
      };
    };
    /** Take a task's blocks off today. One that runs on over the days to come only gives up today. */
    const offToday = async (t: DayTask): Promise<() => Promise<void>> => {
      const { clock } = latest.current.day;
      const tomorrow = clock.wall(24);
      const gone: AgendaBlock[] = t.spans.map((s) => s.block);
      let cut: AgendaBlock | null = null;
      if (t.allDay) {
        if (clock.of(t.allDay.endsAt) > tomorrow + 1) cut = t.allDay;
        else gone.push(t.allDay);
      }
      const intoFocus = await offFocus(t.id);
      for (const b of gone) await cmds().deleteBlock(b.id);
      if (cut) await cmds().moveBlock(cut.id, epochMillisToIso(clock.at(tomorrow)), epochMillisToIso(cut.endsAt), true);
      return async () => {
        await intoFocus();
        for (const b of gone) await cmds().createBlock(blockAgain(b));
        if (cut) await cmds().moveBlock(cut.id, epochMillisToIso(cut.startsAt), epochMillisToIso(cut.endsAt), true);
      };
    };
    const reopen = (id: string) => {
      markReopened(id);
      attempt(cmds().uncheck(id));
    };
    const placeTask = (t: DayTask, place: Place | null) => attempt(cmds().setNodeAttributes(t.id, withTaskPlace(fresh(t.id, t.task).attributes, place)));

    return {
      commands: latest.current.commands,
      toggle: (id) => ui.current.toggle(id),
      details: (id) => latest.current.detail.open(id),
      reopen,
      check: (t) => {
        if (t.capture) return ui.current.complete(t.task);
        if (t.blocked) return;
        ui.current.shut(t.id);
        markCompleted(t.id);
        // a task scheduled on today's plan is still logged to its block, without asking
        attempt(cmds().checkOff(t.id, t.item?.scheduled ? { completedInBlockId: t.item.committedBlockId } : undefined));
        say(`Done: ${short(t.task.title)}`, () => reopen(t.id));
      },
      start: (t) => {
        if (t.capture || latest.current.timers.activeBreak) return;
        ui.current.shut(t.id);
        if (!t.today) starting.current.add(t.id);
        latest.current.timers.requestClockIn(t.id, t.blocked ? { force: true } : undefined);
      },
      today: (t) => {
        const was = { due: t.task.due_date, pick: pickedDayOf(t.task.attributes) };
        // a late task is moved to today; any other keeps the day it is due
        attempt(t.late > 0 ? setDue(t.id, t.task, today()) : pick(t.id, t.task, today()));
        say(`“${short(t.task.title)}” is for today`, () => attempt(setDue(t.id, t.task, was.due).then(() => pick(t.id, t.task, was.pick))));
      },
      tomorrow: (t) => {
        ui.current.shut(t.id);
        const next = addDays(today(), 1);
        const was = { due: t.task.due_date, pick: pickedDayOf(t.task.attributes) };
        // a task due later keeps that date. Either way it is picked for tomorrow, so today does not offer it again
        const later = was.due !== null && was.due > next;
        let putBack: () => Promise<void> = async () => undefined;
        const moved = (async () => {
          putBack = await offToday(t);
          await setDue(t.id, t.task, later ? was.due : next);
          await pick(t.id, t.task, next);
        })();
        attempt(moved);
        say(`“${short(t.task.title)}” waits until tomorrow`, () =>
          attempt(moved.then(async () => {
            await setDue(t.id, t.task, was.due);
            await pick(t.id, t.task, was.pick);
            await putBack();
          })),
        );
      },
      pin: (t) => {
        const node = fresh(t.id, t.task);
        attempt(cmds().setNodeAttributes(t.id, withDayPin(node, !isPinnedToday(node))));
      },
      plan: (t, date) => {
        attempt((async () => {
          await setDue(t.id, t.task, date);
          if (date === null || date > today()) await pick(t.id, t.task, null);
        })());
      },
      estimate: (t, minutes) => attempt(cmds().setEstimate(t.id, minutes)),
      add: (t, minute, minutes = takesOf(t)) => {
        const from = iso(minute);
        const to = iso(minute + minutes);
        const message = `“${short(t.task.title)}” is at ${at(minute)}`;
        if (t.allDay) {
          const held = t.allDay;
          attempt(cmds().moveBlock(held.id, from, to, false));
          return say(message, () => attempt(cmds().moveBlock(held.id, epochMillisToIso(held.startsAt), epochMillisToIso(held.endsAt), true)));
        }
        let putBack: () => Promise<void> = async () => undefined;
        const made = (async () => {
          const id = await cmds().createBlock({ taskId: t.id, startsAt: from, endsAt: to });
          // in a focus session it had no hour of its own: it has one now, and leaves the session
          if (t.focus) putBack = await offFocus(t.id);
          return id;
        })();
        attempt(made);
        say(message, () => attempt(made.then(async (id) => {
          await putBack();
          await cmds().deleteBlock(id);
        })));
      },
      move: (stop, to) => {
        if (to.from === stop.from && to.to === stop.to) return;
        attempt(cmds().moveBlock(stop.id, iso(to.from), iso(to.to)));
        const name = `“${short(stop.title)}”`;
        say(to.from === stop.from ? `${name} is ${shortMinutes(to.to - to.from)} long` : `${name} moved to ${at(to.from)}`, () =>
          attempt(cmds().moveBlock(stop.id, epochMillisToIso(stop.block.startsAt), epochMillisToIso(stop.block.endsAt))),
        );
      },
      off: (stop) => {
        const t = stop.task;
        const wasPick = t ? pickedDayOf(t.task.attributes) : null;
        const gone = (async () => {
          // still today's, just with no hour of its own
          if (t && (t.task.due_date === null || t.task.due_date > today()) && (wasPick === null || wasPick > today())) await pick(t.id, t.task, today());
          await cmds().deleteBlock(stop.id);
        })();
        attempt(gone);
        say(`“${short(stop.title)}” is off the day`, () => attempt(gone.then(async () => {
          await cmds().createBlock(blockAgain(stop.block));
          if (t) await pick(t.id, t.task, wasPick);
        })));
      },
      join: (t, session) => {
        const ids = session.held.map((x) => x.id);
        if (ids.includes(t.id) || ids.length >= MAX_FOCUS_TASKS) return;
        attempt(cmds().updateBlock({ id: session.id, focusTasks: [...ids, t.id] }));
        say(`“${short(t.task.title)}” is in ${session.title}`, () => {
          const now = latest.current.day.focus.find((s) => s.block.id === session.id);
          if (now) attempt(cmds().updateBlock({ id: session.id, focusTasks: now.tasks.map((x) => x.id).filter((id) => id !== t.id) }));
        });
      },
      hold: (session, ids) => attempt(cmds().updateBlock({ id: session.id, focusTasks: ids })),
      place: (stop, place) => (stop.task ? placeTask(stop.task, place) : attempt(cmds().updateBlock({ id: stop.id, place }))),
      placeTask,
      make: (stop) => {
        const startsAt = iso(stop.from);
        const endsAt = iso(stop.to);
        if (stop.kind === 'task') {
          const made = (async () => {
            const task = await captureFor(cmds(), latest.current.captures, stop.title, today(), Math.round(stop.to - stop.from));
            const block = await cmds().createBlock({ taskId: task, startsAt, endsAt });
            return { task, block };
          })();
          attempt(made);
          return say(`“${short(stop.title)}” is at ${at(stop.from)}`, () => attempt(made.then(async ({ task, block }) => {
            await cmds().deleteBlock(block);
            await cmds().softDelete(task);
          })));
        }
        const made =
          stop.kind === 'focus'
            ? cmds().createBlock({ blockKind: 'timeblock', title: 'Focus time', focusTasks: stop.tasks, startsAt, endsAt })
            : // as the Agenda's own Block time: nothing is scheduled over it
              cmds().createBlock({ blockKind: 'timeblock', title: stop.title || 'Blocked time', blocksOthers: true, place: stop.place, startsAt, endsAt });
        attempt(made);
        const n = stop.kind === 'focus' ? stop.tasks.length : 0;
        say(stop.kind === 'focus' ? `Focus time at ${at(stop.from)}${n > 0 ? `, ${n} ${n === 1 ? 'task' : 'tasks'}` : ''}` : `${at(stop.from)} to ${at(stop.to)} is blocked`, () => attempt(made.then((id) => cmds().deleteBlock(id))));
      },
      assign: (task, parentId) => {
        const node = fresh(task.id, task);
        if (node.node_type === 'activity') attempt(cmds().promoteActivity(node.id, { parentId }));
        else if (node.parent_id !== parentId) attempt(cmds().moveNode(node.id, parentId, sortOrderAtEnd(latest.current.day.facts.tree, parentId)));
      },
      note: (t, text) => attempt(cmds().setDescription(t.id, text)),
      remove: (t) => {
        ui.current.shut(t.id);
        attempt(cmds().softDelete(t.id));
        say(`Deleted “${short(t.task.title)}”`, () => attempt(cmds().restore(t.id)));
      },
      finish: (timer) => {
        const id = timer.entry.task_id;
        const title = timer.task?.title ?? '';
        markCompleted(id);
        // Done ends the session too. It is accepted as it was, as a break does (Timers.tsx):
        // a task you call done is not one to ask about again on the Review tab.
        const done = (async () => {
          await cmds().checkOff(id);
          await cmds().review({ entryId: timer.entry.id, focusFactor: 1, completedSession: true });
        })();
        attempt(done);
        say(`Done: ${short(title)}`, () => {
          markReopened(id);
          attempt(done.then(async () => {
            await cmds().uncheck(id);
            // pressed by mistake: carry on where it was, unless something else has started since
            const { day, timers } = latest.current;
            if (day.timers.length === 0 && !timers.activeBreak) await cmds().clockIn(id, { force: true });
          }));
        });
      },
    };
  }, [fresh]);
}
