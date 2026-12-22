/**
 * Tasks (web redesign W4/D6) — one screen for every task, absorbing the old
 * Inbox. A capture bar mints a parentless `activity`; two grouping tabs follow:
 *   • By project — the Inbox group FIRST (promote-to-parent), then one group per
 *     project walking the tree, each task row carrying its checklist substeps
 *     (W3 task_steps: expand, add-on-Enter, toggle, inline rename). A project's
 *     heading folds its group away; folds are remembered per device.
 *   • By status — Available (priority order) / Blocked / Inbox / Done today.
 *   • By date — one long list, newest first, under a mode picker: All (open, done
 *     and recently deleted) or Open (with check-off); rows pin to the top or
 *     delete (all-tasks.ts).
 *   • Closed — what is no longer open, behind a Completed | Recently deleted |
 *     Archived picker at the tab row's end:
 *       Completed — every finished task, newest first by day; the tick reopens.
 *       Recently deleted — the last 30 days' deletions, each with Restore
 *       (`node.restore`); it holds the lazy `history` stream open while shown.
 *       Archived — the tasks of archived roadmaps (only while there are any).
 * An Inbox row can be checked off without promoting it first: a dialog asks
 * whether to add it to a project and complete it, or complete it as an
 * unfocused task (no project behind it; Done today marks it so).
 * The capture bar finds tasks too (components/TaskFind.tsx): tasks like the title being
 * typed show under it, and "/" (or its magnifier) turns it into a search of every task,
 * open or closed, folding the capture controls away until Escape or a click elsewhere.
 * The bar can preselect a project: captures then land straight in it as
 * tasks (not in the Inbox), and the choice holds until you leave this screen.
 * Every row opens the task's details card when clicked (TaskDetail), and its
 * title renames in place when the title text itself is clicked.
 *
 * Load-bearing testids preserved from the old Inbox: activity-title, activity-add,
 * inbox (with <li> rows), promote-target-*, promote-* (D8).
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

import { createPortal } from 'react-dom';

import { usePowerSync, useStatus } from '@powersync/react';

import { asEpochMillis, initialSortOrder, sortOrderBetween, type Instant, type Node, type TaskStatus, type TaskStep } from '@prisms/core';
import {
  Ic,
  RECENTLY_DELETED_DAYS,
  useActivityInbox,
  useArchivedNodeIds,
  useBlockedTasks,
  useCommands,
  useCompletedTasks,
  useDoneToday,
  useFullNodeTree,
  useIsHydrated,
  useMyDayAvailable,
  useNodeTree,
  usePromoteTargets,
  useRecentlyDeleted,
  useTaskStepsByTask,
  useTasksByProject,
  type PrismsCommands,
  type StreamSubscriber,
  type CommandContext,
  type MyDayItem,
  type PromoteTarget,
} from '@prisms/ui';
import { PageHead } from '../components/PageHead';
import { Term } from '../components/Term';

import { BY_DATE_MODE_LABEL, BY_DATE_MODES, byDateRows, dayLabel, fitByDateHeightPx, isByDateMode, isPinnedOnAllTasks, withAllTasksPin, type ByDateMode, type ByDateRow, type DeletedLike } from '../all-tasks';
import { archivedTaskGroups, decisionArchiveGroups } from '../archive-lists';
import { ON_BREAK_TITLE } from '../break';
import { CaptureClockIn, NO_PROJECT_TITLE, useCaptureClockIn } from '../components/CaptureClockIn';
import { TitleLimitRing, titleOverLimit, titleRingShown } from '../components/TitleLimitRing';
import { CheckFace } from '../components/CheckFace';
import { assignAndComplete, CompleteInboxDialog, InboxCheck } from '../components/CompleteInbox';
import { DueDate } from '../components/DueDate';
import { InboxDelete } from '../components/InboxDelete';
import { PinButton } from '../components/PinButton';
import { PentagonTone } from '../components/ProjectDot';
import { RunningDot, useRunningTaskIds } from '../components/RunningDot';
import { ProjectPicker } from '../components/ProjectPicker';
import { ScrollRows } from '../components/ScrollRows';
import { StepsToggle, SubstepPanel } from '../components/Substeps';
import { FIND_OUT_MS, TaskFind, useHeld, type TaskAsk, type TaskFindKeys } from '../components/TaskFind';
import { EditableTitle, locationOf, useTaskDetail, type TaskDetailApi } from '../components/TaskDetail';
import { TasksByProjectView, type RowDragBindings } from '../components/TasksByProjectView';
import { useTabSwap } from '../components/tabSwap';
import { useTimers } from '../components/Timers';
import { UnfocusedTag } from '../components/UnfocusedTag';
import { historyNotice, useHistoryStream } from '../components/useHistoryStream';
import { useCollapsedSet } from '../components/useCollapsedSet';
import { useFocusAfterRender } from '../components/useFocusAfterRender';
import { useNewProject, type NewProjectApi } from '../components/useNewProject';
import { formatMinutes } from '../format';
import { usePersistedText } from '../drafts';
import { listLayoutClass } from '../list-layout';
import { useCaptureTargets } from '../recent-projects';
import { isUniversallyPinned, newestFirst, pinnedFirst, pinnedNodesFirst } from '../myday-lists';
import { useStrayTyping, useTypeToCapture } from '../type-to-capture';
import { LINGER_MS, useLinger, useLingerGroups } from '../linger';
import { markCompleted, markReopened } from '../row-exit';
import { useMeasuredLayout } from '../use-measured-width';
import { archivedLabel, restoreLabel } from '../roadmap-term';
import { useTodayDate } from '../use-today-date';
import { useVisibleRows } from '../visible-rows';
import { tr } from '../terms';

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
 * put (the Projects card) parks just under it — the capture bar wraps on narrow windows.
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
const IN_DIALOG = '[role="dialog"], .px-scrim, .px-ppick-pop';

export const TasksCaptureForm = memo(function TasksCaptureForm({
  targets,
  captureTargets,
  newProject,
  tree,
  activities,
  commands,
  onExpandProject,
  timersApi,
  detail,
  onCompleteCapture,
}: {
  targets: ReturnType<typeof usePromoteTargets>;
  captureTargets: ReturnType<typeof useCaptureTargets>;
  newProject: NewProjectApi | undefined;
  tree: ReturnType<typeof useNodeTree>;
  activities: Node[];
  commands: PrismsCommands;
  onExpandProject: (projectId: string) => void;
  timersApi: ReturnType<typeof useTimers>;
  detail: TaskDetailApi;
  onCompleteCapture: (capture: Node) => void;
}) {
  // kept when you leave Tasks mid-sentence (see drafts.ts)
  const [title, setTitle] = usePersistedText('tasks.capture');
  // The project captures go into. '' = the Inbox (no project yet). Lives in this
  // screen's state, so it holds across the By project / By status tabs and resets
  // when you leave Tasks. A project that has since gone away falls back to Inbox.
  const [captureTo, setCaptureTo] = useState('');
  const captureTarget = targets.find((t) => t.id === captureTo) ?? null;
  // Choosing where captures go moves focus on, so Enter captures: to Capture when a
  // title is typed, else back to the title field to type one first.
  const captureInput = useRef<HTMLInputElement>(null);
  const captureButton = useRef<HTMLButtonElement>(null);
  // The same field finds tasks (TaskFind). `finding`: it holds a search, not a title; the
  // title typed so far waits in `title` and is back when the search closes. `asking`: a
  // title is being typed, so tasks like it may show — not for one merely kept from before.
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [asking, setAsking] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const findKeys = useRef<TaskFindKeys | null>(null);
  const findId = useId();
  const [found, setFound] = useState<{ open: boolean; picked: string | undefined }>({ open: false, picked: undefined });
  const onShow = useCallback((open: boolean, picked: string | undefined) => setFound((f) => (f.open === open && f.picked === picked ? f : { open, picked })), []);
  const ask = useMemo<TaskAsk | null>(
    () => (finding ? { mode: 'find', text: query } : asking && title.trim().length > 1 ? { mode: 'similar', text: title } : null),
    [finding, query, asking, title],
  );
  const held = useHeld(ask, FIND_OUT_MS);
  const startFind = (text: string) => {
    setFinding(true);
    setQuery(text);
    setAsking(false);
    captureInput.current?.focus({ preventScroll: true });
  };
  const leaveFind = () => {
    setFinding(false);
    setQuery('');
    setAsking(false);
  };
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
    detail.open(taskId, typing ? () => input.focus({ preventScroll: true }) : undefined);
  };
  // a press anywhere else closes it (the focus may not move, so blur alone isn't enough)
  const listening = finding || asking;
  useEffect(() => {
    if (!listening) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t && (wrap.current?.contains(t) || t.closest(IN_DIALOG))) return;
      leaveFind();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [listening]);
  // "/" typed outside any field searches; ahead of the capture bar, which takes the rest
  useStrayTyping((e) => {
    if (e.key !== '/' || finding) return;
    e.preventDefault();
    startFind('');
  });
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
    setAsking(false); // before it is made: the new task must not show up as its own duplicate
    if (captureTarget) {
      // straight into the chosen project, at the end of its list
      const last = tree.childrenByParent.get(captureTarget.id)?.at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      const id = await commands.createTask({ parentId: captureTarget.id, title: t, sortOrder });
      onExpandProject(captureTarget.id); // a task added to a folded project must not vanish
      if (captureClockIn && clockInBlocked === null) timersApi.requestClockIn(id);
    } else {
      const last = activities.at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      await commands.createActivity({ title: t, sortOrder });
    }
    setTitle('');
  }

  function onType(text: string) {
    if (finding) setQuery(text);
    // "/" in an empty bar starts a search: read from the text, as a phone's keyboard sends no key
    else if (title === '' && text === '/') startFind('');
    else {
      setTitle(text);
      setAsking(true);
    }
  }

  function onBarKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (findKeys.current?.move(e.key === 'ArrowDown' ? 1 : -1)) e.preventDefault();
      else if (e.key === 'ArrowDown' && !finding) setAsking(true); // look again at tasks like a title kept from before
    } else if (e.key === 'Enter') {
      if (findKeys.current?.enter()) e.preventDefault();
    } else if (e.key === 'Escape' && (finding || found.open)) {
      e.preventDefault();
      e.stopPropagation();
      if (finding) stopFind();
      else setAsking(false);
    }
  }

  const ringShown = !finding && titleRingShown(title);
  return (
    <div
      ref={wrap}
      className={`px-capwrap${finding ? ' px-capwrap--find' : ''}`}
      onBlur={(e) => {
        const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
        if (!to || to.closest(IN_DIALOG)) return;
        // Tab out of the bar closes a search; the capture controls next to the title close "Already on your list"
        if (!wrap.current?.contains(to)) leaveFind();
        else if (!finding && e.target === captureInput.current && !to.closest('.px-tfind')) setAsking(false);
      }}
    >
    <form className="px-capture" onSubmit={capture}>
      <span className={`px-capture-title${ringShown ? ' px-capture-title--ring' : ''}`}>
        <Ic name="search" className="px-ic px-capwrap-glass" />
        <input
          ref={captureInput}
          data-testid="activity-title"
          role="combobox"
          aria-label={finding ? tr('Search tasks by title') : tr('Capture or find a task')}
          aria-autocomplete="list"
          aria-expanded={found.open}
          aria-controls={found.open ? `${findId}-list` : undefined}
          aria-activedescendant={found.picked}
          autoComplete="off"
          placeholder={finding ? tr('Search all tasks by title') : tr('Capture or find a task')}
          aria-invalid={(!finding && overLimit) || undefined}
          value={finding ? query : title}
          onChange={(e) => onType(e.target.value)}
          onKeyDown={onBarKey}
        />
        {!finding && <TitleLimitRing text={title} testId="activity-title-limit" />}
        {!ringShown && (
          <button
            type="button"
            className="px-capwrap-btn"
            data-testid="task-find-toggle"
            aria-label={finding ? 'Back to capture' : tr('Search tasks')}
            title={finding ? 'Back to capture (Esc)' : tr('Search tasks ( / )')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (finding ? stopFind() : startFind(''))}
          >
            <Ic name={finding ? 'x' : 'search'} />
          </button>
        )}
      </span>
      <div className="px-capture-side">
      <span className="px-capture-to">
        <ProjectPicker
          variant="field"
          targets={captureTargets}
          value={captureTarget?.id ?? ''}
          onChange={pickCaptureTo}
          testId="capture-project"
          ariaLabel="Capture into"
          title={tr('Where new captures go — stays selected until you leave Tasks')}
          placeholder="Unassigned — assign later"
          noneLabel="Unassigned — assign later"
          newProject={newProject}
        />
      </span>
      <button ref={captureButton} className="px-btn px-btn--primary" type="submit" data-testid="activity-add" disabled={overLimit}>Capture</button>
      <CaptureClockIn checked={captureClockIn} onChange={setCaptureClockIn} disabledReason={clockInBlocked} testId="capture-clockin" />
      </div>
    </form>
      {held.value && (
        <TaskFind
          ask={held.value}
          leaving={held.leaving}
          id={findId}
          keys={findKeys}
          onShow={onShow}
          commands={commands}
          onOpen={openFound}
          onCheck={(id) => checkOffDone(commands, id)}
          onReopen={(id) => reopenDone(commands, id)}
          onCompleteCapture={(capture) => {
            captureInput.current?.blur();
            onCompleteCapture(capture);
          }}
          onSeeAll={() => startFind(title.trim())}
          onCaptureInstead={() => {
            setTitle(query.trim());
            stopFind();
          }}
        />
      )}
    </div>
  );
});

const EMPTY_STEPS: TaskStep[] = [];

function ByProjectTab({
  now,
  tree,
  hydrated,
  activities,
  inboxNewestFirst,
  inboxRows,
  projectFolds,
  targets,
  newProject,
  running,
  todayDate,
  commands,
  detail,
  tabsEnd,
  onComplete,
}: {
  now: Instant;
  tree: ReturnType<typeof useNodeTree>;
  hydrated: boolean;
  activities: Node[];
  inboxNewestFirst: Node[];
  inboxRows: number;
  projectFolds: ReturnType<typeof useCollapsedSet>;
  targets: PromoteTarget[];
  newProject: NewProjectApi | undefined;
  running: ReadonlySet<string>;
  todayDate: string;
  commands: PrismsCommands;
  detail: TaskDetailApi;
  tabsEnd: HTMLDivElement | null;
  onComplete: (a: Node) => void;
}) {
  const groups = useTasksByProject(now);
  const stepsByTask = useTaskStepsByTask();
  return (
    <TasksByProjectView
      tree={tree}
      hydrated={hydrated}
      activities={activities}
      inboxNewestFirst={inboxNewestFirst}
      inboxRows={inboxRows}
      activeGroups={groups}
      isProjectCollapsed={projectFolds.isCollapsed}
      toggleProjectFold={projectFolds.toggle}
      expandProjectFold={projectFolds.expand}
      commands={commands}
      toolbarSlot={tabsEnd}
      renderInboxRow={(a, drag) => (
        <InboxRow
          key={a.id}
          activity={a}
          todayDate={todayDate}
          targets={targets}
          newProject={newProject}
          commands={commands}
          detail={detail}
          onComplete={onComplete}
          drag={drag}
        />
      )}
      renderTaskRow={(t, drag) => (
        <TaskRow
          key={t.task.id}
          task={t.task}
          status={t.status}
          blockedBy={t.blockedBy}
          steps={stepsByTask.get(t.task.id) ?? EMPTY_STEPS}
          running={running.has(t.task.id)}
          todayDate={todayDate}
          commands={commands}
          detail={detail}
          drag={drag}
        />
      )}
    />
  );
}

function ByStatusTab({
  now,
  activities,
  inboxNewestFirst,
  inboxRows,
  running,
  todayDate,
  commands,
  detail,
  onComplete,
}: {
  now: Instant;
  activities: Node[];
  inboxNewestFirst: Node[];
  inboxRows: number;
  running: ReadonlySet<string>;
  todayDate: string;
  commands: PrismsCommands;
  detail: TaskDetailApi;
  onComplete: (a: Node) => void;
}) {
  const available = useMyDayAvailable(now);
  const availableSorted = useMemo(() => pinnedFirst(available, isUniversallyPinned), [available]);
  const blocked = useBlockedTasks(now);
  const blockedSorted = useMemo(() => pinnedFirst(blocked, isUniversallyPinned), [blocked]);
  const doneToday = useDoneToday(now);
  const showDoneToday = useLinger(doneToday.length > 0);
  const checkTask = useCallback((taskId: string) => checkOffDone(commands, taskId), [commands]);

  return (
    <>
      <div className="px-sec">Available <span className="px-sec-cnt">· {availableSorted.length} — priority order</span><span className="px-sec-ln" /></div>
      <ScrollRows testId="status-available" maxRows={inboxRows}>
        {availableSorted.length === 0 && <li className="px-trow px-muted">Nothing available.</li>}
        {availableSorted.map((it) => (
          <AvailableStatusRow key={it.task.id} item={it} running={running.has(it.task.id)} todayDate={todayDate} commands={commands} detail={detail} onCheck={checkTask} />
        ))}
      </ScrollRows>

      {blockedSorted.length > 0 && (
        <>
          <div className="px-sec" style={{ color: 'var(--px-red)' }}>Blocked <span className="px-sec-cnt">· {blockedSorted.length}</span><span className="px-sec-ln" /></div>
          <ScrollRows className="px-rows--muted" testId="status-blocked" maxRows={inboxRows}>
            {blockedSorted.map((b) => {
              const pinned = isUniversallyPinned(b.task);
              return (
                <li className={`px-trow${pinned ? ' px-trow--pinned' : ''}`} key={b.task.id} {...detail.rowProps(b.task.id)}>
                  <span className="px-ckb" style={{ opacity: 0.4 }}><CheckFace /></span>
                  <RunningDot running={running.has(b.task.id)} />
                  <div className="px-t-main">
                    <div className="px-t-title" style={{ color: 'var(--px-text-dim)' }}>
                      <EditableTitle node={b.task} commands={commands} />
                      {pinned && <span className="px-t-pinned" title="Pinned to top"><Ic name="pinned" /></span>}
                    </div>
                    <DueLine date={b.task.due_date} todayDate={todayDate} />
                  </div>
                  <span className="px-tag px-tag--red"><Ic name="alert" />{b.blockedBy[0] ?? 'blocked'}</span>
                </li>
              );
            })}
          </ScrollRows>
        </>
      )}

      <div className="px-sec">Unassigned <span className="px-sec-cnt">· {activities.length}</span><span className="px-sec-ln" /></div>
      <ScrollRows testId="status-inbox" maxRows={inboxRows}>
        {activities.length === 0 && <li className="px-trow px-muted">Nothing unassigned.</li>}
        {inboxNewestFirst.map((a) => {
          const pinned = isUniversallyPinned(a);
          return (
            <li className={`px-trow${pinned ? ' px-trow--pinned' : ''}`} key={a.id} {...detail.rowProps(a.id)}>
              <InboxCheck activity={a} onComplete={() => onComplete(a)} />
              <div className="px-t-main">
                <div className="px-t-title">
                  <EditableTitle node={a} commands={commands} />
                  {pinned && <span className="px-t-pinned" title="Pinned to top"><Ic name="pinned" /></span>}
                </div>
                <DueLine date={a.due_date} todayDate={todayDate} />
              </div>
            </li>
          );
        })}
      </ScrollRows>

      {showDoneToday && (
        <>
          <div className="px-sec" style={{ color: 'var(--px-green)' }}>Done today <span className="px-sec-cnt">· {doneToday.length}</span><span className="px-sec-ln" /></div>
          <ScrollRows className="px-rows--muted" testId="status-done" maxRows={inboxRows}>
            {doneToday.map((d) => (
              <li className="px-trow px-trow--done" key={d.task.id} data-testid={`done-${d.task.id}`} {...detail.rowProps(d.task.id)}>
                <button className="px-ckb px-ckb--done" data-testid={`reopen-${d.task.id}`} aria-label="Reopen" title="Reopen" onClick={() => reopenDone(commands, d.task.id)}><CheckFace /></button>
                <div className="px-t-main"><div className="px-t-title"><EditableTitle node={d.task} commands={commands} /></div></div>
                {d.unfocused && <UnfocusedTag />}
              </li>
            ))}
          </ScrollRows>
        </>
      )}
    </>
  );
}

export function Tasks({ ctx }: { ctx: CommandContext }) {
  const [viewRef, layoutCls] = useMeasuredLayout(listLayoutClass);
  const topRef = useFrozenTopHeight();
  // Status here is minute-stable; a single mount snapshot is enough (the reads
  // still re-run reactively when rows change).
  const [now] = useState<Instant>(() => asEpochMillis(Date.now()));
  // Which due dates are past does move while the screen stays open (the day resets).
  const todayDate = useTodayDate();
  const commands = useCommands(ctx);
  const detail = useTaskDetail();
  const hydrated = useIsHydrated();
  const [tab, setTab] = useState<'byproject' | 'bystatus' | 'bydate' | 'closed'>('byproject');
  // Closed's Archived view shows only while something is (graph/archive.ts)
  const anyArchived = useArchivedNodeIds().size > 0;
  // By project portals its List | Columns toggle into the tab row's end, so that
  // slot blurs out and in with the panel rather than popping as tabs change.
  const tabsEndRef = useRef<HTMLDivElement | null>(null);
  const [tabsEnd, setTabsEnd] = useState<HTMLDivElement | null>(null);
  const tabsEndSlot = useCallback((el: HTMLDivElement | null) => {
    tabsEndRef.current = el;
    setTabsEnd(el);
  }, []);
  const [panelRef, swap] = useTabSwap(tabsEndRef);
  const pickTab = (key: typeof tab) => { if (key !== tab) swap(() => setTab(key)); };

  const activities = useActivityInbox();
  // Shown newest-first. The hook's sort_order stays oldest-first because capture()
  // appends after its tail, so the display order is derived here, from created_at.
  const inboxNewestFirst = useMemo(
    () => pinnedNodesFirst([...activities].sort(newestFirst), isUniversallyPinned),
    [activities],
  );
  const targets = usePromoteTargets();
  // the capture bar lists projects last clocked into first (recent-projects.ts)
  const captureTargets = useCaptureTargets();
  const newProject = useNewProject(commands);
  const tree = useNodeTree();
  // the Inbox capture whose "complete" dialog is open
  const [completing, setCompleting] = useState<Node | null>(null);
  // Every list here is as tall as this many two-line rows and scrolls for the
  // rest (fading and blurring the edge with more behind it): 10 in a maximised
  // window, proportionally fewer as it shrinks, never under 3.
  const inboxRows = useVisibleRows();

  // Which project groups are folded on By project — remembered on this device.
  const projectFolds = useCollapsedSet('prisms.tasks.collapsed-projects');
  // tasks with a live timer wear the pulsing dot in front of their title
  const running = useRunningTaskIds();

  const timersApi = useTimers();

  return (
    <section ref={viewRef} className={`px-list${layoutCls}`}>
      <PageHead>
        <h1>
          <Term of={(t) => t.task.many} />
        </h1>
      </PageHead>

      {/* capture bar + tab row stay frozen at the top while the tasks scroll under them */}
      <div ref={topRef} className="px-tasks-top" data-testid="tasks-top">
      <TasksCaptureForm
        targets={targets}
        captureTargets={captureTargets}
        newProject={newProject}
        tree={tree}
        activities={activities}
        commands={commands}
        onExpandProject={projectFolds.expand}
        timersApi={timersApi}
        detail={detail}
        onCompleteCapture={setCompleting}
      />

      <div className="px-tabs-row">
      <div className="px-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'byproject'} data-testid="tasks-tab-byproject" className={`px-tab${tab === 'byproject' ? ' px-tab--on' : ''}`} onClick={() => pickTab('byproject')}>
          <Ic name="layers" /> {tr('By project')}
        </button>
        <button role="tab" aria-selected={tab === 'bystatus'} data-testid="tasks-tab-bystatus" className={`px-tab${tab === 'bystatus' ? ' px-tab--on' : ''}`} onClick={() => pickTab('bystatus')}>
          <Ic name="cols" /> By status
        </button>
        <button role="tab" aria-selected={tab === 'bydate'} data-testid="tasks-tab-bydate" className={`px-tab${tab === 'bydate' ? ' px-tab--on' : ''}`} onClick={() => pickTab('bydate')}>
          <Ic name="cal" /> By date
        </button>
        <button role="tab" aria-selected={tab === 'closed'} data-testid="tasks-tab-closed" className={`px-tab${tab === 'closed' ? ' px-tab--on' : ''}`} onClick={() => pickTab('closed')}>
          <Ic name="archive" /> Closed
        </button>
      </div>
        {/* By project's List | Columns toggle and Closed's Completed | Recently deleted | Archived land here, beside the tabs */}
        <div ref={tabsEndSlot} className="px-tabs-end" />
      </div>
      </div>

      <div ref={panelRef} role="tabpanel" style={tab === 'byproject' ? undefined : { maxWidth: 900 }}>
        {tab === 'closed' ? (
          <ClosedPanel commands={commands} detail={detail} now={now} anyArchived={anyArchived} toolbarSlot={tabsEnd} />
        ) : tab === 'bydate' ? (
          <ByDatePanel now={now} commands={commands} detail={detail} running={running} onCompleteCapture={setCompleting} />
        ) : tab === 'byproject' ? (
          <ByProjectTab
            now={now}
            tree={tree}
            hydrated={hydrated}
            activities={activities}
            inboxNewestFirst={inboxNewestFirst}
            inboxRows={inboxRows}
            projectFolds={projectFolds}
            targets={targets}
            newProject={newProject}
            running={running}
            todayDate={todayDate}
            commands={commands}
            detail={detail}
            tabsEnd={tabsEnd}
            onComplete={setCompleting}
          />
        ) : (
          <ByStatusTab
            now={now}
            activities={activities}
            inboxNewestFirst={inboxNewestFirst}
            inboxRows={inboxRows}
            running={running}
            todayDate={todayDate}
            commands={commands}
            detail={detail}
            onComplete={setCompleting}
          />
        )}
      </div>

      <CompleteInboxDialog activity={completing} targets={targets} newProject={newProject} commands={commands} onClose={() => setCompleting(null)} />
    </section>
  );
}


/** Consecutive runs of `items` sharing a day label, in order. */
function byDay<T>(items: readonly T[], isoOf: (item: T) => string, nowMs: number): { label: string; items: T[] }[] {
  const out: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = dayLabel(isoOf(item), nowMs);
    const last = out.at(-1);
    if (last && last.label === label) last.items.push(item);
    else out.push({ label, items: [item] });
  }
  return out;
}

type ClosedView = 'completed' | 'deleted' | 'archived';
const CLOSED_VIEWS: readonly { key: ClosedView; label: string; icon: 'check' | 'trash' | 'archive' }[] = [
  { key: 'completed', label: 'Completed', icon: 'check' },
  { key: 'deleted', label: 'Recently deleted', icon: 'trash' },
  { key: 'archived', label: 'Archived', icon: 'archive' },
];
const CLOSED_VIEW_KEY = 'prisms.tasks.closed-view';

function readClosedView(): ClosedView {
  try {
    const v = localStorage.getItem(CLOSED_VIEW_KEY);
    return CLOSED_VIEWS.some((c) => c.key === v) ? (v as ClosedView) : 'completed';
  } catch {
    return 'completed';
  }
}

/**
 * Tasks › Closed: everything no longer open, one view at a time — Completed,
 * Recently deleted, or Archived (offered only while something is archived). The
 * picker rides at the tab row's end, where By project keeps its List | Columns,
 * and the last pick is remembered on this device.
 */
function ClosedPanel({ commands, detail, now, anyArchived, toolbarSlot }: { commands: PrismsCommands; detail: TaskDetailApi; now: Instant; anyArchived: boolean; toolbarSlot: HTMLElement | null }) {
  const [view, setView] = useState<ClosedView>(readClosedView);
  const [bodyRef, swap] = useTabSwap();
  const pick = (v: ClosedView) => {
    if (v === view) return;
    swap(() => setView(v));
    try {
      localStorage.setItem(CLOSED_VIEW_KEY, v);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  };
  const picker = (
    <div className="px-byproj-bar" data-testid="closed-toolbar">
      <div className="px-byproj-views" role="group" aria-label={tr('Closed tasks')}>
        {CLOSED_VIEWS.filter((c) => c.key !== 'archived' || anyArchived || view === 'archived').map((c) => (
          <button
            key={c.key}
            type="button"
            className={`px-byproj-vbtn${view === c.key ? ' px-byproj-vbtn--on' : ''}`}
            data-testid={`closed-view-${c.key}`}
            aria-pressed={view === c.key}
            onClick={() => pick(c.key)}
          >
            <Ic name={c.icon} />
            <span>{c.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <div data-testid="closed" data-view={view}>
      {toolbarSlot ? createPortal(picker, toolbarSlot) : picker}
      <div ref={bodyRef}>
        {view === 'completed' ? (
          <CompletedPanel commands={commands} detail={detail} />
        ) : view === 'deleted' ? (
          <DeletedPanel commands={commands} now={now} />
        ) : (
          <ArchivedPanel commands={commands} />
        )}
      </div>
    </div>
  );
}

/**
 * Tasks › Closed › Completed: every finished task and capture, newest first, under a
 * heading per day. The green tick reopens one; the rest of the row opens its
 * details card, like everywhere else.
 */
function CompletedPanel({ commands, detail }: { commands: PrismsCommands; detail: TaskDetailApi }) {
  const completed = useCompletedTasks();
  const hydrated = useIsHydrated();
  const rows = useVisibleRows();
  const nowMs = Date.now();
  // a day whose last row was reopened (or the whole list) stays a moment, so that row still drains and closes
  const days = useLingerGroups(byDay(completed, (d) => d.task.completed_at ?? '', nowMs), (d) => d.label, (label) => ({ label, items: [] }));
  const anyCompleted = useLinger(completed.length > 0, LINGER_MS);
  if (!anyCompleted) {
    return (
      <ul className="px-rows" data-testid="completed-list">
        <li className="px-trow px-muted">{hydrated ? 'Nothing completed yet.' : 'Loading…'}</li>
      </ul>
    );
  }
  return (
    <div data-testid="completed-list">
      {days.map((day) => (
        <div key={day.label}>
          <div className="px-sec">{day.label} <span className="px-sec-cnt">· {day.items.length}</span><span className="px-sec-ln" /></div>
          <ScrollRows className="px-rows--muted" testId={`completed-day-${day.label}`} maxRows={rows}>
            {day.items.map((d) => (
              <li className="px-trow px-trow--done" key={d.task.id} data-testid={`completed-${d.task.id}`} {...detail.rowProps(d.task.id)}>
                <button className="px-ckb px-ckb--done" data-testid={`reopen-${d.task.id}`} aria-label="Reopen" title="Reopen" onClick={() => reopenDone(commands, d.task.id)}><CheckFace /></button>
                <div className="px-t-main">
                  <div className="px-t-title"><EditableTitle node={d.task} commands={commands} /></div>
                  {d.projectTitle && (
                    <div className="px-t-meta">
                      <span className="px-proj"><PentagonTone projectId={d.projectId} />{d.projectTitle}</span>
                    </div>
                  )}
                </div>
                {d.task.completion_disposition === 'obsolete' && <span className="px-tag px-tag--grey">obsolete</span>}
                {d.unfocused && <UnfocusedTag />}
              </li>
            ))}
          </ScrollRows>
        </div>
      ))}
    </div>
  );
}

/** How tall the By date list is: room for this many two-line rows, the rest scrolls. */
const BY_DATE_ROWS = 15;
const BY_DATE_MODE_KEY = 'prisms.tasks.bydate-mode';

function readByDateMode(): ByDateMode {
  try {
    const v = localStorage.getItem(BY_DATE_MODE_KEY);
    return isByDateMode(v) ? v : 'open';
  } catch {
    return 'open';
  }
}

interface ByDateProps {
  commands: PrismsCommands;
  detail: TaskDetailApi;
  running: ReadonlySet<string>;
  blockedIds: ReadonlySet<string>;
  onCompleteCapture: (capture: Node) => void;
}

/**
 * Tasks › By date: tasks and captures newest first in one long list (all-tasks.ts),
 * with a mode picker on top — Open tasks (the default: still to do, each with its
 * check-off) or All tasks (open, done and recently deleted). The mode is remembered on this device. Rows
 * can be pinned to the top or deleted after a "Delete?"; a deleted row (All only)
 * offers Restore instead.
 */
function ByDatePanel({ now, commands, detail, running, onCompleteCapture }: Omit<ByDateProps, 'blockedIds'> & { now: Instant }) {
  const blocked = useBlockedTasks(now);
  const blockedIds = useMemo(() => new Set(blocked.map((b) => b.task.id)), [blocked]);
  const props: ByDateProps = { commands, detail, running, blockedIds, onCompleteCapture };
  const [mode, setMode] = useState<ByDateMode>(readByDateMode);
  const pick = (m: ByDateMode) => {
    setMode(m);
    try {
      localStorage.setItem(BY_DATE_MODE_KEY, m);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  };
  // the picker rides at the right end of the list's own header, so the list starts where the other views' do
  const picker = (
    <div className="px-seg px-bydate-seg" role="radiogroup" aria-label="Show">
      {BY_DATE_MODES.map((m) => (
        <button key={m} type="button" role="radio" aria-checked={mode === m} data-testid={`bydate-mode-${m}`} className={`px-seg-btn${mode === m ? ' px-seg-btn--on' : ''}`} onClick={() => pick(m)}>
          {BY_DATE_MODE_LABEL[m]}
        </button>
      ))}
    </div>
  );
  return (
    <div data-testid="bydate" data-mode={mode}>
      {mode === 'all' ? <ByDateAll {...props} picker={picker} /> : <ByDateList {...props} picker={picker} mode="open" deleted={[]} />}
    </div>
  );
}

/** All mode holds the lazy `history` stream open, so deletions from other devices show too. */
function ByDateAll(props: ByDateProps & { picker: ReactNode }) {
  const db = usePowerSync();
  useHistoryStream(db as unknown as StreamSubscriber);
  const [now] = useState<Instant>(() => asEpochMillis(Date.now()));
  const deleted = useRecentlyDeleted(now);
  return <ByDateList {...props} mode="all" deleted={deleted} />;
}

function ByDateList({ commands, detail, running, blockedIds, onCompleteCapture, picker, mode, deleted }: ByDateProps & { picker: ReactNode; mode: ByDateMode; deleted: readonly DeletedLike[] }) {
  const tree = useNodeTree();
  const hydrated = useIsHydrated();
  const rows = useMemo(() => byDateRows(tree, deleted, mode), [tree, deleted, mode]);
  const rowIds = useMemo(() => rows.map((r) => r.task.id), [rows]);
  const todayDate = useTodayDate();
  const nowMs = Date.now();
  const [failed, setFailed] = useState<string | null>(null);
  const togglePin = (task: Node) => {
    // the bag is replaced whole: start from the freshest copy of the task
    const latest = tree.byId.get(task.id) ?? task;
    void commands.setNodeAttributes(task.id, withAllTasksPin(latest, !isPinnedOnAllTasks(latest)));
  };
  async function restore(id: string) {
    setFailed(null);
    try {
      await commands.restore(id);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
  }
  const row = (r: ByDateRow) => {
    const id = r.task.id;
    const meta = (
      <div className="px-t-meta">
        {r.projectTitle ? <span className="px-proj"><PentagonTone projectId={r.projectId} />{r.projectTitle}</span> : <span>Unassigned</span>}
        <span>{dayLabel(r.task.created_at, nowMs)}</span>
        {/* red once past due — only while open: a done or deleted task's date is no longer due */}
        {r.task.due_date && <DueDate date={r.task.due_date} todayDate={r.state === 'open' ? todayDate : undefined} />}
      </div>
    );
    if (r.state === 'deleted') {
      return (
        <li className="px-trow px-trow--deleted" key={id} data-testid={`bydate-${id}`} data-flip-id={id}>
          <span className="px-deleted-ic"><Ic name="trash" /></span>
          <div className="px-t-main"><div className="px-t-title">{r.task.title}</div>{meta}</div>
          <span className="px-tag px-tag--grey">deleted</span>
          <button className="px-btn px-btn--sm" data-testid={`bydate-restore-${id}`} onClick={() => void restore(id)}>Restore</button>
        </li>
      );
    }
    const capture = r.task.node_type === 'activity';
    return (
      <li className={`px-trow${r.pinned ? ' px-trow--pinned' : ''}${r.state === 'done' ? ' px-trow--done' : ''}`} key={id} data-testid={`bydate-${id}`} data-flip-id={id} {...detail.rowProps(id)}>
        {mode === 'open' &&
          (capture ? (
            <InboxCheck activity={r.task} onComplete={() => onCompleteCapture(r.task)} />
          ) : (
            <button className="px-ckb" data-testid={`bydate-check-${id}`} aria-label="check off" disabled={blockedIds.has(id)} title={blockedIds.has(id) ? 'Blocked — finish what it waits on first' : undefined} onClick={() => checkOffDone(commands, id)}><CheckFace /></button>
          ))}
        <RunningDot running={running.has(id)} />
        <div className="px-t-main"><div className="px-t-title"><EditableTitle node={r.task} commands={commands} /></div>{meta}</div>
        {r.state === 'done' && <span className="px-tag px-tag--green"><Ic name="check" />done</span>}
        <PinButton id={id} pinned={r.pinned} universal={isUniversallyPinned(r.task)} onToggle={() => togglePin(r.task)} />
        <InboxDelete title={r.task.title} testId={`bydate-delete-${id}`} onDelete={() => void commands.softDelete(id)} />
      </li>
    );
  };
  const listAnchorRef = useRef<HTMLDivElement>(null);
  const fittedHeight = useFitByDateHeight(listAnchorRef, failed !== null);
  const pinnedCount = rows.filter((r) => r.pinned).length;
  return (
    <>
      {failed && <p className="px-error" role="alert">{failed}</p>}
      <div className="px-sec">
        {mode === 'all' ? tr('All tasks') : tr('Open tasks')} <span className="px-sec-cnt">· {rows.length}{pinnedCount > 0 ? ` — ${pinnedCount} pinned on top` : ''} — newest first</span><span className="px-sec-ln" />
        {picker}
      </div>
      <div ref={listAnchorRef} className="px-bydate-fit" data-testid="bydate-fit">
        <ScrollRows testId="bydate-list" maxRows={BY_DATE_ROWS} maxHeightPx={fittedHeight} fillHeight={fittedHeight !== undefined} swapKey={mode} flipOrder={rowIds}>
          {rows.length === 0 && <li className="px-trow px-muted">{!hydrated ? 'Loading…' : mode === 'open' ? 'Nothing open.' : tr('No tasks yet.')}</li>}
          {rows.map(row)}
        </ScrollRows>
      </div>
    </>
  );
}

/**
 * Dynamically fits the Tasks > By date list card height to the bottom of `.px-content`
 * (or the viewport when rendered standalone) and rescales proportionally on resize.
 */
function useFitByDateHeight(anchorRef: RefObject<HTMLDivElement | null>, layoutKey: boolean): number | undefined {
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = anchorRef.current;
    if (!el) return;
    const content = el.closest('.px-content') as HTMLElement | null;
    const measure = () => {
      raf = 0;
      if (content && content.clientHeight > 0) {
        const padBottom = parseFloat(getComputedStyle(content).paddingBottom) || 0;
        const top = el.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
        setHeight(fitByDateHeightPx(content.clientHeight - top - padBottom));
        return;
      }
      const rect = el.getBoundingClientRect();
      const avail = window.innerHeight - rect.top - 24;
      if (avail > 0) setHeight(fitByDateHeightPx(avail));
      else setHeight(undefined);
    };
    let raf = 0;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (ro) {
      if (content) ro.observe(content);
      ro.observe(el);
    }
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [anchorRef, layoutKey]);
  return height;
}

/**
 * Tasks › Closed › Recently deleted: what was deleted in the last RECENTLY_DELETED_DAYS,
 * newest first, each with Restore. Deleted rows only reach this device through
 * the lazy `history` stream, so the panel holds it open while it shows (and lets
 * it go — PowerSync's TTL evicts the rows later — when you leave). Rows already
 * on the device show at once; useHistoryStream says when more can't arrive.
 */
function DeletedPanel({ commands, now }: { commands: PrismsCommands; now: Instant }) {
  const db = usePowerSync();
  const status = useStatus();
  const history = useHistoryStream(db as unknown as StreamSubscriber);

  const deleted = useRecentlyDeleted(now);
  const rows = useVisibleRows();
  const [failed, setFailed] = useState<string | null>(null);
  async function restore(id: string) {
    setFailed(null);
    try {
      await commands.restore(id);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
  }

  const nowMs = Date.now();
  const notice = historyNotice(history, status.connected);
  const emptyText = history === 'synced' ? 'Nothing deleted recently.' : notice !== null ? 'Nothing deleted on this device.' : 'Loading…';
  return (
    <div data-testid="deleted-list" data-history={history}>
      <p className="px-deleted-note">{tr('Tasks and captures deleted in the last')} {RECENTLY_DELETED_DAYS} days. Restore puts one back where it was, with its steps.</p>
      {notice && <p className="px-deleted-warn" role="status" data-testid="deleted-notice">{notice}</p>}
      {failed && <p className="px-error" role="alert">{failed}</p>}
      {deleted.length === 0 ? (
        <ul className="px-rows">
          <li className="px-trow px-muted">{emptyText}</li>
        </ul>
      ) : (
        byDay(deleted, (d) => d.deletedAt, nowMs).map((day) => (
          <div key={day.label}>
            <div className="px-sec">{day.label} <span className="px-sec-cnt">· {day.items.length}</span><span className="px-sec-ln" /></div>
            <ScrollRows className="px-rows--muted" testId={`deleted-day-${day.label}`} maxRows={rows}>
              {day.items.map((d) => (
                <li className="px-trow px-trow--deleted" key={d.task.id} data-testid={`deleted-${d.task.id}`}>
                  <span className="px-deleted-ic"><Ic name="trash" /></span>
                  <div className="px-t-main">
                    <div className="px-t-title">{d.task.title}</div>
                    <div className="px-t-meta">
                      {d.projectTitle ? (
                        <span className="px-proj"><PentagonTone projectId={d.projectId} />{d.projectTitle}</span>
                      ) : (
                        <span>Inbox</span>
                      )}
                      {d.task.completed_at !== null && <span>done</span>}
                    </div>
                  </div>
                  <button className="px-btn px-btn--sm" data-testid={`restore-${d.task.id}`} onClick={() => void restore(d.task.id)}>
                    Restore
                  </button>
                </li>
              ))}
            </ScrollRows>
          </div>
        ))
      )}
    </div>
  );
}

/**
 * Tasks › Closed › Archived: the tasks of archived roadmaps (archive-lists.ts), a section per
 * roadmap with Restore. They are out of every other list and picker until then, so
 * the rows here only say what they were — nothing to check off or clock into.
 */
function ArchivedPanel({ commands }: { commands: PrismsCommands }) {
  const full = useFullNodeTree();
  const groups = useMemo(() => archivedTaskGroups(full), [full]);
  const decided = useMemo(() => decisionArchiveGroups(full), [full]);
  const rows = useVisibleRows();
  const today = useTodayDate();
  return (
    <div data-testid="archived-list">
      <p className="px-deleted-note">
        {tr('Tasks of archived roadmaps, and of paths a roadmap decision didn’t take. They stay out of your lists, and their projects out of the ones you can assign tasks to, until their roadmap is restored or the decision reopened.')}
      </p>
      {decided.map((g) => (
        <div key={`${g.roadmap.id}:${g.decisionId}`} data-testid={`archived-decision-${g.decisionId}`}>
          <div className="px-sec px-sec--archived">
            {g.path}
            <span className="px-sec-cnt">
              · not taken at “{g.question}” · {g.roadmap.title} · {g.projects.length} {tr(g.projects.length === 1 ? 'project' : 'projects')}, {g.tasks.length}{' '}
              {tr(g.tasks.length === 1 ? 'task' : 'tasks')}
            </span>
            <span className="px-sec-ln" />
            <button className="px-btn px-btn--sm" data-testid={`archived-reopen-${g.decisionId}`} onClick={() => void commands.reopenRoadmapDecision(g.roadmap.id, g.decisionId)}>
              Reopen decision
            </button>
          </div>
          <ScrollRows className="px-rows--muted" testId={`archived-decision-tasks-${g.decisionId}`} maxRows={rows}>
            {g.tasks.length === 0 && <li className="px-trow px-muted">{tr('No tasks.')}</li>}
            {g.tasks.map(({ task, project }) => (
              <li className={`px-trow px-trow--archived${task.completed_at !== null ? ' px-trow--done' : ''}`} key={task.id} data-testid={`archived-${task.id}`}>
                <span className="px-deleted-ic">
                  <Ic name={task.completed_at !== null ? 'check' : 'archive'} />
                </span>
                <div className="px-t-main">
                  <div className="px-t-title">{task.title}</div>
                  <div className="px-t-meta">
                    {project && <span className="px-proj">{project.title}</span>}
                    {task.completed_at !== null && <span>done</span>}
                  </div>
                </div>
              </li>
            ))}
          </ScrollRows>
        </div>
      ))}
      {groups.length === 0 && decided.length > 0 ? null : groups.length === 0 ? (
        <ul className="px-rows">
          <li className="px-trow px-muted">Nothing archived.</li>
        </ul>
      ) : (
        groups.map((g) => (
          <div key={g.roadmap.id} data-testid={`archived-roadmap-${g.roadmap.id}`}>
            <div className="px-sec px-sec--archived">
              {g.roadmap.title}
              <span className="px-sec-cnt">
                · {g.vision ? `${g.vision.title} · ` : ''}{archivedLabel(g.roadmap, today)} · {g.projects}{' '}
                {tr(g.projects === 1 ? 'project' : 'projects')}, {g.tasks.length} {tr(g.tasks.length === 1 ? 'task' : 'tasks')}
              </span>
              <span className="px-sec-ln" />
              <button className="px-btn px-btn--sm" data-testid={`archived-restore-${g.roadmap.id}`} onClick={() => void commands.restoreRoadmap(g.roadmap.id)}>
                {restoreLabel(g.roadmap, today, tr('Restore roadmap'))}
              </button>
            </div>
            <ScrollRows className="px-rows--muted" testId={`archived-tasks-${g.roadmap.id}`} maxRows={rows}>
              {g.tasks.length === 0 && <li className="px-trow px-muted">{tr('No tasks.')}</li>}
              {g.tasks.map(({ task, project }) => (
                <li className={`px-trow px-trow--archived${task.completed_at !== null ? ' px-trow--done' : ''}`} key={task.id} data-testid={`archived-${task.id}`}>
                  <span className="px-deleted-ic">
                    <Ic name={task.completed_at !== null ? 'check' : 'archive'} />
                  </span>
                  <div className="px-t-main">
                    <div className="px-t-title">{task.title}</div>
                    <div className="px-t-meta">
                      {project && <span className="px-proj">{project.title}</span>}
                      {task.completed_at !== null && <span>done</span>}
                    </div>
                  </div>
                </li>
              ))}
            </ScrollRows>
          </div>
        ))
      )}
    </div>
  );
}

/** The meta line of a row that has nothing else to say there: its due date, if it has one. */
function DueLine({ date, todayDate }: { date: string | null; todayDate: string }) {
  if (date === null) return null;
  return (
    <div className="px-t-meta">
      <DueDate date={date} todayDate={todayDate} />
    </div>
  );
}

const InboxRow = memo(function InboxRow({ activity, todayDate, targets, newProject, commands, detail, onComplete, drag }: { activity: Node; todayDate: string; targets: PromoteTarget[]; newProject: NewProjectApi | undefined; commands: PrismsCommands; detail: TaskDetailApi; onComplete: (activity: Node) => void; drag?: RowDragBindings }) {
  // Nothing preselected: the picker reads "Assign project" until one is chosen,
  // and Assign stays off. A choice whose project has since gone counts as none.
  const [parentId, setParentId] = useState('');
  const selected = targets.some((t) => t.id === parentId) ? parentId : '';
  // Picking a project moves focus on to Assign, so pick + Enter assigns (Assign is
  // enabled by the choice, so focus waits for that render — useFocusAfterRender).
  const assign = useRef<HTMLButtonElement>(null);
  const focusAfter = useFocusAfterRender();
  const pinned = isUniversallyPinned(activity);
  const rowCls = `px-trow px-trow--inbox${pinned ? ' px-trow--pinned' : ''}${drag ? ' px-trow--draggable' : ''}${drag?.dragging ? ' px-trow--dragging' : ''}`;
  const rowProps = detail.rowProps(activity.id);
  return (
    <li
      className={rowCls}
      data-testid={`inbox-row-${activity.id}`}
      {...rowProps}
      onMouseDown={(e) => {
        rowProps.onMouseDown(e);
        drag?.onMouseDown(e);
      }}
    >
      {drag && <span className="px-drag-grip" data-testid={drag.gripTestId} aria-hidden="true" title={tr('Drag to assign to a project')}>⋮⋮</span>}
      {/* A project already picked in the row: the check assigns it and completes, no dialog. */}
      <InboxCheck activity={activity} onComplete={() => (selected !== '' ? assignAndComplete(commands, activity.id, selected) : onComplete(activity))} />
      <div className="px-t-main">
        <div className="px-t-title">
          <EditableTitle node={activity} commands={commands} />
          {pinned && <span className="px-t-pinned" title="Pinned to top"><Ic name="pinned" /></span>}
        </div>
        <DueLine date={activity.due_date} todayDate={todayDate} />
      </div>
      <span className="px-promote">
        <ProjectPicker
          targets={targets}
          value={selected}
          onChange={(id) => {
            setParentId(id);
            if (id !== '') focusAfter(assign);
          }}
          testId={`promote-target-${activity.id}`}
          newProject={newProject}
        />
        <button
          ref={assign}
          className="px-btn px-btn--sm px-btn--primary"
          data-testid={`promote-${activity.id}`}
          disabled={selected === ''}
          onClick={() => void commands.promoteActivity(activity.id, { parentId: selected })}
        >
          Assign
        </button>
      </span>
      <InboxDelete title={activity.title} onDelete={() => void commands.softDelete(activity.id)} />
    </li>
  );
});

const AvailableStatusRow = memo(function AvailableStatusRow({ item, running, todayDate, commands, detail, onCheck }: { item: MyDayItem; running: boolean; todayDate: string; commands: PrismsCommands; detail: TaskDetailApi; onCheck: (taskId: string) => void }) {
  const pinned = isUniversallyPinned(item.task);
  return (
    <li className={`px-trow${pinned ? ' px-trow--pinned' : ''}`} {...detail.rowProps(item.task.id)}>
      <button className="px-ckb" data-testid={`task-check-${item.task.id}`} aria-label="check off" onClick={() => onCheck(item.task.id)}><CheckFace /></button>
      <RunningDot running={running} />
      <div className="px-t-main">
        <div className="px-t-title">
          <EditableTitle node={item.task} commands={commands} />
          {pinned && <span className="px-t-pinned" title="Pinned to top"><Ic name="pinned" /></span>}
        </div>
        <div className="px-t-meta">
          {item.projectTitle && <span className="px-proj"><PentagonTone projectId={item.projectId} />{item.projectTitle}</span>}
          {item.task.due_date && <DueDate date={item.task.due_date} todayDate={todayDate} />}
          {item.priority !== null && <span className="px-prio">prio {item.priority.toFixed(1)}</span>}
        </div>
      </div>
    </li>
  );
});

const TaskRow = memo(function TaskRow({ task, status, blockedBy, steps, running, todayDate, commands, detail, drag }: { task: Node; status: TaskStatus; blockedBy: string[]; steps: TaskStep[]; running: boolean; todayDate: string; commands: PrismsCommands; detail: TaskDetailApi; drag?: RowDragBindings }) {
  const [open, setOpen] = useState(false);
  const isBlocked = status === 'blocked';
  const location = locationOf(task);
  const pinned = isUniversallyPinned(task);
  const rowCls = `px-trow${pinned ? ' px-trow--pinned' : ''}${drag ? ' px-trow--draggable' : ''}${drag?.dragging ? ' px-trow--dragging' : ''}`;
  const rowProps = detail.rowProps(task.id);
  return (
    <>
      <li
        className={rowCls}
        data-testid={`task-row-${task.id}`}
        {...rowProps}
        onMouseDown={(e) => {
          rowProps.onMouseDown(e);
          drag?.onMouseDown(e);
        }}
      >
        {drag && <span className="px-drag-grip" data-testid={drag.gripTestId} aria-hidden="true" title={tr('Drag to move to another project')}>⋮⋮</span>}
        <button className="px-ckb" data-testid={`task-check-${task.id}`} aria-label="check off" disabled={isBlocked} onClick={() => checkOffDone(commands, task.id)}><CheckFace /></button>
        <RunningDot running={running} />
        <div className="px-t-main">
          <div className="px-t-title" style={isBlocked ? { color: 'var(--px-text-dim)' } : undefined}>
            <EditableTitle node={task} commands={commands} />
            {pinned && <span className="px-t-pinned" title="Pinned to top"><Ic name="pinned" /></span>}
          </div>
          <div className="px-t-meta">
            {task.estimate_minutes != null && <span>est {formatMinutes(task.estimate_minutes)}</span>}
            {task.due_date && <DueDate date={task.due_date} todayDate={todayDate} />}
            {location !== '' && <span className="px-t-loc" title={location}><Ic name="needle" />{location}</span>}
          </div>
        </div>
        {isBlocked ? (
          <span className="px-tag px-tag--red"><Ic name="alert" />{blockedBy[0] ?? 'blocked'}</span>
        ) : (
          <StepsToggle taskId={task.id} steps={steps} open={open} onToggle={() => setOpen((o) => !o)} />
        )}
      </li>
      {open && !isBlocked && (
        <li className="px-sub-wrap">
          <SubstepPanel taskId={task.id} steps={steps} commands={commands} />
        </li>
      )}
    </>
  );
});
