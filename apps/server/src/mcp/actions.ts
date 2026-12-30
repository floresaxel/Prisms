/**
 * Steps several tools share: where a new row goes among its siblings, and what has
 * to stop when work leaves the lists. Each mirrors what the apps do for the same
 * action (packages/ui commands.ts), as commands for the writer.
 */
import {
  archivedSubtreeIds,
  currentRoadmapOf,
  findImplicitDefaultRoadmap,
  implicitRoadmapTitleFor,
  initialSortOrder,
  isArchivedRoadmap,
  isExpiredRoadmap,
  outgoingEdges,
  sortOrderBetween,
  withCurrentRoadmap,
  withImplicitDefault,
  withRoadmapArchived,
  withRoadmapRestored,
  type JsonObject,
  type Node,
  type ProjectLink,
} from '@prisms/core';

import type { World } from './world';
import type { Command, Writer } from './writer';

/** The sort key that puts a new row after every one of `rows`. */
export function orderAfter(rows: readonly { sort_order: string }[]): string {
  let last: string | null = null;
  for (const r of rows) if (last === null || r.sort_order > last) last = r.sort_order;
  if (last === null) return initialSortOrder();
  try {
    return sortOrderBetween(last, null);
  } catch {
    return initialSortOrder(); // a key this build cannot read: the id breaks the tie
  }
}

/** The sort key between two siblings, or null when they share one and nothing sorts between them. */
export function orderBetween(before: { sort_order: string } | undefined, after: { sort_order: string } | undefined): string | null {
  try {
    return sortOrderBetween(before?.sort_order ?? null, after?.sort_order ?? null);
  } catch {
    return null;
  }
}

export const setAttributes =(id: string, attributes: Readonly<Record<string, unknown>>): Command => ({
  name: 'node.set_attributes',
  payload: { id, attributes: attributes as JsonObject },
});

/** An end for a session: never at or before its start, whatever the clocks say. */
export function endAfter(startedAt: string, at: number): string {
  const start = Date.parse(startedAt);
  return new Date(at > start ? at : start + 1000).toISOString();
}

/** Clock out of whatever would be running under work that `changed` takes off the lists. */
export function stopTimersUnder(w: World, changed: ReadonlyMap<string, Readonly<Record<string, unknown>>>): Command[] {
  const after = w.allNodes.map((n) => (changed.has(n.id) ? { ...n, attributes: changed.get(n.id) as Node['attributes'] } : n));
  const under = archivedSubtreeIds(after);
  return w
    .running()
    .filter((e) => under.has(e.task_id) && !w.hidden.has(e.task_id))
    .map((e) => ({ name: 'timer.clock_out', payload: { entry_id: e.id, ended_at: endAfter(e.started_at, w.now) } }));
}

export function archiveRoadmap(w: World, roadmap: Node): Command[] {
  const attributes = withRoadmapArchived(roadmap.attributes, new Date(w.now).toISOString());
  return [setAttributes(roadmap.id, attributes), ...stopTimersUnder(w, new Map([[roadmap.id, attributes]]))];
}

export const restoreRoadmap = (w: World, roadmap: Node): Command[] => [setAttributes(roadmap.id, withRoadmapRestored(roadmap.attributes, w.today))];

/** Make `roadmap` its vision's current one: brought back if need be, and the one that was current archived. */
export function switchRoadmap(w: World, roadmap: Node, attributes = roadmap.attributes): Command[] {
  const vision = roadmap.parent_id ? w.full.byId.get(roadmap.parent_id) : undefined;
  if (!vision) return [];
  const previous = currentRoadmapOf(w.full, vision.id);
  const back = isArchivedRoadmap(roadmap) || isExpiredRoadmap(roadmap, w.today);
  return [
    setAttributes(vision.id, withCurrentRoadmap(vision.attributes, roadmap.id)),
    ...(back ? [setAttributes(roadmap.id, withRoadmapRestored(attributes, w.today))] : []),
    ...(previous && previous.id !== roadmap.id ? archiveRoadmap(w, previous) : []),
  ];
}

/**
 * The roadmap a project made straight under a vision goes in: its current one, or
 * the hidden default roadmap the apps make for a vision that has none.
 */
export function roadmapFor(w: World, vision: Node, write: Writer): { id: string; commands: Command[] } {
  const current = currentRoadmapOf(w.full, vision.id) ?? findImplicitDefaultRoadmap(w.full, vision.id);
  if (current && !isArchivedRoadmap(current)) return { id: current.id, commands: [] };
  const id = write.newId();
  return {
    id,
    commands: [
      {
        name: 'node.create',
        payload: {
          id,
          parent_id: vision.id,
          node_type: 'roadmap',
          title: implicitRoadmapTitleFor(vision),
          sort_order: orderAfter(w.children(vision.id, true)),
          attributes: withImplicitDefault(),
        },
      },
    ],
  };
}

/** The roadmap's "this project comes before that one", links between their tasks included. */
export function projectLinks(w: World, roadmapId: string): ProjectLink[] {
  const owner = new Map<string, string>();
  const claim = (id: string, project: string): void => {
    owner.set(id, project);
    for (const c of w.children(id, true)) claim(c.id, project);
  };
  for (const p of w.children(roadmapId, true)) if (p.node_type === 'project') claim(p.id, p.id);
  const seen = new Set<string>();
  const out: ProjectLink[] = [];
  for (const [id, from] of owner) {
    for (const e of outgoingEdges(w.ctx.edgeIndex, id)) {
      const to = owner.get(e.successor_id);
      if (!to || to === from || (e.edge_type !== 'FS' && e.edge_type !== 'SS') || seen.has(`${from}>${to}`)) continue;
      seen.add(`${from}>${to}`);
      out.push({ from, to });
    }
  }
  return out;
}

/** The commands that change a node's own columns, for the fields given and different. */
export function columnChanges(
  n: Node,
  a: { title?: string; description?: string; starts?: string | null; due?: string | null; estimate?: number | null },
): Command[] {
  const out: Command[] = [];
  if (a.title !== undefined && a.title !== n.title) out.push({ name: 'node.rename', payload: { id: n.id, title: a.title } });
  if (a.description !== undefined && a.description !== n.description) out.push({ name: 'node.set_description', payload: { id: n.id, description: a.description } });
  const dates: Record<string, unknown> = {};
  if (a.starts !== undefined && a.starts !== n.start_date) dates['start_date'] = a.starts;
  if (a.due !== undefined && a.due !== n.due_date) dates['due_date'] = a.due;
  if (Object.keys(dates).length > 0) out.push({ name: 'node.set_dates', payload: { id: n.id, ...dates } });
  if (a.estimate !== undefined && a.estimate !== n.estimate_minutes) out.push({ name: 'node.set_estimate', payload: { id: n.id, estimate_minutes: a.estimate } });
  return out;
}

/** Whether two attribute bags would be stored the same. */
export const sameBag = (a: unknown, b: unknown): boolean => {
  const key = (v: unknown): string =>
    JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1))) : x));
  return key(a) === key(b);
};
