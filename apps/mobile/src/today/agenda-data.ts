/** The agenda by day: its blocks, what they are coloured, and how full each day is. */
import { useMemo } from 'react';

import { allDayDates, type Node, type TreeIndex } from '@prisms/core';
import { useAgenda, type Agenda, type AgendaBlock, type AgendaEntry } from '@prisms/ui';
import { agendaHexOf, blockHexOf } from '@prisms/ui/model/agenda-color';
import { dayBounds, dayLoad, type DayLoad } from '@prisms/ui/model/agenda-days';
import { useClockFormatPref, type ClockFormat } from '@prisms/ui/model/clock-format';
import { isFocus } from '@prisms/ui/model/focus-session';
import { projectVisionHex } from '@prisms/ui/model/project-mark';

import { useTaskFacts } from '../tasks/parts';
import { C } from '../theme';
import { dateOf } from './time';

/** What a task under no vision wears (the web's gray for it). */
export const NO_VISION = '#8a94a6';

/** The colour of a block: the one picked for its task, else its vision's; an event's own; blue for focus time without one. Null for any other event without one, and for breaks. */
export function blockHex(tree: TreeIndex, b: AgendaBlock): string | null {
  if (b.blockKind !== 'task' || b.taskId === null) return blockHexOf(b) ?? (isFocus(b) ? C.accent : null);
  return agendaHexOf(tree.byId.get(b.taskId)) ?? (b.justified ? projectVisionHex(tree, b.taskId) : null) ?? NO_VISION;
}

const NONE: readonly AgendaBlock[] = [];
const NO_ENTRIES: readonly AgendaEntry[] = [];

export interface AgendaDays {
  agenda: Agenda;
  now: number;
  /** The calendar day it is (midnight to midnight, whatever hour the account's day resets at). */
  today: string;
  tz: string;
  format: ClockFormat;
  tree: TreeIndex;
  /** The timed blocks that start on a day, by start; stale suggestions left out. */
  timed: (date: string) => readonly AgendaBlock[];
  allDay: (date: string) => readonly AgendaBlock[];
  /** What was clocked on a day. */
  logged: (date: string) => readonly AgendaEntry[];
  load: (date: string) => DayLoad;
  taskOf: (b: AgendaBlock) => Node | null;
}

function groupAll<T>(items: readonly T[], keysOf: (t: T) => readonly string[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of items) {
    for (const key of keysOf(x)) {
      const list = out.get(key);
      if (list) list.push(x);
      else out.set(key, [x]);
    }
  }
  return out;
}

const group = <T,>(items: readonly T[], keyOf: (t: T) => string): Map<string, T[]> => groupAll(items, (x) => [keyOf(x)]);

export function useAgendaDays(): AgendaDays {
  const { now, facts, tree } = useTaskFacts();
  const agenda = useAgenda(now);
  const format = useClockFormatPref();
  const tz = facts.timezone;
  const { blocks, entries } = agenda;
  const { windows } = agenda.input;
  const byDay = useMemo(() => {
    const live = blocks.filter((b) => !b.superseded).sort((a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt);
    return {
      timed: group(
        live.filter((b) => !b.allDay),
        (b) => dateOf(b.startsAt, tz),
      ),
      // on every day it runs over
      allDay: groupAll(
        live.filter((b) => b.allDay),
        (b) => allDayDates(b.startsAt, b.endsAt, tz),
      ),
      logged: group(entries, (e) => dateOf(e.startsAt, tz)),
    };
  }, [blocks, entries, tz]);

  return useMemo(() => {
    const timed = (d: string) => byDay.timed.get(d) ?? NONE;
    const allDay = (d: string) => byDay.allDay.get(d) ?? NONE;
    const loads = new Map<string, DayLoad>();
    return {
      agenda,
      now,
      today: dateOf(now, tz),
      tz,
      format,
      tree,
      timed,
      allDay,
      logged: (d) => byDay.logged.get(d) ?? NO_ENTRIES,
      load: (d) => {
        let l = loads.get(d);
        if (!l) loads.set(d, (l = dayLoad(d, timed(d), allDay(d), windows, tz)));
        return l;
      },
      taskOf: (b) => (b.taskId === null ? null : (tree.byId.get(b.taskId) ?? null)),
    };
  }, [agenda, byDay, now, tz, format, tree, windows]);
}

/** Minutes from a day's midnight to an instant. */
export const minuteOf = (ms: number, date: string, tz: string): number => (ms - dayBounds(date, tz).start) / 60_000;
