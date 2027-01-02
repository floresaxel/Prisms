/**
 * The Agenda's side panel: one list of tasks to drag onto the week, and a title
 * that is a dropdown of which list it is — To schedule (the default), All
 * Available, All tasks, Unassigned, or one project's tasks (agenda-lists.ts).
 *
 * The list is the same limited, scrolling list as Tasks › Unassigned and My Day's
 * main card (ScrollRows): room for 10 two-line rows in a maximised window,
 * less as it shrinks (never under 3 rows' worth), no scroll bar, the edge with
 * more behind it fading and blurring.
 *
 * Picking another list swaps it in three beats: the old rows fade out (and blur a
 * little), then the new ones fade in, one after another from the top, while the
 * panel grows or shrinks to the new list's height. The old rows leave as a whole —
 * not each with its own exit (row-exit.ts), which is for a single task leaving.
 * Reduced motion: the new list just replaces the old.
 *
 * Every row is a drag handle onto the week (`onGrab`), as before; each keeps the
 * `todo-<id>` test id whichever list it is in.
 */
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';

import type { Instant } from '@prisms/core';
import { Ic, Skeleton, useMyDayAvailable, useNodeTree, type AgendaTask } from '@prisms/ui';

import { agendaHexOf } from '../agenda-color';
import { buildAgendaLists, DEFAULT_AGENDA_LIST, emptyText, isAgendaListKey, type AgendaListKey } from '../agenda-lists';
import { newestFirst } from '../myday-lists';
import { useVisibleRows } from '../visible-rows';
import { DetailsMark } from './DetailsMark';
import { ListPicker, type ListPickerGroup } from './ListPicker';
import { ProjectDot, projectVisionHex } from './ProjectDot';
import { RunningDot } from './RunningDot';
import { ScrollRows } from './ScrollRows';
import { tr } from '../terms';

const LIST_KEY = 'prisms.agenda.list';
/** The old rows fading out… */
export const LIST_OUT_MS = 120;
/** …and each new one fading in, a beat after the one above it. */
export const LIST_IN_MS = 240;
export const LIST_STAGGER_MS = 24;

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function readSaved(): AgendaListKey {
  try {
    const v = localStorage.getItem(LIST_KEY);
    return isAgendaListKey(v) ? v : DEFAULT_AGENDA_LIST;
  } catch {
    return DEFAULT_AGENDA_LIST;
  }
}

function save(key: AgendaListKey) {
  try {
    localStorage.setItem(LIST_KEY, key);
  } catch {
    /* the choice is remembered best-effort */
  }
}

/** 45 → "45m", 90 → "1h 30m", 120 → "2h". */
function fmtMinutes(m: number): string {
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

/** Hover text for a row: what it is, and what a drop would actually make. */
function rowTitle(t: AgendaTask): string {
  const parts = [t.task.title];
  if (t.kind === 'activity') parts.push(tr('Unassigned item — not under a project yet, so a block on it has no vision'));
  if (t.scheduled) parts.push('already on the week');
  if (!t.estimated) parts.push(`no estimate, drops as a ${t.schedulable.estimateMinutes}-minute slot`);
  return parts.join(' — ');
}

type Phase = 'idle' | 'out' | 'in';

export const AgendaTaskList = memo(function AgendaTaskList({
  todo,
  all,
  now,
  hydrated,
  running,
  draggingId,
  onGrab,
  onOpen,
  rowCap,
  fitMinutes,
  headEnd,
}: {
  todo: readonly AgendaTask[];
  all: readonly AgendaTask[];
  now: Instant;
  hydrated: boolean;
  running: ReadonlySet<string>;
  /** The task being dragged onto the week, if any — its row dims. */
  draggingId: string | undefined;
  /** A press on a row: held (or dragged), it carries the task onto the week. */
  onGrab: (t: AgendaTask, e: ReactMouseEvent) => void;
  /** A plain click on a row: the task's details. */
  onOpen: (t: AgendaTask) => void;
  /** At most this many rows, whatever the window's height allows (the Agenda's left column). */
  rowCap?: number;
  /**
   * Filling a free gap (the rail's Fill): only tasks this long or shorter fit —
   * the rest dim, and a click on one that fits puts it in the gap (the screen).
   */
  fitMinutes?: number | null;
  /** After the count, at the end of the title row (the overlay's close button). */
  headEnd?: ReactNode;
}) {
  const tree = useNodeTree();
  const available = useMyDayAvailable(now);
  // in My Day's order: newest first
  const availableIds = useMemo(() => [...available].sort((a, b) => newestFirst(a.task, b.task)).map((it) => it.task.id), [available]);
  const lists = useMemo(() => buildAgendaLists(todo, all, availableIds, tree), [todo, all, availableIds, tree]);
  const windowRows = useVisibleRows();
  const maxRows = rowCap === undefined ? windowRows : Math.min(windowRows, rowCap);

  // `chosen` is what the title says; `shown` is what the list holds — it trails
  // `chosen` by the fade-out, so the old rows can leave before the new ones come
  const [chosen, setChosen] = useState<AgendaListKey>(readSaved);
  const [shown, setShown] = useState<AgendaListKey>(chosen);
  const [phase, setPhase] = useState<Phase>('idle');
  const timers = useRef<number[]>([]);
  const clearTimers = () => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  };
  useEffect(() => clearTimers, []);

  function choose(key: AgendaListKey) {
    setChosen(key);
    save(key);
    clearTimers();
    if (reducedMotion()) {
      setShown(key);
      setPhase('idle');
      return;
    }
    setPhase('out');
    timers.current.push(
      window.setTimeout(() => {
        setShown(key);
        setPhase('in');
        timers.current.push(window.setTimeout(() => setPhase('idle'), LIST_IN_MS + LIST_STAGGER_MS * (maxRows + 1)));
      }, LIST_OUT_MS),
    );
  }

  const shownKey = lists.resolve(shown);
  const rows = lists.rows(shownKey);
  const count = lists.option(shownKey).count;
  const showProject = !shownKey.startsWith('project:');

  const groups: ListPickerGroup<AgendaListKey>[] = [
    { options: lists.main.map((o) => ({ key: o.key, label: o.label, count: o.count })) },
    {
      heading: tr('Projects'),
      options: lists.projects.map((o) => ({
        key: o.key,
        label: o.label,
        count: o.count,
        icon: <ProjectDot tree={tree} projectId={o.projectId ?? null} />,
      })),
    },
  ];

  const totalMinutes = rows.reduce((sum, t) => sum + t.schedulable.estimateMinutes, 0);

  return (
    <>
      {/* the head: an inbox tile, which list this is (its dropdown) over how many
          tasks and how long they come to, and the close button */}
      <div className="px-ag-list-head">
        <span className="px-ag-list-ic" aria-hidden="true">
          <Ic name="inbox" />
        </span>
        <span className="px-ag-list-tx">
          <h2>
            <ListPicker value={lists.resolve(chosen)} label={lists.option(chosen).label} groups={groups} onChange={choose} testId="todo-list-pick" />
          </h2>
          <small className={`px-ag-list-sum${phase === 'out' ? ' px-ag-list-count--out' : ''}`}>
            <span data-testid="todo-count">{count}</span> task{count === 1 ? '' : 's'}
            {totalMinutes > 0 && <> · {fmtMinutes(totalMinutes)}</>}
          </small>
        </span>
        {headEnd}
      </div>
      <ScrollRows
        testId="todo-list"
        maxRows={maxRows}
        fill
        swapKey={shownKey}
        className="px-rows--flush"
        listClassName={phase === 'out' ? 'px-ag-list--out' : phase === 'in' ? 'px-ag-list--in' : undefined}
        rowExit={phase === 'idle'}
      >
        {rows.length === 0 &&
          (hydrated ? (
            <li className="px-trow px-muted px-ag-empty">{emptyText(shownKey)}</li>
          ) : (
            <li className="px-trow px-ag-skel">
              <Skeleton testId="todo-skeleton" rows={4} />
            </li>
          ))}
        {rows.map((t, i) => {
          const project = showProject ? lists.projectOf(t.task.id) : null;
          const sub = t.kind === 'activity' ? 'Unassigned' : project?.title;
          const filling = fitMinutes !== undefined && fitMinutes !== null;
          const fits = fitMinutes === undefined || fitMinutes === null || t.schedulable.estimateMinutes <= fitMinutes;
          // the card's edge wears the task's own colour, else its vision's, as its blocks do on the calendar
          const hex = agendaHexOf(t.task) ?? (t.kind === 'task' ? projectVisionHex(tree, t.task.id) : null);
          const style = { ...(hex ? { '--px-vc': hex } : null), ...(phase === 'in' ? { '--i': Math.min(i, maxRows) } : null) } as CSSProperties;
          return (
            <li
              key={t.task.id}
              className={`px-trow px-ag-row${t.scheduled ? ' px-ag-row--placed' : ''}${draggingId === t.task.id ? ' px-ag-row--dragging' : ''}${filling ? (fits ? ' px-ag-row--fit' : ' px-ag-row--nofit') : ''}`}
              style={style}
              data-testid={`todo-${t.task.id}`}
              data-kind={t.kind}
              data-scheduled={t.scheduled ? 'true' : undefined}
              data-fits={filling ? (fits ? 'true' : 'false') : undefined}
              title={filling ? (fits ? 'Click to put it in the free time' : 'Longer than the free time') : rowTitle(t)}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                onGrab(t, e);
              }}
              onClick={() => onOpen(t)}
            >
              <RunningDot running={running.has(t.task.id)} />
              <span className="px-ag-row-main">
                <span className="px-ag-row-line">
                  <span className="px-ag-row-title">{t.task.title}</span>
                  <DetailsMark node={t.task} />
                </span>
                {sub && (
                  <span className="px-ag-row-subline">
                    {project && <ProjectDot tree={tree} projectId={project.id} testId={null} />}
                    <span className={`px-ag-row-sub${t.kind === 'activity' ? ' px-ag-row-sub--inbox' : ''}`}>{sub}</span>
                  </span>
                )}
              </span>
              <span className="px-ag-row-meta">
                {t.scheduled && <Ic name="cal" className="px-ag-row-placed" />}
                <span className="px-ag-row-est">
                  {t.estimated ? '' : '~'}
                  {fmtMinutes(t.schedulable.estimateMinutes)}
                </span>
              </span>
              <span className="px-todo-grip">
                <Ic name="dots" />
              </span>
            </li>
          );
        })}
      </ScrollRows>
    </>
  );
});
