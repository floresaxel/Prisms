/**
 * Tasks › All at once: every open task on one sheet, a block per project, in columns cut so
 * that all of it fits the window (tasks-once.ts). The heavier a title, the sooner it is due.
 *
 * The lights in the margin ("Late", "Today", "15m or less") dim the tasks they do not pick
 * out: nothing moves, so a task stays where the eye last found it. "Done" adds what was
 * finished in the last week to its projects.
 *
 * Testids: tasks-once, once-light-<key>, once-done; the lists are `inbox` and
 * project-group-<id>, as in the Project view.
 */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';

import type { Node, TreeIndex } from '@prisms/core';
import { Ic, useCompletedTasks, type ProjectTasksGroup } from '@prisms/ui';

import { dayLabel } from '../all-tasks';
import { useDueDateFormatPref } from '../due-date-format';
import { FlipRows } from '../row-flip';
import { buildProjectGroups, legendSectionsForGroups, type ProjectFilter } from '../tasks-by-project';
import { doneLately, endWord, LIGHTS, litBy, onceCut, weightOf, type LightKey, type OnceCut } from '../tasks-once';
import { byUrgency, daysLate, openNote, passesFilter } from '../tasks-page';
import { tr } from '../terms';
import { ProjectDot, projectVisionHex } from './ProjectDot';

export interface OnceLine {
  testId?: string;
  state?: 'done';
  project?: { id: string; title: string } | null;
  unfocused?: boolean;
  /** What the row says at its end; the row is drawn short (TaskLine). */
  end: string;
  tone: string;
}

interface Block {
  /** null: Unassigned. */
  project: { id: string; title: string } | null;
  open: Node[];
  done: { task: Node; unfocused: boolean }[];
}

/** The room the sheet has: its own width, and what the window leaves it under the header, px (0: not measured). */
function useRoom(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const sheet = ref.current;
    const page = sheet?.closest<HTMLElement>('.px-content');
    const top = page?.querySelector<HTMLElement>('.px-tasks-top');
    if (!sheet || !page || !top) return undefined;
    const measure = () => {
      const end = page.querySelector<HTMLElement>('.px-tl-end')?.offsetHeight ?? 0;
      const pad = parseFloat(getComputedStyle(page).paddingBottom) || 0;
      const next = { width: sheet.clientWidth, height: page.clientHeight - top.offsetHeight - end - pad - 10 }; // 10: over the sheet (.px-ao)
      setRoom((was) => (was.width === next.width && was.height === next.height ? was : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    let raf = 0;
    const seen = new ResizeObserver(() => {
      if (raf === 0) raf = requestAnimationFrame(() => { raf = 0; measure(); });
    });
    for (const el of [page, top, sheet]) seen.observe(el);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [ref]);
  return room;
}

function OnceBlock({ block, tree, hydrated, onAdd, children }: { block: Block; tree: TreeIndex; hydrated: boolean; onAdd: (projectId: string | null) => void; children: ReactNode[] }) {
  const list = useRef<HTMLUListElement>(null);
  const { project, open, done } = block;
  const id = project?.id ?? null;
  const hex = id === null ? null : projectVisionHex(tree, id);
  const name = project?.title ?? 'Unassigned';
  return (
    <section className="px-ao-b" aria-label={name} data-drop-project={id ?? undefined} style={hex ? ({ '--tl-c': hex } as CSSProperties) : undefined}>
      <header className="px-ao-h">
        {id !== null && <ProjectDot tree={tree} projectId={id} />}
        <b>{name}</b>
        <small>{openNote(open)}</small>
        <button type="button" className="px-tl-add" data-testid={`tasks-add-${id ?? 'unassigned'}`} onClick={() => onAdd(id)}>
          <Ic name="plus" />
          Add
        </button>
      </header>
      <FlipRows enabled orderIds={[...open, ...done.map((d) => d.task)].map((t) => t.id)} listRef={list}>
        <ul ref={list} className="px-tl-rows" data-testid={id === null ? 'inbox' : `project-group-${id}`}>
          {children.length === 0 && <li className="px-trow px-tl-none px-muted">{hydrated ? 'Nothing unassigned.' : 'Loading…'}</li>}
          {children}
        </ul>
      </FlipRows>
    </section>
  );
}

export function TasksOnce({
  tree,
  hydrated,
  todayDate,
  filter,
  groups,
  activities,
  isBlocked,
  line,
  light,
  onLight,
  onAdd,
}: {
  tree: TreeIndex;
  hydrated: boolean;
  todayDate: string;
  filter: ProjectFilter;
  groups: ProjectTasksGroup[];
  activities: readonly Node[];
  isBlocked: (id: string) => boolean;
  line: (task: Node, options: OnceLine) => ReactNode;
  light: LightKey;
  onLight: (next: LightKey) => void;
  onAdd: (projectId: string | null) => void;
}) {
  const format = useDueDateFormatPref();
  const [showDone, setShowDone] = useState(false);
  const completed = useCompletedTasks();
  const nowMs = Date.now();
  const lately = completed.filter((d) => doneLately(d.task.completed_at, nowMs) && passesFilter(tree, d.projectId, filter));
  const projects = useMemo(() => legendSectionsForGroups(tree, buildProjectGroups(tree, groups, { includeEmpty: false, filter })).flatMap((s) => s.groups), [tree, groups, filter]);

  const order = byUrgency(isBlocked);
  const blocks: Block[] = projects.map(({ project, tasks }) => ({ project, open: tasks.map((t) => t.task).sort(order), done: [] }));
  if (filter.kind === 'all') blocks.unshift({ project: null, open: [...activities].sort(order), done: [] });
  if (showDone) {
    for (const d of lately) {
      const home = d.projectId;
      let block = blocks.find((b) => (b.project?.id ?? null) === home);
      if (!block) blocks.push((block = { project: home === null ? null : { id: home, title: d.projectTitle ?? '' }, open: [], done: [] })); // its last task is done
      block.done.push({ task: d.task, unfocused: d.unfocused });
    }
  }

  // the columns are cut again only when the window or the projects change, or it no longer fits
  const sheet = useRef<HTMLDivElement>(null);
  const { width, height } = useRoom(sheet);
  const sign = `${blocks.map((b) => b.project?.id ?? '').join()} ${width}x${height} ${showDone}`;
  const last = useRef<{ sign: string; cut: OnceCut } | null>(null);
  const cut = onceCut(blocks.map((b) => b.open.length + b.done.length), width, height, last.current?.sign === sign ? last.current.cut : null);
  useLayoutEffect(() => {
    last.current = { sign, cut };
  });

  const lit = litBy(light);
  const open = blocks.flatMap((b) => b.open);
  const block = (b: Block) => (
    <OnceBlock key={b.project?.id ?? 'unassigned'} block={b} tree={tree} hydrated={hydrated} onAdd={onAdd}>
      {[
        ...b.open.map((t) => {
          const dim = !lit(t, todayDate, isBlocked(t.id));
          const late = daysLate(t.due_date, todayDate) > 0;
          return line(t, { project: b.project, end: endWord(t, todayDate, format, light), tone: `px-ao-w${weightOf(t.due_date, todayDate)}${late ? ' px-ao-late' : ''}${dim ? ' px-ao-dim' : ''}` });
        }),
        ...b.done.map((d) => line(d.task, { state: 'done', testId: `done-${d.task.id}`, project: b.project, unfocused: d.unfocused, end: dayLabel(d.task.completed_at ?? '', nowMs), tone: `px-ao-w4${light === 'all' ? '' : ' px-ao-dim'}` })),
      ]}
    </OnceBlock>
  );
  return (
    <div className="px-ao" data-testid="tasks-once" data-light={light}>
      <div className="px-ao-lights" role="group" aria-label={tr('Point out tasks')}>
        {LIGHTS.map((l) => (
          <button key={l.key} type="button" className={`px-ao-l${l.key === 'late' ? ' px-ao-l--late' : ''}`} data-testid={`once-light-${l.key}`} aria-pressed={light === l.key} onClick={() => onLight(light === l.key ? 'all' : l.key)}>
            {l.label}
            <small>{open.filter((t) => l.lit(t, todayDate, isBlocked(t.id))).length}</small>
          </button>
        ))}
        <button type="button" className="px-ao-l px-ao-l--done" data-testid="once-done" aria-pressed={showDone} title={tr('Tasks finished in the last 7 days')} onClick={() => setShowDone(!showDone)}>
          <Ic name="check" />
          Done
          <small>{lately.length}</small>
        </button>
      </div>
      <div ref={sheet} className="px-ao-sheet" style={{ '--n': cut.columns, '--ao-row': `${cut.row}px`, '--ao-head': `${cut.head}px`, '--ao-gap': `${cut.gap}px`, '--ao-type': `${cut.type}px` } as CSSProperties}>
        {blocks.length === 0 && <p className="px-tl-nothing" data-testid="tasks-nothing">{tr('No matching projects with open tasks.')}</p>}
        {blocks.length > 0 && Array.from({ length: cut.columns }, (_, c) => (
          <div key={c} className="px-ao-col">{blocks.filter((_b, i) => cut.at[i] === c).map(block)}</div>
        ))}
      </div>
    </div>
  );
}
