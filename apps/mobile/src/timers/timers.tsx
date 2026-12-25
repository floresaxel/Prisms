/**
 * Timers on the phone: the same rules as the web's controller
 * (apps/web/src/components/Timers.tsx), with sheets in place of its dialogs.
 *
 *  - CLOCK-IN with a timer already running asks first: keep the ticked ones
 *    running and split the time, or clock out of them and switch.
 *  - REVIEW: clocking out asks how focused the session was. The timer keeps
 *    running underneath until Save or Later stops it, at the moment Clock out
 *    was pressed; putting the sheet away leaves it running.
 *  - BREAK: clocks out of everything for 5–30 minutes and saves those sessions
 *    as reviewed. A minute before the end it offers to pick them back up; ten
 *    minutes past the end it closes by itself.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { asEpochMillis } from '@prisms/core';
import { newId, useRunningTimers, type PrismsCommands, type RunningTimer } from '@prisms/ui';
import { breakLogEnd, breakPhase, loadBreak, saveBreak, takeBreak, useActiveBreak, type ActiveBreak, type BreakTask } from '@prisms/ui/model/break';
import { tr } from '@prisms/ui/model/terms';

import { useSecond } from '../lib/clock';
import { haptic } from '../ui/haptics';
import { openSheet, showToast } from '../ui/overlay';
import { BreakPromptSheet, ClockInSheet, ReviewSheet } from './sheets';

/** A clock-out waiting for its review. */
export interface ReviewTarget {
  entryId: string;
  taskId: string;
  taskTitle: string;
  startedAt: number;
  /** When Clock out was pressed, while the timer still runs underneath; null once it is already stopped (a switch). */
  endedAt: string | null;
}

export interface TimersApi {
  /** Start a timer: at once when none runs, else after asking to split or switch. */
  requestClockIn: (taskId: string, opts?: { force?: boolean }) => void;
  /** Clock out of these timers, each through its focus review. */
  clockOut: (timers: readonly RunningTimer[]) => void;
  /** Every timer running now (read once a second while on screen: use `useSecond` for the digits). */
  timers: readonly RunningTimer[];
  runningIds: ReadonlySet<string>;
  activeBreak: ActiveBreak | null;
  resumeFromBreak: () => Promise<void>;
  endBreak: () => Promise<void>;
}

/** What the review sheet works with. */
export interface ReviewApi {
  reviews: readonly ReviewTarget[];
  /** Everything a break would clock out of. */
  breakTasks: readonly BreakTask[];
  finish: (action: 'save' | 'later' | 'cancel', focus: number, completed: boolean) => Promise<void>;
  startBreak: (minutes: number, focus: number, completed: boolean) => Promise<void>;
}

const TimersContext = createContext<TimersApi | null>(null);
const ReviewContext = createContext<ReviewApi | null>(null);

export function useTimers(): TimersApi {
  const api = useContext(TimersContext);
  if (!api) throw new Error('useTimers must be used inside <TimersProvider>');
  return api;
}
export function useReviews(): ReviewApi {
  const api = useContext(ReviewContext);
  if (!api) throw new Error('useReviews must be used inside <TimersProvider>');
  return api;
}

/** Breaks being closed right now: a second press while the first is mid-way does nothing. */
const closing = new Set<string>();

export function TimersProvider({ userId, commands, children }: { userId: string; commands: PrismsCommands; children: ReactNode }) {
  // which timers run does not depend on the second; the digits read their own clock
  const [now, setNow] = useState(() => asEpochMillis(Date.now()));
  const { timers } = useRunningTimers(now);
  const timersRef = useRef(timers);
  timersRef.current = timers;

  const [reviews, setReviews] = useState<ReviewTarget[]>([]);
  const reviewsRef = useRef(reviews);
  reviewsRef.current = reviews;
  const sheetUp = useRef(false);

  const activeBreak = useActiveBreak(userId);

  const start = useCallback(
    (taskId: string, force: boolean) =>
      commands.clockIn(taskId, force ? { force: true } : undefined).then(
        () => haptic.bump(),
        () => undefined,
      ),
    [commands],
  );

  /** Queue the reviews of what is being clocked out of, and bring the sheet up. */
  const queueReviews = useCallback((targets: ReviewTarget[]) => {
    if (targets.length === 0) return;
    setReviews((q) => [...q, ...targets.filter((t) => !q.some((r) => r.entryId === t.entryId))]);
    if (sheetUp.current) return;
    sheetUp.current = true;
    openSheet((p) => (
      <ReviewSheet
        {...p}
        onClosed={() => {
          sheetUp.current = false;
          p.onClosed();
        }}
      />
    ));
  }, []);

  const clockOut = useCallback(
    (stopping: readonly RunningTimer[]) => {
      const pressedAt = new Date().toISOString();
      queueReviews(stopping.map((t) => ({ entryId: t.entry.id, taskId: t.entry.task_id, taskTitle: t.task?.title ?? tr('Running task'), startedAt: Date.parse(t.entry.started_at), endedAt: pressedAt })));
    },
    [queueReviews],
  );

  /** A switch stops the old timer now: it must not count against the limit while its review waits. */
  const stopNow = useCallback(
    async (stopping: readonly RunningTimer[]) => {
      const targets: ReviewTarget[] = [];
      for (const t of stopping) {
        await commands.clockOut(t.entry.id);
        targets.push({ entryId: t.entry.id, taskId: t.entry.task_id, taskTitle: t.task?.title ?? tr('Running task'), startedAt: Date.parse(t.entry.started_at), endedAt: null });
      }
      return targets;
    },
    [commands],
  );

  const requestClockIn = useCallback(
    (taskId: string, opts?: { force?: boolean }) => {
      if (loadBreak(userId)) {
        showToast({ text: "You're on a break. Clock back in or end it first.", icon: 'coffee' });
        return;
      }
      const running = timersRef.current;
      if (running.some((t) => t.entry.task_id === taskId)) return;
      setNow(asEpochMillis(Date.now()));
      const force = opts?.force === true;
      if (running.length === 0) {
        void start(taskId, force);
        return;
      }
      openSheet((p) => (
        <ClockInSheet
          {...p}
          taskId={taskId}
          onPick={async (keep) => {
            const stopped = await stopNow(timersRef.current.filter((t) => !keep.has(t.entry.id)));
            await start(taskId, force);
            queueReviews(stopped);
          }}
        />
      ));
    },
    [userId, start, stopNow, queueReviews],
  );

  // ── the review ──
  const stopHeld = useCallback((t: ReviewTarget) => (t.endedAt === null ? Promise.resolve() : commands.clockOut(t.entryId, t.endedAt)), [commands]);
  const finishing = useRef(false);
  const finish = useCallback(
    async (action: 'save' | 'later' | 'cancel', focus: number, completed: boolean) => {
      const head = reviewsRef.current[0];
      if (!head || finishing.current) return;
      finishing.current = true;
      try {
        if (action !== 'cancel') await stopHeld(head);
        if (action === 'save') {
          await commands.review({ entryId: head.entryId, focusFactor: focus, completedSession: completed, taskId: head.taskId });
          if (completed) haptic.done();
          else haptic.bump();
        }
      } finally {
        finishing.current = false;
      }
      setReviews((q) => q.filter((r) => r.entryId !== head.entryId));
    },
    [commands, stopHeld],
  );

  const breakTasks = useMemo<BreakTask[]>(() => {
    const out = new Map<string, string>();
    for (const r of reviews) out.set(r.taskId, r.taskTitle);
    for (const t of timers) if (!out.has(t.entry.task_id)) out.set(t.entry.task_id, t.task?.title ?? tr('Running task'));
    return [...out].map(([taskId, title]) => ({ taskId, title }));
  }, [reviews, timers]);
  const breakTasksRef = useRef(breakTasks);
  breakTasksRef.current = breakTasks;

  const startBreak = useCallback(
    async (minutes: number, focus: number, completed: boolean) => {
      const held = reviewsRef.current;
      const head = held[0];
      // a task this session finished is not one to clock back in to
      const tasks = completed && head ? breakTasksRef.current.filter((t) => t.taskId !== head.taskId) : breakTasksRef.current;
      const heldEntries = new Set(held.map((r) => r.entryId));
      const ended: { entryId: string; taskId: string }[] = [];
      for (const r of held) {
        await stopHeld(r);
        ended.push({ entryId: r.entryId, taskId: r.taskId });
      }
      for (const t of timersRef.current) {
        if (heldEntries.has(t.entry.id)) continue;
        const stopped = await commands.clockOut(t.entry.id).then(
          () => true,
          () => false,
        );
        if (stopped) ended.push({ entryId: t.entry.id, taskId: t.entry.task_id });
      }
      saveBreak(userId, { id: newId(), startedAt: Date.now(), minutes, tasks: [...tasks], prompted: false });
      setReviews([]);
      haptic.bump();
      for (const e of ended) {
        const isHead = e.entryId === head?.entryId;
        await commands
          .review({ entryId: e.entryId, focusFactor: isHead ? focus : 1.0, completedSession: isHead && completed, taskId: e.taskId })
          .catch(() => undefined);
      }
    },
    [commands, stopHeld, userId],
  );

  const closeBreak = useCallback(
    async (b: ActiveBreak, resume: boolean) => {
      const endAt = Date.now();
      if (closing.has(b.id)) return;
      closing.add(b.id);
      try {
        if (resume) {
          const running = loadBreak(userId);
          if (!running || running.id !== b.id) return;
          for (const t of running.tasks) await commands.clockIn(t.taskId, { force: true }).catch(() => undefined);
          haptic.bump();
        }
        const closed = takeBreak(userId, b.id);
        if (!closed) return;
        await commands
          .logBreak({ startedAt: new Date(closed.startedAt).toISOString(), endedAt: new Date(breakLogEnd(closed, endAt)).toISOString(), plannedMinutes: closed.minutes })
          .catch(() => undefined);
      } finally {
        closing.delete(b.id);
      }
    },
    [commands, userId],
  );

  const resumeFromBreak = useCallback(async () => {
    const b = loadBreak(userId);
    if (b) await closeBreak(b, true);
  }, [closeBreak, userId]);
  const endBreak = useCallback(async () => {
    const b = loadBreak(userId);
    if (b) await closeBreak(b, false);
  }, [closeBreak, userId]);

  const runningIds = useMemo(() => new Set(timers.map((t) => t.entry.task_id)), [timers]);
  const api = useMemo<TimersApi>(
    () => ({ requestClockIn, clockOut, timers, runningIds, activeBreak, resumeFromBreak, endBreak }),
    [requestClockIn, clockOut, timers, runningIds, activeBreak, resumeFromBreak, endBreak],
  );
  const reviewApi = useMemo<ReviewApi>(() => ({ reviews, breakTasks, finish, startBreak }), [reviews, breakTasks, finish, startBreak]);

  return (
    <TimersContext.Provider value={api}>
      <ReviewContext.Provider value={reviewApi}>
        {children}
        {activeBreak && <BreakWatcher key={activeBreak.id} userId={userId} brk={activeBreak} close={closeBreak} />}
      </ReviewContext.Provider>
    </TimersContext.Provider>
  );
}

/** Asks once, a minute before the end; closes the break by itself ten minutes past it. */
function BreakWatcher({ userId, brk, close }: { userId: string; brk: ActiveBreak; close: (b: ActiveBreak, resume: boolean) => Promise<void> }) {
  const now = useSecond();
  const phase = breakPhase(brk, now);
  useEffect(() => {
    if (phase === 'expired') {
      void close(brk, false);
      return;
    }
    if ((phase === 'ending' || phase === 'over') && !brk.prompted) {
      saveBreak(userId, { ...brk, prompted: true });
      haptic.done();
      openSheet((p) => <BreakPromptSheet {...p} brk={brk} />);
    }
  }, [phase, brk, userId, close]);
  return null;
}
