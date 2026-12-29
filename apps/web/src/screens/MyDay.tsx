/**
 * My Day (§1.2, web redesign W2/D5) — the re-skinned worklist. The main card's
 * title is a dropdown of which list it shows (myday-lists.ts): All Available (the
 * default), Blocked, Bottlenecks or Overdue — newest task first, Bottlenecks by
 * how many tasks each holds up. A pin at each row's right end keeps that task at
 * the top of that list, on every device (stored on the task). Done today (the same white rows, struck
 * through) is collapsed by default, state in localStorage. Each running task (split focus: up to MAX_OPEN_TIMERS at once)
 * lifts into its own run card with its own Clock out; clocking into another task
 * while one runs asks whether to switch or split (TimersProvider). The topbar
 * pill still clocks out from anywhere (D7). A right rail shows today's plan (with suggestion accept/
 * reject) and a habit summary. Client-side project filter chips scope the list.
 *
 * Load-bearing testids preserved from the old Worklist: worklist, clock-in-*,
 * check-*, progress-* + progress-pct-*, force-clock-in-*. Checking a task off
 * completes it at once, as on Tasks — no confirmation.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';

import {
  ancestorsOf,
  asEpochMillis,
  allDayDates,
  bucketDate,
  initialSortOrder,
  isImplicitDefaultRoadmap,
  isoToEpochMillis,
  MAX_OPEN_TIMERS,
  sortOrderBetween,
  type Instant,
  type Node,
  type NodeType,
  type ProgressValue,
  type TaskStep,
  type TreeIndex,
} from '@prisms/core';
import {
  DepthPrism,
  ThresholdMark,
  Skeleton,
  useActivityInbox,
  useAgenda,
  useBlockedTasks,
  useCommands,
  useDayTimeLeft,
  useDoneToday,
  useFactContext,
  useHabits,
  useIsHydrated,
  useMyDayAvailable,
  usePromoteTargets,
  useRunningTimers,
  useTaskProgress,
  useTaskStepsByTask,
  useTimeBlocksForDay,
  Ic,
  type BlockedTask,
  type CommandContext,
  type DoneTodayItem,
  type MyDayItem,
  type PrismsCommands,
  type PromoteTarget,
} from '@prisms/ui';
import { PageActions, PageHead } from '../components/PageHead';

import { CheckFace } from '../components/CheckFace';
import { CompleteInboxDialog, InboxCheck } from '../components/CompleteInbox';
import { DoneCollapse } from '../components/DoneCollapse';
import { DueDate } from '../components/DueDate';
import { InboxDelete } from '../components/InboxDelete';
import { ListPicker } from '../components/ListPicker';
import { PinButton } from '../components/PinButton';
import { ProjectDot } from '../components/ProjectDot';
import { useMigrateLocalPins } from '../components/useMigrateLocalPins';
import { ProjectPicker } from '../components/ProjectPicker';
import { ScrollRows, twoLineRow, type ScrollResizeAnim } from '../components/ScrollRows';
import { useFocusAfterRender } from '../components/useFocusAfterRender';
import { RunMark } from '../components/RunMark';
import { useSecondClock } from '../components/useSecondClock';
import { StepsToggle, SubstepPanel } from '../components/Substeps';
import { EditableTitle, useTaskDetail, type TaskDetailApi } from '../components/TaskDetail';
import { useTimers } from '../components/Timers';
import { CaptureClockIn, NO_PROJECT_TITLE, useCaptureClockIn } from '../components/CaptureClockIn';
import { TitleLimitRing, titleOverLimit, titleRingShown } from '../components/TitleLimitRing';
import { breakEndsAt, breakRemainingMs, formatCountdown, ON_BREAK_TITLE } from '../break';
import { hourOptions, useClockFormatPref, type ClockFormat } from '../clock-format';
import { UnfocusedTag } from '../components/UnfocusedTag';
import { useNewProject, type NewProjectApi } from '../components/useNewProject';
import { AutomatedMark } from '../components/Why';
import { usePersistedText } from '../drafts';
import { formatElapsed, formatMinutes, loggedAmount } from '../format';
import { listLayout, listLayoutClass } from '../list-layout';
import {
  fitMyDayLists,
  MYDAY_DEFAULT_ROW_PX,
  MYDAY_DONE_MIN_ROWS,
  MYDAY_RESIZE_EASE,
  MYDAY_RESIZE_MS,
  MYDAY_WORK_MIN_ROWS,
  type MyDayFitResult,
} from '../myday-fit';
import { buildMyDayLists, DEFAULT_MYDAY_LIST, emptyText, isMyDayListKey, isPinnedIn, isUniversallyPinned, MYDAY_LIST_LABEL, pinnedFirst, pinnedNodesFirst, withPin, type MyDayListKey } from '../myday-lists';
import { useLinger } from '../linger';
import { useCaptureTargets, useLastClockInByTask } from '../recent-projects';
import { CARD_ENTER_MS, markCompleted, markReopened, ROW_ENTER_CLASS } from '../row-exit';
import { useMeasuredWidth } from '../use-measured-width';
import { useVisibleRows } from '../visible-rows';
import { tr } from '../terms';

/** A wall-clock time in the user's Settings › Clock format ("9:10 PM" / "21:10"). */
function fmtClock(at: string | number, format: ClockFormat): string {
  return new Date(at).toLocaleTimeString([], hourOptions(format));
}

/** Collapse state persisted per view (D5); sections start collapsed. */
function useCollapsed(key: string): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(key) !== '0';
    } catch {
      return true;
    }
  });
  const toggle = () =>
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(key, next ? '1' : '0');
      } catch {
        /* private mode — in-memory only */
      }
      return next;
    });
  return [collapsed, toggle];
}

const LIST_KEY = 'prisms.myday.list';

/** The list last picked in the main card's title, remembered per device. */
function readSavedList(): MyDayListKey {
  try {
    const v = localStorage.getItem(LIST_KEY);
    return isMyDayListKey(v) ? v : DEFAULT_MYDAY_LIST;
  } catch {
    return DEFAULT_MYDAY_LIST;
  }
}

function saveList(key: MyDayListKey) {
  try {
    localStorage.setItem(LIST_KEY, key);
  } catch {
    /* the choice is remembered best-effort */
  }
}

/**
 * Logged time against the estimate. `finished` is for a task already checked off:
 * with nothing logged it says so, rather than calling a finished task "not started".
 */
function ProgressCell({ id, progress, finished = false }: { id: string; progress: ProgressValue; finished?: boolean }) {
  if (progress.estimateMinutes === null) {
    // No estimate means no bar to fill — but the time already spent is still
    // worth seeing, so the cell reports it on its own.
    const spent = progress.consumedMinutes;
    return (
      <div className="px-pbar-sm px-muted" style={{ fontSize: 11 }} data-testid={`logged-${id}`} title="No estimate set">
        {spent > 0 ? `${loggedAmount(spent)} logged` : finished ? 'no time logged' : '0h 00m'}
      </div>
    );
  }
  const over = progress.ratio !== null && progress.ratio > 1;
  const pct = Math.round((progress.ratio ?? 0) * 100);
  const label = progress.consumedMinutes <= 0 ? (finished ? 'no time logged' : 'not started') : `${loggedAmount(progress.consumedMinutes)} logged`;
  return (
    <div className="px-pbar-sm">
      <div className="px-pbar-lbl">
        <span>{label}</span>
        <span data-testid={`progress-pct-${id}`} style={over ? { color: 'var(--px-danger)' } : undefined}>{pct}%</span>
      </div>
      <div className="px-pbar-trk">
        <div className={`px-pbar-fil${over ? ' px-pbar-fil--over' : ''}`} data-testid={`progress-${id}`} style={{ width: `${progress.percent}%` }} />
      </div>
    </div>
  );
}

/**
 * A run card's progress: the session running now counts as logged, up to the
 * second clock (the list's own progress moves once a minute, and reads nothing
 * of a session started since its last tick).
 */
function RunProgressCell({ id, fallback }: { id: string; fallback: ProgressValue }) {
  const live = useTaskProgress(id, useSecondClock());
  return <ProgressCell id={id} progress={live ?? fallback} />;
}

/** One running timer's elapsed time: on its own, so only it renders each second. */
function RunClock({ startedAt }: { startedAt: string }) {
  const now = useSecondClock();
  return <div className="px-run-clock">{formatElapsed(Math.max(0, now - isoToEpochMillis(startedAt)))}</div>;
}

/**
 * The Clock in button, as the My Day draft drew it: a plain bordered button with
 * a SOLID play triangle (the shared icon is an outline) and the label. In compact
 * rows the label hides and the triangle carries it (`aria-label` keeps the name).
 */
function ClockInButton({ testId, disabled, title, danger, label = 'Clock in', onClick }: { testId: string; disabled: boolean; title?: string; danger?: boolean; label?: string; onClick: () => void }) {
  return (
    <button
      className={`px-btn px-btn--sm px-clockin-btn${danger ? ' px-btn--danger' : ''}`}
      disabled={disabled}
      title={title}
      data-testid={testId}
      aria-label={label}
      onClick={onClick}
    >
      <Ic name="play" className="px-ic px-ic--solid" /> <span className="px-btn-lbl">{label}</span>
    </button>
  );
}

const LIMIT_TITLE = `${MAX_OPEN_TIMERS} timers are already running — clock out of one first`;

/** A heading figure still loading: a shimmer the width of a value, so nothing shifts when it lands. */
function StatWait() {
  return <span className="px-skeleton px-head-wait" aria-hidden="true" />;
}

/**
 * The break, in place of the run cards: what it will take you back to, when it
 * ends, and the time left (negative and red once it has run over). Clock back in
 * ends it and restarts those tasks; End break ends it and leaves them stopped.
 */
function BreakCard() {
  const { activeBreak, resumeFromBreak, endBreak } = useTimers();
  const clockFormat = useClockFormatPref();
  const now = useSecondClock(activeBreak !== null);
  if (!activeBreak) return null;
  const left = breakRemainingMs(activeBreak, now);
  const over = left <= -1000;
  return (
    <div className={`px-run-banner px-break-banner${over ? ' px-break-banner--over' : ''}`} data-testid="myday-break">
      <Ic name="coffee" className="px-ic px-break-cup px-break-cup--lg" />
      <div className="px-run-main">
        <div className="px-run-title">On a break · {activeBreak.minutes} min</div>
        <div className="px-run-sub">
          {over ? 'ran over · ' : `until ${fmtClock(breakEndsAt(activeBreak), clockFormat)} · `}
          back to {activeBreak.tasks.map((t) => t.title).join(', ')}
        </div>
      </div>
      <div className="px-run-clock" data-testid="myday-break-countdown">{formatCountdown(left)}</div>
      <button className="px-btn px-btn--sm" data-testid="myday-break-end" onClick={() => void endBreak()}>
        End break
      </button>
      <button className="px-btn px-btn--sm px-btn--primary" data-testid="myday-break-resume" onClick={() => void resumeFromBreak()}>
        <Ic name="play" className="px-ic px-ic--solid" /> <span className="px-btn-lbl">Clock back in</span>
      </button>
    </div>
  );
}


const NO_STEPS: readonly TaskStep[] = [];

/**
 * Only a task that already has steps gets the steps bubble here (Tasks is where
 * a bare task gets its first one). Clicking it expands the checklist under the
 * row; the same open state follows the task into its run card when clocked in.
 */
/** Bottlenecks: how many open tasks wait on this one. */
function HoldsUpTag({ id, count }: { id: string; count: number }) {
  return (
    <span className="px-tag px-tag--amber" data-testid={`holds-up-${id}`} title={tr('Open tasks that depend on this one, all the way down the chain')}>
      <Ic name="net" />holds up {count}
    </span>
  );
}

const AvailableRow = memo(function AvailableRow({ item, tree, clockInLock, todayDate, commands, detail, steps, stepsOpen, onToggleSteps, onCheck, onClockIn, holdsUp, pinned, onPin }: { item: MyDayItem; tree: TreeIndex; clockInLock: string | null; todayDate: string; commands: PrismsCommands; detail: TaskDetailApi; steps: readonly TaskStep[]; stepsOpen: boolean; onToggleSteps: (id: string) => void; onCheck: (item: MyDayItem) => void; onClockIn: (id: string) => void; holdsUp?: number; pinned: boolean; onPin: (task: Node) => void }) {
  const id = item.task.id;
  const hasSteps = steps.length > 0;
  return (
    <>
    <li className={`px-trow${pinned ? ' px-trow--pinned' : ''}`} data-testid={`myday-row-${id}`} data-flip-id={id} data-project={item.projectId ?? ''} {...detail.rowProps(id)}>
      <button className="px-ckb" data-testid={`check-${id}`} aria-label="check off" onClick={() => onCheck(item)}><CheckFace /></button>
      <div className="px-t-main">
        <div className="px-t-title">
          <EditableTitle node={item.task} commands={commands} />
          <AutomatedMark row={item.task} testId={`why-task-${id}`} />
        </div>
        <div className="px-t-meta">
          {item.projectTitle && (
            <span className="px-proj"><ProjectDot tree={tree} projectId={item.projectId} />{item.projectTitle}</span>
          )}
          {item.progress.estimateMinutes !== null && <span>est {formatMinutes(item.progress.estimateMinutes)}</span>}
          {item.priority !== null && <span className="px-prio" title={tr('Parent-project priority — Projects › Decisions')}>prio {item.priority.toFixed(1)}</span>}
        </div>
      </div>
      {holdsUp !== undefined && <HoldsUpTag id={id} count={holdsUp} />}
      {hasSteps && <StepsToggle taskId={id} steps={steps} open={stepsOpen} onToggle={() => onToggleSteps(id)} />}
      <ProgressCell id={id} progress={item.progress} />
      {item.task.due_date && <DueDate chip date={item.task.due_date} todayDate={todayDate} />}
      <ClockInButton testId={`clock-in-${id}`} disabled={clockInLock !== null} title={clockInLock ?? undefined} onClick={() => onClockIn(id)} />
      <PinButton id={id} pinned={pinned} universal={isUniversallyPinned(item.task)} onToggle={() => onPin(item.task)} />
    </li>
    {hasSteps && stepsOpen && (
      <li className="px-sub-wrap" data-flip-id={`sub-${id}`}>
        <SubstepPanel taskId={id} steps={steps} commands={commands} />
      </li>
    )}
    </>
  );
});

/**
 * A blocked task (muted): what blocks it, and Force clock in to override that.
 * Shown under Blocked, and under Bottlenecks / Overdue when it is blocked too.
 */
const BlockedRow = memo(function BlockedRow({ b, tree, projectId, projectTitle, todayDate, clockInLock, commands, detail, onForce, holdsUp, pinned, onPin }: { b: BlockedTask; tree: TreeIndex; projectId: string | null; projectTitle: string | null; todayDate: string; clockInLock: string | null; commands: PrismsCommands; detail: TaskDetailApi; onForce: (id: string) => void; holdsUp?: number; pinned: boolean; onPin: (task: Node) => void }) {
  const id = b.task.id;
  return (
    <li className={`px-trow px-trow--blocked${pinned ? ' px-trow--pinned' : ''}`} data-testid={`myday-blocked-${id}`} data-flip-id={id} data-project={projectId ?? ''} {...detail.rowProps(id)}>
      <span className="px-ckb" style={{ opacity: 0.4 }}><CheckFace /></span>
      <div className="px-t-main">
        <div className="px-t-title" style={{ color: 'var(--px-text-dim)' }}><EditableTitle node={b.task} commands={commands} /></div>
        <div className="px-t-meta">
          {projectTitle && (
            <span className="px-proj"><ProjectDot tree={tree} projectId={projectId} />{projectTitle}</span>
          )}
          {b.blockedBy.length > 0 && <span data-testid={`blocked-by-${id}`}>{b.blockedBy.join(', ')}</span>}
        </div>
      </div>
      {holdsUp !== undefined && <HoldsUpTag id={id} count={holdsUp} />}
      {b.blockedBy.length > 0 ? <span className="px-tag px-tag--red"><Ic name="alert" />{b.blockedBy[0]}</span> : <span className="px-tag px-tag--red"><Ic name="alert" />{tr('waiting on a task')}</span>}
      {b.task.due_date && <DueDate chip date={b.task.due_date} todayDate={todayDate} />}
      <ClockInButton
        testId={`force-clock-in-${id}`}
        danger
        label="Force clock in"
        disabled={clockInLock !== null}
        title={clockInLock ?? 'Override the blocker and start the timer'}
        onClick={() => onForce(id)}
      />
      <PinButton id={id} pinned={pinned} universal={isUniversallyPinned(b.task)} onToggle={() => onPin(b.task)} />
    </li>
  );
});

/**
 * A task finished today, laid out like an All Available row (same card, same
 * project / estimate line, same logged-vs-estimate cell) so the two lists read
 * as one: the filled green tick and the struck-through title are what say "done".
 */
const DoneRow = memo(function DoneRow({ item, tree, commands, detail }: { item: DoneTodayItem; tree: TreeIndex; commands: PrismsCommands; detail: TaskDetailApi }) {
  const id = item.task.id;
  return (
    <li className="px-trow px-trow--done" data-testid={`myday-done-${id}`} data-project={item.projectId ?? ''} {...detail.rowProps(id)}>
      <button className="px-ckb px-ckb--done" data-testid={`reopen-${id}`} aria-label="Reopen" title="Reopen" onClick={() => {
          markReopened(id); // its check drains, with the reopen sound
          void commands.uncheck(id);
        }}><CheckFace /></button>
      <div className="px-t-main">
        <div className="px-t-title"><EditableTitle node={item.task} commands={commands} /></div>
        <div className="px-t-meta">
          {item.projectTitle && (
            <span className="px-proj"><ProjectDot tree={tree} projectId={item.projectId} />{item.projectTitle}</span>
          )}
          {item.progress.estimateMinutes !== null && <span>est {formatMinutes(item.progress.estimateMinutes)}</span>}
        </div>
      </div>
      <ProgressCell id={id} progress={item.progress} finished />
      {item.unfocused && <UnfocusedTag />}
    </li>
  );
});

const MyDayCaptureForm = memo(function MyDayCaptureForm({
  captureTargets,
  promoteTargets,
  newProject,
  clockInLock,
  ctxFacts,
  activities,
  commands,
  requestClockIn,
}: {
  captureTargets: ReturnType<typeof useCaptureTargets>;
  promoteTargets: PromoteTarget[];
  newProject: NewProjectApi | undefined;
  clockInLock: string | null;
  ctxFacts: ReturnType<typeof useFactContext>;
  activities: Node[];
  commands: PrismsCommands;
  requestClockIn: (taskId: string) => void;
}) {
  const [captureTitle, setCaptureTitle] = usePersistedText('myday.capture');
  // The project captures go into, as on Tasks. '' = Unassigned (listed under the bar
  // until assigned). Held while you stay on My Day; a project since gone counts as none.
  const [captureTo, setCaptureTo] = useState('');
  const captureTarget = promoteTargets.find((t) => t.id === captureTo) ?? null;
  // Choosing where captures go moves focus on, so Enter captures: to Capture when a
  // title is typed, else back to the title field to type one first.
  const captureInput = useRef<HTMLInputElement>(null);
  const captureButton = useRef<HTMLButtonElement>(null);
  const focusAfter = useFocusAfterRender();
  const pickCaptureTo = (id: string) => {
    setCaptureTo(id);
    focusAfter(captureTitle.trim() === '' || titleOverLimit(captureTitle) ? captureInput : captureButton);
  };
  // "Clock in" beside Capture: clock into the new task at once (a project is needed)
  const [captureClockIn, setCaptureClockIn] = useCaptureClockIn();
  const clockInBlocked = clockInLock ?? (captureTarget ? null : tr(NO_PROJECT_TITLE));
  // past the title limit the ring turns red and Capture greys out (the core would refuse it)
  const overLimit = titleOverLimit(captureTitle);
  async function capture(e: FormEvent) {
    e.preventDefault();
    const t = captureTitle.trim();
    if (t === '' || overLimit) return;
    // read "today" at the moment of capture, not the minute clock — right at the day reset they differ.
    const dueDate = ctxFacts.today(asEpochMillis(Date.now()));
    if (captureTarget) {
      // straight into the chosen project, at the end of its list, due today — so it joins Available now
      const last = ctxFacts.tree.childrenByParent.get(captureTarget.id)?.at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      const id = await commands.createTask({ parentId: captureTarget.id, title: t, sortOrder, dueDate });
      if (captureClockIn && clockInBlocked === null) requestClockIn(id);
    } else {
      const last = activities.at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      await commands.createActivity({ title: t, sortOrder, dueDate });
    }
    setCaptureTitle('');
  }
  return (
    <form className="px-capture px-capture--day" onSubmit={capture}>
      <span className={`px-capture-title${titleRingShown(captureTitle) ? ' px-capture-title--ring' : ''}`}>
        <input
          ref={captureInput}
          data-testid="myday-capture-title"
          aria-label={tr('Capture a task for today')}
          placeholder={tr('Capture task')}
          aria-invalid={overLimit || undefined}
          value={captureTitle}
          onChange={(e) => setCaptureTitle(e.target.value)}
        />
        <TitleLimitRing text={captureTitle} testId="myday-capture-title-limit" />
      </span>
      <span className="px-capture-to">
        <ProjectPicker
          variant="field"
          targets={captureTargets}
          value={captureTarget?.id ?? ''}
          onChange={pickCaptureTo}
          testId="myday-capture-project"
          ariaLabel="Capture into"
          title="Where new captures go — stays selected until you leave My Day"
          placeholder="Unassigned — assign later"
          noneLabel="Unassigned — assign later"
          newProject={newProject}
        />
      </span>
      <button ref={captureButton} className="px-btn px-btn--primary" type="submit" data-testid="myday-capture-add" disabled={overLimit}>Capture</button>
      <CaptureClockIn checked={captureClockIn} onChange={setCaptureClockIn} disabledReason={clockInBlocked} testId="myday-capture-clockin" />
    </form>
  );
});

export function MyDay({ ctx, onNavigate }:{ ctx: CommandContext; onNavigate?: (href: string) => void }) {
  // The screen's own width (not the window's — the sidebar rail changes it too)
  // decides whether the right rail sits beside the list or under it.
  const [viewRef, viewWidth] = useMeasuredWidth();
  // "Available now" shows this many rows and scrolls for the rest: 10 in a
  // maximised window, proportionally fewer as it shrinks, never under 3.
  const availableRows = useVisibleRows();
  // The screen itself moves once a minute (`nowMin`: status, agenda, habits). What
  // counts seconds (RunClock, RunProgressCell, BreakCard) reads the second clock on
  // its own, shared with the topbar timer so every counter ticks together.
  const clockFormat = useClockFormatPref();
  const [nowMin, setNowMin] = useState<Instant>(asEpochMillis(Date.now()));
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNowMin(asEpochMillis(Date.now()));
    const first = setTimeout(() => {
      tick();
      interval = setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    };
  }, []);

  const ctxFacts = useFactContext();
  const commands = useCommands(ctx);
  const detail = useTaskDetail();
  const hydrated = useIsHydrated();
  // split focus: up to MAX_OPEN_TIMERS run at once; each gets its own card below
  const { timers: runningTimers, splitWays } = useRunningTimers(nowMin);
  const running = runningTimers.at(-1) ?? null; // the latest — "Why this matters" follows it
  const timersApi = useTimers();
  const atLimit = runningTimers.length >= MAX_OPEN_TIMERS;
  const onBreak = timersApi.activeBreak;
  /** Why Clock in is off right now (a break, or the timer limit), or null when it is on. */
  const clockInLock = onBreak ? ON_BREAK_TITLE : atLimit ? LIMIT_TITLE : null;

  const allActionable = useMyDayAvailable(nowMin);
  const blocked = useBlockedTasks(nowMin);
  const done = useDoneToday(nowMin);
  // (kept a moment once empty, so the last row reopened still drains and closes)
  const showDone = useLinger(done.length > 0);
  const dayLeft = useDayTimeLeft(nowMin);
  const timeBlocks = useTimeBlocksForDay(nowMin);
  const agenda = useAgenda(nowMin);
  const habits = useHabits(nowMin);

  const stepsByTask = useTaskStepsByTask();
  /** Tasks whose steps are expanded (a row and its run card share it). */
  const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(() => new Set());
  const toggleSteps = useCallback((taskId: string) =>
    setOpenSteps((s) => {
      const next = new Set(s);
      if (!next.delete(taskId)) next.add(taskId);
      return next;
    }), []);

  const runningTaskIds = useMemo(() => new Set(runningTimers.map((t) => t.entry.task_id)), [runningTimers]);
  const todayDate = ctxFacts.today(nowMin);

  // ── the main card's list: All Available, Blocked, Bottlenecks or Overdue ──
  const [listKey, setListKey] = useState<MyDayListKey>(readSavedList);
  const chooseList = useCallback((key: MyDayListKey) => {
    setListKey(key);
    saveList(key);
  }, []);
  // Started: tasks with time logged (last clock-in) or a step ticked off
  const lastClockIn = useLastClockInByTask();
  const stepsDone = useMemo(() => new Set([...stepsByTask].filter(([, steps]) => steps.some((s) => s.done)).map(([id]) => id)), [stepsByTask]);
  const lists = useMemo(
    () => buildMyDayLists({ available: allActionable, blocked, running: runningTaskIds, tree: ctxFacts.tree, edges: ctxFacts.edgeIndex, today: todayDate, lastClockIn, stepsDone }),
    [allActionable, blocked, runningTaskIds, ctxFacts.tree, ctxFacts.edgeIndex, todayDate, lastClockIn, stepsDone],
  );
  // pins live on the task (attributes.myday_pins), so they follow you to every device
  useMigrateLocalPins(hydrated, ctxFacts.tree, commands);
  const listRows = useMemo(() => pinnedFirst(lists.rows(listKey), (task) => isPinnedIn(task, listKey)), [lists, listKey]);
  const togglePin = useCallback((task: Node) => {
    const latest = ctxFacts.tree.byId.get(task.id) ?? task;
    void commands.setNodeAttributes(task.id, withPin(latest, listKey, !isPinnedIn(latest, listKey)));
  }, [ctxFacts.tree, commands, listKey]);

  const [projectFilter, setProjectFilter] = useState<string | null>(null); // null = All
  // chip set = the projects present in the list shown, in its order.
  const projectChips = useMemo(
    () =>
      Array.from(
        listRows.reduce((m, r) => {
          if (r.projectId && r.projectTitle && !m.has(r.projectId)) m.set(r.projectId, r.projectTitle);
          return m;
        }, new Map<string, string>()),
      ),
    [listRows],
  );
  // a project with nothing in the list now shown filters nothing
  const activeFilter = projectChips.some(([pid]) => pid === projectFilter) ? projectFilter : null;
  const filtered = useMemo(() => (activeFilter ? listRows.filter((r) => r.projectId === activeFilter) : listRows), [activeFilter, listRows]);

  // ── capture (same Inbox as Tasks, but dated today: it was captured FOR today) ──
  // An Inbox item has no parent, so it is not in the worklist above; the ones due
  // today are listed under the bar until they are promoted into a project, where
  // they join Available now with their date intact.
  const activities = useActivityInbox();
  const promoteTargets = usePromoteTargets();
  // the capture bar lists projects last clocked into first (recent-projects.ts)
  const captureTargets = useCaptureTargets();
  const newProject = useNewProject(commands);
  const capturedToday = useMemo(
    () => pinnedNodesFirst(activities.filter((a) => a.due_date === todayDate), isUniversallyPinned),
    [activities, todayDate],
  );
  // the capture whose "complete" dialog is open
  const [completing, setCompleting] = useState<Node | null>(null);

  const [doneCollapsed, toggleDone] = useCollapsed('prisms.myday.done');
  const { stacked } = listLayout(viewWidth);
  const doneOpen = showDone && !doneCollapsed;
  const filteredIds = useMemo(() => filtered.map((r) => r.task.id), [filtered]);
  const requestClockIn = timersApi.requestClockIn;
  const clockInTask = useCallback((id: string) => requestClockIn(id), [requestClockIn]);
  const forceClockInTask = useCallback((id: string) => requestClockIn(id, { force: true }), [requestClockIn]);

  // ── fit the viewport without outer page scrolling when side-by-side ──
  const colsRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const bannerListRef = useRef<HTMLDivElement>(null);
  const runStackRef = useRef<HTMLDivElement>(null);
  const workCardRef = useRef<HTMLDivElement>(null);
  const workListRef = useRef<HTMLUListElement>(null);
  const doneWrapRef = useRef<HTMLDivElement>(null);
  const doneCardRef = useRef<HTMLDivElement>(null);
  const doneListRef = useRef<HTMLUListElement>(null);

  interface MyDayFitState extends MyDayFitResult {
    doneOpen: boolean;
    resizeAnim: ScrollResizeAnim;
    doneResizeAnim: ScrollResizeAnim;
  }

  const [fit, setFit] = useState<MyDayFitState | null>(null);
  const fitRef = useRef<MyDayFitState | null>(null);
  fitRef.current = fit;
  const prevFitCtx = useRef({ hydrated, timersCount: runningTimers.length, viewWidth, contentH: 0 });

  const recomputeFit = (trigger: 'layout' | 'resize') => {
    const cols = colsRef.current;
    const left = leftRef.current;
    if (stacked || !cols || !left) {
      if (fitRef.current !== null) setFit(null);
      return;
    }
    const content = cols.closest<HTMLElement>('.px-content');
    if (!content) {
      if (fitRef.current !== null) setFit(null);
      return;
    }
    const padBot = parseFloat(getComputedStyle(content).paddingBottom) || 0;
    const top = cols.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
    const availPx = content.clientHeight - top - padBot;

    const animDelta = (container: HTMLElement | null): number => {
      if (!container) return 0;
      let delta = 0;
      for (const child of Array.from(container.children)) {
        if (!(child instanceof HTMLElement)) continue;
        if (child.classList.contains('px-row-ghost')) {
          const cs = getComputedStyle(child);
          delta -= child.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
        } else if (child.classList.contains(ROW_ENTER_CLASS)) {
          const curH = child.getBoundingClientRect().height;
          const fullH = child.scrollHeight;
          if (fullH > curH) delta += fullH - curH;
        }
      }
      return delta;
    };

    const rowHeightOf = (ul: HTMLUListElement | null, card: HTMLDivElement | null): number => {
      if (!ul || !card) return MYDAY_DEFAULT_ROW_PX;
      let maxH = NaN;
      let seen = 0;
      for (const el of Array.from(ul.children)) {
        if (!(el instanceof HTMLElement) || !el.classList.contains('px-trow') || el.classList.contains('px-row-ghost') || el.classList.contains(ROW_ENTER_CLASS)) {
          continue;
        }
        const h = twoLineRow(el, card);
        if (h > 0) maxH = Number.isNaN(maxH) ? h : Math.max(maxH, h);
        seen += 1;
        if (seen >= 5) break;
      }
      return maxH > 0 ? maxH : MYDAY_DEFAULT_ROW_PX;
    };

    const workCard = workCardRef.current;
    const workUl = workListRef.current;
    const doneWrap = doneWrapRef.current;
    const doneCard = doneCardRef.current;
    const doneUl = doneListRef.current;
    const workBorder = workCard ? workCard.offsetHeight - workCard.clientHeight : 0;
    const doneBorder = doneOpen && doneCard ? doneCard.offsetHeight - doneCard.clientHeight : 0;
    const leftBase = left.offsetHeight - (workCard?.offsetHeight ?? 0) - (doneWrap?.offsetHeight ?? 0);
    const chromePx = Math.max(0, leftBase + workBorder + doneBorder + animDelta(runStackRef.current) + animDelta(bannerListRef.current));

    const result = fitMyDayLists({
      availPx,
      chromePx,
      workNaturalPx: workUl ? workUl.scrollHeight : 0,
      workMinPx: Math.ceil(MYDAY_WORK_MIN_ROWS * rowHeightOf(workUl, workCard)) + 2,
      doneOpen,
      doneNaturalPx: doneUl ? doneUl.scrollHeight : 0,
      doneMinPx: Math.ceil(MYDAY_DONE_MIN_ROWS * rowHeightOf(doneUl, doneCard)) + 2,
    });

    const prev = fitRef.current;
    const ctxPrev = prevFitCtx.current;
    const contentH = content.clientHeight;
    let resizeAnim: ScrollResizeAnim;
    if (
      trigger === 'resize' ||
      !ctxPrev.hydrated ||
      !hydrated ||
      prev === null ||
      viewWidth !== ctxPrev.viewWidth ||
      Math.abs(contentH - ctxPrev.contentH) >= 1
    ) {
      resizeAnim = { kind: 'none' };
    } else if (runningTimers.length < ctxPrev.timersCount) {
      resizeAnim = { kind: 'timer-exit' };
    } else if (runningTimers.length > ctxPrev.timersCount) {
      resizeAnim = { kind: 'timer-enter', duration: CARD_ENTER_MS, easing: MYDAY_RESIZE_EASE };
    } else {
      resizeAnim = { kind: 'smooth', duration: MYDAY_RESIZE_MS, easing: MYDAY_RESIZE_EASE };
    }
    prevFitCtx.current = { hydrated, timersCount: runningTimers.length, viewWidth, contentH };

    if (!result) {
      if (prev !== null) setFit(null);
      return;
    }
    const doneJustOpened = doneOpen && prev !== null && !prev.doneOpen;
    const doneResizeAnim: ScrollResizeAnim = doneJustOpened ? { kind: 'none' } : resizeAnim;
    if (
      prev !== null &&
      prev.workMaxPx === result.workMaxPx &&
      prev.doneMaxPx === result.doneMaxPx &&
      prev.railMaxPx === result.railMaxPx &&
      prev.doneOpen === doneOpen
    ) {
      return;
    }
    setFit({ ...result, doneOpen, resizeAnim, doneResizeAnim });
  };

  const latestRecomputeFit = useRef(recomputeFit);
  latestRecomputeFit.current = recomputeFit;

  useLayoutEffect(() => {
    latestRecomputeFit.current('layout');
  }, [
    stacked,
    viewWidth,
    hydrated,
    runningTimers.length,
    splitWays,
    onBreak,
    doneOpen,
    showDone,
    capturedToday.length,
    openSteps.size,
    listKey,
    filtered.length,
    done.length,
    projectChips.length,
    activeFilter,
  ]);

  useEffect(() => {
    if (stacked) return undefined;
    let raf = 0;
    const onResize = () => latestRecomputeFit.current('resize');
    const onObserve = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        latestRecomputeFit.current('resize');
      });
    };
    window.addEventListener('resize', onResize, { passive: true });
    const content = colsRef.current?.closest<HTMLElement>('.px-content') ?? null;
    const ro = content && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onObserve) : null;
    if (ro && content) ro.observe(content);
    // and once the web fonts are in: swapping them in after the first fit changes the
    // headers' height with nothing above noticing, which left the lists' fit a pixel
    // stale until the next unrelated refit (opening a steps panel, say). Not a
    // ResizeObserver on the column: that refits mid-animation and cuts it short.
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    fonts?.addEventListener?.('loadingdone', onObserve);
    void fonts?.ready?.then(onObserve);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      fonts?.removeEventListener?.('loadingdone', onObserve);
      ro?.disconnect();
    };
  }, [stacked]);

  const doneReady = fit === null || fit.doneOpen === doneOpen;

  const plannedMin = useMemo(() => timeBlocks.reduce((sum, b) => sum + (b.allDay ? 0 : (b.endsAt - b.startsAt) / 60_000), 0), [timeBlocks]);
  const dateLabel = useMemo(() => new Date(nowMin).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }), [nowMin]);

  // ── check-off: straight from the row, as on Tasks (the row leaves with the completion flourish) ──
  const checkOff = useCallback((item: MyDayItem) => {
    markCompleted(item.task.id);
    // a task scheduled on today's plan is still logged to its block, without asking
    void commands.checkOff(item.task.id, item.scheduled ? { completedInBlockId: item.committedBlockId } : undefined);
  }, [commands]);

  return (
    <section ref={viewRef} className={`px-list${listLayoutClass(viewWidth)}`}>
      {/* the day's numbers sit in the heading as plain text, not chips: they are read, not pressed */}
      <PageHead className="px-page-head--stats">
        <h1>My Day</h1>
        <span className="px-page-sub">{dateLabel}</span>
        {/* The figures wait for the data like the rest of the page: before it is in,
            time left is reckoned from default settings and Done counts nothing, so
            showing them early meant numbers that changed a moment later. */}
        <span className="px-head-stats" aria-busy={!hydrated}>
          <span className="px-head-stat"><Ic name="clock" /> Time left today {hydrated ? <b className="px-num" data-testid="day-left">{formatMinutes(dayLeft)}</b> : <StatWait />}</span>
          <span className="px-head-stat"><Ic name="cal" /> Planned {hydrated ? <b className="px-num">{formatMinutes(Math.round(plannedMin))}</b> : <StatWait />}</span>
          <span className="px-head-stat"><Ic name="check" /> Done {hydrated ? <b data-testid="chip-done">{done.length}</b> : <StatWait />}</span>
          {hydrated && blocked.length > 0 && (
            <button type="button" className="px-head-stat px-head-stat--warn" title={tr('Show the blocked tasks')} onClick={() => chooseList('blocked')}>
              <Ic name="alert" /> <b data-testid="chip-blocked">{blocked.length} blocked</b>
            </button>
          )}
        </span>
        <PageActions>
          <button className="px-btn px-btn--sm" onClick={() => onNavigate?.('/agenda')}><Ic name="cal" /> {tr('Open agenda')}</button>
        </PageActions>
      </PageHead>

      <div
        ref={colsRef}
        className="px-day-cols"
        style={!stacked && fit ? ({ '--px-day-avail': `${fit.railMaxPx}px` } as CSSProperties) : undefined}
      >
        <div ref={leftRef} className="px-day-left">
          <div ref={bannerListRef} data-banner-list>
            {onBreak && (
              <div className="px-day-banner">
                <BreakCard />
              </div>
            )}
          </div>
          {/* cards arrive and depart with an animation (row-exit.ts). The stack mounts
              once data is in, so a timer already running does not "arrive" on load. */}
          {hydrated && (
            <div ref={runStackRef} data-card-list data-testid="run-stack">
              {runningTimers.map((t) => {
                const item = allActionable.find((it) => it.openEntryId === t.entry.id) ?? null;
                const taskId = t.entry.task_id;
                const steps = stepsByTask.get(taskId) ?? NO_STEPS;
                const stepsOpen = steps.length > 0 && openSteps.has(taskId);
                return (
                  <div key={t.entry.id} className={`px-run-card${stepsOpen ? ' px-run-card--steps' : ''}`} data-testid={`run-card-${t.entry.id}`}>
                    <div className="px-run-banner" data-testid="run-banner" data-task={taskId} {...detail.rowProps(taskId)}>
                      <RunMark tone="blue" shape="pentagon" testId="run-mark" />
                      <div className="px-run-main">
                        <div className="px-run-title">{t.task?.title ?? tr('Running task')}</div>
                        <div className="px-run-sub">
                          {item?.projectTitle && (
                            <>
                              <span className="px-proj"><ProjectDot tree={ctxFacts.tree} projectId={item.projectId} />{item.projectTitle}</span>
                              {' · '}
                            </>
                          )}
                          clocked in {fmtClock(t.entry.started_at, clockFormat)}
                          {splitWays > 1 && ` · logging 1/${splitWays}`}
                        </div>
                      </div>
                      {steps.length > 0 && <StepsToggle taskId={taskId} steps={steps} open={stepsOpen} onToggle={() => toggleSteps(taskId)} />}
                      {item && <RunProgressCell id={item.task.id} fallback={item.progress} />}
                      <RunClock startedAt={t.entry.started_at} />
                      <button
                        className="px-btn px-btn--sm px-run-stop"
                        data-testid={`run-clock-out-${t.entry.task_id}`}
                        aria-label={`Clock out of ${t.task?.title ?? tr('this task')}`}
                        onClick={() => void timersApi.clockOut([t])}
                      >
                        <Ic name="stop" className="px-ic px-ic--solid" /> <span className="px-btn-lbl">Clock out</span>
                      </button>
                    </div>
                    {stepsOpen && (
                      <div className="px-run-steps">
                        <SubstepPanel taskId={taskId} steps={steps} commands={commands} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="px-sec px-sec--pick">
            <ListPicker
              value={listKey}
              label={MYDAY_LIST_LABEL[listKey]}
              groups={[{ options: lists.options }]}
              onChange={chooseList}
              testId="myday-list-pick"
            />
            <span className="px-sec-cnt" data-testid="myday-list-count">· {filtered.length}</span>
            {projectChips.length > 1 && (
              <span className="px-fchips" data-testid="myday-filters">
                <button className={`px-fchip${activeFilter === null ? ' px-fchip--on' : ''}`} data-testid="filter-all" onClick={() => setProjectFilter(null)}>All</button>
                {projectChips.map(([pid, title]) => (
                  <button key={pid} className={`px-fchip${activeFilter === pid ? ' px-fchip--on' : ''}`} data-testid={`filter-${pid}`} onClick={() => setProjectFilter(pid)}>
                    <ProjectDot tree={ctxFacts.tree} projectId={pid} />{title}
                  </button>
                ))}
              </span>
            )}
            <span className="px-sec-ln" />
          </div>
          <ScrollRows
            testId="worklist"
            maxRows={availableRows}
            maxHeightPx={fit?.workMaxPx ?? null}
            resizeAnim={fit?.resizeAnim ?? null}
            swapKey={listKey}
            flipOrder={filteredIds}
            cardRef={workCardRef}
            listRef={workListRef}
          >
            {filtered.length === 0 &&
              (hydrated ? (
                <li className="px-trow px-muted">{emptyText(listKey)}</li>
              ) : (
                <li className="px-trow"><Skeleton testId="worklist-skeleton" /></li>
              ))}
            {filtered.map((row) => {
              const id = row.task.id;
              const pinned = isPinnedIn(row.task, listKey);
              return row.item ? (
                <AvailableRow
                  key={id}
                  item={row.item}
                  tree={ctxFacts.tree}
                  clockInLock={clockInLock}
                  todayDate={todayDate}
                  commands={commands}
                  detail={detail}
                  steps={stepsByTask.get(id) ?? NO_STEPS}
                  stepsOpen={openSteps.has(id)}
                  onToggleSteps={toggleSteps}
                  onCheck={checkOff}
                  onClockIn={clockInTask}
                  holdsUp={row.holdsUp}
                  pinned={pinned}
                  onPin={togglePin}
                />
              ) : row.blocked ? (
                <BlockedRow
                  key={id}
                  b={row.blocked}
                  tree={ctxFacts.tree}
                  projectId={row.projectId}
                  projectTitle={row.projectTitle}
                  todayDate={todayDate}
                  clockInLock={clockInLock}
                  commands={commands}
                  detail={detail}
                  onForce={forceClockInTask}
                  holdsUp={row.holdsUp}
                  pinned={pinned}
                  onPin={togglePin}
                />
              ) : null;
            })}
          </ScrollRows>

          <MyDayCaptureForm
            captureTargets={captureTargets}
            promoteTargets={promoteTargets}
            newProject={newProject}
            clockInLock={clockInLock}
            ctxFacts={ctxFacts}
            activities={activities}
            commands={commands}
            requestClockIn={timersApi.requestClockIn}
          />
          {capturedToday.length > 0 && (
            <>
              <div className="px-sec">
                Captured for today <span className="px-sec-cnt">· {capturedToday.length} {tr('— assign to a project to work on it')}</span>
                <span className="px-sec-ln" />
              </div>
              <ul className="px-rows" data-testid="myday-captured">
                {capturedToday.map((a) => (
                  <CapturedRow key={a.id} activity={a} targets={promoteTargets} newProject={newProject} commands={commands} detail={detail} onComplete={setCompleting} />
                ))}
              </ul>
            </>
          )}
          <CompleteInboxDialog activity={completing} targets={promoteTargets} newProject={newProject} commands={commands} onClose={() => setCompleting(null)} />

          {showDone && (
            <>
              <button className="px-sec px-sec--clps" data-testid="sec-done" aria-expanded={!doneCollapsed} onClick={toggleDone}>
                <Ic name="chevd" className="px-ic px-sec-cv" /> Done today <span className="px-sec-cnt">· {done.length}</span><span className="px-sec-ln" />
              </button>
              {/* as tall as Available now at most, scrolling (with its glass ends) for the rest */}
              <DoneCollapse open={!doneCollapsed} ready={doneReady} testId="done-collapse" wrapRef={doneWrapRef}>
                <ScrollRows
                  testId="done-list"
                  maxRows={availableRows}
                  maxHeightPx={fit?.doneMaxPx ?? null}
                  resizeAnim={fit?.doneResizeAnim ?? null}
                  cardRef={doneCardRef}
                  listRef={doneListRef}
                >
                  {done.map((d) => (
                    <DoneRow key={d.task.id} item={d} tree={ctxFacts.tree} commands={commands} detail={detail} />
                  ))}
                </ScrollRows>
              </DoneCollapse>
            </>
          )}
        </div>

        <div className="px-day-rail">
          {running && <WhyThisMatters taskId={running.entry.task_id} tree={ctxFacts.tree} />}
          <TodayPlan blocks={agenda.blocks} now={nowMin} ctxFacts={ctxFacts} commands={commands} onNavigate={onNavigate} />
          <HabitsToday habits={habits} onNavigate={onNavigate} />
        </div>
      </div>

    </section>
  );
}

/**
 * An Inbox item captured for today. It has no parent yet, so it cannot be clocked
 * into from here — promoting it (as on Tasks) makes it a real task, which keeps
 * its due date and moves up into Available now.
 */
const CapturedRow = memo(function CapturedRow({ activity, targets, newProject, commands, detail, onComplete }: { activity: Node; targets: PromoteTarget[]; newProject: NewProjectApi | undefined; commands: PrismsCommands; detail: TaskDetailApi; onComplete: (activity: Node) => void }) {
  // Same as the Tasks Inbox row: nothing preselected, so Assign waits for a choice —
  // and picking a project moves focus on to Assign, so pick + Enter assigns.
  const [parentId, setParentId] = useState('');
  const selected = targets.some((t) => t.id === parentId) ? parentId : '';
  const assign = useRef<HTMLButtonElement>(null);
  const focusAfter = useFocusAfterRender();
  const pinned = isUniversallyPinned(activity);
  return (
    <li className={`px-trow px-trow--inbox${pinned ? ' px-trow--pinned' : ''}`} data-testid={`myday-captured-${activity.id}`} {...detail.rowProps(activity.id)}>
      <InboxCheck activity={activity} onComplete={() => onComplete(activity)} testId={`myday-captured-check-${activity.id}`} />
      <div className="px-t-main">
        <div className="px-t-title">
          <EditableTitle node={activity} commands={commands} />
          {pinned && <span className="px-t-pinned" title="Pinned to top"><Ic name="pinned" /></span>}
        </div>
      </div>
      <span className="px-due px-due--today"><Ic name="cal" />Today</span>
      <span className="px-promote">
        <ProjectPicker
          targets={targets}
          value={selected}
          onChange={(id) => {
            setParentId(id);
            if (id !== '') focusAfter(assign);
          }}
          testId={`myday-promote-target-${activity.id}`}
          newProject={newProject}
        />
        <button
          ref={assign}
          className="px-btn px-btn--sm px-btn--primary"
          data-testid={`myday-promote-${activity.id}`}
          disabled={selected === ''}
          onClick={() => void commands.promoteActivity(activity.id, { parentId: selected })}
        >
          Assign
        </button>
      </span>
      <InboxDelete title={activity.title} testId={`myday-captured-delete-${activity.id}`} onDelete={() => void commands.softDelete(activity.id)} />
    </li>
  );
});

/** Right-rail "Today's plan": today's blocks with suggestion accept/reject (D5). */
const TodayPlan = memo(function TodayPlan({
  blocks: allBlocks,
  now,
  ctxFacts,
  commands,
  onNavigate,
}: {
  blocks: ReturnType<typeof useAgenda>['blocks'];
  now: Instant;
  ctxFacts: ReturnType<typeof useFactContext>;
  commands: ReturnType<typeof useCommands>;
  onNavigate?: (href: string) => void;
}) {
  const clockFormat = useClockFormatPref();
  const today = ctxFacts.today(now);
  const blocks = useMemo(
    () =>
      allBlocks
        .filter(
          (b) =>
            !b.superseded &&
            (b.allDay
              ? allDayDates(b.startsAt, b.endsAt, ctxFacts.timezone).includes(today)
              : bucketDate(b.startsAt, ctxFacts.dayResetHour, ctxFacts.timezone) === today),
        )
        .sort((a, b) => a.startsAt - b.startsAt),
    [allBlocks, ctxFacts.dayResetHour, ctxFacts.timezone, today],
  );

  return (
    <div className="px-card">
      <div className="px-card-h">Today’s plan <span className="px-hint">{tr('from Agenda')}</span></div>
      <div style={{ padding: '4px 0 6px' }}>
        {blocks.length === 0 && <div className="px-rail-block" style={{ borderStyle: 'dashed' }}><span className="px-grow px-muted">Nothing planned yet.</span></div>}
        {blocks.map((b) => {
          const node = b.taskId ? ctxFacts.tree.byId.get(b.taskId) : undefined;
          const isHabit = node?.habit_id != null;
          const now2 = !b.allDay && b.startsAt <= now && now <= b.endsAt;
          const tone = b.status === 'suggested' ? 'sugg' : b.anchored ? 'anchored' : isHabit ? 'habit' : 'committed';
          const range = b.allDay ? 'All day' : `${fmtClock(b.startsAt, clockFormat)} – ${fmtClock(b.endsAt, clockFormat)}`;
          return (
            <div className={`px-rail-block px-rail-block--${tone}`} key={b.id}>
              <span className="px-rail-time">{range}</span>
              <span className="px-grow">{b.title}</span>
              {b.status === 'suggested' ? (
                <span className="px-mini-act">
                  <button className="px-mini-btn px-mini-btn--ok" data-testid={`rail-accept-${b.id}`} title="Accept suggestion" onClick={() => void commands.acceptSuggestion(b.id)}><Ic name="check" /></button>
                  <button className="px-mini-btn px-mini-btn--no" data-testid={`rail-reject-${b.id}`} title="Reject suggestion" onClick={() => void commands.rejectSuggestion(b.id)}><Ic name="x" /></button>
                </span>
              ) : b.anchored ? (
                <Ic name="lock" style={{ color: 'var(--px-slate)', width: 13, height: 13 }} />
              ) : now2 ? (
                <span className="px-tag px-tag--now"><ThresholdMark size={11} compact />now</span>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="px-rail-foot"><button className="px-linklike" onClick={() => onNavigate?.('/agenda')}>Open the week →</button></div>
    </div>
  );
});

/** Prism depth per layer of the plan (one prism per layer, vision outermost). */
const LAYER_DEPTH: Record<NodeType, number> = { vision: 0, roadmap: 1, project: 2, milestone: 3, task: 4, activity: 5, template: 5 };
const LAYER_LABEL: Record<NodeType, string> = {
  get vision() {
    return tr('Vision');
  },
  get roadmap() {
    return tr('Roadmap');
  },
  get project() {
    return tr('Project');
  },
  get milestone() {
    return tr('Task group');
  },
  get task() {
    return tr('Task');
  },
  activity: 'Activity',
  template: 'Template',
};

/**
 * Right-rail "Why this matters": the running task walked back to its vision,
 * outermost prism first. Each row's glyph is that layer's prism at its depth; the
 * running task's prism is the filled one, because it is the one happening now.
 * A task with no parents (a habit occurrence, an inbox capture) shows nothing —
 * there is no chain to draw.
 */
const WhyThisMatters = memo(function WhyThisMatters({ taskId, tree }: { taskId: string; tree: TreeIndex }) {
  const self = tree.byId.get(taskId);
  if (!self) return null;
  const chain = [...ancestorsOf(tree, taskId).reverse().filter((n) => !isImplicitDefaultRoadmap(n)), self];
  if (chain.length < 2) return null;
  return (
    <div className="px-card" data-testid="why-this-matters">
      <div className="px-card-h">Why this matters <span className="px-hint">{chain.length} prisms</span></div>
      <ol className="px-trail">
        {chain.map((n) => {
          const now = n.id === taskId;
          return (
            <li key={n.id} className={`px-trail-row${now ? ' px-trail-row--now' : ''}`} aria-current={now ? 'step' : undefined}>
              <DepthPrism depth={LAYER_DEPTH[n.node_type]} now={now} size={24} />
              <span className="px-trail-txt">
                <span className="px-trail-lvl">{LAYER_LABEL[n.node_type]}</span>
                <span className="px-trail-name">{n.title}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
});

/** Right-rail habit summary (read-only; toggle happens on the Habits screen). */
const HabitsToday = memo(function HabitsToday({ habits, onNavigate }: { habits: ReturnType<typeof useHabits>; onNavigate?: (href: string) => void }) {
  const doneCount = habits.filter((h) => h.doneToday).length;
  return (
    <div className="px-card">
      <div className="px-card-h">Habits today <span className="px-hint">{doneCount} of {habits.length} done</span></div>
      <div>
        {habits.length === 0 && <div className="px-rail-habit px-muted">No habits yet.</div>}
        {habits.map((h) => (
          <div className="px-rail-habit" key={h.habit.id}>
            {h.ringFill !== null && !h.doneToday ? (
              <span className="px-ring-sm">
                <svg width="26" height="26" viewBox="0 0 38 38">
                  <circle cx="19" cy="19" r="15.5" strokeWidth="5" fill="none" stroke="var(--px-surface-2)" />
                  <circle cx="19" cy="19" r="15.5" strokeWidth="5" fill="none" stroke="var(--px-teal)" strokeDasharray={`${(h.ringFill * 97.4).toFixed(1)} 97.4`} strokeLinecap="round" />
                </svg>
              </span>
            ) : (
              <span className={`px-mini-ckb${h.doneToday ? ' px-mini-ckb--done' : ''}`}><Ic name="check" /></span>
            )}
            <span>{h.habit.title}</span>
            {h.quota && !h.doneToday && (
              <span style={{ color: 'var(--px-faint)', fontSize: 11 }} data-testid={`rail-quota-${h.habit.id}`}>
                {formatMinutes(h.quota.minutes)} / {formatMinutes(h.quota.quotaMinutes).replace(/ 0m$/, '')}
              </span>
            )}
            {!h.quota && h.dailyTargetMinutes != null && !h.doneToday && (
              <span style={{ color: 'var(--px-faint)', fontSize: 11 }}>{Math.round(h.todayMinutes)} / {h.dailyTargetMinutes} m</span>
            )}
            <span className="px-streak"><Ic name="flame" />{h.streak.current}</span>
          </div>
        ))}
      </div>
      <div className="px-rail-foot"><button className="px-linklike" onClick={() => onNavigate?.('/habits')}>All habits →</button></div>
    </div>
  );
});
