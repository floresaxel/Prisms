/**
 * Tasks — every task there is, on one page: a capture bar, then the tasks one line
 * each, with the names they are grouped under in the margin. The views are words in
 * the top bar:
 *   • All, the one it opens on — every open task on one sheet, in columns that fit
 *     the window (TasksOnce). Its lights dim what they do not pick out, and move nothing. Done,
 *     Deleted and Archived add closed tasks to it, or show them alone.
 *   • Project — Unassigned first, then each vision's projects. A project's name folds
 *     its tasks away (remembered per device), "Add" beside it aims the capture bar at
 *     it, and a task drags onto another project.
 *   • Status — Available (in the decision board's priority order) / Blocked /
 *     Unassigned / Done today.
 *   • Date — the same list as Project with the days beside every task (TaskDayTrack):
 *     press a day to plan the task for it, drag its mark to move it. The days' headings
 *     add up what is planned, and show one day alone when pressed. Without the room for
 *     the days (tasks-page.ts), a group per day instead.
 * The project filter, at the top bar's right, narrows every view.
 *
 * The screen is in the Journal's and the Agenda's frame (Layout `frame`): the names are on
 * the grey ground, the tasks on the white sheet.
 *
 * A task opens under its own line (TaskLine): steps, date, duration, project. "Open
 * details" there, or the icon on the line, opens its details card (TaskDetail). A click
 * elsewhere folds it.
 *
 * A capture can be checked off without a project first: a dialog asks whether to add
 * it to one and complete it, or complete it as an unfocused task.
 * The capture bar finds tasks too (components/TaskFind.tsx), but only once its switch
 * (components/FindSwitch.tsx) is on: it then searches every task, open or closed, with
 * the capture controls dimmed. Switching it off goes back to capturing (as do Escape
 * and a click elsewhere, another window included). The words typed stay in the bar either way.
 * Opening a result's details empties it: the search found what it was for.
 * The bar can preselect a project: captures then land straight in it as tasks (not in
 * Unassigned), and the choice holds until you leave this screen.
 *
 * Load-bearing testids: activity-title, activity-add, inbox (with <li> rows),
 * promote-target-*, project-group-*, project-toggle-*, tasks-tab-*.
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

import { asEpochMillis, initialSortOrder, sortOrderBetween, type Instant, type Node, type TaskStep, type TreeIndex } from '@prisms/core';
import {
  Ic,
  useActivityInbox,
  useBlockedTasks,
  useCommands,
  useDoneToday,
  useFactContext,
  useIsHydrated,
  useMyDayAvailable,
  useNodeTree,
  usePromoteTargets,
  useRunningTimers,
  useTaskStepsByTask,
  useTasksByProject,
  type CommandContext,
  type PrismsCommands,
} from '@prisms/ui';

import { isPinnedOnAllTasks, withAllTasksPin } from '../all-tasks';
import { ON_BREAK_TITLE } from '../break';
import { CaptureClockIn, NO_PROJECT_TITLE, useCaptureClockIn } from '../components/CaptureClockIn';
import { CompleteInboxDialog } from '../components/CompleteInbox';
import { FindSwitch } from '../components/FindSwitch';
import { GlassToast } from '../components/GlassToast';
import { PageActions, PageHead } from '../components/PageHead';
import { ProjectDot, projectVisionHex } from '../components/ProjectDot';
import { ProjectFilterPicker } from '../components/ProjectFilterPicker';
import { ProjectPicker, UNASSIGNED_PICK } from '../components/ProjectPicker';
import { revealRows } from '../components/rowsReveal';
import { useTabSwap } from '../components/tabSwap';
import { TaskDayHeads, TaskDayRules } from '../components/TaskDayTrack';
import { useTaskDetail, type TaskDetailApi } from '../components/TaskDetail';
import { FIND_OUT_MS, TaskFind, useHeld, type TaskFindKeys } from '../components/TaskFind';
import { TaskGroup } from '../components/TaskGroup';
import { TaskLine, type LineActions, type LineState } from '../components/TaskLine';
import { TasksOnce } from '../components/TasksOnce';
import { Term } from '../components/Term';
import { useTimers } from '../components/Timers';
import { TitleLimitRing, titleOverLimit, titleRingShown } from '../components/TitleLimitRing';
import { useCollapsedSet } from '../components/useCollapsedSet';
import { useFocusAfterRender } from '../components/useFocusAfterRender';
import { useNewProject, type NewProjectApi } from '../components/useNewProject';
import { useRowDrag } from '../components/useRowDrag';
import { usePersistedText } from '../drafts';
import { useLinger } from '../linger';
import { pinnedNodesFirst } from '../myday-lists';
import { findPick, useProjectPickGroups, type ProjectPickGroup } from '../project-pick-groups';
import { markCompleted, markReopened } from '../row-exit';
import { allLiveProjects, buildProjectGroups, legendSectionsForGroups, visionOptionsForProjects, type ProjectFilter, type ProjectGroup } from '../tasks-by-project';
import { leaveOnlyClosed, NO_CLOSED, type ClosedShown, type LightKey } from '../tasks-once';
import { AVAILABLE_ROWS, byUrgency, dayKeyOf, daysLate, GROUP_ROWS, minutesOf, nodeSnapshots, openNote, passesFilter, projectOf, shortMinutes, shownRows, sortOrderAtEnd, tasksLayout, waitsOn, type DayKey } from '../tasks-page';
import { useRecentOrder } from '../tasks-recent';
import { tr } from '../terms';
import { useTypeToCapture } from '../type-to-capture';
import { useMeasuredLayout } from '../use-measured-width';
import { useTodayDate } from '../use-today-date';

/** Check a task off from its row: the row leaves with the completion flourish (row-exit.ts). */
function checkOffDone(commands: PrismsCommands, taskId: string): void {
  markCompleted(taskId);
  void commands.checkOff(taskId);
}

/** Reopen a done task from its green tick, with the reopen sound (row-exit.ts). */
function reopenDone(commands: PrismsCommands, taskId: string): void {
  markReopened(taskId);
  void commands.uncheck(taskId);
}

/**
 * The frozen header's height, kept on the page as `--px-tasks-top-h`, so what else stays
 * put (the lights of All) parks just under it — the capture bar wraps on narrow windows.
 */
function useFrozenTopHeight(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    let raf = 0;
    const set = () => {
      raf = 0;
      host.style.setProperty('--px-tasks-top-h', `${el.offsetHeight}px`);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(set);
    };
    set();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  return ref;
}

/** A dialog opened from the search (a task's card, "Complete…") is not leaving it. */
const IN_DIALOG = '[role="dialog"], .px-scrim, .px-ppick-pop, .px-sel-pop, .px-apop, .px-lpick-pop';

export const TasksCaptureForm = memo(function TasksCaptureForm({
  pickGroups,
  newProject,
  tree,
  activities,
  commands,
  onExpandProject,
  onCaptured,
  aim,
  timersApi,
  detail,
  onCompleteCapture,
}: {
  pickGroups: readonly ProjectPickGroup[];
  newProject: NewProjectApi | undefined;
  tree: ReturnType<typeof useNodeTree>;
  activities: Node[];
  commands: PrismsCommands;
  /** Unfold the group a task was just added to (null: Unassigned), so it does not vanish. */
  onExpandProject: (projectId: string | null) => void;
  onCaptured?: (taskId: string) => void;
  /** "Add" was pressed beside a project (null: Unassigned): captures go there, starting now. */
  aim?: { projectId: string | null; at: number } | null;
  timersApi: ReturnType<typeof useTimers>;
  detail: TaskDetailApi;
  onCompleteCapture: (capture: Node, restoreFocus?: () => void) => void;
}) {
  // kept when you leave Tasks mid-sentence (see drafts.ts)
  const [title, setTitle] = usePersistedText('tasks.capture');
  // The project captures go into. '' = the Inbox (no project yet). Lives in this
  // screen's state, so it holds across the views and resets
  // when you leave Tasks. A project that has since gone away falls back to Inbox.
  const [captureTo, setCaptureTo] = useState('');
  const captureTarget = findPick(pickGroups, captureTo)?.row.target ?? null;
  // Choosing where captures go moves focus on, so Enter captures: to Capture when a
  // title is typed, else back to the title field to type one first.
  const captureInput = useRef<HTMLInputElement>(null);
  const captureButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!aim) return;
    setCaptureTo(aim.projectId ?? '');
    captureInput.current?.focus({ preventScroll: true });
  }, [aim]);
  // The same field finds tasks (TaskFind). `finding`: its words are searched for, not
  // captured. There is one text, `title`, so switching either way keeps what was typed.
  // Only the switch starts a search: typing always captures.
  const [finding, setFinding] = useState(false);
  // whether Capture was out when the search began: it stays so, or the bar would change length as you search
  const [goHeld, setGoHeld] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const findKeys = useRef<TaskFindKeys | null>(null);
  const findId = useId();
  const [picked, setPicked] = useState<string | undefined>(undefined); // the picked result's element id
  const held = useHeld(finding ? title : null, FIND_OUT_MS);
  const startFind = () => {
    setGoHeld(goReady);
    setFinding(true);
    captureInput.current?.focus({ preventScroll: true });
  };
  const leaveFind = () => setFinding(false);
  const stopFind = () => {
    leaveFind();
    captureInput.current?.focus({ preventScroll: true });
  };
  // A dialog opened from the results gets the keyboard: with the caret left in the bar behind
  // it, Escape would close the search instead of the dialog.
  const openFound = (taskId: string) => {
    const input = captureInput.current;
    const typing = input !== null && document.activeElement === input;
    input?.blur();
    setTitle(''); // found: the words that got here are done with
    detail.open(taskId, typing ? () => input.focus({ preventScroll: true }) : undefined);
  };
  // a press anywhere else closes it (the focus may not move, so blur alone isn't enough)
  useEffect(() => {
    if (!finding) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      // the capture controls are inert while searching, so a press on them lands on the form: elsewhere
      const inBar = wrap.current?.contains(t) && !t?.matches('.px-capture');
      if (t && (inBar || t.closest(IN_DIALOG))) return;
      leaveFind();
    };
    // Out of the window altogether (another app, the address bar): no press is seen here, only
    // the window's blur. With a card open over the search the bar isn't in use, so it stays.
    const onAway = () => {
      if (document.activeElement === captureInput.current) leaveFind();
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onAway);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onAway);
    };
  }, [finding]);
  // typing anywhere on Tasks goes into the capture bar, unless another field has focus
  useTypeToCapture(captureInput);
  const focusAfter = useFocusAfterRender();
  const pickCaptureTo = (id: string) => {
    setCaptureTo(id);
    focusAfter(title.trim() === '' || titleOverLimit(title) ? captureInput : captureButton);
  };
  // "Clock in" beside Capture: clock into the new task at once (a project is needed)
  const [captureClockIn, setCaptureClockIn] = useCaptureClockIn();
  const clockInBlocked = timersApi.activeBreak ? ON_BREAK_TITLE : captureTarget ? null : tr(NO_PROJECT_TITLE);

  // past the title limit the ring turns red and Capture greys out (the core would refuse it)
  const overLimit = titleOverLimit(title);

  async function capture(e: FormEvent) {
    e.preventDefault();
    if (finding) return; // Enter belongs to the results
    const t = title.trim();
    if (t === '' || overLimit) return;
    if (captureTarget) {
      // straight into the chosen project, at the end of its list
      const last = tree.childrenByParent.get(captureTarget.id)?.at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      const id = await commands.createTask({ parentId: captureTarget.id, title: t, sortOrder });
      onCaptured?.(id);
      onExpandProject(captureTarget.id); // a task added to a folded project must not vanish
      if (captureClockIn && clockInBlocked === null) timersApi.requestClockIn(id);
    } else {
      const last = activities.at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      const id = await commands.createActivity({ title: t, sortOrder });
      onCaptured?.(id);
      onExpandProject(null);
    }
    setTitle('');
  }

  /** The search's keys: arrows pick a result, Enter opens it, Escape goes back to capturing. */
  function onFindKey(e: KeyboardEvent<HTMLInputElement>) {
    if (!finding || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (findKeys.current?.move(e.key === 'ArrowDown' ? 1 : -1)) e.preventDefault();
    } else if (e.key === 'Enter') {
      if (findKeys.current?.enter()) e.preventDefault();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopFind();
    }
  }

  const ringShown = !finding && titleRingShown(title);
  const goReady = title.trim() !== '' || captureTarget !== null;
  const goShown = finding ? goHeld : goReady;
  return (
    <div
      ref={wrap}
      className={`px-capwrap${finding ? ' px-capwrap--find' : ''}`}
      onBlur={(e) => {
        const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
        if (!to || to.closest(IN_DIALOG)) return;
        if (!wrap.current?.contains(to)) leaveFind(); // Tab out of the bar closes a search
      }}
    >
    <form className="px-capture" onSubmit={capture}>
      <span className={`px-capture-title${ringShown ? ' px-capture-title--ring' : ''}`}>
        <input
          ref={captureInput}
          data-testid="activity-title"
          {...(finding && {
            role: 'combobox',
            'aria-autocomplete': 'list' as const,
            'aria-expanded': true,
            'aria-controls': `${findId}-list`,
            'aria-activedescendant': picked,
          })}
          aria-label={finding ? tr('Search tasks by title') : tr('Capture task')}
          autoComplete="off"
          placeholder={finding ? tr('Search all tasks by title') : tr('Capture task')}
          aria-invalid={(!finding && overLimit) || undefined}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={onFindKey}
        />
        {!finding && <TitleLimitRing text={title} testId="activity-title-limit" />}
      </span>
      <div className="px-capture-side" inert={finding || undefined}>
      {/* what a capture is sent with comes out once there is something to send, or a project to send it to */}
      <span className={`px-capture-go${goShown ? ' px-capture-go--on' : ''}`} inert={!goShown}>
        <button ref={captureButton} className="px-btn px-btn--primary" type="submit" data-testid="activity-add" disabled={overLimit}>Capture</button>
        <CaptureClockIn checked={captureClockIn} onChange={setCaptureClockIn} disabledReason={clockInBlocked} testId="capture-clockin" />
      </span>
      <span className="px-capture-to">
        <ProjectPicker
          variant="field"
          groups={pickGroups}
          value={captureTarget?.id ?? ''}
          onChange={pickCaptureTo}
          testId="capture-project"
          ariaLabel="Capture into"
          title={tr('Where new captures go — stays selected until you leave Tasks')}
          none={UNASSIGNED_PICK}
          newProject={newProject}
        />
      </span>
      </div>
      <FindSwitch on={finding} onToggle={finding ? stopFind : startFind} />
    </form>
      {held.value !== null && (
        <TaskFind
          text={held.value}
          leaving={held.leaving}
          id={findId}
          keys={findKeys}
          onPicked={setPicked}
          commands={commands}
          onOpen={openFound}
          onCheck={(id) => checkOffDone(commands, id)}
          onReopen={(id) => reopenDone(commands, id)}
          onCompleteCapture={(capture) => {
            const input = captureInput.current;
            const typing = input !== null && document.activeElement === input;
            input?.blur();
            onCompleteCapture(capture, typing ? () => input.focus({ preventScroll: true }) : undefined);
          }}
          onCaptureInstead={() => {
            setTitle(title.trim());
            stopFind();
          }}
        />
      )}
    </div>
  );
});

// ── the list ──

type View = 'once' | 'byproject' | 'bystatus' | 'bydate';
const VIEWS: readonly { key: View; label: () => string }[] = [
  { key: 'once', label: () => 'All' },
  { key: 'byproject', label: () => tr('Project') },
  { key: 'bystatus', label: () => 'Status' },
  { key: 'bydate', label: () => 'Date' },
];

const EMPTY_STEPS: TaskStep[] = [];
const FOLDS_KEY = 'prisms.tasks.collapsed-projects';
const UNASSIGNED = 'unassigned';
/** How long the "Completed" and "Deleted" toasts offer Undo. */
const UNDO_MS = 6000;

interface LineOptions {
  testId?: string;
  state?: LineState;
  project?: { id: string; title: string } | null;
  unfocused?: boolean;
  /** All: drawn short, with this at its end. */
  end?: string;
  tone?: string;
}

/** What every view draws its rows and groups with. */
interface ListTools {
  tree: TreeIndex;
  hydrated: boolean;
  todayDate: string;
  filter: ProjectFilter;
  /** The order inside a group: the most urgent first, or by recency. */
  order: (a: Node, b: Node) => number;
  recent: boolean;
  /** The day filter, on an open task. */
  passes: (task: Node) => boolean;
  filtering: boolean;
  isBlocked: (id: string) => boolean;
  line: (task: Node, options?: LineOptions) => ReactNode;
  /** The rows a group shows, and what goes under them. */
  rows: (key: string, tasks: readonly Node[], limit?: number) => { shown: Node[]; tail: ReactNode };
  fold: (key: string, name: string) => { folded: boolean; onToggle: () => void; testId: string; label: string };
}

const ids = (tasks: readonly Node[]) => tasks.map((t) => t.id);
const Empty = ({ children }: { children: ReactNode }) => <li className="px-trow px-tl-none px-muted">{children}</li>;

/** Tasks › Project — and Date, where the rows carry the days: Unassigned, then the projects under their visions. */
function ProjectList({ tools, groups, activities, onAdd }: { tools: ListTools; groups: ProjectGroup[]; activities: Node[]; onAdd: (projectId: string | null) => void }) {
  const { tree, filter, passes, filtering } = tools;
  const sections = useMemo(() => legendSectionsForGroups(tree, buildProjectGroups(tree, groups, { includeEmpty: false, filter })), [tree, groups, filter]);
  const { order } = tools;
  const loose = filter.kind === 'all' ? activities.filter(passes).sort(order) : [];
  const add = (projectId: string | null) => (
    <button type="button" className="px-tl-add" data-testid={`tasks-add-${projectId ?? UNASSIGNED}`} onClick={() => onAdd(projectId)}>
      <Ic name="plus" />
      Add
    </button>
  );
  const unassigned = tools.rows(UNASSIGNED, loose);
  let count = 0;
  const projects = sections.flatMap((s) =>
    s.groups.flatMap(({ project, tasks: items }, i) => {
      const tasks = items.map((t) => t.task).filter(passes).sort(order);
      if (filtering && tasks.length === 0) return [];
      count += 1;
      const { shown, tail } = tools.rows(project.id, tasks);
      return (
        <TaskGroup
          key={project.id}
          listTestId={`project-group-${project.id}`}
          title={project.title}
          mark={<ProjectDot tree={tree} projectId={project.id} />}
          over={i === 0 ? s.visionTitle : null}
          cut={i === 0}
          note={openNote(tasks)}
          fold={tools.fold(project.id, project.title)}
          action={add(project.id)}
          dropProject={project.id}
          hex={projectVisionHex(tree, project.id)}
          order={ids(shown)}
          tail={tail}
        >
          {tasks.length === 0 && <Empty>{tr('No open tasks.')}</Empty>}
          {shown.map((t) => tools.line(t, { project }))}
        </TaskGroup>
      );
    }),
  );
  if (filtering && count === 0 && loose.length === 0) return <Nothing>{tr('No open tasks match.')}</Nothing>;
  return (
    <>
      {filter.kind === 'all' && (!filtering || loose.length > 0) && (
        <TaskGroup listTestId="inbox" title={<span className="px-tl-un">Unassigned</span>} note={openNote(loose)} fold={tools.fold(UNASSIGNED, 'Unassigned')} action={add(null)} order={ids(unassigned.shown)} tail={unassigned.tail}>
          {loose.length === 0 && <Empty>{tools.hydrated ? 'Nothing unassigned.' : 'Loading…'}</Empty>}
          {unassigned.shown.map((t) => tools.line(t))}
        </TaskGroup>
      )}
      {projects}
      {filter.kind !== 'all' && count === 0 && !filtering && <Nothing>{tr('No matching projects with open tasks.')}</Nothing>}
    </>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="px-tl-nothing" data-testid="tasks-nothing">
    {children}
  </p>
);

/** By recency on Project, and on Date with its days: every task by itself, in one group. */
function RecentList({ tools, tasks }: { tools: ListTools; tasks: Node[] }) {
  const shown = tasks.filter(tools.passes).sort(tools.order);
  if (shown.length === 0) return <Nothing>{!tools.hydrated ? 'Loading…' : tools.filtering ? tr('No open tasks match.') : tr('No open tasks.')}</Nothing>;
  return (
    <TaskGroup listTestId="tasks-recent" title="By recency" note={openNote(shown)} order={ids(shown)}>
      {shown.map((t) => tools.line(t))}
    </TaskGroup>
  );
}

/** Tasks › Date without the room for the days: a group per day instead. */
function DayList({ tools, tasks, projects }: { tools: ListTools; tasks: Node[]; projects: ReadonlyMap<string, Node> }) {
  const { todayDate } = tools;
  const open = tasks.filter(tools.passes).sort(tools.order);
  const on = (test: (key: DayKey | null, t: Node) => boolean) => open.filter((t) => test(dayKeyOf(t.due_date, todayDate), t));
  const late = (t: Node) => daysLate(t.due_date, todayDate) > 0;
  const all: { key: string; title: string; tasks: Node[] }[] = [
    { key: 'late', title: 'Late', tasks: open.filter(late) },
    { key: 'today', title: 'Today', tasks: on((k, t) => k === 0 && !late(t)) },
    { key: 'tomorrow', title: 'Tomorrow', tasks: on((k) => k === 1) },
    { key: 'week', title: 'Next 7 days', tasks: on((k) => typeof k === 'number' && k > 1) },
    { key: 'later', title: 'Later', tasks: on((k) => k === 'later') },
    { key: 'none', title: 'No date', tasks: on((k) => k === null) },
  ];
  const days = all.filter((d) => d.tasks.length > 0);
  if (days.length === 0) return <Nothing>{tools.hydrated ? 'Nothing open.' : 'Loading…'}</Nothing>;
  return (
    <>
      {days.map((d, i) => {
        const { shown, tail } = tools.rows(`day:${d.key}`, d.tasks);
        return (
          <TaskGroup key={d.key} listTestId={`day-group-${d.key}`} title={d.title} tone={d.key === 'late' ? 'late' : undefined} cut={i > 0} note={openNote(d.tasks)} fold={tools.fold(`day:${d.key}`, d.title)} order={ids(shown)} tail={tail}>
            {shown.map((t) => tools.line(t, { project: projects.get(t.id) ?? null }))}
          </TaskGroup>
        );
      })}
    </>
  );
}

/** Tasks › Status: what can be done now (in priority order), what waits, what has no project, what is done today. */
function StatusList({ tools, now, activities, projects }: { tools: ListTools; now: Instant; activities: Node[]; projects: ReadonlyMap<string, Node> }) {
  const { tree, filter, passes } = tools;
  const inFilter = (projectId: string | null) => passesFilter(tree, projectId, filter);
  const available = useMyDayAvailable(now);
  const doneToday = useDoneToday(now).filter((d) => inFilter(d.projectId));
  const showDone = useLinger(doneToday.length > 0);
  const { order, recent } = tools;
  // the decision board's priority orders what can be done now; with no scores there, what is due soonest does
  const scored = !recent && available.some((a) => a.priority !== null);
  const free = available.filter((a) => inFilter(a.projectId)).map((a) => a.task).filter(passes).sort(scored ? () => 0 : order);
  const can = recent ? free : pinnedNodesFirst(free, isPinnedOnAllTasks);
  const held = [...projects.keys()].filter((id) => tools.isBlocked(id)).flatMap((id) => tree.byId.get(id) ?? []).filter((t) => inFilter(projects.get(t.id)?.id ?? null) && passes(t)).sort(order);
  const loose = filter.kind === 'all' ? activities.filter(passes).sort(order) : [];
  const a = tools.rows('status:available', can, AVAILABLE_ROWS);
  const b = tools.rows('status:blocked', held);
  const u = tools.rows('status:unassigned', loose);
  const project = (t: Node) => ({ project: projects.get(t.id) ?? null });
  return (
    <>
      <TaskGroup listTestId="status-available" title="Available" note={`${openNote(can)}${scored && can.length > 1 ? ', by priority' : ''}`} fold={tools.fold('status:available', 'Available')} order={ids(a.shown)} tail={a.tail}>
        {can.length === 0 && <Empty>{tools.hydrated ? 'Nothing available.' : 'Loading…'}</Empty>}
        {a.shown.map((t) => tools.line(t, project(t)))}
      </TaskGroup>
      {held.length > 0 && (
        <TaskGroup listTestId="status-blocked" title="Blocked" cut note={openNote(held)} fold={tools.fold('status:blocked', 'Blocked')} order={ids(b.shown)} tail={b.tail}>
          {b.shown.map((t) => tools.line(t, project(t)))}
        </TaskGroup>
      )}
      {filter.kind === 'all' && (
        <TaskGroup listTestId="status-inbox" title={<span className="px-tl-un">Unassigned</span>} cut note={openNote(loose)} fold={tools.fold('status:unassigned', 'Unassigned')} order={ids(u.shown)} tail={u.tail}>
          {loose.length === 0 && <Empty>Nothing unassigned.</Empty>}
          {u.shown.map((t) => tools.line(t))}
        </TaskGroup>
      )}
      {showDone && !tools.filtering && (
        <TaskGroup listTestId="status-done" title="Done today" tone="done" cut note={`${doneToday.length} done`} order={doneToday.map((d) => d.task.id)}>
          {doneToday.map((d) => tools.line(d.task, { state: 'done', testId: `done-${d.task.id}`, project: d.projectId ? { id: d.projectId, title: d.projectTitle ?? '' } : null, unfocused: d.unfocused }))}
        </TaskGroup>
      )}
    </>
  );
}

// ── the screen ──

export function Tasks({ ctx }: { ctx: CommandContext }) {
  const [viewRef, layout] = useMeasuredLayout(tasksLayout);
  const topRef = useFrozenTopHeight();
  // Status here is minute-stable; a single mount snapshot is enough (the reads
  // still re-run reactively when rows change).
  const [now] = useState<Instant>(() => asEpochMillis(Date.now()));
  const todayDate = useTodayDate(); // moves while the screen stays open: the day resets
  const commands = useCommands(ctx);
  const detail = useTaskDetail();
  const hydrated = useIsHydrated();
  const tree = useNodeTree();
  const timersApi = useTimers();
  const { timers } = useRunningTimers(now); // which timers run; a row's clock ticks by itself

  const [view, setView] = useState<View>('once');
  const headsRef = useRef<HTMLDivElement | null>(null);
  const [panelRef, swap] = useTabSwap(headsRef);
  const [filter, setFilter] = useState<ProjectFilter>({ kind: 'all' });
  const [recent, setRecent] = useState(false); // "By recency": every task by itself, last touched first
  const [dayOnly, setDayOnly] = useState<DayKey | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [light, setLight] = useState<LightKey>('all');
  const [closed, setClosed] = useState<ClosedShown>(NO_CLOSED);
  const showsDays = view === 'bydate' && layout.days;

  const pickView = (next: View) => {
    if (next === view) return;
    swap(() => {
      setView(next);
      setOpenId(null);
      setDayOnly(null);
    });
    viewRef.current?.closest('.px-content')?.scrollTo?.({ top: 0 });
  };

  /** All: closed tasks beside the open ones, or alone (a page of its own, so it swaps like one). */
  const showClosed = (next: ClosedShown) => {
    if (next.only === closed.only) setClosed(next);
    else swap(() => {
      setClosed(next);
      setOpenId(null);
    });
  };

  /** Projects picked in the top bar's menu, or "By recency" there: another page, so it swaps like one. */
  const showRecent = (on: boolean, next: ProjectFilter) => {
    if (on === recent) setFilter(next);
    else swap(() => {
      setRecent(on);
      setFilter(next);
      setOpenId(null);
    });
  };

  const groups = useTasksByProject(now);
  const activities = useActivityInbox();
  const blockedTasks = useBlockedTasks(now);
  const stepsByTask = useTaskStepsByTask();
  const pickGroups = useProjectPickGroups(usePromoteTargets());
  const newProject = useNewProject(commands);
  const byRecency = useRecentOrder(stepsByTask, openId);
  const folds = useCollapsedSet(FOLDS_KEY); // remembered on this device
  const [full, setFull] = useState<ReadonlySet<string>>(() => new Set());
  /** Captured since this screen opened: shown even past the rows a group shows. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [completing, setCompleting] = useState<Node | null>(null); // the capture whose "complete" dialog is open
  const afterComplete = useRef<(() => void) | null>(null);
  const openComplete = useCallback((capture: Node, restoreFocus?: () => void) => {
    afterComplete.current = restoreFocus ?? null;
    setCompleting(capture);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; undo: () => void } | null>(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), UNDO_MS);
    return () => window.clearTimeout(t);
  }, [toast]);

  const { edgeIndex } = useFactContext();
  const blockedBy = useMemo(() => new Map(blockedTasks.map((b) => [b.task.id, b.blockedBy[0] || waitsOn(tree, edgeIndex, b.task.id)])), [blockedTasks, tree, edgeIndex]);
  const timerOf = useMemo(() => new Map(timers.map((t) => [t.entry.task_id, t])), [timers]);
  const projects = useMemo(() => new Map(groups.flatMap((g) => g.tasks.map((t) => [t.task.id, g.project] as const))), [groups]);
  /** Every open task the project filter lets through. */
  const open = useMemo(
    () => [...(filter.kind === 'all' ? activities : []), ...groups.filter((g) => passesFilter(tree, g.project.id, filter)).flatMap((g) => g.tasks.map((t) => t.task))],
    [activities, groups, tree, filter],
  );
  const liveProjects = useMemo(() => allLiveProjects(tree), [tree]);
  const visions = useMemo(() => visionOptionsForProjects(tree, liveProjects), [tree, liveProjects]);

  // the rows' actions read the newest data when pressed, and never change themselves (LineActions)
  const latest = useRef({ tree, commands, detail });
  latest.current = { tree, commands, detail };
  const attempt = useCallback((run: Promise<unknown>) => {
    setError(null);
    run.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const assign = useCallback((task: Node, parentId: string) => {
    const { tree: t, commands: c } = latest.current;
    const node = t.byId.get(task.id) ?? task;
    if (node.node_type === 'activity') attempt(c.promoteActivity(node.id, { parentId }));
    else attempt(c.moveNode(node.id, parentId, sortOrderAtEnd(t, parentId)));
    setFresh((s) => new Set(s).add(node.id));
  }, [attempt]);
  const drag = useRowDrag(
    useCallback((task: Node, projectId: string) => {
      const from = task.node_type === 'activity' ? null : (projectOf(latest.current.tree, task.id)?.id ?? null);
      if (from !== projectId) assign(task, projectId);
    }, [assign]),
  );
  const act = useMemo<LineActions>(() => {
    const named = (id: string) => latest.current.tree.byId.get(id)?.title ?? '';
    return {
      commands,
      toggle: (id) => setOpenId((o) => (o === id ? null : id)),
      shut: (id) => setOpenId((o) => (o === id ? null : o)),
      openDetails: (id) => latest.current.detail.open(id),
      check: (id) => {
        const title = named(id);
        checkOffDone(latest.current.commands, id);
        setOpenId((o) => (o === id ? null : o));
        setToast({ message: `Completed “${title}”`, undo: () => reopenDone(latest.current.commands, id) });
      },
      reopen: (id) => reopenDone(latest.current.commands, id),
      restore: (id) => attempt(latest.current.commands.restore(id)),
      completeCapture: setCompleting,
      pin: (task) => {
        // the bag is replaced whole: start from the freshest copy of the task
        const node = latest.current.tree.byId.get(task.id) ?? task;
        attempt(latest.current.commands.setNodeAttributes(node.id, withAllTasksPin(node, !isPinnedOnAllTasks(node))));
      },
      plan: (task, date) => attempt(latest.current.commands.setDates(task.id, { dueDate: date })),
      estimate: (task, minutes) => attempt(latest.current.commands.setEstimate(task.id, minutes)),
      assign,
      remove: (task) => {
        setOpenId(null);
        attempt(latest.current.commands.softDelete(task.id));
        setToast({ message: `Deleted “${task.title}”`, undo: () => attempt(latest.current.commands.restore(task.id)) });
      },
      drag,
    };
  }, [commands, assign, attempt, drag]);

  // the rows get copies: the live nodes are patched in place, and a row skips what looks unchanged
  const [snapshot] = useState(nodeSnapshots);
  const line = (task: Node, { testId, state = 'open', project = null, unfocused, end, tone }: LineOptions = {}) => (
    <TaskLine
      key={task.id}
      task={snapshot(task)}
      state={state}
      testId={testId ?? `${task.node_type === 'activity' ? 'inbox' : 'task'}-row-${task.id}`}
      projectId={project?.id ?? null}
      projectTitle={project?.title ?? ''}
      end={end}
      tone={tone}
      withProject={view !== 'byproject' && !showsDays}
      days={showsDays}
      draggable={!recent && (view === 'byproject' || view === 'once' || showsDays)}
      open={openId === task.id}
      blocked={state === 'open' && blockedBy.has(task.id)}
      blockedBy={blockedBy.get(task.id) ?? ''}
      steps={stepsByTask.get(task.id) ?? EMPTY_STEPS}
      timer={timerOf.get(task.id)}
      todayDate={todayDate}
      unfocused={unfocused}
      pickGroups={pickGroups}
      newProject={newProject}
      timersApi={timersApi}
      act={act}
    />
  );
  const addTo = (projectId: string | null) => setAim({ projectId, at: Date.now() });
  const filtering = showsDays && dayOnly !== null;
  const tools: ListTools = {
    tree,
    hydrated,
    todayDate,
    filter,
    order: recent ? byRecency : byUrgency((id) => blockedBy.has(id)),
    recent,
    filtering,
    passes: (t) => !showsDays || dayOnly === null || dayKeyOf(t.due_date, todayDate) === dayOnly,
    isBlocked: (id) => blockedBy.has(id),
    line,
    rows: (key, tasks, limit = GROUP_ROWS) => {
      const all = full.has(key);
      const keep = (t: Node) => fresh.has(t.id) || t.id === openId || timerOf.has(t.id);
      const shown = shownRows(tasks, limit, all || filtering, keep);
      const rest = tasks.length - shown.length;
      const flip = () => setFull((s) => {
        const next = new Set(s);
        if (!next.delete(key)) next.add(key);
        return next;
      });
      const more = rest > 0 ? `${rest} more` : all && !filtering && tasks.length > limit + 1 ? 'Show fewer' : null;
      return { shown, tail: more && <button type="button" className="px-tl-more" data-testid={`tasks-more-${key}`} aria-expanded={rest === 0} onClick={(e) => revealRows(e.currentTarget, all, flip, new Set(ids(shownRows(tasks, limit, false, keep))))}>{more}</button> };
    },
    fold: (key, name) => ({
      folded: folds.isCollapsed(key),
      onToggle: () => folds.toggle(key),
      testId: `project-toggle-${key}`,
      label: folds.isCollapsed(key) ? tr(`Show ${name}’s tasks`) : tr(`Hide ${name}’s tasks`),
    }),
  };

  // "Add" beside a group's name: the capture bar, aimed at it
  const [aim, setAim] = useState<{ projectId: string | null; at: number } | null>(null);
  const captured = useCallback((id: string) => setFresh((s) => new Set(s).add(id)), []);
  const foldsExpand = folds.expand;
  const expandProject = useCallback((projectId: string | null) => foldsExpand(projectId ?? UNASSIGNED), [foldsExpand]);

  const tabs = (
    <div className="px-tl-tabs" role="tablist" aria-label={tr('Group tasks by')}>
      {VIEWS.map((v) => (
        <button key={v.key} type="button" role="tab" aria-selected={view === v.key} data-testid={`tasks-tab-${v.key}`} data-label={v.label()} className="px-tl-tab" onClick={() => pickView(v.key)}>
          {v.label()}
        </button>
      ))}
    </div>
  );

  const filters = <ProjectFilterPicker tree={tree} liveProjects={liveProjects} visions={visions} filter={filter} onChange={(next) => showRecent(false, next)} recent={recent} onRecent={() => showRecent(true, { kind: 'all' })} />;

  return (
    <section ref={viewRef} className={`px-tl${layout.className}${showsDays ? ' px-tl--days' : ''}${view === 'once' ? ' px-tl--once' : ''}`}>
      <PageHead>
        <h1>
          <Term of={(t) => t.task.many} />
        </h1>
        {layout.tabsInBar && tabs}
      </PageHead>
      {layout.tabsInBar && <PageActions>{filters}</PageActions>}

      {/* the capture bar, and on Date the days, stay at the top while the tasks scroll under them */}
      <div ref={topRef} className="px-tasks-top" data-testid="tasks-top">
        {!layout.tabsInBar && (
          <div className="px-tl-views">
            {tabs}
            {filters}
          </div>
        )}
        <div className="px-tl-head">
          <div className="px-tl-bar">
            <div className="px-tl-total" data-testid="tasks-total">
              {open.length} open{minutesOf(open) > 0 && <small>{shortMinutes(minutesOf(open))}</small>}
            </div>
            <TasksCaptureForm
              pickGroups={pickGroups}
              newProject={newProject}
              tree={tree}
              activities={activities}
              commands={commands}
              onExpandProject={expandProject}
              onCaptured={captured}
              aim={aim}
              timersApi={timersApi}
              detail={detail}
              onCompleteCapture={openComplete}
            />
          </div>
          <div ref={headsRef} className="px-tl-heads">
            {showsDays && <TaskDayHeads tasks={open} todayDate={todayDate} picked={dayOnly} onPick={setDayOnly} />}
          </div>
        </div>
      </div>

      {error && <p className="px-error" role="alert" data-testid="tasks-error">{error}</p>}
      <div ref={panelRef} role="tabpanel" className="px-tl-panel" data-testid="tasks-panel" data-view={view}>
        {showsDays && <TaskDayRules />}
        {view === 'once' ? (
          <TasksOnce
            tree={tree}
            hydrated={hydrated}
            now={now}
            todayDate={todayDate}
            filter={filter}
            recent={recent ? byRecency : null}
            groups={groups}
            activities={activities}
            commands={commands}
            isBlocked={tools.isBlocked}
            line={line}
            light={light}
            onLight={(next) => { setLight(next); showClosed(leaveOnlyClosed(closed)); }}
            closed={closed}
            onClosed={showClosed}
            onAdd={addTo}
          />
        ) : view === 'bystatus' ? (
          <StatusList tools={tools} now={now} activities={activities} projects={projects} />
        ) : view === 'bydate' && !layout.days ? (
          <DayList tools={tools} tasks={open} projects={projects} />
        ) : recent ? (
          <RecentList tools={tools} tasks={open} />
        ) : (
          <ProjectList tools={tools} groups={groups} activities={activities} onAdd={addTo} />
        )}
      </div>

      <CompleteInboxDialog
        activity={completing}
        groups={pickGroups}
        newProject={newProject}
        commands={commands}
        onClose={() => {
          setCompleting(null);
          const restore = afterComplete.current;
          afterComplete.current = null;
          restore?.();
        }}
      />
      <GlassToast
        message={toast?.message ?? null}
        action={toast ? { label: 'Undo', testId: 'tasks-undo', onClick: () => { toast.undo(); setToast(null); } } : undefined}
        className="px-rf-toast px-ag-toast"
        role="status"
        data-testid="tasks-toast"
      />
    </section>
  );
}
