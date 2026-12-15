/**
 * The lists the Agenda's side panel can show, picked from the dropdown in its
 * title: To schedule (the default), All Available, All tasks, Unassigned, and one
 * per project that has open tasks.
 *
 * Pure: it takes what the hooks already computed (`useAgenda`'s `todo` and
 * `allTasks`, `useMyDayAvailable`'s order) and the node tree, so the choices and
 * what each one holds are unit-tested without a store.
 */
import { ancestorsOf, type TreeIndex } from '@prisms/core';
import type { AgendaTask } from '@prisms/ui';

import { isUniversallyPinned, pinnedFirst } from './myday-lists';
import { tr } from './terms';

export type AgendaListKey = 'todo' | 'available' | 'all' | 'inbox' | `project:${string}`;

export const DEFAULT_AGENDA_LIST: AgendaListKey = 'todo';

export interface AgendaListOption {
  key: AgendaListKey;
  label: string;
  count: number;
  /** Set on a project's list — the dropdown draws its pentagon. */
  projectId?: string;
}

export interface AgendaProjectRef {
  id: string;
  title: string;
}

export interface AgendaLists {
  /** To schedule, All Available, All tasks, Unassigned — always offered, even when empty. */
  main: AgendaListOption[];
  /** One per project with at least one open task, by title. */
  projects: AgendaListOption[];
  /** The key itself when it is on offer, else the default (a project that has emptied or gone). */
  resolve: (key: AgendaListKey) => AgendaListKey;
  /** What `key` lists (resolved first). */
  rows: (key: AgendaListKey) => AgendaTask[];
  /** The option for `key` (resolved first). */
  option: (key: AgendaListKey) => AgendaListOption;
  /** The project a row sits under, or null (an Unassigned item, a task straight under a roadmap). */
  projectOf: (taskId: string) => AgendaProjectRef | null;
}

const EMPTY: Record<'todo' | 'available' | 'all' | 'inbox' | 'project', string> = {
  todo: 'Nothing to place.',
  available: 'Nothing available right now.',
  get all() {
    return tr('No open tasks.');
  },
  inbox: 'Nothing unassigned.',
  get project() {
    return tr('No open tasks in this project.');
  },
};

/** What the list says when it has no rows. */
export function emptyText(key: AgendaListKey): string {
  return key.startsWith('project:') ? EMPTY.project : EMPTY[key as keyof typeof EMPTY];
}

export function isAgendaListKey(v: unknown): v is AgendaListKey {
  return v === 'todo' || v === 'available' || v === 'all' || v === 'inbox' || (typeof v === 'string' && v.startsWith('project:') && v.length > 8);
}

const byTitle = (a: AgendaProjectRef, b: AgendaProjectRef) =>
  a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function buildAgendaLists(
  todo: readonly AgendaTask[],
  all: readonly AgendaTask[],
  /** The task ids My Day lists under All Available, in its order (newest first). */
  availableIds: readonly string[],
  tree: TreeIndex,
): AgendaLists {
  const byId = new Map(all.map((t) => [t.task.id, t]));

  const projectOfId = new Map<string, AgendaProjectRef | null>();
  const perProject = new Map<string, AgendaTask[]>();
  const projectRefs = new Map<string, AgendaProjectRef>();
  for (const t of all) {
    const p = t.kind === 'activity' ? undefined : ancestorsOf(tree, t.task.id).find((a) => a.node_type === 'project');
    const ref = p ? { id: p.id, title: p.title } : null;
    projectOfId.set(t.task.id, ref);
    if (!ref) continue;
    projectRefs.set(ref.id, ref);
    const list = perProject.get(ref.id) ?? [];
    list.push(t);
    perProject.set(ref.id, list);
  }

  const available = availableIds.map((id) => byId.get(id)).filter((t): t is AgendaTask => t !== undefined);
  const inbox = all.filter((t) => t.kind === 'activity');

  const fixed: Record<'todo' | 'available' | 'all' | 'inbox', { label: string; rows: AgendaTask[] }> = {
    todo: { label: 'To schedule', rows: [...todo] },
    available: { label: 'All Available', rows: available },
    all: { label: tr('All tasks'), rows: [...all] },
    inbox: { label: 'Unassigned', rows: inbox },
  };
  const main: AgendaListOption[] = (Object.keys(fixed) as (keyof typeof fixed)[]).map((key) => ({
    key,
    label: fixed[key].label,
    count: fixed[key].rows.length,
  }));
  const projects: AgendaListOption[] = [...projectRefs.values()].sort(byTitle).map((p) => ({
    key: `project:${p.id}`,
    label: p.title,
    count: perProject.get(p.id)?.length ?? 0,
    projectId: p.id,
  }));

  const resolve = (key: AgendaListKey): AgendaListKey => {
    if (!key.startsWith('project:')) return key in fixed ? key : DEFAULT_AGENDA_LIST;
    return perProject.has(key.slice(8)) ? key : DEFAULT_AGENDA_LIST;
  };
  const rows = (key: AgendaListKey): AgendaTask[] => {
    const k = resolve(key);
    const list = k.startsWith('project:') ? (perProject.get(k.slice(8)) ?? []) : fixed[k as keyof typeof fixed].rows;
    return pinnedFirst(list, isUniversallyPinned);
  };
  const option = (key: AgendaListKey): AgendaListOption => {
    const k = resolve(key);
    return [...main, ...projects].find((o) => o.key === k) ?? main[0]!;
  };

  return { main, projects, resolve, rows, option, projectOf: (id) => projectOfId.get(id) ?? null };
}
