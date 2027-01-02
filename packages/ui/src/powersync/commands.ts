/**
 * Optimistic command writers (§2.1, §12.3) — the two-layer store path (1.3
 * §7.2; M8). Each method builds a named §8.1 command and delegates to
 * `executeCommand.execute`, which strips trust fields, validates, mints the
 * command id + HLC at write, and writes `client_commands` + `overlay_effects`
 * in ONE transaction. The UI reads the merge (`mergeTable(replica, overlay)`),
 * so edits show instantly; a server rejection rolls back by DROPPING the overlay
 * (not by waiting for the canonical row to re-sync). Row ids are minted here
 * (UUIDv7) and carried in the payload; the command id is separate (§7.2b).
 *
 * Method signatures are unchanged from the v1.0 direct-write layer so the screens
 * are untouched — only the storage path moved from replica `db.execute` to the
 * overlay.
 */
import {
  archivedSubtreeIds,
  bucketDate,
  buildTreeIndex,
  currentRoadmapOf,
  decisionArchiver,
  DEFAULT_CRITERIA,
  expiredRoadmapIds,
  initialSortOrder,
  isArchivedProject,
  isArchivedRoadmap,
  isAsideProject,
  isExpiredRoadmap,
  normalizeJournalTags,
  projectArchivedBy,
  readRoadmapDecisions,
  resolveAdjustFields,
  returningProjectIds,
  sortOrderBetween,
  storeDecisionPlan,
  withCurrentRoadmap,
  withProjectArchived,
  withProjectAside,
  withRoadmapArchived,
  withRoadmapDecisions,
  withRoadmapExpiry,
  withRoadmapRestored,
  type CriterionSource,
  type DecisionBranch,
  type DecisionPlan,
  type IsoDate,
  type Node,
  type NotePeriod,
  type PlanSlot,
  type Place,
  type ReservedHours,
} from '@prisms/core';

import type { VisionColor, VisionHorizon } from '../format';
import { applyTaskDefaults, EMPTY_TASK_DEFAULTS, readTaskDefaults, withTaskDefaults, type TaskDefaults } from '../project-defaults';
import { readTaskTemplate } from '../task-templates';
import { newId } from './client-runtime';
import { buildSnapshot, restoreEffects, type DeletedSnapshotStore } from './deleted-snapshots';
import { buildAcceptSuggestionEffects, type AcceptSuggestionBlock, type EffectSpec } from './effects';
import { createExecuteCommand, type ExecuteDeps } from './execute';
import { mergedRowsOneByOne, readMergedRow, readMergedRows, type OverlayStore } from './overlay-store';
import { toDiagramLayout, toNode, toTaskStep, toTimeEntry, toUserSettings } from './rows';

export interface CommandContext {
  userId: string;
  deviceId: string;
  /** ISO timestamp for fact fields (completed_at, started_at, …); defaults to now. */
  now?: () => string;
}

const iso = (ctx: CommandContext) => (ctx.now ? ctx.now() : new Date().toISOString());

/** Device-local stores some commands keep alongside the overlay (none in tests that don't need them). */
export interface LocalStores {
  /** Tasks › Recently deleted: what this device deleted (deleted-snapshots.ts). */
  snapshots?: DeletedSnapshotStore;
}

const nodeExtras = (input: {
  description?: string;
  startDate?: string | null;
  dueDate?: string | null;
  attributes?: Record<string, unknown>;
}): Record<string, unknown> => ({
  ...(input.description ? { description: input.description } : {}),
  ...(input.startDate !== undefined ? { start_date: input.startDate } : {}),
  ...(input.dueDate !== undefined ? { due_date: input.dueDate } : {}),
  ...(input.attributes && Object.keys(input.attributes).length > 0 ? { attributes: input.attributes } : {}),
});

export function createCommands(store: OverlayStore, ctx: CommandContext, deps: ExecuteDeps = {}, local: LocalStores = {}) {
  const exec = createExecuteCommand(store, { userId: ctx.userId, deviceId: ctx.deviceId }, deps);
  const run = (name: Parameters<typeof exec.execute>[0], payload: Record<string, unknown>, opts?: Parameters<typeof exec.execute>[2]) =>
    exec.execute(name, payload, opts);

  const clockOut = async (entryId: string, endedAt?: string): Promise<void> => {
    let end = endedAt ?? iso(ctx);
    // The computer's clock can move while a timer runs (a time resync, a manual
    // change, DST mistakes). An end at or before the start breaks I6 and the
    // server would refuse it — leaving the timer impossible to stop. The session
    // can't have ended before it began, so floor the end at start + 1 s.
    const entry = await readMergedRow(store, 'time_entries', entryId);
    const started = entry ? Date.parse(String(entry['started_at'])) : NaN;
    if (Number.isFinite(started) && !(Date.parse(end) > started)) end = new Date(started + 1000).toISOString();
    await run('timer.clock_out', { entry_id: entryId, ended_at: end });
  };

  /** archiveRoadmap, below: kept here so switchRoadmap can call it too. */
  const archiveRoadmap = async (roadmapId: string): Promise<void> => {
    const at = iso(ctx);
    const nodes = (await readMergedRows(store, 'nodes')).map((r) => toNode(r as Record<string, unknown>));
    const roadmap = nodes.find((n) => n.id === roadmapId && n.deleted_at === null);
    if (!roadmap || roadmap.node_type !== 'roadmap') return;
    // what goes into the archive with it: everything under it, as it will be
    const under = archivedSubtreeIds(nodes.map((n) => (n.id === roadmapId ? { ...n, attributes: withRoadmapArchived(n.attributes, at) } : n)));
    await run('node.set_attributes', { id: roadmapId, attributes: withRoadmapArchived(roadmap.attributes, at) });
    const running = (await readMergedRows(store, 'time_entries')).filter(
      (r) => under.has(String(r['task_id'])) && r['ended_at'] == null && r['deleted_at'] == null,
    );
    for (const r of running) await clockOut(String(r['id']), at);
  };
  /** Every node as the user sees it now, live and deleted: the replica with this device's pending edits on top. */
  const mergedNodes = async (): Promise<Node[]> => (await readMergedRows(store, 'nodes')).map((r) => toNode(r as Record<string, unknown>));
  /** One node as the user sees it now, or undefined when it is not here. */
  const mergedNode = async (id: string): Promise<Node | undefined> => {
    const row = await readMergedRow(store, 'nodes', id);
    return row && toNode(row as Record<string, unknown>);
  };
  /**
   * The user's day right now (their timezone and day-reset hour) — the day a
   * temporary roadmap's expiry is read against, the same one the lists use.
   */
  const today = async (): Promise<IsoDate> => {
    const row = (await readMergedRows(store, 'user_settings'))[0];
    const s = toUserSettings((row ?? {}) as Record<string, unknown>);
    return bucketDate(iso(ctx), s.day_reset_hour, s.timezone);
  };
  /**
   * The task defaults of the project a node sits in (the node itself, or the
   * nearest project above it — a task under a milestone gets its project's).
   * Read from the merged store, so a project created offline a moment ago counts.
   */
  const projectTaskDefaults = async (nodeId: string): Promise<TaskDefaults> => {
    const rowOf = mergedRowsOneByOne(store, 'nodes');
    const nodeOf = async (id: string): Promise<Node | undefined> => {
      const row = await rowOf(id);
      return row && toNode(row as Record<string, unknown>);
    };
    for (let n = await nodeOf(nodeId), hops = 0; n && hops < 64; n = n.parent_id ? await nodeOf(n.parent_id) : undefined, hops++) {
      if (n.deleted_at !== null) break;
      if (n.node_type === 'project') return readTaskDefaults(n.attributes);
      if (n.node_type === 'roadmap' || n.node_type === 'vision') break;
    }
    return EMPTY_TASK_DEFAULTS;
  };

  /** The sort order that puts a node after every live one `among` picks. */
  const lastOrder = (nodes: readonly Node[], among: (n: Node) => boolean): string => {
    let last: string | null = null;
    for (const n of nodes) if (n.deleted_at === null && among(n) && (last === null || n.sort_order > last)) last = n.sort_order;
    return last === null ? initialSortOrder() : sortOrderBetween(last, null);
  };

  let templateEdits: Promise<void> = Promise.resolve();
  let attributeEdits: Promise<void> = Promise.resolve();
  /** A new task template, after the ones already there. */
  const createTemplate = async (input: {
    title: string;
    estimateMinutes?: number | null;
    description?: string;
    location?: string;
    steps?: readonly string[];
  }): Promise<string> => {
    const id = newId();
    const attributes = withTaskDefaults({}, { location: input.location ?? '', steps: input.steps ?? [] });
    await run('node.create', {
      id,
      node_type: 'template',
      title: input.title,
      sort_order: lastOrder(await mergedNodes(), (n) => n.node_type === 'template'),
      ...(input.estimateMinutes != null && input.estimateMinutes > 0 ? { estimate_minutes: input.estimateMinutes } : {}),
      ...nodeExtras({ description: input.description, attributes }),
    });
    return id;
  };

  /** Give a task that has no steps yet its project's default checklist, in order. */
  const addDefaultSteps = async (taskId: string, titles: readonly string[]): Promise<void> => {
    let prev: string | null = null;
    for (const title of titles) {
      const sortOrder: string = prev === null ? initialSortOrder() : sortOrderBetween(prev, null);
      await run('step.add', { id: newId(), task_id: taskId, title, sort_order: sortOrder });
      prev = sortOrder;
    }
  };

  return {
    /**
     * Check a task off. A done task can't be clocked into (I8), so any timer still
     * running on it — on this device or another — stops at the same instant.
     */
    async checkOff(taskId: string, opts?: { disposition?: 'completed' | 'obsolete'; completedInBlockId?: string | null }): Promise<void> {
      const at = iso(ctx);
      await run('node.check_off', {
        id: taskId,
        completed_at: at,
        ...(opts?.disposition ? { disposition: opts.disposition } : {}),
        ...(opts && 'completedInBlockId' in opts ? { completed_in_block_id: opts.completedInBlockId ?? null } : {}),
      });
      const running = (await readMergedRows(store, 'time_entries')).filter(
        (r) => r['task_id'] === taskId && r['ended_at'] == null && r['deleted_at'] == null,
      );
      for (const r of running) await clockOut(String(r['id']), at);
    },
    /**
     * Archive a roadmap (graph/archive.ts): one attribute on the roadmap, and
     * everything under it leaves every working list. A task that is archived can't
     * be clocked into, so a timer still running under it stops now.
     */
    archiveRoadmap,

    /**
     * Bring an archived roadmap back, with everything under it, as one of its
     * vision's roadmaps. A temporary one whose time ran out comes back for a fresh
     * term (graph/archive.ts withRoadmapRestored), or the expiry sweep would take
     * it straight back to the archive.
     */
    async restoreRoadmap(roadmapId: string): Promise<void> {
      const roadmap = await mergedNode(roadmapId);
      if (!roadmap || roadmap.node_type !== 'roadmap') return;
      await run('node.set_attributes', { id: roadmapId, attributes: withRoadmapRestored(roadmap.attributes, await today()) });
    },
    /**
     * Make `roadmapId` its vision's current roadmap: it is brought back if it was
     * archived (for a fresh term if it was a temporary one that ran out), and the
     * roadmap that was current is archived (archiveRoadmap).
     */
    async switchRoadmap(roadmapId: string): Promise<void> {
      const nodes = await mergedNodes();
      const tree = buildTreeIndex(nodes);
      const target = tree.byId.get(roadmapId);
      if (!target || target.node_type !== 'roadmap' || !target.parent_id) return;
      const vision = tree.byId.get(target.parent_id);
      if (!vision || vision.node_type !== 'vision') return;
      const previous = currentRoadmapOf(tree, vision.id);
      await run('node.set_attributes', { id: vision.id, attributes: withCurrentRoadmap(vision.attributes, target.id) });
      const day = await today();
      if (isArchivedRoadmap(target) || isExpiredRoadmap(target, day)) {
        await run('node.set_attributes', { id: target.id, attributes: withRoadmapRestored(target.attributes, day) });
      }
      if (previous && previous.id !== target.id) await archiveRoadmap(previous.id);
    },
    /**
     * Make a roadmap temporary until `expiresOn` (the last day it is live), or
     * permanent again (`null`). Past its expiry, the expiry sweep archives it.
     */
    async setRoadmapExpiry(roadmapId: string, expiresOn: IsoDate | null): Promise<void> {
      const roadmap = await mergedNode(roadmapId);
      if (!roadmap || roadmap.deleted_at !== null || roadmap.node_type !== 'roadmap') return;
      await run('node.set_attributes', { id: roadmapId, attributes: withRoadmapExpiry(roadmap.attributes, expiresOn) });
    },
    /**
     * The expiry sweep: archive every temporary roadmap whose time is up today
     * (archiveRoadmap, so a timer running under one stops too). Returns the ids it
     * archived. Read from the merged store, so one restored a moment ago counts.
     */
    async expireRoadmaps(): Promise<string[]> {
      const due = expiredRoadmapIds(await mergedNodes(), await today());
      for (const id of due) await archiveRoadmap(id);
      return due;
    },
    /**
     * Decide roadmap decision `decisionId` (status/decisions.ts): go with path `chosen`,
     * and archive `losing` — the projects only the other path reaches, worked out by
     * the caller from the roadmap's links (decisionLosers). Each leaves the roadmap and
     * every list with all it holds; a timer running under one stops now. The decision
     * remembers what it archived, so reopening it brings exactly that back.
     */
    async decideRoadmapDecision(roadmapId: string, decisionId: string, chosen: DecisionBranch, losing: readonly string[]): Promise<void> {
      const at = iso(ctx);
      const nodes = await mergedNodes();
      const roadmap = nodes.find((n) => n.id === roadmapId && n.deleted_at === null);
      if (!roadmap || roadmap.node_type !== 'roadmap') return;
      const decisions = readRoadmapDecisions(roadmap.attributes);
      if (!decisions.some((d) => d.id === decisionId)) return;
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const archived: string[] = [];
      for (const id of new Set(losing)) {
        const p = byId.get(id);
        if (!p || p.node_type !== 'project' || p.deleted_at !== null || p.parent_id !== roadmapId || isArchivedProject(p)) continue;
        await run('node.set_attributes', { id, attributes: withProjectArchived(p.attributes, at, decisionArchiver(decisionId)) });
        archived.push(id);
      }
      await run('node.set_attributes', {
        id: roadmapId,
        attributes: withRoadmapDecisions(
          roadmap.attributes,
          decisions.map((d) => (d.id === decisionId ? { ...d, chosen, decidedAt: at, archivedIds: archived } : d)),
        ),
      });
      if (archived.length === 0) return;
      const set = new Set(archived);
      const under = archivedSubtreeIds(nodes.map((n) => (set.has(n.id) ? { ...n, attributes: withProjectArchived(n.attributes, at) } : n)));
      const running = (await readMergedRows(store, 'time_entries')).filter(
        (r) => under.has(String(r['task_id'])) && r['ended_at'] == null && r['deleted_at'] == null,
      );
      for (const r of running) await clockOut(String(r['id']), at);
    },
    /**
     * Reopen roadmap decision `decisionId`: both paths are open again, and every project
     * deciding it archived comes back to the roadmap, unchanged.
     */
    async reopenRoadmapDecision(roadmapId: string, decisionId: string): Promise<void> {
      const nodes = await mergedNodes();
      const roadmap = nodes.find((n) => n.id === roadmapId && n.deleted_at === null);
      if (!roadmap || roadmap.node_type !== 'roadmap') return;
      const by = decisionArchiver(decisionId);
      for (const p of nodes) {
        if (p.node_type !== 'project' || p.deleted_at !== null || p.parent_id !== roadmapId || projectArchivedBy(p) !== by) continue;
        await run('node.set_attributes', { id: p.id, attributes: withProjectArchived(p.attributes, null) });
      }
      const decisions = readRoadmapDecisions(roadmap.attributes);
      if (!decisions.some((d) => d.id === decisionId && d.chosen)) return;
      await run('node.set_attributes', {
        id: roadmapId,
        attributes: withRoadmapDecisions(
          roadmap.attributes,
          decisions.map((d) => (d.id === decisionId ? { ...d, chosen: null, archivedIds: [] } : d)),
        ),
      });
    },
    /**
     * Set a project aside until `until` (null: until it is brought back): everything
     * under it leaves the working lists, and a timer running there stops now. The
     * project stays on its roadmap and goes on holding up what waits on it.
     */
    async setProjectAside(projectId: string, until: IsoDate | null): Promise<void> {
      const at = iso(ctx);
      const nodes = await mergedNodes();
      const project = nodes.find((n) => n.id === projectId && n.deleted_at === null);
      if (!project || project.node_type !== 'project') return;
      const attributes = withProjectAside(project.attributes, at, until);
      await run('node.set_attributes', { id: projectId, attributes });
      const under = archivedSubtreeIds(nodes.map((n) => (n.id === projectId ? { ...n, attributes } : n)));
      const running = (await readMergedRows(store, 'time_entries')).filter(
        (r) => under.has(String(r['task_id'])) && r['ended_at'] == null && r['deleted_at'] == null,
      );
      for (const r of running) await clockOut(String(r['id']), at);
    },
    /** Bring a project set aside back into the lists. */
    async bringProjectBack(projectId: string): Promise<void> {
      const project = (await mergedNodes()).find((n) => n.id === projectId && n.deleted_at === null);
      if (!project || !isAsideProject(project)) return;
      await run('node.set_attributes', { id: projectId, attributes: withProjectAside(project.attributes, null) });
    },
    /** The sweep: bring back every project set aside until today or before. Returns their ids. */
    async returnProjects(): Promise<string[]> {
      const due = returningProjectIds(await mergedNodes(), await today());
      for (const id of due) await run('node.set_attributes', { id, attributes: withProjectAside((await mergedNodes()).find((n) => n.id === id)!.attributes, null) });
      return due;
    },
    async uncheck(taskId: string): Promise<void> {
      await run('node.uncheck', { id: taskId });
    },
    async rename(taskId: string, title: string): Promise<void> {
      await run('node.rename', { id: taskId, title });
    },
    async setDescription(nodeId: string, description: string): Promise<void> {
      await run('node.set_description', { id: nodeId, description });
    },
    /**
     * Replace a node's type-specific extras (a vision's colour + horizon). The
     * verb REPLACES the bag, so pass the attributes the node should end up with
     * — read the current ones and spread your change onto them.
     */
    async setNodeAttributes(nodeId: string, attributes: Record<string, unknown>): Promise<void> {
      await run('node.set_attributes', { id: nodeId, attributes });
    },
    /**
     * Change a node's extras from what they are at that moment, its latest edit here
     * included: for a change made together with others, where a copy read earlier is old.
     */
    patchNodeAttributes(nodeId: string, patch: (now: Readonly<Record<string, unknown>>) => Record<string, unknown>): Promise<void> {
      const done = attributeEdits.then(async () => {
        const node = await mergedNode(nodeId);
        if (!node || node.deleted_at !== null) return;
        await run('node.set_attributes', { id: nodeId, attributes: patch(node.attributes) });
      });
      attributeEdits = done.catch(() => undefined);
      return done;
    },
    /** Re-key a node among its siblings (fractional index; parent unchanged). */
    async reorderNode(nodeId: string, sortOrder: string): Promise<void> {
      await run('node.reorder', { id: nodeId, sort_order: sortOrder });
    },
    /** Re-parent a node (I1 typing still applies) at `sortOrder` under the new parent. */
    async moveNode(nodeId: string, newParentId: string | null, sortOrder: string): Promise<void> {
      await run('node.move', { id: nodeId, new_parent_id: newParentId, sort_order: sortOrder });
    },
    async softDelete(taskId: string): Promise<void> {
      // Local-first Recently deleted: read what the delete is about to hide
      // BEFORE it hides it, and keep that on this device once the delete is queued.
      const deletedAt = iso(ctx);
      const nodeRows = (await readMergedRows(store, 'nodes')) as Record<string, unknown>[];
      const tree = buildTreeIndex(nodeRows.map(toNode));
      const snapshot = local.snapshots ? buildSnapshot(nodeRows, await readMergedRows(store, 'task_steps'), taskId, deletedAt, tree) : null;
      // execute() computes the §I10 descendant closure over the merged tree and
      // hides the whole subtree optimistically (S7-F7); the server re-cascades
      // authoritatively and the descendants reconcile tombstoned.
      await run('node.soft_delete', { id: taskId }, { tree });
      if (snapshot && local.snapshots) await local.snapshots.save(snapshot);
    },
    /**
     * Bring back a soft-deleted node (Tasks › Recently deleted). It is back on
     * screen at once — from this device's snapshot when it was deleted here (so
     * offline, or with sync down, too), else from the synced tombstones — and
     * the server restores it with whatever its delete cascade took (descendants,
     * steps). The snapshot is kept: a restored node is simply not listed, and a
     * rejected restore lists it again.
     */
    async restore(nodeId: string): Promise<void> {
      const snapshot = local.snapshots ? await local.snapshots.get(nodeId) : null;
      const extraEffects = restoreEffects(nodeId, snapshot, await readMergedRows(store, 'nodes'));
      await run('node.restore', { id: nodeId }, { extraEffects });
    },
    /**
     * A vision, optionally with a colour and an expected (dateless) timeline.
     * Both ride in `attributes` — a type-specific extra the node schema already
     * carries, so no new column and no new verb — and are read back through
     * `visionColorOf` / `readVisionHorizon`.
     */
    async createVision(
      title: string,
      opts?: { color?: VisionColor; horizon?: VisionHorizon; description?: string; sortOrder?: string },
    ): Promise<string> {
      const id = newId();
      const attributes = {
        ...(opts?.color ? { color: opts.color } : {}),
        ...(opts?.horizon ? { horizon: { unit: opts.horizon.unit, amount: opts.horizon.amount } } : {}),
      };
      await run('node.create', {
        id,
        node_type: 'vision',
        title,
        sort_order: opts?.sortOrder ?? 'a0',
        ...(opts?.description ? { description: opts.description } : {}),
        ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
      });
      return id;
    },
    /**
     * Inbox item (§1.2): a parentless `activity` node, justification deferred until
     * promote. `dueDate` is set when it is captured FROM My Day — it was meant for
     * that day, and the date survives promotion into a real task.
     */
    async createActivity(input: { id?: string; title: string; sortOrder: string; dueDate?: string }): Promise<string> {
      const id = input.id ?? newId();
      await run('node.create', {
        id,
        node_type: 'activity',
        title: input.title,
        sort_order: input.sortOrder,
        ...(input.dueDate ? { due_date: input.dueDate } : {}),
      });
      return id;
    },
    /**
     * activity.promote (§8.1, I3): an inbox item becomes a real task by gaining a
     * justification. Assigned to a project, it then takes that project's task
     * defaults for whatever it does not have yet (a capture is only a title, a
     * date at most) — what it already carries is kept.
     */
    async promoteActivity(id: string, target: { parentId: string } | { habitId: string }): Promise<void> {
      await run('activity.promote', 'parentId' in target ? { id, parent_id: target.parentId } : { id, habit_id: target.habitId });
      if (!('parentId' in target)) return;
      const [defaults, task] = await Promise.all([projectTaskDefaults(target.parentId), mergedNode(id)]);
      if (!task) return;
      const filled = applyTaskDefaults(defaults, {
        ...(task.estimate_minutes !== null ? { estimateMinutes: task.estimate_minutes } : {}),
        description: task.description,
        attributes: task.attributes,
      });
      if (task.estimate_minutes === null && filled.estimateMinutes !== undefined) {
        await run('node.set_estimate', { id, estimate_minutes: filled.estimateMinutes });
      }
      if (task.description.trim() === '' && filled.description !== undefined) {
        await run('node.set_description', { id, description: filled.description });
      }
      if (filled.attributes && filled.attributes['location'] !== task.attributes['location']) {
        await run('node.set_attributes', { id, attributes: filled.attributes });
      }
      const hasSteps = (await readMergedRows(store, 'task_steps')).some((s) => s['task_id'] === id && s['deleted_at'] == null);
      if (!hasSteps) await addDefaultSteps(id, filled.steps);
    },
    /**
     * A project under a roadmap (I1: `project`'s only legal parent). Roadmap tab.
     * `attributes` lets Plan › Roadmap › Flow create it already delivering an outcome.
     */
    async createProject(input: {
      id?: string;
      roadmapId: string;
      title: string;
      sortOrder: string;
      description?: string;
      startDate?: string | null;
      dueDate?: string | null;
      estimateMinutes?: number | null;
      attributes?: Record<string, unknown>;
    }): Promise<string> {
      const id = input.id ?? newId();
      await run('node.create', {
        id,
        parent_id: input.roadmapId,
        node_type: 'project',
        title: input.title,
        sort_order: input.sortOrder,
        ...nodeExtras(input),
        ...(input.estimateMinutes != null ? { estimate_minutes: input.estimateMinutes } : {}),
      });
      return id;
    },
    /** A milestone under a project (I1: `milestone`'s only legal parent). */
    async createMilestone(input: {
      id?: string;
      projectId: string;
      title: string;
      sortOrder: string;
      description?: string;
      startDate?: string | null;
      dueDate?: string | null;
      attributes?: Record<string, unknown>;
    }): Promise<string> {
      const id = input.id ?? newId();
      await run('node.create', {
        id,
        parent_id: input.projectId,
        node_type: 'milestone',
        title: input.title,
        sort_order: input.sortOrder,
        ...nodeExtras(input),
      });
      return id;
    },
    /** A roadmap under a vision (I1: `roadmap`'s only legal parent). */
    async createRoadmap(input: {
      id?: string;
      visionId: string;
      title: string;
      sortOrder: string;
      description?: string;
      attributes?: Record<string, unknown>;
    }): Promise<string> {
      const id = input.id ?? newId();
      await run('node.create', {
        id,
        parent_id: input.visionId,
        node_type: 'roadmap',
        title: input.title,
        sort_order: input.sortOrder,
        ...nodeExtras(input),
      });
      return id;
    },
    /**
     * A task under a project or milestone. It starts with its project's task
     * defaults (duration, details, location, checklist) for every field the
     * caller did not give — a field left "per task" on the project stays blank.
     * `projectDefaults: false` creates it exactly as given (copying a roadmap).
     */
    async createTask(input: {
      id?: string;
      parentId: string;
      title: string;
      sortOrder: string;
      estimateMinutes?: number;
      description?: string;
      startDate?: string | null;
      dueDate?: string | null;
      attributes?: Record<string, unknown>;
      /** Its checklist; given (and not empty), the project's default one is left out. */
      steps?: readonly string[];
      /** The template it is made from: part of its ID. */
      templateId?: string;
      projectDefaults?: boolean;
    }): Promise<string> {
      const id = input.id ?? newId();
      const defaults = input.projectDefaults === false ? EMPTY_TASK_DEFAULTS : await projectTaskDefaults(input.parentId);
      const filled = applyTaskDefaults(defaults, input);
      await run('node.create', {
        id,
        parent_id: input.parentId,
        node_type: 'task',
        title: input.title,
        sort_order: input.sortOrder,
        ...(filled.estimateMinutes !== undefined && filled.estimateMinutes > 0 ? { estimate_minutes: filled.estimateMinutes } : {}),
        ...nodeExtras({ ...input, description: filled.description, attributes: filled.attributes }),
        ...(input.templateId ? { template_id: input.templateId } : {}),
      });
      await addDefaultSteps(id, input.steps?.length ? input.steps : filled.steps);
      return id;
    },

    // --- task templates (Plan › Projects) -----------------------------------
    createTemplate,
    /**
     * Keep a task as a template: its name, duration, details, location and
     * checklist (unticked) — not its dates, links, time or whether it is done.
     * The task itself is left as it is.
     */
    async saveTaskAsTemplate(taskId: string): Promise<string> {
      const task = await mergedNode(taskId);
      if (!task || task.deleted_at !== null) throw new Error('That task is no longer here.');
      const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      const steps = (await readMergedRows(store, 'task_steps'))
        .map(toTaskStep)
        .filter((s) => s.task_id === taskId && s.deleted_at === null)
        .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id));
      const location = task.attributes['location'];
      return createTemplate({
        title: task.title,
        estimateMinutes: task.estimate_minutes,
        description: task.description,
        location: typeof location === 'string' ? location : '',
        steps: steps.map((s) => s.title),
      });
    },
    /** Change a template's location or checklist, building on its latest edit here. Its other fields have the usual node verbs. */
    patchTemplate(id: string, patch: (current: TaskDefaults) => Partial<Pick<TaskDefaults, 'location' | 'steps'>>): Promise<void> {
      // one after the other: the bag is replaced whole, so each edit has to start from the last one's
      const done = templateEdits.then(async () => {
        const node = await mergedNode(id);
        if (!node || node.deleted_at !== null) return;
        await run('node.set_attributes', { id, attributes: withTaskDefaults(node.attributes, patch(readTaskDefaults(node.attributes))) });
      });
      templateEdits = done.catch(() => undefined);
      return done;
    },
    /**
     * Make a task from a template, last in the project (or milestone). What the
     * template leaves blank the project's own task defaults fill, as for any new task.
     */
    async addFromTemplate(templateId: string, parentId: string): Promise<string> {
      const nodes = await mergedNodes();
      const node = nodes.find((n) => n.id === templateId && n.node_type === 'template' && n.deleted_at === null);
      if (!node) throw new Error('That template is no longer here.');
      const t = readTaskTemplate(node);
      return this.createTask({
        parentId,
        title: t.title,
        sortOrder: lastOrder(nodes, (n) => n.parent_id === parentId),
        ...(t.estimateMinutes !== null ? { estimateMinutes: t.estimateMinutes } : {}),
        description: t.description,
        attributes: t.location ? { location: t.location } : {},
        steps: t.steps,
        templateId,
      });
    },
    /**
     * Copy checklist steps and saved free-flow positions when duplicating a roadmap
     * into an alternate OR path. Uses merged local rows so offline creations copy too.
     */
    async copyRoadmapExtras(
      sourceRoadmapId: string,
      newRoadmapId: string,
      nodeIdMap: ReadonlyMap<string, string>,
    ): Promise<void> {
      if (nodeIdMap.size === 0) return;
      const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      const [stepRows, layoutRows] = await Promise.all([
        readMergedRows(store, 'task_steps'),
        readMergedRows(store, 'diagram_layouts'),
      ]);
      const steps = stepRows
        .map(toTaskStep)
        .filter((s) => s.deleted_at === null && nodeIdMap.has(s.task_id))
        .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id));
      for (const s of steps) {
        const mappedTaskId = nodeIdMap.get(s.task_id);
        if (!mappedTaskId) continue;
        await run('step.add', { id: newId(), task_id: mappedTaskId, title: s.title, sort_order: s.sort_order });
      }
      const layouts = layoutRows
        .map(toDiagramLayout)
        .filter((l) => l.deleted_at === null && l.diagram_id === sourceRoadmapId && nodeIdMap.has(l.node_id));
      for (const l of layouts) {
        const mappedNodeId = nodeIdMap.get(l.node_id);
        if (!mappedNodeId) continue;
        await run(
          'layout.set_position',
          { diagram_id: newRoadmapId, node_id: mappedNodeId, x: l.x, y: l.y },
          { effects: [] },
        );
      }
    },
    /** Clock in (§8). `force` overrides the blocked-task guard; the open entry then makes the task `ongoing`. */
    async clockIn(taskId: string, opts?: { force?: boolean }): Promise<string> {
      const id = newId();
      await run('timer.clock_in', { entry_id: id, task_id: taskId, started_at: iso(ctx), ...(opts?.force ? { force: true } : {}) });
      return id;
    },
    /** Clock out now, or at a chosen past time (`endedAt`, long-session review). */
    clockOut,
    /**
     * Record a finished break (`break.log`): the journal's day log shows it on the
     * day it started — it is never written into the note's text.
     */
    async logBreak(input: { startedAt: string; endedAt: string; plannedMinutes: number }): Promise<string> {
      const id = newId();
      await run('break.log', { id, started_at: input.startedAt, ended_at: input.endedAt, planned_minutes: input.plannedMinutes });
      return id;
    },
    /**
     * Move a session's start and/or end (task details › time log, review tab).
     * Only the instants given change; a running session takes a start only.
     * Captures `original_started_at` / `original_ended_at` and sets the
     * `edited` flag optimistically, so the `*` shows before the server acks.
     */
    async adjustEntry(entryId: string, change: { startedAt?: string; endedAt?: string }): Promise<void> {
      const payload = {
        entry_id: entryId,
        ...(change.startedAt !== undefined ? { started_at: change.startedAt } : {}),
        ...(change.endedAt !== undefined ? { ended_at: change.endedAt } : {}),
      };
      const row = await readMergedRow(store, 'time_entries', entryId);
      const extraEffects: EffectSpec[] = [];
      if (row) {
        const patch = resolveAdjustFields(toTimeEntry(row), payload);
        const fields: Record<string, string | number | null> = { edited: patch.edited ? 1 : 0 };
        if ('original_started_at' in patch) fields['original_started_at'] = patch.original_started_at ?? null;
        if ('original_ended_at' in patch) fields['original_ended_at'] = patch.original_ended_at ?? null;
        extraEffects.push({ table: 'time_entries', row_id: entryId, op: 'update', fields });
      }
      await run('timer.adjust', payload, extraEffects.length > 0 ? { extraEffects } : undefined);
    },
    /** Correct when a CLOSED session ended (long-session review, session review). */
    async adjustEntryEnd(entryId: string, endedAt: string): Promise<void> {
      const payload = { entry_id: entryId, ended_at: endedAt };
      const row = await readMergedRow(store, 'time_entries', entryId);
      const extraEffects: EffectSpec[] = [];
      if (row) {
        const patch = resolveAdjustFields(toTimeEntry(row), payload);
        const fields: Record<string, string | number | null> = { edited: patch.edited ? 1 : 0 };
        if ('original_ended_at' in patch) fields['original_ended_at'] = patch.original_ended_at ?? null;
        extraEffects.push({ table: 'time_entries', row_id: entryId, op: 'update', fields });
      }
      await run('timer.adjust', payload, extraEffects.length > 0 ? { extraEffects } : undefined);
    },
    /** Restore an edited session's original recorded start/end timestamps. */
    async restoreEntry(entryId: string): Promise<void> {
      const row = await readMergedRow(store, 'time_entries', entryId);
      const extraEffects: EffectSpec[] = [];
      if (row) {
        const patch = resolveAdjustFields(toTimeEntry(row), { restore: true });
        const fields: Record<string, string | number | null> = { edited: 0 };
        if (patch.started_at !== undefined) fields['started_at'] = patch.started_at;
        if (patch.ended_at !== undefined) fields['ended_at'] = patch.ended_at;
        if (patch.original_started_at !== undefined) fields['original_started_at'] = patch.original_started_at;
        if (patch.original_ended_at !== undefined) fields['original_ended_at'] = patch.original_ended_at;
        extraEffects.push({ table: 'time_entries', row_id: entryId, op: 'update', fields });
      }
      await run('timer.adjust', { entry_id: entryId, restore: true }, extraEffects.length > 0 ? { extraEffects } : undefined);
    },
    /** Take a closed session off the log (task details › time log). */
    async deleteEntry(entryId: string): Promise<void> {
      await run('timer.delete', { entry_id: entryId });
    },
    /**
     * Focus review at clock-out (§1.2, §8.1). A completing session ALSO checks the
     * task off — the SAME timer.review command, so it ships as one command with a
     * second optimistic effect on the node (the server derives the completion).
     */
    async review(input: { entryId: string; focusFactor: number; completedSession: boolean; taskId?: string }): Promise<void> {
      const extraEffects: EffectSpec[] =
        input.completedSession && input.taskId
          ? [{ table: 'nodes', row_id: input.taskId, op: 'update', fields: { completed_at: iso(ctx), completion_disposition: 'completed' } }]
          : [];
      await run('timer.review', { entry_id: input.entryId, focus_factor: input.focusFactor, completed_session: input.completedSession }, { extraEffects });
    },
    // --- schedule blocks (agenda, §10/§12.2) --------------------------------
    async createBlock(input: {
      id?: string;
      taskId?: string | null;
      startsAt: string;
      endsAt: string;
      anchorType?: 'none' | 'start' | 'end' | 'both';
      blockKind?: 'task' | 'timeblock' | 'break';
      title?: string | null;
      note?: string;
      blocksOthers?: boolean;
      plannedMinutes?: number | null;
      /** An all-day item: give its day's local midnight → next midnight. */
      allDay?: boolean;
      /** A timeblock's own colour, a vision palette id. */
      color?: string | null;
      /** Focus time: the tasks this timeblock holds (up to MAX_FOCUS_TASKS; empty: none yet). */
      focusTasks?: readonly string[] | null;
      /** Where an event is. */
      place?: Place | null;
    }): Promise<string> {
      const id = input.id ?? newId();
      const taskId = input.taskId ?? null;
      const kind = input.blockKind ?? (taskId ? 'task' : 'timeblock');
      await run('block.create', {
        id,
        task_id: kind === 'task' ? taskId : null,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        ...(input.anchorType ? { anchor_type: input.anchorType } : {}),
        block_kind: kind,
        ...(kind !== 'task' && input.title !== undefined ? { title: input.title } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.blocksOthers !== undefined ? { blocks_others: input.blocksOthers } : {}),
        ...(input.plannedMinutes !== undefined ? { planned_minutes: input.plannedMinutes } : {}),
        ...(input.allDay ? { all_day: true } : {}),
        ...(input.color ? { color: input.color } : {}),
        ...(kind === 'timeblock' && input.focusTasks ? { focus_tasks: [...input.focusTasks] } : {}),
        ...(kind !== 'task' && input.place ? { place: input.place } : {}),
      });
      return id;
    },
    /** `allDay` given = the move crosses between the all-day row and the timed grid. */
    async moveBlock(id: string, startsAt: string, endsAt: string, allDay?: boolean): Promise<void> {
      await run('block.move', { id, starts_at: startsAt, ends_at: endsAt, ...(allDay !== undefined ? { all_day: allDay } : {}) });
    },
    async updateBlock(input: {
      id: string;
      taskId?: string | null;
      blockKind?: 'task' | 'timeblock' | 'break';
      title?: string | null;
      note?: string;
      blocksOthers?: boolean;
      startsAt?: string;
      endsAt?: string;
      anchorType?: 'none' | 'start' | 'end' | 'both';
      /** Null takes the colour off again. */
      color?: string | null;
      /** Focus time: every task it holds from now on, or null to make it an ordinary timeblock. */
      focusTasks?: readonly string[] | null;
      /** Where an event is; null takes the place off again. */
      place?: Place | null;
    }): Promise<void> {
      await run('block.update', {
        id: input.id,
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
        ...(input.blockKind !== undefined ? { block_kind: input.blockKind } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.blocksOthers !== undefined ? { blocks_others: input.blocksOthers } : {}),
        ...(input.startsAt !== undefined ? { starts_at: input.startsAt } : {}),
        ...(input.endsAt !== undefined ? { ends_at: input.endsAt } : {}),
        ...(input.anchorType !== undefined ? { anchor_type: input.anchorType } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.focusTasks !== undefined ? { focus_tasks: input.focusTasks === null ? null : [...input.focusTasks] } : {}),
        ...(input.place !== undefined ? { place: input.place } : {}),
      });
    },
    async setBlockAnchor(id: string, anchorType: 'none' | 'start' | 'end' | 'both'): Promise<void> {
      await run('block.set_anchor', { id, anchor_type: anchorType });
    },
    async deleteBlock(id: string): Promise<void> {
      await run('block.delete', { id });
    },
    /**
     * Promote a suggested block to a committed fact (§7.5). The optimistic
     * effects MIRROR the server transaction: besides promoting the suggestion,
     * they soft-delete the flexible block it replaces and supersede overlapping
     * sibling suggestions — read from the merged block state so the agenda
     * reflects the whole §7.5 outcome instantly. The server re-applies
     * authoritatively; a stale suggestion is rejected (E_STALE_SUGGESTION) and
     * the overlay rolls back into a review item.
     */
    async acceptSuggestion(id: string): Promise<void> {
      const rows = (await readMergedRows(store, 'schedule_blocks')) as Record<string, unknown>[];
      const blocks: AcceptSuggestionBlock[] = rows.map((r) => ({
        id: String(r['id']),
        task_id: r['task_id'] == null ? null : String(r['task_id']),
        status: String(r['status']),
        starts_at: String(r['starts_at']),
        ends_at: String(r['ends_at']),
        replaces_block_id: r['replaces_block_id'] == null ? null : String(r['replaces_block_id']),
        superseded_at: r['superseded_at'] == null ? null : String(r['superseded_at']),
        deleted_at: r['deleted_at'] == null ? null : String(r['deleted_at']),
      }));
      await run('block.accept_suggestion', { id }, { effects: buildAcceptSuggestionEffects(blocks, id, iso(ctx)) });
    },
    /** Dismiss a suggested block (§7.5). */
    async rejectSuggestion(id: string): Promise<void> {
      await run('block.reject_suggestion', { id });
    },
    // --- node dates (kanban-by-date, §1.2) ----------------------------------
    async setDates(taskId: string, patch: { startDate?: string | null; dueDate?: string | null }): Promise<void> {
      const payload: Record<string, unknown> = { id: taskId };
      if ('startDate' in patch) payload['start_date'] = patch.startDate ?? null;
      if ('dueDate' in patch) payload['due_date'] = patch.dueDate ?? null;
      if (Object.keys(payload).length === 1) return;
      await run('node.set_dates', payload);
    },
    /**
     * Set (or clear) a task's estimate after creation. `node.create` carries an
     * estimate, but only the project path goes through it — an inbox capture or
     * a habit promotion needs this to get one.
     */
    async setEstimate(taskId: string, minutes: number | null): Promise<void> {
      await run('node.set_estimate', { id: taskId, estimate_minutes: minutes });
    },

    // --- habits & skills (§1.2, §7.2) ---------------------------------------
    async createHabit(input: {
      visionId: string;
      title: string;
      rrule: string;
      streakMode: 'perfect_planned' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
      dailyTargetMinutes?: number | null;
      masteryTargetHours?: number | null;
      levelThresholdsHours?: number[];
      /** Time quota: clock `minutes` under `nodeId` (the vision or a project in it) every streak period. */
      quota?: { nodeId: string; minutes: number } | null;
      /** The day it began, when it was kept before it was added here; left out = today. */
      startsOn?: string | null;
    }): Promise<string> {
      const id = newId();
      await run('habit.create', {
        id,
        vision_id: input.visionId,
        title: input.title,
        rrule: input.rrule,
        streak_mode: input.streakMode,
        ...(input.dailyTargetMinutes != null ? { daily_target_minutes: input.dailyTargetMinutes } : {}),
        ...(input.masteryTargetHours != null ? { mastery_target_hours: input.masteryTargetHours } : {}),
        ...(input.levelThresholdsHours ? { level_thresholds_hours: input.levelThresholdsHours } : {}),
        ...(input.quota ? { quota_node_id: input.quota.nodeId, quota_minutes: input.quota.minutes } : {}),
        ...(input.startsOn ? { starts_on: input.startsOn } : {}),
      });
      return id;
    },
    async updateHabit(id: string, patch: {
      title?: string;
      rrule?: string;
      streakMode?: 'perfect_planned' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
      dailyTargetMinutes?: number | null;
      masteryTargetHours?: number | null;
      levelThresholdsHours?: number[];
      /** null clears the quota. */
      quota?: { nodeId: string; minutes: number } | null;
      /** null = the day it was made. */
      startsOn?: string | null;
    }): Promise<void> {
      const payload: Record<string, unknown> = { id };
      if (patch.title !== undefined) payload['title'] = patch.title;
      if (patch.rrule !== undefined) payload['rrule'] = patch.rrule;
      if (patch.streakMode !== undefined) payload['streak_mode'] = patch.streakMode;
      if ('quota' in patch) {
        payload['quota_node_id'] = patch.quota?.nodeId ?? null;
        payload['quota_minutes'] = patch.quota?.minutes ?? null;
      }
      if ('dailyTargetMinutes' in patch) payload['daily_target_minutes'] = patch.dailyTargetMinutes ?? null;
      if ('masteryTargetHours' in patch) payload['mastery_target_hours'] = patch.masteryTargetHours ?? null;
      if (patch.levelThresholdsHours !== undefined) payload['level_thresholds_hours'] = patch.levelThresholdsHours;
      if (patch.startsOn !== undefined) payload['starts_on'] = patch.startsOn;
      if (Object.keys(payload).length === 1) return;
      await run('habit.update', payload);
    },
    async deleteHabit(id: string): Promise<void> {
      await run('habit.delete', { id });
    },
    async checkOffHabit(input: { habitId: string; occurrenceDate: string }): Promise<string> {
      const id = newId();
      await run('habit.check_off', { id, habit_id: input.habitId, occurrence_date: input.occurrenceDate, completed_at: iso(ctx) });
      return id;
    },
    /**
     * Take back a day's check-off (`habit.uncheck`, one per live completion row
     * that day — the merged rows, so a check-off still in the queue goes too).
     * Time the clock logged stays: a daily target or quota the clock met still
     * shows the day as done.
     */
    async uncheckHabit(input: { habitId: string; occurrenceDate: string }): Promise<void> {
      const rows = await readMergedRows(store, 'habit_completions');
      for (const r of rows) {
        if (r['deleted_at'] != null || r['habit_id'] !== input.habitId || r['occurrence_date'] !== input.occurrenceDate) continue;
        await run('habit.uncheck', { id: r['id'] });
      }
    },
    /**
     * A session for a habit or skill: a task justified by the habit (`habit_id`,
     * no parent — I3), whose clocked time is the habit's practice.
     */
    async createHabitTask(input: { habitId: string; title: string; dueDate?: string | null; sortOrder?: string }): Promise<string> {
      const id = newId();
      await run('node.create', {
        id,
        node_type: 'task',
        title: input.title,
        sort_order: input.sortOrder ?? initialSortOrder(),
        habit_id: input.habitId,
        ...(input.dueDate ? { due_date: input.dueDate } : {}),
      });
      return id;
    },

    // --- decision board (§6.0) ----------------------------------------------
    async createBoard(title: string): Promise<string> {
      const id = newId();
      await run('board.create', { id, title });
      return id;
    },
    /** A board ready to use: the criteria every new one starts with (DEFAULT_CRITERIA). */
    async startBoard(title: string): Promise<string> {
      const id = newId();
      await run('board.create', { id, title });
      for (const c of DEFAULT_CRITERIA) await run('criterion.create', { id: newId(), board_id: id, label: c.label, weight: c.weight, ...(c.source ? { source: c.source } : {}) });
      return id;
    },
    async renameBoard(id: string, title: string): Promise<void> {
      await run('board.update', { id, title });
    },
    /** What was chosen on a board, whole (the plan is replaced, never merged). */
    async setBoardPlan(id: string, plan: DecisionPlan): Promise<void> {
      await run('board.update', { id, plan: storeDecisionPlan(plan) });
    },
    async createCriterion(input: { boardId: string; label: string; weight: number; source?: CriterionSource | null }): Promise<string> {
      const id = newId();
      await run('criterion.create', { id, board_id: input.boardId, label: input.label, weight: input.weight, ...(input.source ? { source: input.source } : {}) });
      return id;
    },
    async renameCriterion(id: string, label: string): Promise<void> {
      await run('criterion.rename', { id, label });
    },
    async deleteCriterion(id: string): Promise<void> {
      await run('criterion.delete', { id });
    },
    async setCriterionWeight(id: string, weight: number): Promise<void> {
      await run('criterion.set_weight', { id, weight });
    },
    /** Upsert a project's score on a criterion (score.set, keyed by criterion+project). */
    async setScore(input: { existingId?: string; criterionId: string; projectId: string; score: number }): Promise<void> {
      await run('score.set', { id: input.existingId ?? newId(), criterion_id: input.criterionId, project_id: input.projectId, score: input.score });
    },

    // --- tags (confirmable event tags) --------------------------------------
    async createTag(input: { id?: string; label: string; habitId?: string | null }): Promise<string> {
      const id = input.id ?? newId();
      await run('tag.create', { id, label: input.label, ...(input.habitId !== undefined ? { habit_id: input.habitId ?? null } : {}) });
      return id;
    },
    async renameTag(id: string, label: string): Promise<void> {
      await run('tag.rename', { id, label });
    },
    async deleteTag(id: string): Promise<void> {
      await run('tag.delete', { id });
    },
    async placeTag(input: { id?: string; blockId: string; tagId: string }): Promise<string> {
      const id = input.id ?? newId();
      await run('tag.place', { id, block_id: input.blockId, tag_id: input.tagId });
      return id;
    },
    async unplaceTag(id: string): Promise<void> {
      await run('tag.unplace', { id });
    },
    /** Answer a placed tag yes/no (tag.answer, upsert keyed by placement_id). */
    async answerTag(input: { existingId?: string; placementId: string; value: 'yes' | 'no' }): Promise<void> {
      await run('tag.answer', { id: input.existingId ?? newId(), placement_id: input.placementId, value: input.value, answered_at: iso(ctx) });
    },
    async clearTagAnswer(answerId: string): Promise<void> {
      await run('tag.clear_answer', { id: answerId });
    },

    // --- journal (a note on any calendar day, D3) ---------------------------
    /**
     * Upsert a day's note (journal.write, keyed by entry_date). Editing passes
     * the live row's `existingId` so the optimistic `ins` patches that row; a NEW
     * day mints an id (the answerTag pattern). month_key is server-derived.
     */
    async writeJournal(input: { existingId?: string; entryDate: string; content: string }): Promise<void> {
      await run('journal.write', { id: input.existingId ?? newId(), entry_date: input.entryDate, content: input.content });
    },
    async deleteJournal(id: string): Promise<void> {
      await run('journal.delete', { id });
    },
    /**
     * Lock/unlock a day's note. SYNCED, so the lock follows the user to every
     * device. Requires the row to exist — an empty note is never stored, so a
     * day with no text has nothing to lock.
     */
    async setJournalLocked(id: string, locked: boolean): Promise<void> {
      await run('journal.set_locked', { id, locked });
    },
    /**
     * Rename a day's note; '' restores the untitled default. Requires the row to
     * exist — an empty note is never stored, so there is nothing to title until
     * the note has text.
     */
    async setJournalTitle(id: string, title: string): Promise<void> {
      await run('journal.set_title', { id, title });
    },
    /**
     * Replace a note's tags (`[]` clears them). Requires the row to exist, like a
     * title. Normalised here too, so what the overlay shows is what the server
     * will store.
     */
    async setJournalTags(id: string, tags: readonly string[]): Promise<void> {
      await run('journal.set_tags', { id, tags: normalizeJournalTags(tags) });
    },

    // --- period notes (a week, a month or a quarter, 0043) --------------------
    /** Upsert a period's note: `writeJournal`, keyed by the period and its start. */
    async writePeriodNote(input: { existingId?: string; period: NotePeriod; startsOn: string; content: string }): Promise<void> {
      await run('period_note.write', { id: input.existingId ?? newId(), period: input.period, starts_on: input.startsOn, content: input.content });
    },
    /** Its title, tags or lock. Requires the row to exist, as a day's note does. */
    async updatePeriodNote(id: string, patch: { title?: string; tags?: readonly string[]; locked?: boolean }): Promise<void> {
      await run('period_note.update', { id, ...patch, ...(patch.tags && { tags: normalizeJournalTags(patch.tags) }) });
    },
    async deletePeriodNote(id: string): Promise<void> {
      await run('period_note.delete', { id });
    },

    // --- task steps (checklist on a task, W3/D4) ----------------------------
    /** Append a checklist step to a task; the caller mints `sortOrder` (fractional, like nodes). */
    async addStep(input: { id?: string; taskId: string; title: string; sortOrder: string }): Promise<string> {
      const id = input.id ?? newId();
      await run('step.add', { id, task_id: input.taskId, title: input.title, sort_order: input.sortOrder });
      return id;
    },
    async renameStep(id: string, title: string): Promise<void> {
      await run('step.rename', { id, title });
    },
    async toggleStep(id: string, done: boolean): Promise<void> {
      await run('step.toggle', { id, done });
    },
    async reorderStep(id: string, sortOrder: string): Promise<void> {
      await run('step.reorder', { id, sort_order: sortOrder });
    },
    async removeStep(id: string): Promise<void> {
      await run('step.remove', { id });
    },
    // --- agenda plans (0033) -------------------------------------------------
    /** Save a plan: another arrangement of a week's tasks, or of a day's. The calendar itself does not change. */
    async createPlan(input: { id?: string; letter: string; name: string; dates: readonly string[]; activeOn?: readonly string[]; slots: readonly PlanSlot[]; sortOrder: string }): Promise<string> {
      const id = input.id ?? newId();
      await run('plan.create', {
        id,
        letter: input.letter,
        name: input.name,
        dates: [...input.dates],
        active_on: [...(input.activeOn ?? [])],
        slots: [...input.slots],
        sort_order: input.sortOrder,
      });
      return id;
    },
    async updatePlan(id: string, patch: { name?: string; dates?: readonly string[]; activeOn?: readonly string[]; slots?: readonly PlanSlot[]; sortOrder?: string }): Promise<void> {
      const payload: Record<string, unknown> = { id };
      if (patch.name !== undefined) payload['name'] = patch.name;
      if (patch.dates !== undefined) payload['dates'] = [...patch.dates];
      if (patch.activeOn !== undefined) payload['active_on'] = [...patch.activeOn];
      if (patch.slots !== undefined) payload['slots'] = [...patch.slots];
      if (patch.sortOrder !== undefined) payload['sort_order'] = patch.sortOrder;
      if (Object.keys(payload).length === 1) return;
      await run('plan.update', payload);
    },
    async deletePlan(id: string): Promise<void> {
      await run('plan.delete', { id });
    },

    // --- edges (the dependency graph, §6.7 I4) ------------------------------
    async createEdge(input: { id?: string; predecessorId: string; successorId: string; edgeType?: 'FS' | 'SS' | 'FF' | 'SF'; lagMinutes?: number }): Promise<string> {
      const id = input.id ?? newId();
      await run('edge.create', {
        id,
        predecessor_id: input.predecessorId,
        successor_id: input.successorId,
        ...(input.edgeType ? { edge_type: input.edgeType } : {}),
        ...(input.lagMinutes !== undefined ? { lag_minutes: input.lagMinutes } : {}),
      });
      return id;
    },
    async deleteEdge(id: string): Promise<void> {
      await run('edge.delete', { id });
    },

    // --- diagram layout & groups (§12.1–12.2) -------------------------------
    /**
     * Persist a node's position (layout.set_position, upsert by diagram+node).
     * Repositioning an existing layout is optimistic (update its row); a FIRST
     * placement has no row id (the server mints it), so it has no overlay and
     * appears once it syncs back — the flowchart masks the lag with local drag state.
     */
    async setLayoutPosition(input: { existingId?: string; diagramId: string; nodeId: string; x: number; y: number; groupId?: string | null }): Promise<void> {
      const payload = { diagram_id: input.diagramId, node_id: input.nodeId, x: input.x, y: input.y, ...(input.groupId !== undefined ? { group_id: input.groupId ?? null } : {}) };
      const effects: EffectSpec[] = input.existingId
        ? [{ table: 'diagram_layouts', row_id: input.existingId, op: 'update', fields: { x: input.x, y: input.y, group_id: input.groupId ?? null } }]
        : [];
      await run('layout.set_position', payload, { effects });
    },
    async setLayoutCollapsed(input: { existingId?: string; diagramId: string; nodeId: string; collapsed: boolean }): Promise<void> {
      const payload = { diagram_id: input.diagramId, node_id: input.nodeId, collapsed: input.collapsed };
      const effects: EffectSpec[] = input.existingId
        ? [{ table: 'diagram_layouts', row_id: input.existingId, op: 'update', fields: { collapsed: input.collapsed ? 1 : 0 } }]
        : [];
      await run('layout.set_collapsed', payload, { effects });
    },
    async createGroup(input: { id?: string; diagramId: string; label: string; color?: string | null }): Promise<string> {
      const id = input.id ?? newId();
      await run('group.create', { id, diagram_id: input.diagramId, label: input.label, ...(input.color !== undefined ? { color: input.color ?? null } : {}) });
      return id;
    },
    async updateGroup(id: string, patch: { label?: string; color?: string | null }): Promise<void> {
      const payload: Record<string, unknown> = { id };
      if (patch.label !== undefined) payload['label'] = patch.label;
      if ('color' in patch) payload['color'] = patch.color ?? null;
      if (Object.keys(payload).length === 1) return;
      await run('group.update', payload);
    },
    async deleteGroup(id: string): Promise<void> {
      await run('group.delete', { id });
    },

    // --- automation & blocker rules (§9) ------------------------------------
    async createRule(input: { id?: string; trigger: 'task_completed' | 'task_created'; conditions: unknown; actions: unknown; enabled?: boolean }): Promise<string> {
      const id = input.id ?? newId();
      await run('rule.create', { id, trigger: input.trigger, conditions: input.conditions, actions: input.actions, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}) });
      return id;
    },
    async toggleRule(id: string, enabled: boolean): Promise<void> {
      await run('rule.toggle', { id, enabled });
    },
    async deleteRule(id: string): Promise<void> {
      await run('rule.delete', { id });
    },
    async createBlocker(input: { id?: string; scope: unknown; predicate: unknown; label: string; enabled?: boolean }): Promise<string> {
      const id = input.id ?? newId();
      await run('blocker.create', { id, scope: input.scope, predicate: input.predicate, label: input.label, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}) });
      return id;
    },
    async toggleBlocker(id: string, enabled: boolean): Promise<void> {
      await run('blocker.toggle', { id, enabled });
    },
    async deleteBlocker(id: string): Promise<void> {
      await run('blocker.delete', { id });
    },

    async updateSettings(patch: { day_reset_hour?: number; timezone?: string; journal_day_log?: boolean; timezone_follow_device?: boolean; reserved_hours?: ReservedHours | null; focus_factor_enabled?: boolean; weather_location?: Place | null }): Promise<void> {
      const payload: Record<string, unknown> = {};
      if (patch.day_reset_hour !== undefined) payload['day_reset_hour'] = patch.day_reset_hour;
      if (patch.timezone !== undefined) payload['timezone'] = patch.timezone;
      // Annex L. Another EXPLICIT field list — a field missing here never leaves
      // the client at all, so the toggle would do nothing anywhere.
      if (patch.journal_day_log !== undefined) payload['journal_day_log'] = patch.journal_day_log;
      if (patch.timezone_follow_device !== undefined) payload['timezone_follow_device'] = patch.timezone_follow_device;
      if (patch.reserved_hours !== undefined) payload['reserved_hours'] = patch.reserved_hours;
      if (patch.focus_factor_enabled !== undefined) payload['focus_factor_enabled'] = patch.focus_factor_enabled;
      if (patch.weather_location !== undefined) payload['weather_location'] = patch.weather_location;
      if (Object.keys(payload).length === 0) return;
      await run('settings.update', payload);
    },
    /**
     * Move the account to another timezone and record that it moved (the journal day
     * log lists it). `cause`: the device's own zone changed, or the user picked one.
     * Clocked time is stored as instants, so a running session keeps its exact length.
     */
    async changeTimezone(input: { from: string; to: string; cause: 'device' | 'manual'; at?: string }): Promise<string> {
      const id = newId();
      await run('timezone.change', { id, changed_at: input.at ?? new Date().toISOString(), from_timezone: input.from, to_timezone: input.to, cause: input.cause });
      return id;
    },
    /** First settings write for a fresh account (the server upserts on user_id). */
    async insertSettings(patch: { day_reset_hour: number; timezone: string }): Promise<void> {
      await run('settings.update', { day_reset_hour: patch.day_reset_hour, timezone: patch.timezone });
    },

    // --- review inbox (§7.13, M10) ------------------------------------------
    /** Close a review item as resolved (the user acted on it). Optimistic. */
    async resolveReviewItem(id: string): Promise<void> {
      await run('review.resolve', { id });
    },
    /** Close a review item as dismissed (the user judged it not actionable). */
    async dismissReviewItem(id: string): Promise<void> {
      await run('review.dismiss', { id });
    },
  };
}

/**
 * NOT named `Commands`: React Native's codegen babel plugin reserves that
 * export name for `codegenNativeCommands` results and throws on any other
 * module that exports it — which silently made the whole mobile app
 * un-bundlable (dev *and* prod), since @prisms/ui is in its graph.
 * `apps/mobile/test/hermes-compat.test.ts` guards the name.
 */
export type PrismsCommands = ReturnType<typeof createCommands>;
