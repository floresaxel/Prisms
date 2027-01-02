/**
 * One task on Tasks: a single line, and what opens under it.
 *
 * The line is a check, the title and what matters about it, then its project (where
 * the list is not grouped by project), its date and how long it takes — or, on Date,
 * the days themselves (TaskDayTrack). Pointing at it brings out its tools: open the
 * details, pin, clock in; a task in no project gets a project picker instead.
 *
 * A press opens the task under its own line: its steps, date, duration, project, and
 * "Open details", which opens the details card (TaskDetail) with its note and the
 * rest. The title is renamed there, by clicking it. A click anywhere else, or on the
 * opened card's own empty space (useFoldOnEmpty), Escape or the chevron in its corner
 * folds it again. A finished task has nothing to
 * plan, so a press opens its details at once. On a grouped list the line also drags
 * onto another project (useRowDrag).
 *
 * Tasks › All (TasksOnce) draws the line short: the check, the title, and one thing at its
 * end (`end`): for a deleted task, what brings it back. Opening it, dragging it and checking
 * it off are the same.
 *
 * Rows are `li.px-trow`, so they leave, enter and check off with the app's own
 * animations (row-exit.ts).
 *
 * Testids: task-row-<id> / inbox-row-<id> / done-<id> / completed-<id> / deleted-<id>,
 * title-<id>, steps-count-<id>, open-details-<id>, pin-<id>, promote-target-<id>,
 * task-open-<id> (what opened), task-due-<id>, task-estimate-<id>, task-project-<id>,
 * task-details-<id>, task-clock-<id>, task-delete-<id>, task-collapse-<id>.
 */
import { memo, useEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

import type { IsoDate, Node, TaskStep } from '@prisms/core';
import { Ic, useNodeTree, type PrismsCommands, type RunningTimer } from '@prisms/ui';

import { isPinnedOnAllTasks } from '../all-tasks';
import { ON_BREAK_TITLE } from '../break';
import { formatDueDate, useDueDateFormatPref } from '../due-date-format';
import { isUniversallyPinned } from '../myday-lists';
import type { ProjectPickGroup } from '../project-pick-groups';
import { daysLate, dueWord, shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import { CheckFace } from './CheckFace';
import { InboxCheck } from './CompleteInbox';
import { DetailsMark } from './DetailsMark';
import { InboxDelete } from './InboxDelete';
import { PinButton } from './PinButton';
import { ProjectDot } from './ProjectDot';
import { ProjectPicker } from './ProjectPicker';
import { RunningClock } from './RunningClock';
import { RunningDot } from './RunningDot';
import { SlideOpen } from './SlideOpen';
import { SubstepPanel } from './Substeps';
import { TaskDayTrack } from './TaskDayTrack';
import { EditableTitle, locationOf } from './TaskDetail';
import { DayPop, DurationPop } from './TaskPlanPops';
import type { TimersApi } from './Timers';
import { UnfocusedTag } from './UnfocusedTag';
import { useFoldOnEmpty } from './useFoldOnEmpty';
import type { NewProjectApi } from './useNewProject';

export type LineState = 'open' | 'done' | 'deleted';

/** What a row can do. One stable object for the whole screen, so rows only re-render for their own data. */
export interface LineActions {
  commands: PrismsCommands;
  toggle: (taskId: string) => void;
  /** Fold this task, unless another one is open by now. */
  shut: (taskId: string) => void;
  openDetails: (taskId: string) => void;
  check: (taskId: string) => void;
  reopen: (taskId: string) => void;
  restore: (taskId: string) => void;
  completeCapture: (capture: Node) => void;
  pin: (task: Node) => void;
  plan: (task: Node, date: IsoDate | null) => void;
  estimate: (task: Node, minutes: number | null) => void;
  /** Give a task (or a capture) this project or milestone. */
  assign: (task: Node, parentId: string) => void;
  remove: (task: Node) => void;
  drag: (e: ReactPointerEvent<HTMLElement>, task: Node) => void;
}

export interface TaskLineProps {
  /** A copy that changes with the task (tasks-page.ts nodeSnapshots): the live node is patched in place. */
  task: Node;
  state: LineState;
  testId: string;
  projectId: string | null;
  projectTitle: string;
  /** Show the project on the line: this list is not grouped by it. */
  withProject: boolean;
  /** Draw the days beside the task. */
  days: boolean;
  draggable: boolean;
  open: boolean;
  /** Drawn short, with only this at its end (a deleted task: the day it went). */
  end?: string;
  /** More classes for the row (how heavy it is, dimmed). */
  tone?: string;
  blocked: boolean;
  blockedBy: string;
  steps: readonly TaskStep[];
  timer: RunningTimer | undefined;
  todayDate: IsoDate;
  unfocused?: boolean;
  pickGroups: readonly ProjectPickGroup[];
  newProject: NewProjectApi | undefined;
  timersApi: TimersApi;
  act: LineActions;
}

function DueText({ due, todayDate, state }: { due: IsoDate | null; todayDate: IsoDate; state: LineState }) {
  const format = useDueDateFormatPref();
  if (due === null) return null;
  // a finished or deleted task's date is no longer due
  const past = state === 'open' && due < todayDate;
  return (
    <span className={past ? 'px-due--past' : due === todayDate ? 'px-tl-due--now' : undefined} title={`Due ${formatDueDate(due, 'iso')}`} data-testid="due-date" data-date={due}>
      {state === 'open' ? dueWord(due, todayDate, format) : formatDueDate(due, format)}
    </span>
  );
}

/** Clock in and out of the task, or null for one that can't be clocked into (a capture). */
function clockOf(p: TaskLineProps): { running: boolean; reason: string | undefined; press: () => void } | null {
  const { task, timer, timersApi } = p;
  if (task.node_type !== 'task' || p.state !== 'open') return null;
  if (timer) return { running: true, reason: undefined, press: () => void timersApi.clockOut([timer]) };
  const reason = timersApi.activeBreak ? ON_BREAK_TITLE : p.blocked ? tr('This task is blocked — finish what it waits on first') : undefined;
  return { running: false, reason, press: () => timersApi.requestClockIn(task.id) };
}

/** What lies over the page: a press there is not a press elsewhere on it. */
const OVER_PAGE = '[aria-modal="true"], .px-scrim, .px-ppick-pop, .px-apop, .px-sel-pop, .px-lpick-pop';
const POPOVER_OPEN = '.px-ppick-pop, .px-apop, .px-sel-pop, .px-lpick-pop';

/**
 * Folds the open task on a click anywhere else. It goes by the click, not the press, so
 * nothing moves from under the mouse before the button it is on has been pressed.
 * Returns what the row listens with: React hands it what is pressed in the row's own menus
 * too, which are drawn elsewhere on the page.
 */
function useShutElsewhere(open: boolean, shut: () => void) {
  const inside = useRef(false);
  const latest = useRef(shut);
  latest.current = shut;
  useEffect(() => {
    if (!open) return undefined;
    // a mouse click belongs to where it was pressed (text selected out of the row is not a click
    // elsewhere); one from the keyboard has no press of its own
    const begin = (e: Event) => {
      if (e.type === 'pointerdown' || (e as globalThis.MouseEvent).detail === 0) inside.current = false;
    };
    const end = (e: globalThis.MouseEvent) => {
      if (inside.current || document.querySelector('[aria-modal="true"]') || e.composedPath().some((el) => el instanceof Element && el.matches(OVER_PAGE))) return;
      latest.current();
    };
    window.addEventListener('pointerdown', begin, true);
    window.addEventListener('click', begin, true);
    document.addEventListener('click', end);
    return () => {
      window.removeEventListener('pointerdown', begin, true);
      window.removeEventListener('click', begin, true);
      document.removeEventListener('click', end);
    };
  }, [open]);
  const [mark] = useState(() => () => {
    inside.current = true;
  });
  return { onPointerDownCapture: mark, onClickCapture: mark };
}

export const TaskLine = memo(function TaskLine(p: TaskLineProps) {
  const { task, state, projectId, todayDate, act, steps, blocked, open } = p;
  const short = p.end !== undefined;
  const capture = task.node_type === 'activity';
  const pinned = state === 'open' && isPinnedOnAllTasks(task);
  const row = useRef<HTMLLIElement>(null);
  const clock = clockOf(p);
  const live = state === 'open';
  const location = live ? locationOf(task) : '';
  const doneSteps = steps.filter((s) => s.done).length;

  // opened from the keyboard, the title turns into the one that renames: the focus stays on it
  const byKey = useRef(false);
  useEffect(() => {
    if (!byKey.current) return;
    byKey.current = false;
    row.current?.querySelector<HTMLElement>(`[data-testid="title-${task.id}"]`)?.focus({ preventScroll: true });
  }, [open, task.id]);

  const latestAct = useRef(act);
  latestAct.current = act;
  useEffect(() => {
    if (!live || !open) return undefined;
    // Document listener so Escape folds a task opened by mouse even when focus fell to body.
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]') || document.querySelector(POPOVER_OPEN) || row.current?.querySelector('.px-xpop')) return;
      byKey.current = Boolean(row.current?.contains(document.activeElement));
      latestAct.current.toggle(task.id);
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [live, open, task.id]);

  const own = useShutElsewhere(live && open, () => act.shut(task.id));
  const foldOnEmpty = useFoldOnEmpty(row, live && open, () => act.toggle(task.id));

  const press = () => {
    if (state === 'done') act.openDetails(task.id);
    else if (live) act.toggle(task.id);
  };
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if (live && open) return; // the whole card decides then
    const t = e.target;
    // (a menu opened from the line is drawn on the page, but its clicks still arrive here)
    if (!(t instanceof Element) || !e.currentTarget.contains(t)) return;
    const control = t.closest('button, a, input, textarea, select, [role="button"]');
    if (control && !control.hasAttribute('data-row-title')) return;
    byKey.current = control !== null && e.detail === 0; // Enter or Space on the title
    press();
  };
  const cls = `px-trow px-tl-row${open ? ' px-tl-row--open' : ''}${blocked ? ' px-tl-row--blocked' : ''}${state === 'done' ? ' px-tl-row--done' : ''}${state === 'deleted' ? ' px-trow--deleted' : ''}${pinned ? ' px-trow--pinned' : ''}${p.tone ? ` ${p.tone}` : ''}`;
  return (
    <li ref={row} className={cls} data-testid={p.testId} data-flip-id={task.id} {...own} onClick={foldOnEmpty}>
      <div className="px-tl-line" onClick={onClick} onPointerDown={p.draggable && live ? (e) => act.drag(e, task) : undefined}>
        {state === 'deleted' ? (
          <span className="px-deleted-ic"><Ic name="trash" /></span>
        ) : state === 'done' ? (
          <button type="button" className="px-ckb px-ckb--done" data-testid={`reopen-${task.id}`} aria-label="Reopen" title="Reopen" onClick={() => act.reopen(task.id)}><CheckFace /></button>
        ) : capture ? (
          <InboxCheck activity={task} onComplete={() => act.completeCapture(task)} />
        ) : (
          <button type="button" className="px-ckb" data-testid={`task-check-${task.id}`} aria-label="check off" disabled={blocked} title={blocked ? 'Blocked — finish what it waits on first' : undefined} onClick={() => act.check(task.id)}><CheckFace /></button>
        )}

        <span className="px-tl-tt px-t-title">
          <RunningDot running={p.timer !== undefined} />
          {open ? (
            <EditableTitle node={task} commands={act.commands} />
          ) : (
            <>
              {state === 'deleted' ? (
                <span className="px-tl-name" data-testid={`title-${task.id}`}>{task.title}</span>
              ) : (
                <button type="button" className="px-tl-name" data-row-title data-testid={`title-${task.id}`} aria-expanded={live ? open : undefined} aria-haspopup={live ? undefined : 'dialog'}>{task.title}</button>
              )}
              <DetailsMark node={task} />
            </>
          )}
          {pinned && <span className="px-t-pinned" title="Pinned to top"><Ic name={isUniversallyPinned(task) ? 'pinned' : 'pin'} /></span>}
          {steps.length > 0 && <span className="px-tl-aft" data-testid={`steps-count-${task.id}`} title={`${doneSteps} of ${steps.length} steps done`}>{doneSteps}/{steps.length}</span>}
          {p.days && live && task.due_date === null && task.estimate_minutes !== null && <span className="px-tl-aft">{shortMinutes(task.estimate_minutes)}</span>}
          {location !== '' && !short && <span className="px-tl-aft px-t-loc" title={location}><Ic name="needle" />{location}</span>}
          {blocked && !short && <span className="px-tl-wait" title={p.blockedBy || undefined}>{p.blockedBy || 'blocked'}</span>}
          {p.unfocused && <UnfocusedTag />}
          {state === 'done' && task.completion_disposition === 'obsolete' && <span className="px-tl-aft">obsolete</span>}
        </span>

        {state === 'deleted' ? (
          <button type="button" className="px-tl-b px-tl-b--go" data-testid={`restore-${task.id}`} title={p.end ? `Deleted ${p.end}` : undefined} onClick={() => act.restore(task.id)}>Restore</button>
        ) : short ? (
          <span className={`px-tl-end-w${p.timer ? ' px-tl-est--now' : ''}`} title={p.blockedBy || undefined}>{p.timer ? <RunningClock timer={p.timer} /> : p.end}</span>
        ) : (
          <>
            <span className={`px-tl-tools${capture && live ? ' px-tl-tools--assign' : ''}`}>
              <button type="button" className="px-tl-ib" data-testid={`open-details-${task.id}`} aria-label={tr('Open task details')} title={tr('Open task details')} onClick={() => act.openDetails(task.id)}><Ic name="expand" /></button>
              {live && !capture && <PinButton id={task.id} pinned={pinned} universal={isUniversallyPinned(task)} onToggle={() => act.pin(task)} />}
              {clock && !blocked && (
                <button type="button" className="px-tl-ib" aria-label={clock.running ? 'Clock out' : 'Clock in'} title={clock.reason ?? (clock.running ? 'Clock out' : 'Clock in')} disabled={clock.reason !== undefined} onClick={clock.press}>
                  <Ic name={clock.running ? 'stop' : 'play'} className="px-ic px-ic--solid" />
                </button>
              )}
              {live && capture && <ProjectPicker groups={p.pickGroups} value="" onChange={(id) => id !== '' && act.assign(task, id)} testId={`promote-target-${task.id}`} newProject={p.newProject} />}
            </span>

            {p.withProject && (
              <span className="px-tl-who">
                {projectId !== null ? (
                  <>
                    <ProjectMark projectId={projectId} />
                    <span>{p.projectTitle}</span>
                  </>
                ) : (
                  state !== 'open' && <span>Unassigned</span>
                )}
              </span>
            )}
            {p.days && live ? (
              <TaskDayTrack task={task} todayDate={todayDate} timer={p.timer} onPlan={act.plan} />
            ) : (
              <>
                <span className="px-tl-due">{live && <DueText due={task.due_date} todayDate={todayDate} state={state} />}</span>
                <span className={`px-tl-est${p.timer ? ' px-tl-est--now' : ''}`}>{p.timer ? <RunningClock timer={p.timer} /> : live && task.estimate_minutes ? shortMinutes(task.estimate_minutes) : null}</span>
              </>
            )}
          </>
        )}
      </div>
      {live && open && (
        <button
          type="button"
          className="px-tl-ib px-tl-shut"
          data-testid={`task-collapse-${task.id}`}
          aria-label="Collapse"
          title="Collapse"
          onClick={(e) => {
            byKey.current = e.detail === 0;
            act.toggle(task.id);
          }}
        >
          <Ic name="chevd" />
        </button>
      )}
      {live && (
        <SlideOpen open={open} className="px-tl-slide">
          <Opened {...p} clock={clock} capture={capture} />
        </SlideOpen>
      )}
    </li>
  );
});

/** The project's pentagon, reading the tree itself: a row need not re-render with it. */
function ProjectMark({ projectId }: { projectId: string }) {
  return <ProjectDot tree={useNodeTree()} projectId={projectId} testId={null} />;
}

/** What opens under a line: steps, then everything a task is planned with. Its note is in the details. */
function Opened(p: TaskLineProps & { clock: ReturnType<typeof clockOf>; capture: boolean }) {
  const { task, act, todayDate, capture, clock } = p;
  const format = useDueDateFormatPref();
  const [pop, setPop] = useState<'day' | 'time' | null>(null);
  const day = useRef<HTMLButtonElement>(null);
  const time = useRef<HTMLButtonElement>(null);
  const late = daysLate(task.due_date, todayDate);
  return (
    <div className="px-tl-open" data-testid={`task-open-${task.id}`} data-no-drag>
      {!capture && <SubstepPanel taskId={task.id} steps={p.steps} commands={act.commands} />}
      <div className="px-tl-ctl">
        <button ref={day} type="button" className={`px-tl-b${late > 0 ? ' px-due--past' : ''}`} data-testid={`task-due-${task.id}`} aria-haspopup="dialog" aria-expanded={pop === 'day'} onClick={() => setPop(pop === 'day' ? null : 'day')}>
          <Ic name="cal" />
          {task.due_date === null ? 'Set a date' : late > 0 ? `${late} ${late === 1 ? 'day' : 'days'} late` : dueWord(task.due_date, todayDate, format)}
        </button>
        {!capture && (
          <button ref={time} type="button" className="px-tl-b" data-testid={`task-estimate-${task.id}`} aria-haspopup="dialog" aria-expanded={pop === 'time'} onClick={() => setPop(pop === 'time' ? null : 'time')}>
            <Ic name="clock" />
            {task.estimate_minutes === null ? 'Set a duration' : shortMinutes(task.estimate_minutes)}
          </button>
        )}
        <span className="px-tl-proj">
          <ProjectPicker groups={p.pickGroups} value={capture ? '' : (task.parent_id ?? '')} onChange={(id) => id !== '' && id !== task.parent_id && act.assign(task, id)} testId={`task-project-${task.id}`} ariaLabel={tr('Project')} newProject={p.newProject} />
        </span>
        {/* icons, kept together at the right even where the rest wraps */}
        <span className="px-tl-ctl px-tl-acts">
          <InboxDelete icon="trash" title={task.title} testId={`task-delete-${task.id}`} onDelete={() => act.remove(task)} />
          <button type="button" className="px-tl-b" data-testid={`task-details-${task.id}`} aria-label="Open details" title="Open details" aria-haspopup="dialog" onClick={() => act.openDetails(task.id)}>
            <Ic name="expand" />
          </button>
          {clock && (
            <button type="button" className={`px-btn px-btn--sm${clock.running ? '' : ' px-btn--primary'}`} data-testid={`task-clock-${task.id}`} aria-label={clock.running ? 'Clock out' : 'Clock in'} disabled={clock.reason !== undefined} title={clock.reason ?? (clock.running ? 'Clock out' : 'Clock in')} onClick={clock.press}>
              <Ic name={clock.running ? 'stop' : 'play'} className="px-ic px-ic--solid" />
            </button>
          )}
        </span>
      </div>
      {pop === 'day' && <DayPop anchor={day} value={task.due_date} todayDate={todayDate} onPick={(date) => act.plan(task, date)} onClose={() => setPop(null)} />}
      {pop === 'time' && <DurationPop anchor={time} value={task.estimate_minutes} onPick={(m) => act.estimate(task, m)} onClose={() => setPop(null)} />}
    </div>
  );
}
