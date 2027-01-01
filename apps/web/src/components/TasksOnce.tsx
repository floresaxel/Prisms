/**
 * Tasks › All: every open task on one sheet, a block per project, in columns cut so
 * that all of it fits the window (tasks-once.ts). The heavier a title, the sooner it is due.
 *
 * The lights in the margin ("Late", "Today", "15m or less") dim the tasks they do not pick
 * out: nothing moves, so a task stays where the eye last found it.
 *
 * Under them are the closed tasks: "Done" and "Deleted" add theirs to their projects,
 * "Archived" adds a block for each thing archived (OnceArchived). The line over the three
 * ("Closed") puts the open tasks away and shows only closed ones; it, or any light, brings
 * them back. Only then does "Show older" reach further back than the last week.
 *
 * "By recency" (recent) puts the projects away: every task in one list, closed ones too when
 * they show, that runs down the columns (tasks-recent.ts).
 *
 * Testids: tasks-once, once-light-<key>, once-only, once-done, once-deleted, once-archived,
 * once-older; the lists are `inbox` and project-group-<id>, as in the Project view, or tasks-recent-<column>; their
 * closed rows done-<id> and deleted-<id>.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';

import { usePowerSync, useStatus } from '@powersync/react';

import type { Instant, Node, TreeIndex } from '@prisms/core';
import { Ic, RECENTLY_DELETED_DAYS, useCompletedTasks, useRecentlyDeleted, type IconName, type PrismsCommands, type ProjectTasksGroup, type StreamSubscriber } from '@prisms/ui';

import { dayLabel } from '../all-tasks';
import { useDueDateFormatPref } from '../due-date-format';
import { useLingerGroups } from '../linger';
import { FlipRows } from '../row-flip';
import { buildProjectGroups, legendSectionsForGroups, type ProjectFilter } from '../tasks-by-project';
import { closedNote, doneLately, DONE_DAYS, endWord, LIGHTS, litBy, OLDER_DAYS, onceCut, toggleClosed, toggleOnlyClosed, weightOf, type ClosedKey, type ClosedShown, type LightKey, type OnceCut } from '../tasks-once';
import { byUrgency, daysLate, openNote, passesFilter } from '../tasks-page';
import { recentCut, type RecentCut } from '../tasks-recent';
import { tr } from '../terms';
import { ArchivedBlock, archivedRows, useArchivedGroups } from './OnceArchived';
import { ProjectDot, projectVisionHex } from './ProjectDot';
import { historyNotice, useHistoryStream } from './useHistoryStream';

export interface OnceLine {
  testId?: string;
  state?: 'done' | 'deleted';
  project?: { id: string; title: string } | null;
  unfocused?: boolean;
  /** What the row says at its end; the row is drawn short (TaskLine). */
  end: string;
  tone: string;
}

interface Block {
  key: string;
  /** null: Unassigned. */
  project: { id: string; title: string } | null;
  open: Node[];
  done: { task: Node; unfocused: boolean }[];
  deleted: { task: Node; deletedAt: string }[];
  /** Every row, in order. */
  items: Node[];
}

const UNASSIGNED = 'unassigned';
const blockOf = (project: Block['project'], open: Node[] = []): Block => ({ key: project?.id ?? UNASSIGNED, project, open, done: [], deleted: [], items: [] });

/** The room the sheet has: its own width, and what the window leaves it under the header, px (0: not measured). */
function useRoom(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const sheet = ref.current;
    const page = sheet?.closest<HTMLElement>('.px-content');
    const top = page?.querySelector<HTMLElement>('.px-tasks-top');
    if (!sheet || !page || !top) return undefined;
    const measure = () => {
      const end = page.querySelector<HTMLElement>('.px-ao-foot')?.offsetHeight ?? 0;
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

/** Deleted rows reach this device only through the lazy `history` stream: held open while they are shown. */
function HistoryNote() {
  const db = usePowerSync();
  const { connected } = useStatus();
  const history = useHistoryStream(db as unknown as StreamSubscriber);
  const notice = historyNotice(history, connected);
  return notice && <p className="px-ao-note" data-testid="once-history">{notice}</p>;
}

/** `onAdd`: captures can go here (not into a project with nothing open, nor while only closed tasks show). */
function OnceBlock({ block, tree, empty, onAdd, children }: { block: Block; tree: TreeIndex; empty: string | null; onAdd: ((projectId: string | null) => void) | null; children: ReactNode[] }) {
  const list = useRef<HTMLUListElement>(null);
  const { project, open, done, deleted } = block;
  const id = project?.id ?? null;
  const hex = id === null ? null : projectVisionHex(tree, id);
  const name = project?.title ?? 'Unassigned';
  return (
    <section className="px-ao-b" aria-label={name} data-drop-project={(onAdd && id) ?? undefined} style={hex ? ({ '--tl-c': hex } as CSSProperties) : undefined}>
      <header className="px-ao-h">
        {id !== null && <ProjectDot tree={tree} projectId={id} />}
        <b className={id === null ? 'px-tl-un' : undefined}>{name}</b>
        <small>{onAdd ? openNote(open) : closedNote(done.length, deleted.length)}</small>
        {onAdd && (
          <button type="button" className="px-tl-add" data-testid={`tasks-add-${id ?? UNASSIGNED}`} onClick={() => onAdd(id)}>
            <Ic name="plus" />
            Add
          </button>
        )}
      </header>
      <FlipRows enabled orderIds={block.items.map((t) => t.id)} listRef={list}>
        <ul ref={list} className="px-tl-rows" data-testid={id === null ? 'inbox' : `project-group-${id}`}>
          {children.length === 0 && empty !== null && <li className="px-trow px-tl-none px-muted">{empty}</li>}
          {children}
        </ul>
      </FlipRows>
    </section>
  );
}

/** By recency: a column of the one list, under no name. */
function RecentColumn({ at, order, children }: { at: number; order: readonly string[]; children: ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  return (
    <section className="px-ao-b" aria-label="By recency">
      <FlipRows enabled orderIds={order} listRef={list}>
        <ul ref={list} className="px-tl-rows" data-testid={`tasks-recent-${at}`}>
          {children}
        </ul>
      </FlipRows>
    </section>
  );
}

const CLOSED: readonly { key: ClosedKey; label: string; icon: IconName; title: () => string }[] = [
  { key: 'done', label: 'Done', icon: 'check', title: () => tr('Tasks finished lately') },
  { key: 'deleted', label: 'Deleted', icon: 'trash', title: () => tr(`Tasks deleted in the last ${RECENTLY_DELETED_DAYS} days, which can still be restored`) },
  { key: 'archived', label: 'Archived', icon: 'archive', title: () => tr('Tasks of archived roadmaps, of paths not taken and of projects set aside. They stay out of your lists until those are back.') },
];

export function TasksOnce({
  tree,
  hydrated,
  now,
  todayDate,
  filter,
  recent,
  groups,
  activities,
  commands,
  isBlocked,
  line,
  light,
  onLight,
  closed,
  onClosed,
  onAdd,
}: {
  tree: TreeIndex;
  hydrated: boolean;
  now: Instant;
  todayDate: string;
  filter: ProjectFilter;
  /** By recency: the order of the one list. null: a block per project. */
  recent: ((a: Node, b: Node) => number) | null;
  groups: ProjectTasksGroup[];
  activities: readonly Node[];
  commands: PrismsCommands;
  isBlocked: (id: string) => boolean;
  line: (task: Node, options: OnceLine) => ReactNode;
  light: LightKey;
  onLight: (next: LightKey) => void;
  closed: ClosedShown;
  onClosed: (next: ClosedShown) => void;
  onAdd: (projectId: string | null) => void;
}) {
  const format = useDueDateFormatPref();
  const { on, only } = closed;
  const nowMs = Date.now();
  const inFilter = (d: { projectId: string | null }) => passesFilter(tree, d.projectId, filter);
  const finished = useCompletedTasks().filter(inFilter);
  // further back than a week only when nothing else is on the sheet
  const [older, setOlder] = useState(0);
  useEffect(() => {
    if (!only) setOlder(0);
  }, [only]);
  const days = DONE_DAYS + (only ? older : 0);
  const done = finished.filter((d) => doneLately(d.task.completed_at, nowMs, days));
  const deleted = useRecentlyDeleted(now).filter(inFilter);
  const archived = useArchivedGroups(commands, filter);
  const sections = CLOSED.filter((c) => c.key !== 'archived' || archived.length > 0 || on.includes('archived'));
  const projects = useMemo(() => legendSectionsForGroups(tree, buildProjectGroups(tree, groups, { includeEmpty: false, filter })).flatMap((s) => s.groups), [tree, groups, filter]);

  const order = byUrgency(isBlocked);
  const live = projects.map(({ project, tasks }) => blockOf(project, tasks.map((t) => t.task).sort(order)));
  if (filter.kind === 'all') live.unshift(blockOf(null, [...activities].sort(order)));
  const open = live.flatMap((b) => b.open);
  const filled = live.map((b) => (only ? { ...b, open: [] } : b));
  /** The block a closed task goes in: its project's, or a new one when nothing in it is open. */
  const home = (d: { projectId: string | null; projectTitle: string | null }): Block => {
    const key = d.projectId ?? UNASSIGNED;
    const block = filled.find((b) => b.key === key) ?? blockOf(d.projectId === null ? null : { id: d.projectId, title: d.projectTitle ?? '' });
    if (!filled.includes(block)) filled.push(block);
    return block;
  };
  if (on.includes('done')) for (const d of done) home(d).done.push(d);
  if (on.includes('deleted')) for (const d of deleted) home(d).deleted.push(d);
  for (const b of filled) b.items = [...b.open, ...b.done.map((d) => d.task), ...b.deleted.map((d) => d.task)];

  // a block whose last closed task was reopened stays a moment, so that its row can leave
  const seen = useRef(new Map<string, Block['project']>());
  for (const b of filled) seen.current.set(b.key, b.project);
  const scope = `${on.join()} ${only} ${JSON.stringify(filter)} ${recent !== null}`;
  const blocks = useLingerGroups(only ? filled.filter((b) => b.items.length > 0) : filled, (b) => b.key, (key) => blockOf(seen.current.get(key) ?? null), { scope });
  const put = on.includes('archived') ? archived : [];

  // the columns are cut again only when the window or the projects change, or it no longer fits
  const sheet = useRef<HTMLDivElement>(null);
  const { width, height } = useRoom(sheet);
  const sign = `${[...blocks, ...put].map((b) => b.key).join()} ${width}x${height} ${scope}`;
  const last = useRef<{ sign: string; cut: OnceCut } | null>(null);
  const cut = onceCut([...blocks.map((b) => b.items.length), ...put.map(archivedRows)], width, height, last.current?.sign === sign ? last.current.cut : null);
  useLayoutEffect(() => {
    last.current = { sign, cut };
  });

  // by recency: the rows of every block as one list
  const flat = recent ? blocks.flatMap((b) => b.items).sort(recent) : [];
  const frame = `${width}x${height} ${scope}`;
  const lastRecent = useRef<{ frame: string; cut: RecentCut } | null>(null);
  const columns = recent ? recentCut(flat.map((t) => t.id), width, height, lastRecent.current?.frame === frame ? lastRecent.current.cut : null) : null;
  useLayoutEffect(() => {
    lastRecent.current = columns && { frame, cut: columns };
  });

  const lit = litBy(light);
  // closed tasks are nothing a light points out; alone, they are all there is to see
  const shut = `px-ao-w4${light === 'all' || only ? '' : ' px-ao-dim'}`;
  const rows = (b: Block): ReactNode[] => [
    ...b.open.map((t) => {
      const dim = !lit(t, todayDate, isBlocked(t.id));
      const late = daysLate(t.due_date, todayDate) > 0;
      return line(t, { project: b.project, end: endWord(t, todayDate, format, light), tone: `px-ao-w${weightOf(t.due_date, todayDate)}${late ? ' px-ao-late' : ''}${dim ? ' px-ao-dim' : ''}` });
    }),
    ...b.done.map((d) => line(d.task, { state: 'done', testId: `done-${d.task.id}`, project: b.project, unfocused: d.unfocused, end: dayLabel(d.task.completed_at ?? '', nowMs), tone: shut })),
    ...b.deleted.map((d) => line(d.task, { state: 'deleted', testId: `deleted-${d.task.id}`, project: b.project, end: dayLabel(d.deletedAt, nowMs), tone: shut })),
  ];
  const block = (b: Block) => (
    <OnceBlock key={b.key} block={b} tree={tree} empty={only || b.project ? null : hydrated ? 'Nothing unassigned.' : 'Loading…'} onAdd={!only && (b.project === null || b.open.length > 0) ? onAdd : null}>
      {rows(b)}
    </OnceBlock>
  );
  const away = put.map((g) => <ArchivedBlock key={g.key} group={g} dim={light !== 'all' && !only} />);
  const sheets = recent ? [] : [...blocks.map(block), ...away];
  /** By recency: each task's row, drawn as in its block (rows keeps the order of items). */
  const rowOf = new Map(recent ? blocks.flatMap((b) => { const drawn = rows(b); return b.items.map((t, i) => [t.id, drawn[i]] as const); }) : []);
  const nothing = recent ? flat.length + away.length === 0 : sheets.length === 0;
  const size = columns ?? cut;
  // no number for Deleted until its rows are here (HistoryNote)
  const count: Record<ClosedKey, number | null> = { done: done.length, deleted: on.includes('deleted') ? deleted.length : null, archived: archived.reduce((n, g) => n + g.tasks.length, 0) };
  return (
    <div className={`px-ao${only ? ' px-ao--only' : ''}`} data-testid="tasks-once" data-light={light}>
      <div className="px-ao-lights" role="group" aria-label={tr('Point out tasks')}>
        {LIGHTS.map((l) => (
          <button key={l.key} type="button" className={`px-ao-l${l.key === 'late' ? ' px-ao-l--late' : ''}`} data-testid={`once-light-${l.key}`} aria-pressed={!only && light === l.key} onClick={() => onLight(!only && light === l.key ? 'all' : l.key)}>
            {l.label}
            <small>{open.filter((t) => l.lit(t, todayDate, isBlocked(t.id))).length}</small>
          </button>
        ))}
        <button type="button" className="px-ao-cut" data-testid="once-only" aria-pressed={only} aria-label={tr('Only closed tasks')} title={only ? tr('Show the open tasks again') : tr('Show only closed tasks')} onClick={() => onClosed(toggleOnlyClosed(closed, sections.map((s) => s.key)))}>
          <span>Closed</span>
          <small>only</small>
        </button>
        {sections.map((s) => (
          <button key={s.key} type="button" className="px-ao-l" data-testid={`once-${s.key}`} aria-pressed={on.includes(s.key)} title={s.title()} onClick={() => onClosed(toggleClosed(closed, s.key))}>
            <Ic name={s.icon} />
            {s.label}
            <small>{count[s.key]}</small>
          </button>
        ))}
      </div>
      <div className="px-ao-main">
        <div ref={sheet} className="px-ao-sheet" style={{ '--n': columns?.columns.length ?? cut.columns, '--ao-row': `${size.row}px`, '--ao-head': `${size.head}px`, '--ao-gap': `${size.gap}px`, '--ao-type': `${size.type}px` } as CSSProperties}>
          {nothing && <p className="px-tl-nothing" data-testid="tasks-nothing">{only ? tr('No closed tasks to show.') : recent ? (hydrated ? tr('No open tasks.') : 'Loading…') : tr('No matching projects with open tasks.')}</p>}
          {!nothing && flat.length > 0 && columns?.columns.map((ids, c) => (
            <div key={c} className="px-ao-col">
              <RecentColumn at={c} order={ids}>{ids.map((id) => rowOf.get(id))}</RecentColumn>
              {away.filter((_a, i) => i % columns.columns.length === c)}
            </div>
          ))}
          {!nothing && flat.length === 0 && recent && away.length > 0 && Array.from({ length: columns?.columns.length ?? 1 }, (_, c) => (
            <div key={c} className="px-ao-col">{away.filter((_a, i) => i % (columns?.columns.length ?? 1) === c)}</div>
          ))}
          {sheets.length > 0 && Array.from({ length: cut.columns }, (_, c) => (
            <div key={c} className="px-ao-col">{sheets.filter((_s, i) => cut.at[i] === c)}</div>
          ))}
        </div>
        <div className="px-ao-foot">
          {only && on.includes('done') && finished.length > done.length && (
            <button type="button" className="px-tl-more" data-testid="once-older" onClick={() => setOlder(older + OLDER_DAYS)}>
              Show older
            </button>
          )}
          {on.includes('deleted') && <HistoryNote />}
        </div>
      </div>
    </div>
  );
}
