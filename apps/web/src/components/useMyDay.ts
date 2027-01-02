/**
 * Everything My Day shows, worked out once a minute from the local data: each open task
 * and capture with what the page needs of it (myday-page.ts `DayTask`), the day's blocks
 * and its stops (myday-door.ts), its lists, and the time that is still free.
 */
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import { asEpochMillis, isoToEpochMillis, type Instant, type IsoDate, type Node, type TaskStep } from '@prisms/core';
import {
  useActivityInbox,
  useAgenda,
  useBlockedTasks,
  useDoneToday,
  useFactContext,
  useIsHydrated,
  useMyDayAvailable,
  useRunningTimers,
  useTaskLoggedMinutes,
  useTaskStepsByTask,
  useUserSettings,
} from '@prisms/ui';

import { breakEndsAt, type ActiveBreak } from '../break';
import {
  dayClock,
  focusOf,
  isPinnedToday,
  isTodays,
  slotOf,
  spanNow,
  todayBlocks,
  usualStop,
  type DaySpan,
  type DayTask,
} from '../myday-page';
import { agendaHexOf, blockHexOf } from '../agenda-color';
import { aheadOf, missedOf, runSpan, SLATE, stopsOf } from '../myday-door';
import { buildMyDayLists } from '../myday-lists';
import { useLastClockInByTask } from '../recent-projects';
import { daysLate, nodeSnapshots, waitsOn } from '../tasks-page';
import { tr } from '../terms';
import { projectVisionHex } from './ProjectDot';

const NO_SPANS: DaySpan[] = [];
const NONE: never[] = [];
const NO_STEPS: ReadonlyMap<string, TaskStep[]> = new Map();

// ── the hour you stop at ──

const STOP_KEY = 'prisms.myday.stop';
const stopListeners = new Set<() => void>();
const readStop = (): string => {
  try {
    return localStorage.getItem(STOP_KEY) ?? '';
  } catch {
    return '';
  }
};
const watchStop = (cb: () => void) => {
  stopListeners.add(cb);
  window.addEventListener('storage', cb);
  return () => {
    stopListeners.delete(cb);
    window.removeEventListener('storage', cb);
  };
};

/**
 * The minute the day stops at. It starts as the usual one (where Settings › Reserved hours
 * begin); changed here, it holds for that day only, on this device.
 */
function useStop(date: IsoDate, usual: number): [number, (minute: number) => void] {
  const stored = useSyncExternalStore(watchStop, readStop, () => '');
  const [day, minute] = stored.split(' ');
  const own = day === date && minute !== undefined && Number.isFinite(Number(minute)) ? Number(minute) : null;
  const set = (m: number) => {
    try {
      localStorage.setItem(STOP_KEY, `${date} ${m}`);
    } catch {
      /* the choice is remembered best-effort */
    }
    for (const l of [...stopListeners]) l();
  };
  return [own ?? usual, set];
}

export function useMyDay(now: Instant, activeBreak: ActiveBreak | null) {
  const facts = useFactContext();
  // until the settings are read the timezone is only the default one: what has a time waits for its own
  const hydrated = useIsHydrated();
  const { tree, edgeIndex, timezone, dayResetHour } = facts;
  const date = facts.today(now);
  const clock = useMemo(() => dayClock(date, timezone, dayResetHour), [date, timezone, dayResetHour]);
  const at = clock.of(now);

  const available = useMyDayAvailable(now);
  const blocked = useBlockedTasks(now);
  const captures = useActivityInbox();
  const done = useDoneToday(now);
  const agenda = useAgenda(now);
  const { timers, splitWays } = useRunningTimers(now);
  const loggedOf = useTaskLoggedMinutes();
  const steps = useTaskStepsByTask() ?? NO_STEPS;
  const lastClockIn = useLastClockInByTask();
  const { reservedHours } = useUserSettings();
  const usual = useMemo(() => {
    const m = usualStop(reservedHours);
    return clock.wall(Math.floor(m / 60), m % 60);
  }, [reservedHours, clock]);
  const [stop, setStop] = useStop(date, usual);

  const blocks = useMemo(() => todayBlocks(agenda.blocks, clock, dayResetHour, at), [agenda.blocks, clock, dayResetHour, at]);

  // the rows get copies: the live nodes are patched in place, and a row skips what looks unchanged
  const [snapshot] = useState(nodeSnapshots);
  const { all, running } = useMemo(() => {
    const open = new Map<string, DayTask>();
    const add = (task: Node, own: Pick<DayTask, 'item' | 'capture' | 'projectId' | 'projectTitle' | 'blocked' | 'blockedBy' | 'logged'>) => {
      const spans = blocks.timed.get(task.id) ?? NO_SPANS;
      const allDay = blocks.allDay.get(task.id) ?? null;
      const focus = focusOf(blocks.focus, task.id, at);
      open.set(task.id, {
        ...own,
        id: task.id,
        task: snapshot(task),
        left: task.estimate_minutes === null ? null : Math.max(0, task.estimate_minutes - own.logged),
        spans,
        span: spanNow(spans, at),
        allDay,
        focus,
        slot: slotOf(spans, focus, at),
        today: isTodays(task, date, spans.length > 0 || allDay !== null || focus !== null),
        late: daysLate(task.due_date, date),
        pinned: isPinnedToday(task),
      });
    };
    for (const item of available) {
      add(item.task, { item, capture: false, projectId: item.projectId, projectTitle: item.projectTitle, blocked: false, blockedBy: '', logged: item.progress.consumedMinutes });
    }
    for (const b of blocked) {
      const project = facts.tree.byId.get(b.task.id) ? projectAbove(b.task, tree.byId) : null;
      add(b.task, {
        item: null,
        capture: false,
        projectId: project?.id ?? null,
        projectTitle: project?.title ?? null,
        blocked: true,
        blockedBy: b.blockedBy[0] || waitsOn(tree, edgeIndex, b.task.id) || tr('waits on another task'),
        logged: loggedOf.get(b.task.id) ?? 0,
      });
    }
    for (const c of captures) add(c, { item: null, capture: true, projectId: null, projectTitle: null, blocked: false, blockedBy: '', logged: loggedOf.get(c.id) ?? 0 });
    const on = timers.flatMap((t) => {
      const task = open.get(t.entry.task_id);
      open.delete(t.entry.task_id); // what runs has its own place at the top, not a row
      return task ? [task] : [];
    });
    return { all: open as ReadonlyMap<string, DayTask>, running: on };
  }, [available, blocked, captures, timers, blocks, loggedOf, tree, edgeIndex, facts.tree, date, at, snapshot]);

  const stepsDone = useMemo(() => new Set([...steps].filter(([, own]) => own.some((s) => s.done)).map(([id]) => id)), [steps]);
  const runningIds = useMemo(() => new Set(timers.map((t) => t.entry.task_id)), [timers]);
  const lists = useMemo(
    () => buildMyDayLists({ available, blocked, running: runningIds, tree, edges: edgeIndex, today: date, lastClockIn, stepsDone }),
    [available, blocked, runningIds, tree, edgeIndex, date, lastClockIn, stepsDone],
  );
  const holds = useMemo(() => new Map(lists.rows('bottlenecks').map((r) => [r.task.id, r.holdsUp ?? 0])), [lists]);

  const hexOf = useCallback((t: { task: Node; projectId: string | null }) => agendaHexOf(t.task) ?? (t.projectId ? projectVisionHex(tree, t.projectId) : null), [tree]);
  const stops = useMemo(
    () => (hydrated ? stopsOf({ all, blocks, events: blocks.taken, running: runningIds, hexOf, hexOfBlock: blockHexOf }) : NONE),
    [hydrated, all, blocks, runningIds, hexOf],
  );
  /** What is happening: each timer's task to when its time is up, or the break. */
  const runs = useMemo(() => {
    if (!hydrated) return NONE;
    if (activeBreak) return [{ id: activeBreak.id, taskId: null, title: 'Break', from: clock.of(activeBreak.startedAt), to: Math.max(at + 1, clock.of(breakEndsAt(activeBreak))) }];
    return timers.flatMap((timer) => {
      const task = running.find((t) => t.id === timer.entry.task_id);
      const from = clock.of(isoToEpochMillis(timer.entry.started_at));
      // (one that is not in the day's lists, a habit's say, is running all the same)
      return [{ id: timer.entry.id, taskId: timer.entry.task_id as string, title: timer.task?.title ?? tr('Task'), from, to: task ? runSpan(task, from, at).to : at + 3 }];
    });
  }, [hydrated, activeBreak, timers, running, clock, at]);
  const ahead = useMemo(() => aheadOf(stops, at), [stops, at]);
  const missed = useMemo(() => missedOf(stops, at), [stops, at]);
  /** The time there is no more of: what runs, and what is still to come. */
  const taken = useMemo(() => [...runs, ...ahead], [runs, ahead]);

  /** This day's finished sessions, and its breaks, for the hours gone by. */
  const sessions = useMemo(
    () => (!hydrated ? NONE : [
      ...agenda.entries
        .filter((e) => facts.today(asEpochMillis(e.startsAt)) === date)
        .map((e) => {
          const task = tree.byId.get(e.taskId);
          return { id: e.id, taskId: e.taskId as string | null, title: e.title, from: clock.of(e.startsAt), to: clock.of(e.endsAt), hex: (task && hexOf({ task, projectId: projectAbove(task, tree.byId)?.id ?? null })) ?? SLATE };
        }),
      ...blocks.taken.filter((b) => b.rest && b.to <= at).map((b) => ({ id: b.id, taskId: null, title: b.title, from: b.from, to: b.to, hex: null })),
    ]),
    [hydrated, agenda.entries, blocks.taken, at, facts, date, clock, tree, hexOf],
  );

  return {
    facts,
    clock,
    /** The minute of the day it is. */
    at,
    stop,
    setStop,
    all,
    /** The tasks with a timer, earliest first, as `timers`. */
    running,
    timers,
    splitWays,
    done,
    lists,
    holds,
    steps,
    suggested: blocks.suggested,
    /** Today's focus sessions. */
    focus: blocks.focus,
    /** Every task still to do: what a focus session can take in. */
    open: agenda.allTasks,
    /** Everything with a time today, in order, and the parts of it: still to come, and gone by undone. */
    stops,
    ahead,
    missed,
    runs,
    taken,
    sessions,
  };
}

export type MyDayData = ReturnType<typeof useMyDay>;

/** The project a task is under (a milestone may sit between them). */
function projectAbove(task: Node, byId: ReadonlyMap<string, Node>): Node | null {
  for (let n = task.parent_id ? byId.get(task.parent_id) : undefined, hops = 0; n && hops < 64; n = n.parent_id ? byId.get(n.parent_id) : undefined, hops += 1) {
    if (n.node_type === 'project') return n;
  }
  return null;
}
