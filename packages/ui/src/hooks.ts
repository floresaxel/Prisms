/**
 * Reactive hooks (§12.2): PowerSync reactive queries → core selectors → React.
 * No view caches derived status; it recomputes on data change (microseconds).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import {
  addDays,
  findAncestor,
  isProjectComplete,
  asEpochMillis,
  blockTaskIds,
  committedBlocksOf,
  expiredRoadmapIds,
  roadmapExpiresOn,
  buildTreeIndex,
  blockingMilestonesForTask,
  allDayDates,
  bucketDate,
  buildEdgeIndex,
  canonicalBurndown,
  canonicalCompletion,
  canonicalPractice,
  canonicalQuota,
  habitCreatedOn,
  habitStartDate,
  type QuotaValue,
  periodStart,
  habitHistory,
  minutesByDay,
  habitCountedTaskIds,
  dateRange,
  type HabitHistory,
  canonicalProgress,
  canonicalStreak,
  consumedMinutesByTask,
  decisionFacts,
  DEFAULT_PLAN_HOURS,
  loggedMinutesByProject,
  loggedTimeByDay,
  type LoggedDay,
  childrenOf,
  computeDayLog,
  computeDayLogsByDate,
  criticalPath,
  DEFAULT_JOURNAL_DAY_LOG,
  DEFAULT_TIMEZONE_FOLLOW_DEVICE,
  DEFAULT_FOCUS_FACTOR_ENABLED,
  DEFAULT_RESERVED_HOURS,
  descendantsOf,
  evaluateBlockerRules,
  expandWindows,
  habitTaskIds,
  habitTodayMinutes,
  isAsideProject,
  isCriterionSource,
  isJustified,
  isQuotaHabit,
  isTimeEntryEdited,
  isoDateToUtcMs,
  isoToEpochMillis,
  localInstant,
  MAX_PLAN_HOURS,
  mergeTable,
  minutesLeftInDay,
  minutesUntilNextBlock,
  parseLongSessionDetail,
  progressFromConsumed,
  projectAsideUntil,
  projectScores,
  rawMinutes,
  readDecisionPlan,
  resolveOpenTimeEntries,
  returningProjectIds,
  scoreKey,
  splitEntrySummaries,
  taskStatus,
  topologicalOrder,
  type AutomationRule,
  type BlockerRule,
  type BurndownValue,
  type CommittedBlock,
  type CompletionValue,
  type DayLogBreak,
  type DayLogTimezoneChange,
  type DayLogEntries,
  type DecisionBoard,
  type DecisionCriterion,
  type DecisionPlan,
  type DiagramGroup,
  type Edge,
  type EdgeIndex,
  type FactContext,
  type Habit,
  type Instant,
  type HabitCompletion,
  type IsoDate,
  type JournalEntry,
  type NotePeriod,
  type PeriodNote,
  type LongSessionDetail,
  type Node,
  type OverlayEffect,
  type Place,
  type PracticeValue,
  type BlockKind,
  type ProgressValue,
  type ProjectFacts,
  type ScoringInput,
  type ScheduleBlock,
  type SchedulableTask,
  type SchedulerDependency,
  type SchedulerInput,
  type StreakValue,
  type Tag,
  type TagAnswerValue,
  type TaskStatus,
  type TaskStep,
  type TimeEntry,
  type TreeIndex,
  type ReservedRange,
  windowsFromReserved,
} from '@prisms/core';

import { createCommands, type CommandContext, type PrismsCommands } from './powersync/commands';
import { createSqlDeletedSnapshots, listRecentlyDeleted, projectAbove, toDeletedSnapshot, type DeletedTaskItem } from './powersync/deleted-snapshots';
import { useCoreData, useJournalRead, useOverlayRead, useQueryPool, useSessionRead } from './powersync/data-provider';
import { edgeOf, perRow, timeEntryOf } from './powersync/shared-rows';
import { clearAllWarmQueryPools, rowsEqual, type WarmQueryPool, type WarmWatchState } from './powersync/warm-query-pool';
import { createSqlOverlayStore, type SqlExecutor } from './powersync/overlay-store';
import { createJournalMonthSubscriptions, type JournalMonthSubscriptions, type StreamSubscriber } from './powersync/streams';
import { type ProvenanceFields } from './provenance';
import type { AgendaPlan } from './model/agenda-plans';
import { useHoldReady } from './readiness';
import { clearSharedMemos, sharedMemo } from './shared-memo';
import { buildDayMap, type DayMap } from './day-map';
import { blocksForDay, buildItinerary, loggedMinutesByTask, type ItineraryRow } from './today-itinerary';
import { useDayOf } from './use-day';
import { groupWorklistBySchedule, type WorklistGroup } from './worklist-grouping';
import {
  toAutomationRule,
  toBlockerRule,
  toComputedAggregate,
  toDecisionBoard,
  toDecisionCriterion,
  toDecisionScore,
  toDiagramGroup,
  toDiagramLayout,
  toHabit,
  toHabitCompletion,
  toJournalEntry,
  toPeriodNote,
  toMembership,
  toNode,
  toSprint,
  toTag,
  toTagAnswer,
  toTagPlacement,
  toAgendaPlan,
  toTaskStep,
  toUserSettings,
} from './powersync/rows';

type Row = Record<string, unknown>;

const EMPTY_ROWS: readonly Row[] = Object.freeze([]);
const EMPTY_EFFECTS: readonly OverlayEffect[] = Object.freeze([]);
const WATCH_OPTS = { reportFetching: false } as const;

/** The table a simple `SELECT … FROM <table> …` reads (each hook queries one table). */
function tableFromSql(sql: string): string | null {
  const m = /\bfrom\s+([a-z_][a-z0-9_]*)/i.exec(sql);
  return m ? m[1]!.toLowerCase() : null;
}

// ── Loading-aware, stale-while-revalidate read layer (1.4 §7.15, Fix C; M12) ──
//
// v1.0's `useRows = useQuery(sql).data ?? []` discarded the loading signal, so a
// fresh login (empty replica, sync in flight) and every screen remount resolved
// empty-before-data and flashed the empty branch. M12 fixes both:
//
//   • ROWS_CACHE — the last-known MERGED rows per (sql+params), module-scoped so
//     it SURVIVES a screen unmount/remount. On a warm revisit the read returns the
//     prior rows synchronously (no cold empty frame); a full reload clears it and
//     the read re-hydrates from local SQLite.
//   • PRODUCED — the set of read-keys that have yielded ≥1 replica result this
//     session. A reactive external store (bump `producedVersion` + notify) so the
//     `isHydrated` companions re-render exactly when their table first produces —
//     without opening a second subscription per table.
//
// `isHydrated` (skeleton gating) is grounded at the SESSION level in the provider
// (hasSynced ∨ a base row already exists, §7.14) and combined here with per-read
// "produced" so a screen-local table shows a skeleton until its first result, the
// empty branch only once it is confirmed empty, and cached rows on remount.

const ROWS_CACHE = new Map<string, Row[]>();
/** The reads in `ROWS_CACHE` that name a parameter: one per task opened, so only the newest are kept. */
const PARAM_KEYS = new Set<string>();
const MAX_PARAM_KEYS = 100;
const PRODUCED = new Set<string>();
const producedListeners = new Set<() => void>();
let producedVersion = 0;

/** Record that `key` has produced a result and wake the hydration subscribers. */
function markProduced(key: string): void {
  if (PRODUCED.has(key)) return;
  PRODUCED.add(key);
  producedVersion += 1;
  for (const l of producedListeners) l();
}
function subscribeProduced(cb: () => void): () => void {
  producedListeners.add(cb);
  return () => {
    producedListeners.delete(cb);
  };
}
const getProducedVersion = (): number => producedVersion;
/** Re-render when ANY read first produces (so `isHydrated` flips reactively). */
function useProducedVersion(): void {
  useSyncExternalStore(subscribeProduced, getProducedVersion, getProducedVersion);
}

const keyOf = (sql: string, params: readonly unknown[]): string =>
  params.length ? `${sql} :: ${JSON.stringify(params)}` : sql;

/**
 * Test-only: reset the module SWR cache + hydration registry between renders in a
 * fresh test. No-op contract for production (never called by app code).
 */
export function __resetReadCacheForTests(): void {
  clearReadCaches();
}

/**
 * Clear the module-scoped SWR read cache + hydration registry on sign-out /
 * account switch (S9-F1/S8-F2). These caches are keyed only by sql+params, so
 * without this a warm read on a shared device could momentarily serve the
 * previous account's rows before the fresh replica loads. Call alongside the
 * PowerSync `disconnectAndClear()` in the app's sign-out path.
 */
export function clearReadCaches(): void {
  ROWS_CACHE.clear();
  PARAM_KEYS.clear();
  clearSharedMemos();
  // last of the rows: a read still on screen starts over here, and must find nothing kept
  clearAllWarmQueryPools();
  PRODUCED.clear();
  producedVersion += 1;
  for (const l of producedListeners) l();
}

/** Keep a read's merged rows for its next mount. */
function cacheRows(key: string, rows: Row[], hasParams: boolean): void {
  ROWS_CACHE.set(key, rows);
  if (!hasParams) return;
  PARAM_KEYS.delete(key);
  PARAM_KEYS.add(key);
  if (PARAM_KEYS.size <= MAX_PARAM_KEYS) return;
  const oldest = PARAM_KEYS.values().next().value!;
  PARAM_KEYS.delete(oldest);
  ROWS_CACHE.delete(oldest);
}

export interface RowsRead {
  /** The merged (replica + overlay) rows, or the last-known cached rows while (re)loading. */
  data: Row[];
  /** No result this mount AND nothing cached — the true cold-load window. */
  isLoading: boolean;
  /**
   * Both queries have produced a real result THIS mount, so `data` is the live
   * merged truth rather than the `ROWS_CACHE` stand-in.
   *
   * Distinct from `!isLoading`, which is already false while cached rows are on
   * screen: the cache is never invalidated, so those rows can be arbitrarily
   * stale. Any UI that renders a claim about what is ABSENT from a row (an empty
   * field, a missing relation) must gate on this — `isLoading` alone lets it
   * assert the absence from stale data and then correct itself a frame later.
   */
  isSettled: boolean;
  /** A refetch is in flight (data may be stale-but-shown). */
  isFetching: boolean;
}

/**
 * The merged read (1.3 §7.2) for SCREEN-LOCAL tables, made loading-aware and
 * remount-surviving (§7.15). The replica query is patched by the pending overlay
 * for its table — the provider's shared overlay read, sliced — so optimistic
 * writes show instantly and a rollback (overlay dropped) reverts. While the
 * replica is first loading, the
 * last-known merged rows from `ROWS_CACHE` are returned so a remount does not
 * flash empty.
 *
 * M11 (Fix A): the 9 provider-shared tables never come through here — they are
 * subscribed once in `PrismsDataProvider` and read warm. This primitive serves
 * only screen-local tables (decision_*, diagram_*, automation_rules,
 * habits/habit_completions, tags*, computed_aggregates, sync_review_items).
 */
function usePooledRows(
  pool: WarmQueryPool,
  key: string,
  sql: string,
  params: readonly unknown[],
): WarmWatchState {
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const subscribe = useCallback(
    (onChange: () => void) => pool.subscribe(key, sql, paramsRef.current, onChange),
    [pool, key, sql],
  );
  const getSnapshot = useCallback(
    () => pool.getSnapshot(key, sql, paramsRef.current),
    [pool, key, sql],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function useRowsRead(sql: string, params: readonly unknown[] = EMPTY_ROWS as readonly unknown[]): RowsRead {
  const key = keyOf(sql, params);
  const table = tableFromSql(sql);
  // The overlay and warm watch pool come from the provider — one shared overlay
  // subscription and one deduplicated, tab-switch-surviving watch per (sql, params).
  const overlay = useOverlayRead();
  const queryPool = useQueryPool();
  // `queryPool !== null` is invariant for the lifetime of a `PrismsDataProvider`
  // mount (true with a live PowerSyncDatabase, false in mock-only unit tests).
  const replicaQ = queryPool
    ? usePooledRows(queryPool, key, sql, params)
    : useQuery<Row>(sql, params as unknown[], WATCH_OPTS);
  // `undefined` while first-loading — which is not what the hook itself hands
  // back: `useQuery` returns an EMPTY ARRAY until its first result. Taken at face
  // value that placeholder read as "loaded, and empty", so a cold read merged
  // the pending overlay onto no rows, overwrote the cached rows it was supposed
  // to fall back on, and reported the table as produced before anything had been
  // read. A table that has not been read yet is not an empty table.
  const replica = replicaQ.isLoading ? undefined : replicaQ.data;
  const effects = (table === null ? undefined : overlay.byTable.get(table)) ?? EMPTY_EFFECTS;
  const produced = replica !== undefined;
  const hasParams = params.length > 0;

  const data = useMemo(() => {
    if (!produced || replica === undefined) return ROWS_CACHE.get(key) ?? (EMPTY_ROWS as Row[]);
    const merged = effects.length === 0 ? replica : (mergeTable(replica, effects) as Row[]);
    const prev = ROWS_CACHE.get(key);
    if (prev !== undefined && rowsEqual(prev, merged)) return prev;
    cacheRows(key, merged, hasParams);
    return merged;
  }, [produced, replica, effects, key, hasParams]);

  // Flip the reactive hydration signal AFTER commit (never setState-during-render).
  // No screen gates on a read with parameters, and each new key wakes every one that gates.
  useEffect(() => {
    if (produced && !hasParams) markProduced(key);
  }, [produced, key, hasParams]);

  const isLoading = !produced && !ROWS_CACHE.has(key);
  useHoldReady(isLoading);

  return {
    data,
    isLoading,
    // The OVERLAY has to have produced too: a pending write patches fields onto
    // the canonical row, so a replica-only read can still be missing a value the
    // user has already set on this device.
    isSettled: produced && !overlay.isLoading,
    isFetching: replicaQ.isFetching || overlay.isFetching,
  };
}

/** Data-only screen-local read (existing call sites), now remount-surviving. */
const useRows = (sql: string, params?: readonly unknown[]): Row[] => useRowsRead(sql, params).data;

/**
 * Session-level hydration (§7.14/§7.15): the provider has produced a first base
 * result AND either PowerSync's first sync completed OR a base row already exists
 * locally. Screens gate provider-backed empty branches on this — empty renders
 * only when `isHydrated && length === 0`, a skeleton otherwise.
 */
export function useIsHydrated(): boolean {
  return useSessionRead().isHydrated;
}

/**
 * Screen-local hydration: session-hydrated AND the given screen-local read has
 * produced ≥1 result this session. A table that has never loaded (first visit,
 * still loading) is NOT hydrated → skeleton; once it produces (even empty) the
 * screen may show its confirmed-empty branch. Survives remount (PRODUCED is
 * module-scoped), so a tab-away-and-back is instantly hydrated.
 */
function useScreenLocalHydrated(sql: string): boolean {
  const session = useSessionRead().isHydrated;
  useProducedVersion();
  return session && PRODUCED.has(sql);
}

// Primary screen-local reads whose hydration a screen gates its empty branch on.
// Extracted so the data hook and its `…Hydrated` companion key on the SAME sql
// string (a drift between the two would leave the screen stuck on a skeleton).
const Q_HABITS = 'SELECT * FROM habits WHERE deleted_at IS NULL';
const Q_HABIT_COMPLETIONS = 'SELECT * FROM habit_completions WHERE deleted_at IS NULL';
const Q_DECISION_BOARDS = 'SELECT * FROM decision_boards WHERE deleted_at IS NULL';
const Q_RULES = 'SELECT * FROM automation_rules WHERE deleted_at IS NULL';
const Q_REVIEW = 'SELECT * FROM sync_review_items';

/** Habits list hydration (§7.15) — gate the "No habits yet" empty branch + vision `<select>`. */
export const useHabitsHydrated = (): boolean => useScreenLocalHydrated(Q_HABITS);
/** Decision-board list hydration — gate the "No boards yet" empty branch. */
export const useDecisionsHydrated = (): boolean => useScreenLocalHydrated(Q_DECISION_BOARDS);
/** Automation-rule list hydration — gate the "No automation rules yet" empty branch. */
export const useRulesHydrated = (): boolean => useScreenLocalHydrated(Q_RULES);
/** Review-inbox hydration — gate the "Nothing to review" empty branch. */
export const useReviewInboxHydrated = (): boolean => useScreenLocalHydrated(Q_REVIEW);

/** Live tree of non-deleted nodes — served warm from the session read layer (§7.14). */
export function useNodeTree(): TreeIndex {
  return useCoreData().tree;
}
/**
 * Ids of every archived roadmap and every node under it, and of everything under a project set
 * aside (graph/archive.ts). They are left out
 * of `useNodeTree` and every list built on it; the archive views read them here.
 */
export function useArchivedNodeIds(): ReadonlySet<string> {
  return useCoreData().archived;
}

/**
 * Every live node, the archived ones included — for the few views that show the
 * archive (Plan › Roadmap, Projects › Archived, Tasks › Archived). Everything else
 * reads `useNodeTree`. The same object as it while nothing is archived.
 */
export function useFullNodeTree(): TreeIndex {
  const { tree, archived, rows } = useCoreData();
  return useMemo(() => (archived.size === 0 ? tree : fullTreeOf(rows.nodes)), [tree, archived, rows.nodes]);
}
const fullTreeOf = sharedMemo((nodeRows: readonly Row[]) => buildTreeIndex(nodeRows.map(toNode)));

/**
 * Every live dependency edge (predecessor → successor), warm from the session
 * read layer. For screens that read the dependency graph as a whole rather than
 * one diagram of it (Plan › Roadmap rolls them up to "project waits on project").
 */
export function useDependencyEdges(): Edge[] {
  const edgeRows = useCoreData().rows.edges;
  return useMemo(() => edgesOf(edgeRows), [edgeRows]);
}
const edgesOf = sharedMemo((edgeRows: readonly Row[]): Edge[] => edgeRows.map(edgeOf));

/**
 * The full FactContext used by status + blocker evaluation. Served warm from the
 * `PrismsDataProvider` (§7.14, Fix A): built once per session over the 9 shared
 * subscriptions, not re-derived on navigation or the 1s `now` tick.
 */
export function useFactContext(): FactContext {
  return useCoreData().factContext;
}

export interface WorklistItem {
  task: Node;
  status: TaskStatus;
  /** Open time-entry id when running. */
  openEntryId?: string;
  /** Time consumed vs. estimate (§7.2 progress bar). */
  progress: ProgressValue;
  /** estimate − consumed minutes (null without an estimate); negative when over. */
  minutesLeftInTask: number | null;
  /** True when the task has ≥1 committed block (Phase 3 grouping/association). */
  scheduled: boolean;
  /** The committed block to auto-associate a completion with (null = none/unscheduled). */
  committedBlockId: string | null;
  /**
   * Labels of in-scope blocker rules that evaluated `unknown` (e.g. weather
   * unverified, §10.3) — advisory only: the task is still actionable, the UI
   * just surfaces a "weather unverified" badge. Never gates a command.
   */
  unverified: string[];
}

/** The committed block to default a completion to: covering now, else most recent, else earliest. */
function pickCommittedBlock(blocks: readonly ScheduleBlock[], now: Instant): string | null {
  if (blocks.length === 0) return null;
  const covering = blocks.find(
    (b) => isoToEpochMillis(b.starts_at) <= now && now <= isoToEpochMillis(b.ends_at),
  );
  if (covering) return covering.id;
  const sorted = [...blocks].sort((a, b) => isoToEpochMillis(a.starts_at) - isoToEpochMillis(b.starts_at));
  const lastPast = [...sorted].reverse().find((b) => isoToEpochMillis(b.starts_at) <= now);
  return (lastPast ?? sorted[0]!).id;
}

/**
 * The "available items" worklist (§1.2): tasks the user can act on now —
 * available, prioritized, scheduled, or ongoing (not done, not blocked),
 * ordered ongoing-first then by status precedence. Each item carries its
 * progress (§7.2) and time-left-in-task indicator.
 */
export function useWorklist(now: Instant): WorklistItem[] {
  const { factContext: ctx, mappedScheduleBlocks, mappedTimeEntries, consumedByTask } = useCoreData();
  return useMemo(
    () => worklistOf(ctx, mappedScheduleBlocks, mappedTimeEntries, consumedByTask, now),
    [ctx, mappedScheduleBlocks, mappedTimeEntries, consumedByTask, now],
  );
}
const STATUS_RANK: Record<TaskStatus, number> = { ongoing: 0, scheduled: 1, prioritized: 2, available: 3, blocked: 4, done: 5 };
const worklistOf = sharedMemo(
  (ctx: FactContext, scheduleBlocks: readonly ScheduleBlock[], timeEntries: readonly TimeEntry[], consumedByTask: ReadonlyMap<string, number>, now: Instant): WorklistItem[] => {
    // while a timer runs, its session so far counts as logged (and every task's
    // split shares see it), so a task you are clocked into reads as started.
    // Otherwise the provider's per-task minutes (one split pass) serve as they are.
    const liveNow = timeEntries.some((e) => e.ended_at === null && e.deleted_at === null) ? now : undefined;
    const liveConsumed = liveNow === undefined ? consumedByTask : consumedMinutesByTask(timeEntries, liveNow);
    const blocksByTask = new Map<string, ScheduleBlock[]>();
    for (const b of scheduleBlocks) {
      if (b.status !== 'committed') continue;
      // (focus time is the block of every task pooled in it)
      for (const taskId of blockTaskIds(b)) {
        const list = blocksByTask.get(taskId);
        if (list) list.push(b);
        else blocksByTask.set(taskId, [b]);
      }
    }
    const items: WorklistItem[] = [];
    for (const node of ctx.tree.byId.values()) {
      if (node.node_type !== 'task') continue;
      const status = taskStatus(node, ctx, now);
      if (status === 'done' || status === 'blocked') continue;
      const open = ctx.openEntryFor(node.id);
      const taskBlocks = blocksByTask.get(node.id) ?? [];
      const consumed = consumedByTask.get(node.id) ?? 0;
      // advisory: in-scope blocker rules that returned `unknown` (e.g. weather
      // unverified, §10.3). The task is not blocked — this only drives a badge.
      const unverified = evaluateBlockerRules(node, ctx, now).unverified.map((r) => r.label);
      items.push({
        task: node,
        status,
        openEntryId: open?.id,
        progress: progressFromConsumed(liveConsumed.get(node.id) ?? 0, node.estimate_minutes),
        minutesLeftInTask: node.estimate_minutes === null ? null : node.estimate_minutes - consumed,
        scheduled: taskBlocks.length > 0,
        committedBlockId: pickCommittedBlock(taskBlocks, now),
        unverified,
      });
    }
    return items.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || (a.task.title < b.task.title ? -1 : 1));
  },
);

export interface TimeBlockOption {
  id: string;
  title: string;
  startsAt: Instant;
  endsAt: Instant;
  /** An all-day item: it has no length of its own to add up. */
  allDay: boolean;
}

/** Committed blocks bucketed to the current day — options for the "which block?" picker (Phase 3). */
export function useTimeBlocksForDay(now: Instant): TimeBlockOption[] {
  const { factContext: ctx, mappedScheduleBlocks } = useCoreData();
  return useMemo(() => {
    const today = bucketDate(now, ctx.dayResetHour, ctx.timezone);
    return mappedScheduleBlocks
      .filter(
        (b) =>
          b.status === 'committed' &&
          (b.task_id !== null || b.focus_tasks !== null) &&
          (b.all_day
            ? allDayDates(isoToEpochMillis(b.starts_at), isoToEpochMillis(b.ends_at), ctx.timezone).includes(today)
            : bucketDate(isoToEpochMillis(b.starts_at), ctx.dayResetHour, ctx.timezone) === today),
      )
      .map((b) => ({
        id: b.id,
        title: (b.task_id ? ctx.tree.byId.get(b.task_id)?.title : b.title) ?? 'Block',
        startsAt: isoToEpochMillis(b.starts_at),
        endsAt: isoToEpochMillis(b.ends_at),
        allDay: b.all_day,
      }))
      .sort((a, b) => a.startsAt - b.startsAt);
  }, [mappedScheduleBlocks, ctx, now]);
}

/** The worklist grouped by scheduled vs unscheduled (Phase 4a). */
export function useGroupedWorklist(now: Instant): WorklistGroup[] {
  const items = useWorklist(now);
  return useMemo(() => groupWorklistBySchedule(items), [items]);
}

export interface BlockedTask {
  task: Node;
  /** Labels of blocker rules that evaluated `true` — why it is blocked. */
  blockedBy: string[];
  /** Labels of in-scope rules that evaluated `unknown` (weather unverified, §10.3). */
  unverified: string[];
}

/**
 * Blocked tasks (§8, §10.3) — kept OUT of `useWorklist` (which only lists
 * actionable items) so the UI can surface them separately with a `force`
 * clock-in affordance. Forcing a clock-in opens a time entry, which makes the
 * task `ongoing` (ongoing wins precedence over blocked), so it then leaves this
 * list and appears as the running timer.
 */
export function useBlockedTasks(now: Instant): BlockedTask[] {
  const ctx = useFactContext();
  return useMemo(() => blockedTasksOf(ctx, now), [ctx, now]);
}
const blockedTasksOf = sharedMemo((ctx: FactContext, now: Instant): BlockedTask[] => {
  const out: BlockedTask[] = [];
  for (const node of ctx.tree.byId.values()) {
    if (node.node_type !== 'task' || node.completed_at !== null) continue;
    if (taskStatus(node, ctx, now) !== 'blocked') continue;
    const ev = evaluateBlockerRules(node, ctx, now);
    const ms = blockingMilestonesForTask(node, ctx.tree, ctx.edgeIndex).map((m) => `Milestone: ${m.name || 'Untitled'}`);
    out.push({ task: node, blockedBy: [...ms, ...ev.blockedBy.map((r) => r.label)], unverified: ev.unverified.map((r) => r.label) });
  }
  return out.sort((a, b) => (a.task.title < b.task.title ? -1 : a.task.title > b.task.title ? 1 : a.task.id < b.task.id ? -1 : 1));
});

/**
 * A task's checklist steps (W3/D4), ordered by sort_order then id. Screen-local
 * overlay-merged read: `mergeTable` appends optimistic inserts regardless of the
 * SQL filter, so re-filter by task_id + live here (the journal precedent).
 */
export function useTaskSteps(taskId: string): TaskStep[] {
  const rows = useRows('SELECT * FROM task_steps WHERE task_id = ? AND deleted_at IS NULL', [taskId]);
  return useMemo(
    () =>
      rows
        .map(toTaskStep)
        .filter((s) => s.task_id === taskId && s.deleted_at === null)
        .sort((a, b) => (a.sort_order < b.sort_order ? -1 : a.sort_order > b.sort_order ? 1 : a.id < b.id ? -1 : 1)),
    [rows, taskId],
  );
}

/**
 * Time logged against one task vs. its estimate (the task-details hours budget),
 * whatever the task's status — done and blocked tasks included, which the
 * worklist's per-item progress leaves out. Reads the user's FULL entry list, as
 * `canonicalProgress` requires (split-focus shares depend on what else ran).
 * Null while the task is not in the local tree.
 *
 * With `now`, a session running on the task counts up to `now` (a ticking
 * clock keeps it live); otherwise only closed sessions count.
 */
export function useTaskProgress(taskId: string | null, now?: Instant): ProgressValue | null {
  const { factContext: ctx, mappedTimeEntries, consumedByTask } = useCoreData();
  // the clock matters only while this task has a session running: a stopped
  // task's value stays put instead of recomputing every tick
  const running = taskId !== null && mappedTimeEntries.some((e) => e.task_id === taskId && e.ended_at === null && e.deleted_at === null);
  const liveNow = running ? now : undefined;
  return useMemo(() => {
    const task = taskId === null ? undefined : ctx.tree.byId.get(taskId);
    if (!task) return null;
    // running: split again with the clock; stopped: the provider's precomputed minutes
    if (liveNow !== undefined) return canonicalProgress(task, mappedTimeEntries, liveNow);
    return progressFromConsumed(consumedByTask.get(task.id) ?? 0, task.estimate_minutes);
  }, [ctx, mappedTimeEntries, consumedByTask, taskId, liveNow]);
}

/** One session of a task (task details › time log), with its split-focus & edit summary. */
export type TaskTimeEntry = TimeEntry & {
  /** Split-credited minutes BEFORE focus_factor; null while running. */
  readonly loggedMinutes: number | null;
  /** Counted minutes AFTER focus_factor (`loggedMinutes * (focus_factor ?? 1.0)`); null while running. */
  readonly countedMinutes: number | null;
  /** True when any portion of this closed session overlapped another task. */
  readonly split: boolean;
  /** True when start or end was manually edited from its original recorded instant. */
  readonly edited: boolean;
};

/**
 * One task's own sessions (task details › time log), newest start first: the
 * running one included, deleted ones left out. Split shares are computed across
 * the user's FULL entry list so overlapping portions divide across concurrent
 * tasks. Overlay-merged, so an edit or a delete shows before the server has it.
 */
export function useTaskTimeEntries(taskId: string): TaskTimeEntry[] {
  const { mappedTimeEntries } = useCoreData();
  return useMemo(() => {
    const all = mappedTimeEntries;
    const summary = entrySummarizer(all);
    return all
      .filter((e) => e.task_id === taskId && e.deleted_at === null)
      .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at) || (a.id < b.id ? -1 : 1))
      .map(summary);
  }, [mappedTimeEntries, taskId]);
}

/** An entry with its split-focus & edit summary; shares come from `all`, the user's full list. */
function entrySummarizer(all: readonly TimeEntry[]): (e: TimeEntry) => TaskTimeEntry {
  const splitStats = splitEntrySummaries(all);
  return (e) => {
    const edited = isTimeEntryEdited(e);
    if (e.ended_at === null) return { ...e, loggedMinutes: null, countedMinutes: null, split: false, edited };
    const stat = splitStats.get(e.id);
    const logged = stat?.minutes ?? rawMinutes(e);
    const counted = stat?.effectiveMinutes ?? logged * (e.focus_factor ?? 1.0);
    return { ...e, loggedMinutes: logged, countedMinutes: counted, split: stat?.split ?? false, edited };
  };
}

/** One session as Review › Timeline draws it: the entry, and what its track is called. */
export type TimelineSession = TaskTimeEntry & {
  readonly taskTitle: string;
  /** The nearest project above the task, if it has one. */
  readonly projectTitle: string | null;
  /** The vision it rolls up to (its colour), if it has one. */
  readonly visionId: string | null;
};

/**
 * Every session that touches [fromMs, toMs), oldest start first: running ones
 * included, deleted ones left out, and those of a deleted task too (they count
 * nowhere, as in the day log). A session that runs into the range from before it,
 * or out of it, comes whole. Overlay-merged, so an edit shows before the server has it.
 */
export function useTimelineSessions(fromMs: number, toMs: number): TimelineSession[] {
  const { mappedTimeEntries, tree } = useCoreData();
  return useMemo(() => {
    const summary = entrySummarizer(mappedTimeEntries);
    const out: TimelineSession[] = [];
    for (const e of mappedTimeEntries) {
      if (e.deleted_at !== null) continue;
      const start = isoToEpochMillis(e.started_at);
      if (start >= toMs || (e.ended_at !== null && start < fromMs && isoToEpochMillis(e.ended_at) <= fromMs)) continue;
      const task = tree.byId.get(e.task_id);
      if (!task) continue;
      out.push({
        ...summary(e),
        taskTitle: task.title,
        projectTitle: findAncestor(tree, task.id, (a) => a.node_type === 'project')?.title ?? null,
        visionId: findAncestor(tree, task.id, (a) => a.node_type === 'vision')?.id ?? null,
      });
    }
    return out.sort((a, b) => isoToEpochMillis(a.started_at) - isoToEpochMillis(b.started_at) || (a.id < b.id ? -1 : 1));
  }, [mappedTimeEntries, tree, fromMs, toMs]);
}

/**
 * Minutes logged inside each project — the sum of what `useTaskProgress` reports
 * for every task under it (milestones' tasks and finished ones included). A
 * project with nothing logged has no entry. Reads the user's FULL entry list
 * (split-focus shares depend on what else ran) and updates as time is logged.
 * When `now` is passed, running timers are counted up to `now` (matching
 * `useLoggedTimeByDay`).
 */
/** Minutes logged per task, split-focus shares respected (finished sessions; a running one is not counted yet). */
export function useTaskLoggedMinutes(): ReadonlyMap<string, number> {
  return useCoreData().consumedByTask;
}

export function useProjectLoggedMinutes(now?: Instant): ReadonlyMap<string, number> {
  const { factContext: ctx, mappedTimeEntries } = useCoreData();
  return useMemo(() => projectMinutesOf(ctx, mappedTimeEntries, now), [ctx, mappedTimeEntries, now]);
}
const projectMinutesOf = sharedMemo((ctx: FactContext, entries: readonly TimeEntry[], now: Instant | undefined): ReadonlyMap<string, number> => loggedMinutesByProject(ctx.tree, entries, now));

/**
 * Time logged per day, and per project within each day, newest day first
 * (`loggedTimeByDay`): split-focus shares respected, an entry on the day it
 * started (after the reset hour), and running timers counted up to `now` so the
 * Dashboard counter moves while you work. `today` is the current day's bucket.
 */
export function useLoggedTimeByDay(now: Instant): { today: IsoDate; days: LoggedDay[] } {
  const { factContext: ctx, mappedTimeEntries } = useCoreData();
  return useMemo(() => timeByDayOf(ctx, mappedTimeEntries, now), [ctx, mappedTimeEntries, now]);
}
const timeByDayOf = sharedMemo((ctx: FactContext, entries: readonly TimeEntry[], now: Instant): { today: IsoDate; days: LoggedDay[] } => ({
  today: bucketDate(now, ctx.dayResetHour, ctx.timezone),
  days: loggedTimeByDay(ctx.tree, entries, { dayResetHour: ctx.dayResetHour, timezone: ctx.timezone }, now),
}));

export interface ProjectTasksGroup {
  project: Node;
  tasks: { task: Node; status: TaskStatus; blockedBy: string[] }[];
}

/**
 * All non-done tasks grouped by their ancestor PROJECT (W4/D6 "By project"): the
 * Tasks view mirrors the tree, so a task under a milestone rolls up to its
 * project. Habit-parentless tasks (no project) are omitted here — they surface in
 * the By-status view. Groups + tasks are in tree (sort_order) order.
 */
export function useTasksByProject(now: Instant): ProjectTasksGroup[] {
  const ctx = useFactContext();
  return useMemo(() => tasksByProjectOf(ctx, now), [ctx, now]);
}
const isProject = (n: Node): boolean => n.node_type === 'project';
const cmpText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const tasksByProjectOf = sharedMemo((ctx: FactContext, now: Instant): ProjectTasksGroup[] => {
  const byProject = new Map<string, { task: Node; status: TaskStatus; blockedBy: string[] }[]>();
  for (const node of ctx.tree.byId.values()) {
    if (node.node_type !== 'task' || node.deleted_at !== null || node.completed_at !== null) continue;
    const project = projectAbove(ctx.tree, node);
    if (!project) continue;
    const status = taskStatus(node, ctx, now);
    const blockedBy = status === 'blocked' ? evaluateBlockerRules(node, ctx, now).blockedBy.map((r) => r.label) : [];
    const list = byProject.get(project.id) ?? [];
    list.push({ task: node, status, blockedBy });
    byProject.set(project.id, list);
  }
  const projects = [...byProject.keys()].map((id) => ctx.tree.byId.get(id)!);
  projects.sort((a, b) => cmpText(a.sort_order, b.sort_order) || cmpText(a.id, b.id));
  return projects.map((project) => ({
    project,
    tasks: byProject.get(project.id)!.sort((x, y) => cmpText(x.task.sort_order, y.task.sort_order) || cmpText(x.task.id, y.task.id)),
  }));
});

/**
 * All live task_steps grouped by task_id (W4) — ONE overlay-merged subscription
 * for the whole Tasks view, so each task row reads its steps (count + list) from
 * the map without a per-row watch. Steps within a task are in sort_order.
 */
export function useTaskStepsByTask(): Map<string, TaskStep[]> {
  const rows = useRows('SELECT * FROM task_steps WHERE deleted_at IS NULL');
  return useMemo(() => stepsByTaskOf(rows), [rows]);
}
const stepOf = perRow(toTaskStep);
const stepsByTaskOf = sharedMemo((rows: readonly Row[]): Map<string, TaskStep[]> => {
  const m = new Map<string, TaskStep[]>();
  for (const r of rows) {
    const s = stepOf(r);
    if (s.deleted_at !== null) continue; // an overlay delete drops the row
    const list = m.get(s.task_id);
    if (list) list.push(s);
    else m.set(s.task_id, [s]);
  }
  for (const list of m.values()) list.sort((a, b) => cmpText(a.sort_order, b.sort_order) || cmpText(a.id, b.id));
  return m;
});

export interface HabitTasksView {
  habit: Habit;
  /** The habit's actionable (not done/blocked) recurring task instances. */
  tasks: WorklistItem[];
}

/** Each habit's recurring task instances (nodes.habit_id) as actionable items (Phase 4a). */
export function useHabitTasks(now: Instant): HabitTasksView[] {
  const items = useWorklist(now);
  const habitRows = useRows(Q_HABITS);
  return useMemo(() => {
    const byHabit = new Map<string, WorklistItem[]>();
    for (const item of items) {
      if (item.task.habit_id === null) continue;
      const list = byHabit.get(item.task.habit_id);
      if (list) list.push(item);
      else byHabit.set(item.task.habit_id, [item]);
    }
    return habitRows
      .map(toHabit)
      .map((habit) => ({ habit, tasks: byHabit.get(habit.id) ?? [] }))
      .filter((v) => v.tasks.length > 0)
      .sort((a, b) => (a.habit.title < b.habit.title ? -1 : a.habit.title > b.habit.title ? 1 : 0));
  }, [items, habitRows]);
}

export interface RunningTimer {
  entry: TimeEntry;
  /** The task being timed (undefined only on a transiently inconsistent set). */
  task: Node | undefined;
  /** Live elapsed milliseconds since clock-in. */
  elapsedMs: number;
}

export interface RunningTimers {
  /** Every running timer, earliest clock-in first (≤ MAX_OPEN_TIMERS, I5). */
  timers: RunningTimer[];
  /** How many ways time is being split right now (1 = no split, 0 = none running). */
  splitWays: number;
}

/**
 * Every running timer (split focus, I5: one per task, ≤ MAX_OPEN_TIMERS). A
 * transiently inconsistent set (offline double clock-in, §7.4) is shown as the
 * server's merge will leave it — `resolveOpenTimeEntries` — so the UI never
 * shows a timer that is about to be closed.
 */
export function useRunningTimers(now: Instant): RunningTimers {
  const { mappedTimeEntries, tree } = useCoreData();
  const open = useMemo(
    () => mappedTimeEntries.filter((e) => e.ended_at === null && e.deleted_at === null),
    [mappedTimeEntries],
  );
  return useMemo(() => {
    const res = resolveOpenTimeEntries(open);
    const kept = res ? open.filter((e) => res.keepOpenIds.includes(e.id)) : open;
    const timers = kept
      .sort((a, b) => (a.started_at < b.started_at ? -1 : a.started_at > b.started_at ? 1 : a.id < b.id ? -1 : 1))
      .map((entry) => ({
        entry,
        task: tree.byId.get(entry.task_id),
        elapsedMs: Math.max(0, now - isoToEpochMillis(entry.started_at)),
      }));
    return { timers, splitWays: timers.length };
  }, [open, tree, now]);
}

/**
 * The most recently started running timer — the one a single-timer surface
 * (the topbar pill, the phone's run card) leads with. See `useRunningTimers`
 * for all of them.
 */
export function useRunningTimer(now: Instant): RunningTimer | null {
  const { timers } = useRunningTimers(now);
  return timers.at(-1) ?? null;
}

/** Activity inbox (§1.2): parentless `activity` items awaiting promotion. */
export function useActivityInbox(): Node[] {
  const { rows } = useCoreData();
  return useMemo(() => activityInboxOf(rows.nodes), [rows.nodes]);
}
const activityInboxOf = sharedMemo((nodeRows: readonly Row[]): Node[] =>
  nodeRows
    // Filter raw rows first so non-activity/deleted/completed nodes skip toNode + JSON.parse.
    // An optimistic activity.promote flips node_type 'activity'→'task' in the overlay.
    .filter((r) => r['node_type'] === 'activity' && r['deleted_at'] == null && r['completed_at'] == null)
    .map(toNode)
    .sort((a, b) => (a.sort_order < b.sort_order ? -1 : a.sort_order > b.sort_order ? 1 : a.id < b.id ? -1 : 1)),
);

export interface PromoteTarget {
  id: string;
  title: string;
  type: 'project' | 'milestone';
}

/**
 * Valid parents for a promoted activity (I1: a task's parent is a project or milestone).
 * A complete project (every task done, not reopened — isProjectComplete) is left
 * out, with its milestones, so nothing new is assigned to it. `keepId` keeps one
 * target in anyway: the parent a task already has, so its picker still names it.
 */
export function usePromoteTargets(keepId?: string | null): PromoteTarget[] {
  const tree = useNodeTree();
  return useMemo(() => promoteTargetsOf(tree, keepId), [tree, keepId]);
}
const promoteTargetsOf = sharedMemo((tree: TreeIndex, keepId: string | null | undefined): PromoteTarget[] => {
  const complete = new Map<string, boolean>();
  const isComplete = (projectId: string) => {
    let c = complete.get(projectId);
    if (c === undefined) complete.set(projectId, (c = isProjectComplete(tree, projectId)));
    return c;
  };
  const out: PromoteTarget[] = [];
  for (const n of tree.byId.values()) {
    if (n.node_type !== 'project' && n.node_type !== 'milestone') continue;
    const project = n.node_type === 'project' ? n : findAncestor(tree, n.id, isProject);
    // nor to a project set aside: a task added there would vanish from the lists at once
    if (n.id !== keepId && project && (isComplete(project.id) || isAsideProject(project))) continue;
    out.push({ id: n.id, title: n.title, type: n.node_type });
  }
  return out.sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1));
});

/** Minutes left until the next day-reset (§7.2), using the user's settings. */
export function useDayTimeLeft(now: Instant): number {
  const ctx = useFactContext();
  return useMemo(() => minutesLeftInDay(now, { day_reset_hour: ctx.dayResetHour, timezone: ctx.timezone }), [ctx, now]);
}

/** Minutes until the next committed block starts (§7.2 time-left trio); null when none ahead. */
export function useNextBlockMinutes(now: Instant, taskId?: string): number | null {
  const { mappedScheduleBlocks } = useCoreData();
  return useMemo(() => minutesUntilNextBlock(mappedScheduleBlocks, now, taskId), [mappedScheduleBlocks, now, taskId]);
}

/** A task pooled in a focus session. */
export interface FocusTask {
  id: string;
  title: string;
  done: boolean;
}

export interface AgendaBlock {
  id: string;
  taskId: string | null;
  blockKind: BlockKind;
  title: string;
  note: string;
  blocksOthers: boolean;
  plannedMinutes: number | null;
  /** An all-day item: shown in the day's header row, never busy time (0027). */
  allDay: boolean;
  /** A timeblock's picked colour, a vision palette id (blockHexOf reads it). */
  color?: string | null;
  /** Focus time: the tasks it holds, in order (a deleted one is left out). Null or absent: not focus time. */
  focusTasks?: readonly FocusTask[] | null;
  /** Where an event is. A task's place is the task's own (taskPlaceOf). */
  place?: Place | null;
  startsAt: Instant;
  endsAt: Instant;
  status: 'committed' | 'suggested';
  /** anchor_type != 'none' (I7): immovable, shows a lock glyph. */
  anchored: boolean;
  /** §12.2: ancestry reaches no vision/habit → render dark grey (non-task timeblocks are always justified). */
  justified: boolean;
  /** Its task is completed. null or absent: no task here to complete (a timeblock, a break, a task that is gone). */
  done?: boolean | null;
  /** When it was put on the calendar; null for one made a moment ago, that the store has no time for yet. */
  madeAt?: number | null;
  suggestionReason: string | null;
  /** §7.5: a newer batch superseded this suggestion — stale, reflected in the UI. */
  superseded: boolean;
  /** §7.8 provenance for the "why is this here?" affordance (scheduler/user/…). */
  provenance: ProvenanceFields;
}

export interface AgendaEntry {
  id: string;
  taskId: string;
  title: string;
  startsAt: Instant;
  endsAt: Instant;
  /** Focus multiple applied to counted time (null = 1.0). */
  focusFactor?: number | null;
  /** True when any portion of this session overlapped another task. */
  split?: boolean;
  /** True when start or end was manually edited from its original recorded instant. */
  edited?: boolean;
}

export interface TodoTask {
  task: Node;
  schedulable: SchedulableTask;
}

export interface AgendaTask extends TodoTask {
  /** False when the task carries no estimate of its own — `schedulable.estimateMinutes` is then `DEFAULT_DRAG_MINUTES`. */
  estimated: boolean;
  /** A committed block already exists for it. */
  scheduled: boolean;
  /**
   * `activity` = captured into the Inbox and not yet promoted (§1.2): no parent,
   * so no vision. It is still listed and still schedulable — a block on one is
   * accepted and simply renders unjustified (the agenda's grey "No vision"
   * state) until it is promoted under a project.
   */
  kind: 'task' | 'activity';
}

export interface Agenda {
  /** SchedulerInput (greedy) for `validWindowsFor` drag hints (§10). */
  input: SchedulerInput;
  tasksById: ReadonlyMap<string, SchedulableTask>;
  /** Committed + suggested blocks to render in the calendar. */
  blocks: AgendaBlock[];
  /** Past `time_entries` as the historical event layer (§12.2). */
  entries: AgendaEntry[];
  /**
   * Tasks not yet placed — the to-do side panel. Includes tasks with no estimate
   * of their own (they carry `DEFAULT_DRAG_MINUTES`); requiring an estimate hid
   * every task the web app itself creates.
   */
  todo: AgendaTask[];
  /**
   * EVERY live, not-done task AND Inbox activity — the Agenda's "All tasks"
   * list. Unlike `todo` this keeps already-scheduled ones. Anything with no
   * estimate carries `DEFAULT_DRAG_MINUTES` so it is still draggable onto the
   * week; the drop creates a block of that length.
   */
  allTasks: AgendaTask[];
}

/** Assumed block length when dragging a task that has no estimate of its own. */
export const DEFAULT_DRAG_MINUTES = 30;

const committedOf = sharedMemo((scheduleBlocks: readonly ScheduleBlock[]): CommittedBlock[] =>
  scheduleBlocks
    // an all-day item is a day's marker, not busy time
    .filter((b) => b.status === 'committed' && !b.all_day)
    .flatMap((b) =>
      committedBlocksOf(
        {
          id: b.id,
          startsAt: isoToEpochMillis(b.starts_at),
          endsAt: isoToEpochMillis(b.ends_at),
          anchored: b.anchor_type !== 'none',
          blocksOthers: b.blocks_others,
        },
        b,
      ),
    ),
);

const agendaBlocksOf = sharedMemo((tree: TreeIndex, scheduleBlocks: readonly ScheduleBlock[], legacyBreaks: readonly DayLogBreak[]): AgendaBlock[] => {
  const out: AgendaBlock[] = scheduleBlocks.map((b) => {
    const kind: BlockKind = b.block_kind ?? (b.task_id ? 'task' : 'timeblock');
    const task = b.task_id ? tree.byId.get(b.task_id) : undefined;
    return {
      id: b.id,
      taskId: b.task_id,
      blockKind: kind,
      title:
        kind === 'task'
          ? (task?.title ?? 'Task')
          : kind === 'break'
            ? (b.title ?? 'Break')
            : (b.title ?? 'Timeblock'),
      note: b.note ?? '',
      blocksOthers: b.blocks_others,
      plannedMinutes: b.planned_minutes,
      allDay: b.all_day,
      color: b.color,
      focusTasks:
        kind === 'timeblock' && b.focus_tasks !== null
          ? b.focus_tasks.flatMap((id) => {
              const t = tree.byId.get(id);
              return t ? [{ id, title: t.title, done: t.completed_at !== null }] : [];
            })
          : null,
      place: b.place,
      startsAt: isoToEpochMillis(b.starts_at),
      endsAt: isoToEpochMillis(b.ends_at),
      status: b.status,
      anchored: b.anchor_type !== 'none',
      justified: kind === 'task' && b.task_id !== null ? isJustified(tree, b.task_id) : true,
      done: kind === 'task' && task ? task.completed_at !== null : null,
      madeAt: b.created_at ? Date.parse(b.created_at) || null : null,
      suggestionReason: b.suggestion_reason,
      superseded: b.superseded_at !== null,
      provenance: {
        source_kind: b.source_kind,
        source_id: b.source_id,
        source_detail: b.source_detail,
        created_by_command_id: b.created_by_command_id,
        last_modified_by_command_id: b.last_modified_by_command_id,
      },
    };
  });

  // Surface pre-0024 legacy breaks on Agenda too (deduplicated against unified schedule_blocks).
  if (legacyBreaks.length > 0) {
    const blockIds = new Set(out.map((b) => b.id));
    for (const br of legacyBreaks) {
      if (br.deleted_at !== null || blockIds.has(br.id)) continue;
      const startMs = isoToEpochMillis(br.started_at);
      const rawEndMs = isoToEpochMillis(br.ended_at);
      out.push({
        id: br.id,
        taskId: null,
        blockKind: 'break',
        title: 'Break',
        note: '',
        blocksOthers: false,
        plannedMinutes: br.planned_minutes,
        allDay: false,
        startsAt: startMs,
        endsAt: rawEndMs > startMs ? rawEndMs : asEpochMillis(startMs + 1000),
        status: 'committed',
        anchored: false,
        justified: true,
        suggestionReason: null,
        superseded: false,
        provenance: {
          source_kind: 'user',
          source_id: null,
          source_detail: {},
          created_by_command_id: null,
          last_modified_by_command_id: null,
        },
      });
    }
  }
  return out;
});

const agendaEntriesOf = sharedMemo((tree: TreeIndex, timeEntries: readonly TimeEntry[]): AgendaEntry[] => {
  const splitStats = splitEntrySummaries(timeEntries);
  return timeEntries
    .filter((e) => e.ended_at !== null)
    .map((e) => ({
      id: e.id,
      taskId: e.task_id,
      title: tree.byId.get(e.task_id)?.title ?? 'Task',
      startsAt: isoToEpochMillis(e.started_at),
      endsAt: isoToEpochMillis(e.ended_at as string),
      focusFactor: e.focus_factor,
      ...(splitStats.get(e.id)?.split ? { split: true } : {}),
      ...(isTimeEntryEdited(e) ? { edited: true } : {}),
    }));
});

const agendaTasksOf = sharedMemo((tree: TreeIndex, edgeRows: readonly Row[], sprintRows: readonly Row[], membershipRows: readonly Row[], scheduleBlocks: readonly ScheduleBlock[], today: IsoDate) => {
  const activeSprintIds = new Set(
    sprintRows.map(toSprint).filter((s) => s.starts_on <= today && today <= s.ends_on).map((s) => s.id),
  );
  const sprintMemberNodeIds = new Set<string>();
  for (const m of membershipRows.map(toMembership)) if (activeSprintIds.has(m.sprint_id)) sprintMemberNodeIds.add(m.node_id);

  const depsBySuccessor = new Map<string, SchedulerDependency[]>();
  for (const e of edgesOf(edgeRows)) {
    const list = depsBySuccessor.get(e.successor_id) ?? [];
    list.push({ predecessorId: e.predecessor_id, edgeType: e.edge_type, lagMinutes: e.lag_minutes });
    depsBySuccessor.set(e.successor_id, list);
  }

  const schedulable: SchedulableTask[] = [];
  const byId = new Map<string, SchedulableTask>();
  for (const node of tree.byId.values()) {
    if (node.node_type !== 'task' || node.completed_at !== null) continue;
    if (node.estimate_minutes === null || node.estimate_minutes <= 0) continue;
    const t: SchedulableTask = {
      id: node.id,
      estimateMinutes: node.estimate_minutes,
      dueDate: node.due_date,
      dependencies: depsBySuccessor.get(node.id),
      sprintMember: sprintMemberNodeIds.has(node.id),
    };
    schedulable.push(t);
    byId.set(node.id, t);
  }

  // an all-day item schedules its task too, though it is no busy time (not in `committedOf`)
  const scheduledTaskIds = new Set(
    scheduleBlocks.filter((b) => b.status === 'committed').flatMap((b) => blockTaskIds(b)),
  );

  // The full list. Two things `tasks` above deliberately excludes have to come
  // back here, because both are things the user thinks of as "my tasks":
  //  - anything without a positive estimate (it gets DEFAULT_DRAG_MINUTES), and
  //  - `activity` nodes — the Inbox. The web app's capture bar creates ONLY
  //    those, so a tree walk restricted to node_type='task' showed a user none
  //    of what they had just typed in.
  // `tasks`/`input` stay tasks-only: that is the SCHEDULER's view, and an
  // unpromoted activity has no justification to schedule against.
  const all: AgendaTask[] = [];
  for (const node of tree.byId.values()) {
    const kind = node.node_type === 'task' ? 'task' : node.node_type === 'activity' ? 'activity' : null;
    if (kind === null || node.completed_at !== null) continue;
    const existing = byId.get(node.id);
    const own = node.estimate_minutes !== null && node.estimate_minutes > 0 ? node.estimate_minutes : null;
    all.push({
      task: node,
      schedulable: existing ?? {
        id: node.id,
        estimateMinutes: own ?? DEFAULT_DRAG_MINUTES,
        dueDate: node.due_date,
        dependencies: depsBySuccessor.get(node.id),
        sprintMember: sprintMemberNodeIds.has(node.id),
      },
      estimated: existing !== undefined || own !== null,
      scheduled: scheduledTaskIds.has(node.id),
      kind,
    });
  }
  all.sort((a, b) => (a.task.title < b.task.title ? -1 : a.task.title > b.task.title ? 1 : 0));

  // The to-schedule panel: every task not already placed. An estimate is NOT
  // required to appear here. It used to be, and that silently emptied the panel
  // the whole Agenda is built around: the app's own capture path
  // (`activity.create` → `activity.promote`) never sets one, so every task a
  // user made in the web UI was missing from it. Those get DEFAULT_DRAG_MINUTES.
  const unplaced: AgendaTask[] = all.filter((t) => !t.scheduled);
  return { tasks: schedulable, tasksById: byId, allTasks: all, todo: unplaced };
});

const windowsOf = sharedMemo((reserved: readonly ReservedRange[]) => windowsFromReserved(reserved));

const agendaOf = sharedMemo(
  (
    { tasks, tasksById, allTasks, todo }: ReturnType<typeof agendaTasksOf>,
    committed: CommittedBlock[],
    blocks: AgendaBlock[],
    entries: AgendaEntry[],
    windows: ReturnType<typeof windowsOf>,
    timezone: string,
    now: Instant,
    horizonDays: number,
  ): Agenda => {
    const input: SchedulerInput = {
      tasks,
      committed,
      windows,
      timezone,
      horizon: { from: now, to: asEpochMillis(now + horizonDays * 86_400_000) },
      mode: 'greedy',
    };
    return { input, tasksById, blocks, entries, todo, allTasks };
  },
);
/**
 * Agenda data (§12.2, §10 client mode): mirrors the server's scheduler-context
 * loader on the client so drag-to-agenda window hints, suggestions, the grey
 * (unjustified) rule, and the time-entry history layer all work offline.
 */
export function useAgenda(now: Instant, horizonDays = 7): Agenda {
  const { factContext: ctx, rows, mappedTimeEntries, mappedScheduleBlocks } = useCoreData();
  const legacyBreaks = useBreaks();
  const tree = ctx.tree;
  const today = ctx.today(now);
  // where work may land: every hour not reserved (Settings › Reserved hours)
  const { reservedHours } = useUserSettings();

  const committed = useMemo(() => committedOf(mappedScheduleBlocks), [mappedScheduleBlocks]);
  const blocks = useMemo(() => agendaBlocksOf(tree, mappedScheduleBlocks, legacyBreaks), [tree, mappedScheduleBlocks, legacyBreaks]);
  const entries = useMemo(() => agendaEntriesOf(tree, mappedTimeEntries), [tree, mappedTimeEntries]);
  const tasks = useMemo(
    () => agendaTasksOf(tree, rows.edges, rows.sprints, rows.sprint_memberships, mappedScheduleBlocks, today),
    [tree, rows.edges, rows.sprints, rows.sprint_memberships, mappedScheduleBlocks, today],
  );
  const windows = useMemo(() => windowsOf(reservedHours), [reservedHours]);
  return useMemo(
    () => agendaOf(tasks, committed, blocks, entries, windows, ctx.timezone, now, horizonDays),
    [tasks, committed, blocks, entries, windows, ctx.timezone, now, horizonDays],
  );
}
export interface HabitView {
  habit: Habit;
  /** Its first day: nothing before it counts. */
  startedOn: IsoDate;
  /** The day it was made: its first day unless it was given another. */
  madeOn: IsoDate;
  /** Every day it is checked off for, oldest first (those before `startedOn` too: kept, not counted). */
  checkedDays: IsoDate[];
  streak: StreakValue;
  /** Practice hours + level (skills); zero for plain habits. */
  practice: PracticeValue;
  /** Minutes toward today's daily target — INCLUDING the live running timer. */
  todayMinutes: number;
  dailyTargetMinutes: number | null;
  /** 0..1 (capped at 1) when a daily target is set; null otherwise. */
  ringFill: number | null;
  /** A completion exists for today's bucket (quota habits: this period's quota is met). */
  doneToday: boolean;
  /**
   * Time-quota habits: this period's clocked minutes under the quota node
   * (running timer included) — the ring and streak follow it. null otherwise.
   */
  quota: (QuotaValue & { nodeTitle: string; nodeType: Node['node_type'] | null }) | null;
  /** A completion row exists in the current streak period (today for daily habits). */
  checkedThisPeriod: boolean;
  /**
   * The clock has met this habit's goal for now: a quota met this period, or a
   * daily target reached today. Auto-complete writes the check-off then.
   */
  timeGoalMet: boolean;
  /** Live yes/no/pending tally across this habit's confirmable-tag placements (Phase 4b). */
  tagConfirmation: { yes: number; no: number; pending: number };
  /** computed_at of the latest server aggregate for this habit (freshness label). */
  serverComputedAt: string | null;
}

/**
 * Habits/skills (§1.2, §7.2): streaks, practice hours + levels, and the daily-
 * target ring — all computed live in core from local facts, with the running
 * timer folded into today's minutes so the ring fills during a clock-in. The
 * server aggregate's `computed_at` is surfaced for the freshness label.
 */
export function useHabits(now: Instant): HabitView[] {
  const { factContext: ctx, mappedTimeEntries, mappedScheduleBlocks } = useCoreData();
  const habitRows = useRows(Q_HABITS);
  const completionRows = useRows(Q_HABIT_COMPLETIONS);
  const tagRows = useRows('SELECT * FROM tags WHERE deleted_at IS NULL');
  const placementRows = useRows('SELECT * FROM tag_placements WHERE deleted_at IS NULL');
  const answerRows = useRows('SELECT * FROM tag_answers WHERE deleted_at IS NULL');
  const aggRows = useRows("SELECT * FROM computed_aggregates WHERE deleted_at IS NULL AND subject_kind = 'habit'");

  return useMemo(
    () => habitsOf(ctx, habitRows, completionRows, mappedTimeEntries, mappedScheduleBlocks, tagRows, placementRows, answerRows, aggRows, now),
    [ctx, habitRows, completionRows, mappedTimeEntries, mappedScheduleBlocks, tagRows, placementRows, answerRows, aggRows, now],
  );
}

const habitOf = perRow(toHabit);
const completionOf = perRow(toHabitCompletion);
const byHabitTitle = (a: { habit: Habit }, b: { habit: Habit }): number => cmpText(a.habit.title, b.habit.title);
/** Checked off in the period `today` is in, on a day that counts. */
const checkedIn = (habit: Habit, own: readonly HabitCompletion[], start: IsoDate, today: IsoDate): boolean =>
  own.some((c) => c.occurrence_date >= start && periodStart(c.occurrence_date, habit.streak_mode) === periodStart(today, habit.streak_mode));
/** The live nodes as a list, which the habit selectors take. */
const nodeListOf = sharedMemo((ctx: FactContext): Node[] => [...ctx.tree.byId.values()]);

const habitsOf = sharedMemo(
  (
    ctx: FactContext,
    habitRows: readonly Row[],
    completionRows: readonly Row[],
    entries: readonly TimeEntry[],
    blocks: readonly ScheduleBlock[],
    tagRows: readonly Row[],
    placementRows: readonly Row[],
    answerRows: readonly Row[],
    aggRows: readonly Row[],
    now: Instant,
  ): HabitView[] => {
    const nodes = nodeListOf(ctx);
    const completions = completionRows.map(completionOf);
    const tags = tagRows.map(toTag);
    const placements = placementRows.map(toTagPlacement);
    const answers = answerRows.map(toTagAnswer);
    const liveAnswer = new Map(answers.filter((a) => a.deleted_at === null).map((a) => [a.placement_id, a.value] as const));
    const settings = { day_reset_hour: ctx.dayResetHour, timezone: ctx.timezone };
    const today = ctx.today(now);

    const serverAt = new Map<string, string>();
    for (const a of aggRows.map(toComputedAggregate)) {
      if (a.subject_id === null || a.computed_by !== 'server') continue;
      const prev = serverAt.get(a.subject_id);
      if (prev === undefined || a.computed_at > prev) serverAt.set(a.subject_id, a.computed_at);
    }

    const views: HabitView[] = [];
    for (const habit of habitRows.map(habitOf)) {
      const taskIds = habitTaskIds(habit, nodes);
      const streak = canonicalStreak(
        { habit, completions, nodes, schedule_blocks: blocks, time_entries: entries, tags, tag_placements: placements, tag_answers: answers, settings },
        now,
      );
      const practice = canonicalPractice(habit, nodes, entries);

      // Closed entries union PER TASK (§9.2 — two overlapping offline sessions
      // count once, audit S3-F2); the running entry adds live elapsed on top.
      const todayMinutes = habitTodayMinutes(entries, taskIds, today, settings.day_reset_hour, settings.timezone, now);

      // live tag-confirmation tally across this habit's habit-scoped placements
      const habitTagIds = new Set(tags.filter((t) => t.deleted_at === null && t.habit_id === habit.id).map((t) => t.id));
      const tc = { yes: 0, no: 0, pending: 0 };
      for (const pl of placements) {
        if (pl.deleted_at !== null || !habitTagIds.has(pl.tag_id)) continue;
        const a = liveAnswer.get(pl.id);
        if (a === 'yes') tc.yes += 1;
        else if (a === 'no') tc.no += 1;
        else tc.pending += 1;
      }

      const target = habit.daily_target_minutes;
      const q = canonicalQuota(habit, nodes, entries, settings, now);
      const quotaNode = q && habit.quota_node_id ? ctx.tree.byId.get(habit.quota_node_id) : undefined;
      const startedOn = habitStartDate(habit, settings);
      const own = completions.filter((c) => c.habit_id === habit.id && c.deleted_at === null);
      views.push({
        habit,
        startedOn,
        madeOn: habitCreatedOn(habit, settings),
        checkedDays: [...new Set(own.map((c) => c.occurrence_date))].sort(),
        streak: q ? q.streak : streak,
        practice,
        todayMinutes,
        dailyTargetMinutes: target,
        ringFill: q ? q.fill : target && target > 0 ? Math.min(1, todayMinutes / target) : null,
        doneToday: q ? q.met : completions.some((c) => c.habit_id === habit.id && c.occurrence_date === today),
        quota: q ? { ...q, nodeTitle: quotaNode?.title ?? 'Deleted', nodeType: quotaNode?.node_type ?? null } : null,
        checkedThisPeriod: checkedIn(habit, own, startedOn, today),
        timeGoalMet: q ? q.met : target !== null && target > 0 && todayMinutes >= target,
        tagConfirmation: tc,
        serverComputedAt: serverAt.get(habit.id) ?? null,
      });
    }
    return views.sort(byHabitTitle);
  },
);

/** What auto-complete needs of a habit the clock can meet: a time quota, or a daily target. */
export interface TimeGoal {
  habit: Habit;
  /** It is a time quota (met per period), not a daily target. */
  quota: boolean;
  /** The clock has met the goal for now (`HabitView.timeGoalMet`). */
  met: boolean;
  /** `HabitView.checkedThisPeriod`. */
  checkedThisPeriod: boolean;
  /** `HabitView.doneToday`. */
  doneToday: boolean;
}

/** The habits with a time goal, in the order `useHabits` lists them, with exactly what it says of the goal. */
export function timeGoalsOf(ctx: FactContext, habitRows: readonly Row[], completionRows: readonly Row[], entries: readonly TimeEntry[], now: Instant): TimeGoal[] {
  const settings = { day_reset_hour: ctx.dayResetHour, timezone: ctx.timezone };
  const today = ctx.today(now);
  const goals: TimeGoal[] = [];
  for (const habit of habitRows.map(habitOf).sort((a, b) => cmpText(a.title, b.title))) {
    const target = habit.daily_target_minutes;
    if (!isQuotaHabit(habit) && !(target !== null && target > 0)) continue;
    const nodes = nodeListOf(ctx);
    const q = canonicalQuota(habit, nodes, entries, settings, now);
    const own = completionRows.map(completionOf).filter((c) => c.habit_id === habit.id);
    goals.push({
      habit,
      quota: q !== null,
      met: q
        ? q.met
        : target !== null && target > 0 && habitTodayMinutes(entries, habitTaskIds(habit, nodes), today, settings.day_reset_hour, settings.timezone, now) >= target,
      checkedThisPeriod: checkedIn(habit, own, habitStartDate(habit, settings), today),
      doneToday: q ? q.met : own.some((c) => c.occurrence_date === today),
    });
  }
  return goals;
}

/** How often the auto-complete watcher re-checks while a timer runs vs idle. */
const AUTO_COMPLETE_TICK_MS = 30_000;
const AUTO_COMPLETE_IDLE_TICK_MS = 300_000;

/**
 * Auto-complete: when the clock meets a habit's time goal — a quota met this
 * period, or a daily target reached today — write the check-off for today,
 * once. Mounted once in the app shell so it works on every screen. Waits for
 * the habit and check-off reads to hydrate (an empty completions list before then
 * would look like "not checked yet"), and remembers what it already wrote so a
 * check-off on its way through the queue is never written twice; the server
 * also ignores a second completion for the same habit and day.
 */
export function useHabitAutoComplete(ctx: CommandContext): void {
  const { factContext, mappedTimeEntries } = useCoreData();
  const hasRunningTimer = useMemo(
    () => mappedTimeEntries.some((e) => e.ended_at === null && e.deleted_at === null),
    [mappedTimeEntries],
  );
  const [now, setNow] = useState<Instant>(() => asEpochMillis(Date.now()));
  useEffect(() => {
    const ms = hasRunningTimer ? AUTO_COMPLETE_TICK_MS : AUTO_COMPLETE_IDLE_TICK_MS;
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), ms);
    return () => clearInterval(t);
  }, [hasRunningTimer]);
  // Only the time goals: this runs on every screen, and nothing here looks at a streak or a tag.
  const habitRows = useRows(Q_HABITS);
  const completionRows = useRows(Q_HABIT_COMPLETIONS);
  const goals = useMemo(() => timeGoalsOf(factContext, habitRows, completionRows, mappedTimeEntries, now), [factContext, habitRows, completionRows, mappedTimeEntries, now]);
  const habitsRead = useHabitsHydrated();
  const checksRead = useScreenLocalHydrated(Q_HABIT_COMPLETIONS);
  const hydrated = habitsRead && checksRead;
  const commands = useCommands(ctx);
  const written = useRef(new Set<string>());

  useEffect(() => {
    if (!hydrated) return;
    const today = factContext.today(now);
    for (const goal of goals) {
      if (!goal.met) continue;
      const already = goal.quota ? goal.checkedThisPeriod : goal.doneToday;
      if (already) continue;
      const key = `${goal.habit.id}|${today}`;
      if (written.current.has(key)) continue;
      written.current.add(key);
      void commands.checkOffHabit({ habitId: goal.habit.id, occurrenceDate: today });
    }
  }, [goals, hydrated, factContext, now, commands]);
}

/** How long the expiry sweep waits on a device that cannot sync before it trusts what it has. */
const EXPIRY_OFFLINE_GRACE_MS = 30_000;

/**
 * The expiry sweep (graph/archive.ts): a temporary roadmap whose last day is over
 * is archived — when the app opens, and when the day turns over while it is open.
 * Mounted once in the app shell, so it runs on every screen.
 *
 * It waits for this session's first sync (or, offline, a short grace): judged from
 * what was on this device before, a roadmap extended on another device would be
 * archived — and its new date written over — before the extension arrived. Each
 * roadmap is swept once per expiry date: a rejected archive is not retried in a
 * loop, while one extended and then run out again is swept again.
 */
export function useRoadmapExpiry(ctx: CommandContext): void {
  const { factContext } = useCoreData();
  const hydrated = useIsHydrated();
  const status = useStatus();
  const commands = useCommands(ctx);
  const today = useDayOf(factContext);
  const [openedAt] = useState(() => Date.now());
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setGraceOver(true), EXPIRY_OFFLINE_GRACE_MS);
    return () => clearTimeout(t);
  }, []);
  const syncedSinceOpen = (status.lastSyncedAt?.getTime() ?? 0) >= openedAt;
  const fresh = syncedSinceOpen || (graceOver && !status.connected);
  const swept = useRef(new Set<string>());

  useEffect(() => {
    if (!hydrated || !fresh) return;
    // the live tree: an archived roadmap is not in it, so only the unarchived are judged
    const due = expiredRoadmapIds(factContext.tree.byId.values(), today).filter((id) => {
      const key = `${id}|${roadmapExpiresOn(factContext.tree.byId.get(id))}`;
      if (swept.current.has(key)) return false;
      swept.current.add(key);
      return true;
    });
    if (due.length > 0) void commands.expireRoadmaps();
    // and the other way: a project set aside until today is back
    const back = returningProjectIds(factContext.tree.byId.values(), today).filter((id) => {
      const key = `${id}|back|${projectAsideUntil(factContext.tree.byId.get(id))}`;
      if (swept.current.has(key)) return false;
      swept.current.add(key);
      return true;
    });
    if (back.length > 0) void commands.returnProjects();
  }, [hydrated, fresh, factContext, today, commands]);
}

/**
 * Habit review (Dashboard): per-habit day-by-day history and range stats over
 * [from, to], plus the union of every habit's clocked minutes per day (a task
 * counted by two habits counts once in the total).
 */
export function useHabitHistory(now: Instant, from: IsoDate, to: IsoDate): HabitHistoryRead {
  const { factContext: ctx, mappedTimeEntries } = useCoreData();
  const habits = useHabits(now);
  const completionRows = useRows(Q_HABIT_COMPLETIONS);
  return useMemo(
    () => habitHistoriesOf(ctx, habits, completionRows, mappedTimeEntries, from, to, now),
    [ctx, habits, completionRows, mappedTimeEntries, from, to, now],
  );
}
interface HabitHistoryRead {
  today: IsoDate;
  histories: { view: HabitView; history: HabitHistory }[];
  totalMinutesByDay: Map<IsoDate, number>;
}
const habitHistoriesOf = sharedMemo(
  (ctx: FactContext, habits: readonly HabitView[], completionRows: readonly Row[], entries: readonly TimeEntry[], from: IsoDate, to: IsoDate, now: Instant): HabitHistoryRead => {
    const nodes = nodeListOf(ctx);
    const completions = completionRows.map(completionOf);
    const settings = { day_reset_hour: ctx.dayResetHour, timezone: ctx.timezone };
    const inputs = { completions, nodes, entries, settings };
    const histories = habits.map((view) => ({ view, history: habitHistory(view.habit, inputs, from, to, now) }));
    const union = new Set<string>();
    for (const view of habits) for (const id of habitCountedTaskIds(view.habit, nodes)) union.add(id);
    const all = minutesByDay(union, entries, settings, now);
    const totalMinutesByDay = new Map<IsoDate, number>();
    for (const d of dateRange(from, to)) {
      const m = all.get(d);
      if (m) totalMinutesByDay.set(d, m);
    }
    return { today: ctx.today(now), histories, totalMinutesByDay };
  },
);

export interface KanbanColumn {
  key: string;
  label: string;
  /** The due date this column writes on drop; null = the no-date backlog. */
  date: IsoDate | null;
  cards: Node[];
}

/**
 * Kanban by date (§1.2): non-done tasks grouped into a backlog (no due date)
 * plus `dayCount` day columns from today. Tasks due before the window land in
 * the first day column, after it in the last — so every card stays draggable.
 * `projectId` (W5 scope picker) narrows to tasks under one project; null = all.
 */
export function useKanban(now: Instant, projectId?: string | null, dayCount = 5): KanbanColumn[] {
  const ctx = useFactContext();
  return useMemo(() => {
    const today = ctx.today(now);
    const dates = Array.from({ length: dayCount }, (_, i) => addDays(today, i));
    const columns: KanbanColumn[] = [
      { key: 'backlog', label: 'No date', date: null, cards: [] },
      ...dates.map((d, i) => ({ key: d, label: i === 0 ? `Today · ${d.slice(5)}` : d.slice(5), date: d, cards: [] as Node[] })),
    ];
    const dayCols = columns.slice(1);
    for (const node of ctx.tree.byId.values()) {
      if (node.node_type !== 'task' || node.completed_at !== null) continue;
      if (projectId && findAncestor(ctx.tree, node.id, isProject)?.id !== projectId) continue;
      if (node.due_date === null) {
        columns[0]!.cards.push(node);
        continue;
      }
      let target = dayCols.find((c) => c.date === node.due_date);
      if (!target) target = node.due_date < dates[0]! ? dayCols[0]! : dayCols[dayCols.length - 1]!;
      target.cards.push(node);
    }
    for (const col of columns) {
      col.cards.sort((a, b) => (a.sort_order < b.sort_order ? -1 : a.sort_order > b.sort_order ? 1 : a.id < b.id ? -1 : 1));
    }
    return columns;
  }, [ctx, now, projectId, dayCount]);
}

export interface DecisionBoardView {
  board: DecisionBoard;
  /** What was chosen on it (core aggregates/decision-plan.ts). */
  plan: DecisionPlan;
  criteria: DecisionCriterion[];
  /** key `${criterionId}:${projectId}` → the score row's id + value (scores given by hand). */
  scores: ReadonlyMap<string, { id: string; score: number }>;
  /** Everything the board is worked out from: criteria, scores, the open projects' facts. */
  input: ScoringInput;
  /** Each open project's score, 0 to 10; null while nothing is known about it. */
  priorities: ReadonlyMap<string, number | null>;
}

/**
 * The last day each task was clocked into, and the hours of a usual week (the last four).
 * `idle` skips the walk over the entries: most accounts have no board to use it.
 */
function useWorkRhythm(idle: boolean): { lastDayByTask: ReadonlyMap<string, IsoDate>; usualHours: number } {
  const { factContext: ctx, mappedTimeEntries } = useCoreData();
  const today = useDayOf(ctx);
  return idle ? IDLE_RHYTHM : workRhythmOf(mappedTimeEntries, ctx.dayResetHour, ctx.timezone, today);
}
type WorkRhythm = { lastDayByTask: ReadonlyMap<string, IsoDate>; usualHours: number };
const IDLE_RHYTHM: WorkRhythm = { lastDayByTask: new Map(), usualHours: DEFAULT_PLAN_HOURS };
const workRhythmOf = sharedMemo((mappedTimeEntries: readonly TimeEntry[], dayResetHour: number, timezone: string, today: IsoDate): WorkRhythm => {
  const from = isoDateToUtcMs(addDays(today, -28));
  const spans: [number, number][] = [];
  const lastStart = new Map<string, Instant>();
  for (const e of mappedTimeEntries) {
    if (e.deleted_at !== null) continue;
    const start = isoToEpochMillis(e.started_at);
    const last = lastStart.get(e.task_id);
    if (last === undefined || start > last) lastStart.set(e.task_id, start);
    if (e.ended_at !== null && start >= from) spans.push([start, isoToEpochMillis(e.ended_at)]);
  }
  // an instant's day is the costly part: worked out once a task, not once an entry
  const lastDayByTask = new Map([...lastStart].map(([id, start]) => [id, bucketDate(start, dayResetHour, timezone)]));
  // timers side by side are one hour of work, not two
  spans.sort((a, b) => a[0] - b[0]);
  let worked = 0;
  let end = 0;
  for (const [a, b] of spans) {
    worked += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  const hours = Math.round(worked / 3_600_000 / 4);
  return { lastDayByTask, usualHours: hours >= 1 ? Math.min(MAX_PLAN_HOURS, hours) : DEFAULT_PLAN_HOURS };
});

/** Decision boards with their criteria, scores, and every open project scored on them (§6.0). */
export function useDecisionBoards(): DecisionBoardView[] {
  const { factContext: ctx, consumedByTask } = useCoreData();
  const edges = useDependencyEdges();
  const steps = useTaskStepsByTask();
  const today = useDayOf(ctx);
  const boardRows = useRows(Q_DECISION_BOARDS);
  const none = boardRows.length === 0; // most accounts: nothing to work out, whatever changes
  const { lastDayByTask, usualHours } = useWorkRhythm(none);
  const criterionRows = useRows('SELECT * FROM decision_criteria WHERE deleted_at IS NULL');
  const scoreRows = useRows('SELECT * FROM decision_scores WHERE deleted_at IS NULL');
  const facts = decisionFactsOf(none, ctx, edges, consumedByTask, lastDayByTask, steps);
  return decisionBoardsOf(facts, today, usualHours, boardRows, criterionRows, scoreRows);
}
const NO_FACTS: ReadonlyMap<string, ProjectFacts> = new Map();
const decisionFactsOf = sharedMemo(
  (
    none: boolean,
    ctx: FactContext,
    edges: Parameters<typeof decisionFacts>[0]['edges'],
    loggedByTask: ReadonlyMap<string, number>,
    lastDayByTask: ReadonlyMap<string, IsoDate>,
    steps: Parameters<typeof decisionFacts>[0]['steps'],
  ): ReadonlyMap<string, ProjectFacts> =>
    none
      ? NO_FACTS
      : decisionFacts({
          tree: ctx.tree,
          edges,
          loggedByTask,
          lastDayByTask,
          steps,
          dayOf: (iso) => bucketDate(isoToEpochMillis(iso), ctx.dayResetHour, ctx.timezone),
        }),
);
const decisionBoardsOf = sharedMemo(
  (
    facts: ReadonlyMap<string, ProjectFacts>,
    today: IsoDate,
    usualHours: number,
    boardRows: readonly Row[],
    criterionRows: readonly Row[],
    scoreRows: readonly Row[],
  ): DecisionBoardView[] => {
    const allCriteria = criterionRows.map(toDecisionCriterion);
    const allScores = scoreRows.map(toDecisionScore);

    return boardRows
      .map(toDecisionBoard)
      .map((board) => {
        const criteria = allCriteria
          .filter((c) => c.board_id === board.id)
          .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
        const critIds = new Set(criteria.map((c) => c.id));
        const scores = new Map<string, { id: string; score: number }>();
        for (const s of allScores) if (critIds.has(s.criterion_id)) scores.set(scoreKey(s.criterion_id, s.project_id), { id: s.id, score: s.score });
        const input: ScoringInput = {
          criteria: criteria.map((c) => ({ id: c.id, weight: c.weight, source: isCriterionSource(c.source) ? c.source : null })),
          given: new Map([...scores].map(([k, s]) => [k, s.score])),
          facts,
          today,
          usualHours,
        };
        return { board, plan: readDecisionPlan(board.plan), criteria, scores, input, priorities: projectScores(input) };
      })
      .sort((a, b) => (a.board.created_at < b.board.created_at ? -1 : a.board.created_at > b.board.created_at ? 1 : 0));
  },
);

export interface RankedProject {
  project: Node;
  /** Its score on the board, 0 to 10; null while nothing is known about it. */
  priority: number | null;
}

/**
 * The open projects in the order the priority lists follow (Tasks › Status, My Day ›
 * By priority, Analytics). It is the order last put to use on a board (Projects ›
 * Decisions, "Use this order"), and it holds until another one is: trying things out
 * on the board moves nothing. A project made since then comes after, by score. Until
 * an order has been used, the first board's scores rank them as they change.
 * `inUse` says which of the two it is. Empty without a board.
 */
export function useProjectRanking(): { ranking: RankedProject[]; inUse: boolean } {
  const boards = useDecisionBoards();
  const tree = useNodeTree();
  return rankingOf(boards, tree);
}
const rankingOf = sharedMemo((boards: readonly DecisionBoardView[], tree: TreeIndex): { ranking: RankedProject[]; inUse: boolean } => {
  const used = boards.filter((b) => b.plan.used !== null).sort((a, b) => (a.plan.used!.at < b.plan.used!.at ? 1 : -1))[0];
  const view = used ?? boards[0];
  if (!view) return { ranking: [], inUse: false };
  const at = new Map((used?.plan.used?.ids ?? []).map((id, i) => [id, i]));
  const ranking = [...view.priorities]
    .flatMap(([id, priority]) => {
      const project = tree.byId.get(id);
      return project ? [{ project, priority }] : [];
    })
    .sort(
      (a, b) =>
        (at.get(a.project.id) ?? at.size) - (at.get(b.project.id) ?? at.size) ||
        (b.priority ?? -1) - (a.priority ?? -1) ||
        (a.project.id < b.project.id ? -1 : 1),
    );
  return { ranking, inUse: used !== undefined };
});

/** Each open project's score, and its place (1 = first) once an order is in use. */
export function useProjectPriorities(): Map<string, { priority: number | null; rank: number | null }> {
  const { ranking, inUse } = useProjectRanking();
  return prioritiesOf(ranking, inUse);
}
const prioritiesOf = sharedMemo(
  (ranking: readonly RankedProject[], inUse: boolean): Map<string, { priority: number | null; rank: number | null }> =>
    new Map(ranking.map((r, i) => [r.project.id, { priority: r.priority, rank: inUse ? i + 1 : null }])),
);

export interface MyDayItem extends WorklistItem {
  projectId: string | null;
  projectTitle: string | null;
  /** Parent-project priority from the decision board, or null when unscored. */
  priority: number | null;
  /** The project's place in the order in use (1 = first); null until one is, or without a project. */
  rank: number | null;
}

/**
 * The My Day "Available now" list (W2/D5): the actionable worklist enriched with
 * each task's parent project + its decision-board priority, in the order in use
 * (useProjectRanking), else by priority DESC; tie-broken by due date (earliest
 * first, undated last) then sort_order.
 */
export function useMyDayAvailable(now: Instant): MyDayItem[] {
  const items = useWorklist(now);
  const ctx = useFactContext();
  const priorities = useProjectPriorities();
  return useMemo(() => myDayOf(items, ctx, priorities), [items, ctx, priorities]);
}
const myDayOf = sharedMemo((items: readonly WorklistItem[], ctx: FactContext, priorities: ReadonlyMap<string, { priority: number | null; rank: number | null }>): MyDayItem[] => {
  const enriched: MyDayItem[] = items.map((it) => {
    const project = findAncestor(ctx.tree, it.task.id, isProject) ?? null;
    const p = project ? priorities.get(project.id) : undefined;
    return { ...it, projectId: project?.id ?? null, projectTitle: project?.title ?? null, priority: p?.priority ?? null, rank: p?.rank ?? null };
  });
  return enriched.sort((a, b) => {
    const ra = a.rank ?? Infinity;
    const rb = b.rank ?? Infinity;
    if (ra !== rb) return ra - rb;
    const pa = a.priority ?? -Infinity;
    const pb = b.priority ?? -Infinity;
    if (pb !== pa) return pb - pa;
    const da = a.task.due_date ?? '~'; // '~' > any ISO date → undated sorts last
    const db = b.task.due_date ?? '~';
    if (da !== db) return da < db ? -1 : 1;
    return a.task.sort_order < b.task.sort_order ? -1 : a.task.sort_order > b.task.sort_order ? 1 : 0;
  });
});

export interface DoneTodayItem {
  task: Node;
  /** Minutes logged against the task from time entries (merged, §7.10b). */
  consumedMinutes: number;
  /** Logged vs. estimate — the same value an Available-now row's progress cell shows. */
  progress: ProgressValue;
  /** The task's parent project, or null (an Inbox capture has none). */
  projectId: string | null;
  projectTitle: string | null;
  /**
   * An Inbox capture completed without ever joining a project: done, but with
   * no vision behind it. Shown marked, so a day's "done" stays honest about
   * what was focused work.
   */
  unfocused: boolean;
}

/**
 * Tasks completed since the day-reset (W2/D5 "Done today"), most-recent first,
 * each with the minutes logged against it. Done tasks are excluded from the
 * worklist, so this is a separate read; it also drives the "Done N" header chip.
 * Inbox captures checked off as unfocused tasks count too (`unfocused`).
 */
export function useDoneToday(now: Instant): DoneTodayItem[] {
  const { factContext: ctx, consumedByTask } = useCoreData();
  return useMemo(() => doneTodayOf(ctx, consumedByTask, now), [ctx, consumedByTask, now]);
}
const doneTodayOf = sharedMemo((ctx: FactContext, consumedByTask: ReadonlyMap<string, number>, now: Instant): DoneTodayItem[] => {
  const today = ctx.today(now);
  const out: DoneTodayItem[] = [];
  for (const node of ctx.tree.byId.values()) {
    if ((node.node_type !== 'task' && node.node_type !== 'activity') || node.completed_at === null) continue;
    const at = isoToEpochMillis(node.completed_at);
    // (nothing more than two days from now can be in today's bucket: most are answered without the timezone)
    if (Math.abs(at - now) > 2 * 86_400_000 || bucketDate(at, ctx.dayResetHour, ctx.timezone) !== today) continue;
    const progress = progressFromConsumed(consumedByTask.get(node.id) ?? 0, node.estimate_minutes);
    const project = findAncestor(ctx.tree, node.id, isProject) ?? null;
    out.push({
      task: node,
      consumedMinutes: progress.consumedMinutes,
      progress,
      projectId: project?.id ?? null,
      projectTitle: project?.title ?? null,
      unfocused: node.node_type === 'activity',
    });
  }
  return out.sort((a, b) => {
    const ca = a.task.completed_at ?? '';
    const cb = b.task.completed_at ?? '';
    return cb < ca ? -1 : cb > ca ? 1 : 0; // most-recent completion first
  });
});

/**
 * Every completed task and Inbox capture, most-recent completion first —
 * Tasks › Completed (Done today is the slice of this since the day reset).
 * Same item shape as Done today, so both lists render with one row.
 */
export function useCompletedTasks(): DoneTodayItem[] {
  const { factContext: ctx, consumedByTask } = useCoreData();
  return useMemo(() => completedTasksOf(ctx, consumedByTask), [ctx, consumedByTask]);
}
const completedTasksOf = sharedMemo((ctx: FactContext, consumedByTask: ReadonlyMap<string, number>): DoneTodayItem[] => {
  const out: DoneTodayItem[] = [];
  for (const node of ctx.tree.byId.values()) {
    if ((node.node_type !== 'task' && node.node_type !== 'activity') || node.completed_at === null) continue;
    const progress = progressFromConsumed(consumedByTask.get(node.id) ?? 0, node.estimate_minutes);
    const project = projectAbove(ctx.tree, node);
    out.push({
      task: node,
      consumedMinutes: progress.consumedMinutes,
      progress,
      projectId: project?.id ?? null,
      projectTitle: project?.title ?? null,
      unfocused: node.node_type === 'activity',
    });
  }
  return out.sort((a, b) => {
    const ca = a.task.completed_at ?? '';
    const cb = b.task.completed_at ?? '';
    return cb < ca ? -1 : cb > ca ? 1 : a.task.id < b.task.id ? -1 : 1;
  });
});

/**
 * Tasks › Recently deleted (`listRecentlyDeleted`): what THIS device deleted
 * (its local snapshots — there at once, offline or not) merged with the
 * server's tombstones from every device (only while the caller holds the lazy
 * `history` stream open — `useHistoryStream` in the web app).
 */
export function useRecentlyDeleted(now: Instant): DeletedTaskItem[] {
  const { tree, rows } = useCoreData();
  const snapshotRows = useRows('SELECT * FROM deleted_snapshots');
  return useMemo(
    () => listRecentlyDeleted({ tree, nodeRows: rows.nodes, snapshots: snapshotRows.map(toDeletedSnapshot), now }),
    [rows.nodes, tree, snapshotRows, now],
  );
}

export interface TodayItinerary {
  /** The day bucket being shown (day-reset aware, not civil midnight). */
  today: IsoDate;
  rows: ItineraryRow[];
  /**
   * The same day as percentages, for the 24 h bar (T2) and the swipe-out
   * calendar (T3). Built here rather than in a second hook so both surfaces
   * share one agenda read and one pass over the tree — and so a block cannot
   * possibly be in one and missing from the other.
   */
  dayMap: DayMap;
  /** Minutes logged per task today. */
  loggedMinutes: ReadonlyMap<string, number>;
  /** The task the single global timer is on (I5), or null. */
  runningTaskId: string | null;
}

/**
 * The mobile Today itinerary (MOBILE_TODAY_PLAN T1): today's committed blocks
 * resolved into rows carrying state, project tone and durations.
 *
 * Pass a COARSE `now` (the Today screen ticks this once a minute). The elapsed
 * time on the live row ticks every second in a leaf component instead —
 * threading a 1 s clock through here would recompute the whole agenda, the
 * ancestry walk and the entry sums every second, for one label.
 */
export function useTodayItinerary(now: Instant): TodayItinerary {
  const { factContext: ctx } = useCoreData();
  const agenda = useAgenda(now);
  const running = useRunningTimer(now);
  const runningTaskId = running?.entry.task_id ?? null;

  return useMemo(() => {
    const today = ctx.today(now);
    const logged = loggedMinutesByTask(agenda.entries, { today, timezone: ctx.timezone, dayResetHour: ctx.dayResetHour });

    const projectIdByTask = new Map<string, string | null>();
    const estimateMinutesByTask = new Map<string, number>();
    const doneTaskIds = new Set<string>();
    const habitTaskIds = new Set<string>();
    for (const b of agenda.blocks) {
      if (b.taskId === null || projectIdByTask.has(b.taskId)) continue;
      const node = ctx.tree.byId.get(b.taskId);
      const project = findAncestor(ctx.tree, b.taskId, isProject);
      projectIdByTask.set(b.taskId, project?.id ?? null);
      if (node?.completed_at != null) doneTaskIds.add(b.taskId);
      // Read from the node, not from `useHabitTasks`: that hook keeps only
      // actionable items, so a checked-off habit row would lose its chip.
      if (node?.habit_id != null) habitTaskIds.add(b.taskId);
      // A completed task is absent from `tasksById` (useAgenda only keeps live,
      // estimated ones), so fall back to the node's own estimate.
      const estimate = agenda.tasksById.get(b.taskId)?.estimateMinutes ?? node?.estimate_minutes ?? null;
      if (estimate !== null && estimate > 0) estimateMinutesByTask.set(b.taskId, estimate);
    }

    const rows = buildItinerary({
      blocks: agenda.blocks,
      logged,
      estimateMinutesByTask,
      projectIdByTask,
      doneTaskIds,
      habitTaskIds,
      runningTaskId,
      today,
      timezone: ctx.timezone,
      dayResetHour: ctx.dayResetHour,
    });

    // D4: active hours ARE the scheduler windows, so the greyed zones come from
    // the account's own window config — no second setting to keep in sync.
    const dayStart = localInstant(today, 0, ctx.timezone);
    const dayMap = buildDayMap({
      // the day map is a time bar: all-day items have no place on it
      blocks: blocksForDay(agenda.blocks.filter((b) => !b.allDay), { today, timezone: ctx.timezone, dayResetHour: ctx.dayResetHour }),
      loggedMinutesByTask: logged,
      projectIdByTask,
      windows: expandWindows(agenda.input.windows, ctx.timezone, { from: dayStart, to: localInstant(today, 24, ctx.timezone) }),
      runningTaskId,
      doneTaskIds,
      now,
      today,
      timezone: ctx.timezone,
    });

    return { today, rows, dayMap, loggedMinutes: logged, runningTaskId };
  }, [ctx, agenda, runningTaskId, now]);
}

export interface ProjectCompletion {
  project: Node;
  value: CompletionValue;
}

export interface DashboardData {
  /** Trailing-window burndown (remaining vs scheduled) + projection (§7.2). */
  burndown: BurndownValue;
  /** computed_at of the server projection/burndown aggregate, or null (live). */
  projectionComputedAt: string | null;
  /** Per-project completion bars, most complete first. */
  completion: ProjectCompletion[];
}

/**
 * Dashboard data (§1.2): a user-wide burndown + projection (with the server
 * aggregate's freshness), and per-project completion — all from local facts so
 * the dashboard renders fully offline.
 */
export function useDashboard(now: Instant, days = 14): DashboardData {
  const { factContext: ctx, rows, mappedScheduleBlocks } = useCoreData();
  // include soft-deleted tasks so the burndown scope-out (a deleted task
  // leaving the series) is reflected — the shared `nodes` set is unfiltered.
  const taskRows = useMemo(() => rows.nodes.filter((r) => r['node_type'] === 'task'), [rows.nodes]);
  const aggRows = useRows("SELECT * FROM computed_aggregates WHERE deleted_at IS NULL AND subject_kind = 'user'");
  const steps = useTaskStepsByTask();

  return useMemo(() => {
    const settings = { day_reset_hour: ctx.dayResetHour, timezone: ctx.timezone };
    const today = ctx.today(now);
    const burndown = canonicalBurndown({
      tasks: taskRows.map(toNode),
      schedule_blocks: mappedScheduleBlocks,
      settings,
      range: { from: addDays(today, -(days - 1)), to: today },
    });

    let projectionComputedAt: string | null = null;
    for (const a of aggRows.map(toComputedAggregate)) {
      if (a.computed_by !== 'server') continue;
      if (a.metric !== 'projection' && a.metric !== 'burndown_series') continue;
      if (projectionComputedAt === null || a.computed_at > projectionComputedAt) projectionComputedAt = a.computed_at;
    }

    const completion: ProjectCompletion[] = [...ctx.tree.byId.values()]
      .filter((n) => n.node_type === 'project')
      .map((project) => ({ project, value: canonicalCompletion(project.id, ctx.tree, steps) }))
      .sort((a, b) => b.value.percent - a.value.percent || (a.project.title < b.project.title ? -1 : 1));

    return { burndown, projectionComputedAt, completion };
  }, [ctx, taskRows, mappedScheduleBlocks, aggRows, steps, now, days]);
}

export interface FlowNode {
  id: string;
  title: string;
  nodeType: Node['node_type'];
  x: number;
  y: number;
  /** The diagram_layouts row id, when a saved position exists (for upsert). */
  layoutId?: string;
  collapsed: boolean;
  groupId: string | null;
  dueDate: string | null;
}

export interface FlowEdge {
  id: string;
  predecessorId: string;
  successorId: string;
  edgeType: string;
}

export interface FlowchartView {
  /** Children of the diagram root, positioned (saved layout → fallback layered). */
  nodes: FlowNode[];
  /** Dependency edges whose both endpoints are in the node set. */
  edges: FlowEdge[];
  groups: DiagramGroup[];
  /** Full tree + edge index for local validateEdge (cycle/type checks). */
  tree: TreeIndex;
  edgeIndex: EdgeIndex;
}

const COL_W = 220;
const ROW_H = 110;

/**
 * Flowchart view-model (§12.1–12.2): the diagram root's children as cards plus
 * the dependency edges among them. Positions come from saved `diagram_layouts`
 * (a user drag) or a deterministic layered fallback (topological rank → x,
 * order-in-rank → y); "dates" mode overrides x by due-date. Pure selector over
 * local rows, so it renders + validates offline.
 */
export function useFlowchart(diagramId: string | null, mode: 'dates' | 'nodates' = 'nodates'): FlowchartView {
  const { tree, rows } = useCoreData();
  const edgeRows = rows.edges;
  const layoutRows = useRows('SELECT * FROM diagram_layouts WHERE deleted_at IS NULL');
  const groupRows = useRows('SELECT * FROM diagram_groups WHERE deleted_at IS NULL');

  return useMemo(() => {
    const allEdges = edgesOf(edgeRows);
    const edgeIndex = buildEdgeIndex(allEdges);
    if (diagramId === null) return { nodes: [], edges: [], groups: [], tree, edgeIndex };

    const children = childrenOf(tree, diagramId);
    const childIds = new Set(children.map((c) => c.id));

    const savedByNode = new Map<string, ReturnType<typeof toDiagramLayout>>();
    // The whole tables are read and narrowed here: with the diagram in the SQL, switching
    // diagrams would start with no positions, and the cards would jump.
    const mine = (r: Row) => String(r['diagram_id']) === diagramId;
    for (const l of layoutRows.filter(mine).map(toDiagramLayout)) savedByNode.set(l.node_id, l);

    // fallback layered layout: rank = longest in-set predecessor chain.
    const inSetEdges = allEdges.filter((e) => childIds.has(e.predecessor_id) && childIds.has(e.successor_id));
    const order = topologicalOrder(buildEdgeIndex(inSetEdges), childIds);
    const rank = new Map<string, number>();
    if (order.ok) {
      for (const id of order.value) {
        let r = 0;
        for (const e of inSetEdges) if (e.successor_id === id) r = Math.max(r, (rank.get(e.predecessor_id) ?? 0) + 1);
        rank.set(id, r);
      }
    }
    const seenInRank = new Map<number, number>();
    const minDue = children.reduce<string | null>((m, c) => (c.due_date && (m === null || c.due_date < m) ? c.due_date : m), null);

    const nodes: FlowNode[] = children.map((c, i) => {
      const saved = savedByNode.get(c.id);
      const r = rank.get(c.id) ?? 0;
      const rowInRank = seenInRank.get(r) ?? 0;
      seenInRank.set(r, rowInRank + 1);
      let x = r * COL_W;
      const y = saved ? saved.y : rowInRank * ROW_H + (r % 2) * 24;
      if (saved) {
        x = saved.x;
      } else if (mode === 'dates' && c.due_date && minDue) {
        x = Math.max(0, Math.round((Date.parse(c.due_date) - Date.parse(minDue)) / 86_400_000)) * 80;
      }
      return {
        id: c.id,
        title: c.title,
        nodeType: c.node_type,
        x,
        y: saved ? saved.y : i * 4 + y, // tiny per-index nudge keeps siblings distinct
        layoutId: saved?.id,
        collapsed: saved?.collapsed ?? false,
        groupId: saved?.group_id ?? null,
        dueDate: c.due_date,
      };
    });

    const edges: FlowEdge[] = inSetEdges.map((e) => ({ id: e.id, predecessorId: e.predecessor_id, successorId: e.successor_id, edgeType: e.edge_type }));
    const groups = groupRows.filter(mine).map(toDiagramGroup);
    return { nodes, edges, groups, tree, edgeIndex };
  }, [tree, edgeRows, layoutRows, groupRows, diagramId, mode]);
}

export interface GanttBar {
  taskId: string;
  title: string;
  /** Day offsets from the chart's first day. */
  startDay: number;
  endDay: number;
  onCriticalPath: boolean;
}

export interface GanttView {
  bars: GanttBar[];
  edges: { predecessorId: string; successorId: string }[];
  /** First day of the chart (IsoDate) and total day span. */
  fromDate: IsoDate | null;
  days: number;
  criticalPathIds: string[];
}

/**
 * Gantt view-model (§12.2): one bar per descendant task (committed-block span,
 * else a due-date day), dependency edges, and the critical path (longest path
 * over estimates, from core). Day offsets are relative to the earliest dated
 * item so the screen can lay out a simple time axis.
 */
export function useGantt(projectId: string | null, now: Instant): GanttView {
  const { factContext: ctx, rows, mappedScheduleBlocks } = useCoreData();
  const edgeRows = rows.edges;

  return useMemo(() => {
    if (projectId === null) return { bars: [], edges: [], fromDate: null, days: 0, criticalPathIds: [] };
    const tz = ctx.timezone;
    const dr = ctx.dayResetHour;
    const tasks = descendantsOf(ctx.tree, projectId).filter((n) => n.node_type === 'task');
    const taskIds = new Set(tasks.map((t) => t.id));
    const allEdges = edgesOf(edgeRows);

    // committed-block span per task
    const span = new Map<string, { start: IsoDate; end: IsoDate }>();
    for (const b of mappedScheduleBlocks) {
      const held = b.status === 'committed' ? blockTaskIds(b).filter((id) => taskIds.has(id)) : [];
      if (held.length === 0) continue;
      // an all-day item covers its calendar dates; its end is the midnight after the last
      const whole = b.all_day ? allDayDates(isoToEpochMillis(b.starts_at), isoToEpochMillis(b.ends_at), tz) : null;
      const s = whole ? whole[0]! : bucketDate(b.starts_at, dr, tz);
      const e = whole ? whole.at(-1)! : bucketDate(b.ends_at, dr, tz);
      for (const id of held) {
        const cur = span.get(id);
        span.set(id, { start: cur && cur.start < s ? cur.start : s, end: cur && cur.end > e ? cur.end : e });
      }
    }

    const cp = criticalPath(tasks, allEdges.filter((e) => taskIds.has(e.predecessor_id) && taskIds.has(e.successor_id)));
    const criticalPathIds = cp.ok ? [...cp.value.nodeIds] : [];
    const cpSet = new Set(criticalPathIds);

    // pick each task's [start,end] dates: block span, else due_date (single day)
    const dated = tasks
      .map((t) => {
        const sp = span.get(t.id);
        if (sp) return { task: t, start: sp.start, end: sp.end };
        if (t.due_date) return { task: t, start: t.due_date, end: t.due_date };
        return null;
      })
      .filter((d): d is { task: Node; start: IsoDate; end: IsoDate } => d !== null);

    if (dated.length === 0) return { bars: [], edges: [], fromDate: null, days: 0, criticalPathIds };

    const today = ctx.today(now);
    let fromDate = today;
    let toDate = today;
    for (const d of dated) {
      if (d.start < fromDate) fromDate = d.start;
      if (d.end > toDate) toDate = d.end;
    }
    const dayOffset = (date: IsoDate): number => Math.round((Date.parse(date) - Date.parse(fromDate)) / 86_400_000);
    const days = dayOffset(toDate) + 1;

    const bars: GanttBar[] = dated
      .map((d) => ({
        taskId: d.task.id,
        title: d.task.title,
        startDay: dayOffset(d.start),
        endDay: dayOffset(d.end) + 1,
        onCriticalPath: cpSet.has(d.task.id),
      }))
      .sort((a, b) => a.startDay - b.startDay || (a.title < b.title ? -1 : 1));

    const edges = allEdges
      .filter((e) => taskIds.has(e.predecessor_id) && taskIds.has(e.successor_id))
      .map((e) => ({ predecessorId: e.predecessor_id, successorId: e.successor_id }));

    return { bars, edges, fromDate, days, criticalPathIds };
  }, [ctx, edgeRows, mappedScheduleBlocks, projectId, now]);
}

/** Automation rules (§9) for the rule editor. */
export function useRules(): AutomationRule[] {
  const rows = useRows(Q_RULES);
  return useMemo(() => rows.map(toAutomationRule).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)), [rows]);
}

/** Blocker rules (§9) for the blocker editor — served warm (§7.14). */
export function useBlockers(): BlockerRule[] {
  const { rows } = useCoreData();
  return useMemo(() => rows.blocker_rules.map(toBlockerRule).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)), [rows.blocker_rules]);
}

export interface AggregateRow {
  subjectKind: 'habit' | 'node' | 'user';
  subjectId: string | null;
  metric: string;
  value: unknown;
  computedAt: string;
  computedBy: 'client' | 'server';
}

export interface UserSettingsView {
  hasRow: boolean;
  dayResetHour: number;
  timezone: string;
  /** Where the forecast is for, or null before one is picked. */
  weatherLocation: Place | null;
  /** Annex L built-in automation. Opt-OUT: no row (or no column) still means ON. */
  journalDayLog: boolean;
  /** "Use this device's timezone": the account's zone follows the device's. Opt-OUT. */
  timezoneFollowDevice: boolean;
  /** Reserved hours: kept free of scheduled work (the Agenda stripes them). The default until set. */
  reservedHours: readonly ReservedRange[];
  /** True once the user has set their own (false: the default is showing). */
  reservedHoursSet: boolean;
  /** Sessions count by their focus factor, and clocking out asks for it. Opt-OUT. */
  focusFactorEnabled: boolean;
}

/** User settings row, with architecture defaults when a fresh account has not synced one yet. */
export function useUserSettings(): UserSettingsView {
  const { rows } = useCoreData();
  return useMemo(() => settingsViewOf(rows.user_settings), [rows.user_settings]);
}
const settingsViewOf = sharedMemo((settingsRows: readonly Row[]): UserSettingsView => {
  const row = settingsRows[0] ? toUserSettings(settingsRows[0]) : null;
  return {
    hasRow: row !== null,
    dayResetHour: row?.day_reset_hour ?? 4,
    timezone: row?.timezone ?? 'America/New_York',
    weatherLocation: row?.weather_location ?? null,
    journalDayLog: row?.journal_day_log ?? DEFAULT_JOURNAL_DAY_LOG,
    timezoneFollowDevice: row?.timezone_follow_device ?? DEFAULT_TIMEZONE_FOLLOW_DEVICE,
    reservedHours: row?.reserved_hours ?? DEFAULT_RESERVED_HOURS,
    reservedHoursSet: (row?.reserved_hours ?? null) !== null,
    focusFactorEnabled: row?.focus_factor_enabled ?? DEFAULT_FOCUS_FACTOR_ENABLED,
  };
});

/**
 * The generated "Day log" for one journal day (Annex L), or null when the flag
 * is off or the day holds nothing. DERIVED at render from the warm provider —
 * there is no day-log table, no writer, and nothing to reconcile.
 *
 * Two properties come free from reading the provider's MERGED rows:
 * - offline-instant: a pending `node.check_off` has already patched the facts,
 *   so the footer updates in the same render pass with zero write code;
 * - every mutation path is covered by construction — a completion from the timer
 *   review path, an automation spawn, a restored import all change the same
 *   inputs, so there is no per-verb collector to keep in sync with the commands.
 *
 * Memoized on `[rows.schedule_blocks, ctx, date]` — NOT on `now`, so unlike
 * `useWorklist` it never recomputes on the 1-second tick.
 */
export function useDayLog(date: IsoDate): DayLogEntries | null {
  const { factContext: ctx, mappedScheduleBlocks, mappedTimeEntries } = useCoreData();
  const { journalDayLog } = useUserSettings();
  const breaks = useBreaks();
  const timezoneChanges = useTimezoneChanges();
  return useMemo(() => {
    if (!journalDayLog) return null;
    return computeDayLog({
      date,
      nodes: ctx.tree.byId.values(), // live nodes only (tombstones excluded)
      blocks: mappedScheduleBlocks,
      timeEntries: mappedTimeEntries,
      breaks,
      timezoneChanges,
      dayResetHour: ctx.dayResetHour,
      timezone: ctx.timezone,
    });
  }, [ctx, mappedScheduleBlocks, mappedTimeEntries, breaks, timezoneChanges, date, journalDayLog]);
}

/**
 * Every finished break on this device's replica (`breaks`, migration 0018), as the
 * day log reads them. Overlay-merged, so a break shows in the log the moment it is
 * logged, before the server has it.
 */
export function useBreaks(): DayLogBreak[] {
  const rows = useRows('SELECT * FROM breaks WHERE deleted_at IS NULL');
  return useMemo(() => breaksOf(rows), [rows]);
}
const breaksOf = sharedMemo((rows: readonly Row[]): DayLogBreak[] =>
  rows.map((r) => ({
    id: String(r['id']),
    started_at: String(r['started_at'] ?? ''),
    ended_at: String(r['ended_at'] ?? ''),
    planned_minutes: Number(r['planned_minutes'] ?? 0),
    deleted_at: r['deleted_at'] == null ? null : String(r['deleted_at']),
  })),
);

/** The saved plans of the Agenda (`agenda_plans`, migration 0033), in their order. Overlay-merged. */
export function useAgendaPlans(): AgendaPlan[] {
  const rows = useRows('SELECT * FROM agenda_plans WHERE deleted_at IS NULL');
  return useMemo(
    () =>
      rows
        .map(toAgendaPlan)
        .sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : a.id < b.id ? -1 : 1)),
    [rows],
  );
}

/**
 * Every change of the account's timezone on this device's replica
 * (`timezone_changes`, migration 0021), as the day log reads them (it sorts them).
 * Overlay-merged, so a change shows the moment it is made, before the server has it.
 */
export function useTimezoneChanges(): DayLogTimezoneChange[] {
  const rows = useRows('SELECT * FROM timezone_changes WHERE deleted_at IS NULL');
  return useMemo(() => timezoneChangesOf(rows), [rows]);
}
const timezoneChangesOf = sharedMemo((rows: readonly Row[]): DayLogTimezoneChange[] =>
  rows.map((r) => ({
    id: String(r['id']),
    changed_at: String(r['changed_at'] ?? ''),
    from_timezone: String(r['from_timezone'] ?? ''),
    to_timezone: String(r['to_timezone'] ?? ''),
    cause: r['cause'] === 'manual' ? ('manual' as const) : ('device' as const),
    deleted_at: r['deleted_at'] == null ? null : String(r['deleted_at']),
  })),
);

/**
 * Every day's generated log in one pass, keyed by day — what the Journal screen's
 * project / vision filter reads to decide which days a project or vision touches.
 * Same inputs and the same core function as `useDayLog`, so the two cannot
 * disagree; one traversal instead of one per listed day. Empty when the built-in
 * automation is off.
 */
export function useDayLogsByDate(): ReadonlyMap<IsoDate, DayLogEntries> {
  const { factContext: ctx, mappedScheduleBlocks, mappedTimeEntries } = useCoreData();
  const { journalDayLog } = useUserSettings();
  const breaks = useBreaks();
  const timezoneChanges = useTimezoneChanges();
  return useMemo(
    () => (journalDayLog ? dayLogsByDateOf(ctx, mappedScheduleBlocks, mappedTimeEntries, breaks, timezoneChanges) : new Map<IsoDate, DayLogEntries>()),
    [ctx, mappedScheduleBlocks, mappedTimeEntries, breaks, timezoneChanges, journalDayLog],
  );
}
const dayLogsByDateOf = sharedMemo(
  (
    ctx: FactContext,
    blocks: readonly ScheduleBlock[],
    timeEntries: readonly TimeEntry[],
    breaks: readonly DayLogBreak[],
    timezoneChanges: readonly DayLogTimezoneChange[],
  ): ReadonlyMap<IsoDate, DayLogEntries> =>
    computeDayLogsByDate(
      { nodes: ctx.tree.byId.values(), blocks, timeEntries, breaks, timezoneChanges },
      { dayResetHour: ctx.dayResetHour, timezone: ctx.timezone },
    ),
);

/** Server-computed aggregates (burndown, streaks, …) with their freshness. */
export function useAggregates(): AggregateRow[] {
  const rows = useRows('SELECT * FROM computed_aggregates WHERE deleted_at IS NULL');
  return useMemo(
    () =>
      rows.map(toComputedAggregate).map((a) => ({
        subjectKind: a.subject_kind,
        subjectId: a.subject_id,
        metric: a.metric,
        value: a.value,
        computedAt: a.computed_at,
        computedBy: a.computed_by,
      })),
    [rows],
  );
}

/** Optimistic command writers bound to the live PowerSync database. */
/**
 * Commands DISPATCHED but not yet written to the queue.
 *
 * `client_commands` is the durable record of unsynced work, but a command only
 * lands there once `store.enqueue` has completed its SQLite transaction — and a
 * screen that paints optimistically is already showing the change before that.
 * Without this counter the sync indicator reads "synced" across exactly the
 * window in which the user has been shown a change that is not recorded
 * anywhere yet. Same external-store shape as PRODUCED above.
 */
let inFlight = 0;
const inFlightListeners = new Set<() => void>();
function bumpInFlight(delta: number): void {
  inFlight += delta;
  for (const l of inFlightListeners) l();
}
function subscribeInFlight(cb: () => void): () => void {
  inFlightListeners.add(cb);
  return () => {
    inFlightListeners.delete(cb);
  };
}

/** Count a command from dispatch until it settles, however it settles. */
function trackInFlight<T>(result: T): T {
  if (!(result instanceof Promise)) return result;
  bumpInFlight(1);
  return result.finally(() => bumpInFlight(-1)) as T;
}

/**
 * The command set of an account, shared by every component that writes: each set has its
 * own device clock (HLC), and two clocks that never read each other can hand out the same
 * stamp, or a lower one after the computer's clock moves back.
 */
const commandSets = new WeakMap<object, WeakMap<CommandContext, PrismsCommands>>();
function commandsFor(db: object, ctx: CommandContext): PrismsCommands {
  let byCtx = commandSets.get(db);
  if (byCtx === undefined) commandSets.set(db, (byCtx = new WeakMap()));
  let commands = byCtx.get(ctx);
  if (commands === undefined) byCtx.set(ctx, (commands = trackedCommands(db as SqlExecutor, ctx)));
  return commands;
}

function trackedCommands(sql: SqlExecutor, ctx: CommandContext): PrismsCommands {
  // The two-layer overlay store over PowerSync's SQLite (execute/getAll/writeTransaction).
  const base = createCommands(createSqlOverlayStore(sql), ctx, {}, { snapshots: createSqlDeletedSnapshots(sql) });
  // Wrapped so EVERY command is counted while in flight, not just the ones a
  // screen happens to remember to report. Behaviour is untouched: the same
  // promise is returned, rejections included.
  const tracked: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(base)) {
    tracked[name] =
      typeof value === 'function'
        ? (...args: unknown[]) => trackInFlight((value as (...a: unknown[]) => unknown).apply(base, args))
        : value;
  }
  return tracked as unknown as PrismsCommands;
}

export function useCommands(ctx: CommandContext): PrismsCommands {
  const db = usePowerSync() as object | null;
  // (no database, in a unit test: nothing to share the set by)
  return useMemo(() => (db ? commandsFor(db, ctx) : trackedCommands(db as unknown as SqlExecutor, ctx)), [db, ctx]);
}

export interface SyncQueueState {
  /** Unsynced commands: queued on disk, plus any still being written to the queue. */
  pending: number;
  /** There is work this device has accepted but the server has not acknowledged. */
  busy: boolean;
}

const Q_PENDING = "SELECT count(*) AS n FROM client_commands WHERE status = 'pending'";
const NO_PARAMS: readonly unknown[] = [];

/**
 * What the sync indicator should actually say. Connection state alone is not
 * sync state: a connected client with a queue behind it is mid-sync, not synced.
 */
export function useSyncQueue(): SyncQueueState {
  // (whether there is a pool never changes for a mounted component, as in useRowsRead)
  const queryPool = useQueryPool();
  const queued = queryPool
    ? usePooledRows(queryPool, Q_PENDING, Q_PENDING, NO_PARAMS)
    : useQuery<{ n: number }>("SELECT count(*) AS n FROM client_commands WHERE status = 'pending'", [], WATCH_OPTS);
  const dispatching = useSyncExternalStore(
    subscribeInFlight,
    () => inFlight,
    () => 0,
  );
  const pending = Number(queued.data?.[0]?.['n'] ?? 0) + dispatching;
  return { pending, busy: pending > 0 };
}

export interface ReviewItemView {
  id: string;
  itemType: string;
  severity: string;
  title: string;
  detail: string;
  status: string;
  commandId: string | null;
  createdAt: string;
}

/**
 * The conflict/rejection inbox (§7.13): open, server-synced `sync_review_items`,
 * newest first. The server (M5) and jobs (M6) create them — command rejections,
 * dependency rejections, HLC conflicts, stale suggestions, automation drift/
 * backstop, schema blocks, import/sync warnings — and they stream down here.
 *
 * Read BROADLY (no status filter) and re-apply `status='open'` on the MERGED row:
 * an optimistic review.resolve/dismiss (M10) flips status in the overlay, but
 * useRows evaluates the SQL predicate only against the replica — so a just-closed
 * item (and any server-side soft-deleted one) must be post-filtered out here.
 */
export function useReviewInbox(): ReviewItemView[] {
  const rows = useRows(Q_REVIEW);
  return useMemo(
    () =>
      rows
        .filter((r) => String(r['status'] ?? 'open') === 'open' && r['deleted_at'] == null)
        .map((r) => ({
          id: String(r['id']),
          itemType: String(r['item_type']),
          severity: String(r['severity'] ?? 'warning'),
          title: String(r['title'] ?? ''),
          detail: typeof r['detail'] === 'string' ? r['detail'] : JSON.stringify(r['detail'] ?? ''),
          status: String(r['status'] ?? 'open'),
          commandId: r['command_id'] == null ? null : String(r['command_id']),
          createdAt: String(r['created_at'] ?? ''),
        }))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1)),
    [rows],
  );
}

/**
 * A `long_session` review item joined to the LIVE time entry it is about (the
 * item's own detail is a snapshot from when the server flagged it — the user
 * may have clocked out or corrected the end since).
 */
export interface LongSessionView {
  detail: LongSessionDetail;
  /** The current entry, or null if it is gone (deleted / not synced yet). */
  entry: TimeEntry | null;
  taskTitle: string;
}

/** itemId → the long-session context for every open `long_session` item. */
export function useLongSessions(items: readonly ReviewItemView[]): Map<string, LongSessionView> {
  const { rows, tree } = useCoreData();
  return useMemo(() => {
    const out = new Map<string, LongSessionView>();
    for (const it of items) {
      if (it.itemType !== 'long_session') continue;
      const detail = parseLongSessionDetail(it.detail);
      if (!detail) continue;
      const row = rows.time_entries.find((r) => r['id'] === detail.entry_id && r['deleted_at'] == null);
      out.set(it.id, { detail, entry: row ? timeEntryOf(row) : null, taskTitle: tree.byId.get(detail.task_id)?.title ?? 'task' });
    }
    return out;
  }, [items, rows.time_entries, tree]);
}

/** How far back the Review tab looks for sessions waiting on a review. */
export const CLOCK_LOG_DAYS = 14;

/** One closed clock-in, as the Review tab's log shows it. */
export interface LoggedSession {
  entry: TimeEntry;
  taskId: string;
  taskTitle: string;
  /** Is the task done right now? (a review that "completes" it must not re-complete a reopened task) */
  taskDone: boolean;
  /** Split-credited minutes between clock-in and clock-out, before the focus multiple. */
  minutes: number;
  /** True when any portion of this session overlapped another task's session. */
  split: boolean;
  /** True when start or end was manually edited from its original recorded instant. */
  edited: boolean;
  /** Recompute split-credited minutes and split flag for an edited clock-out instant. */
  splitAtEnd?: (endedAtIso: string) => { minutes: number; split: boolean };
  /** Has a focus multiple been assigned (a review saved)? A session closed with "Later" has not. */
  reviewed: boolean;
}

/**
 * The closed clock-ins of the last `CLOCK_LOG_DAYS` days, newest first — the
 * Review tab's source of sessions: those never reviewed (closed with "Review
 * later") come with `reviewed: false` and are its review items, where the focus
 * multiple (§1.2) is assigned; until then they count at 1.0.
 */
export function useRecentSessions(now: Instant): LoggedSession[] {
  const { mappedTimeEntries, tree } = useCoreData();
  return useMemo(() => recentSessionsOf(mappedTimeEntries, tree, now), [mappedTimeEntries, tree, now]);
}
const recentSessionsOf = sharedMemo((all: readonly TimeEntry[], tree: TreeIndex, now: Instant): LoggedSession[] => {
  const since = now - CLOCK_LOG_DAYS * 24 * 60 * 60 * 1000;
  const splitStats = splitEntrySummaries(all);
  const out: LoggedSession[] = [];
  for (const entry of all) {
    if (entry.ended_at === null || entry.deleted_at !== null) continue;
    if (isoToEpochMillis(entry.ended_at) < since) continue;
    const task = tree.byId.get(entry.task_id);
    const stat = splitStats.get(entry.id);
    out.push({
      entry,
      taskId: entry.task_id,
      taskTitle: task?.title ?? 'task',
      taskDone: task?.completed_at != null,
      minutes: stat?.minutes ?? rawMinutes(entry),
      split: stat?.split ?? false,
      edited: isTimeEntryEdited(entry),
      splitAtEnd: (endedAtIso: string) => {
        const edited = all.map((e) => (e.id === entry.id ? { ...e, ended_at: endedAtIso } : e));
        const next = splitEntrySummaries(edited).get(entry.id);
        return { minutes: next?.minutes ?? 0, split: next?.split ?? false };
      },
      reviewed: entry.focus_factor !== null,
    });
  }
  return out.sort((a, b) => (a.entry.started_at < b.entry.started_at ? 1 : a.entry.started_at > b.entry.started_at ? -1 : a.entry.id < b.entry.id ? 1 : -1));
});

// --- tags (confirmable event tags) ----------------------------------------

/** A tag placed on a block plus its current answer (pending = no live answer). */
export interface BlockTagView {
  tag: Tag;
  /** The placement row id (to answer/unplace). */
  placementId: string;
  /** The live answer row id, or null when pending (to clear back to pending). */
  answerId: string | null;
  answer: TagAnswerValue | 'pending';
}

/** The reusable tag catalog for the picker (non-deleted, label-sorted). */
export function useTagCatalog(): Tag[] {
  const rows = useRows('SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY label');
  return useMemo(() => rows.map(toTag), [rows]);
}

/** Tags placed on one schedule block with their yes/no/pending answers (§ tags). */
export function useBlockTags(blockId: string): BlockTagView[] {
  const placements = useRows('SELECT * FROM tag_placements WHERE deleted_at IS NULL');
  const tags = useRows('SELECT * FROM tags WHERE deleted_at IS NULL');
  const answers = useRows('SELECT * FROM tag_answers WHERE deleted_at IS NULL');
  return useMemo(() => {
    const tagById = new Map(tags.map((r) => { const t = toTag(r); return [t.id, t] as const; }));
    const answerByPlacement = new Map(answers.map((r) => { const a = toTagAnswer(r); return [a.placement_id, a] as const; }));
    const out: BlockTagView[] = [];
    for (const row of placements) {
      const p = toTagPlacement(row);
      if (p.block_id !== blockId) continue;
      const tag = tagById.get(p.tag_id);
      if (!tag) continue;
      const ans = answerByPlacement.get(p.id) ?? null;
      out.push({ tag, placementId: p.id, answerId: ans?.id ?? null, answer: ans?.value ?? 'pending' });
    }
    return out.sort((a, b) => a.tag.label.localeCompare(b.tag.label));
  }, [placements, tags, answers, blockId]);
}

// --- journal (a note on any calendar day, D3) -----------------------------

// One ref-counted month-subscription manager per PowerSync db, module-scoped so
// several mounted journal views SHARE holds (the Agenda + a day panel on the same
// month subscribe once). WeakMap → GC'd with the db on account switch.
const journalSubs = new WeakMap<object, JournalMonthSubscriptions>();
function journalSubsFor(db: object): JournalMonthSubscriptions {
  let mgr = journalSubs.get(db);
  if (!mgr) {
    mgr = createJournalMonthSubscriptions(db as unknown as StreamSubscriber);
    journalSubs.set(db, mgr);
  }
  return mgr;
}

/** A note's tags are parsed once per save of that note, not of every note on every save. */
const journalEntryOf = perRow(toJournalEntry);

export interface JournalMonthsRead {
  entries: JournalEntry[];
  isLoading: boolean;
  /** The rows are the live read, not a stale cache stand-in (see `RowsRead`). */
  isSettled: boolean;
}

/**
 * The journal notes for the given month(s), reactive + merged with the overlay
 * (D3). HOLDS the month subscriptions while mounted (ref-counted) so the rows
 * sync down lazily — a fresh device pulls ZERO journal rows until a month is
 * viewed — and releases on unmount/month change (PowerSync's TTL then evicts).
 * Pass the month(s) covering the visible range; a week can span two months, so
 * pass both. Overlay-only inserts (a new day not yet synced) are filtered to the
 * requested months since `mergeTable` appends them regardless of the SQL filter.
 */
export function useJournalMonths(monthKeys: readonly string[]): JournalMonthsRead {
  const db = usePowerSync();
  const key = useMemo(() => [...new Set(monthKeys)].sort(), [monthKeys.join('\0')]);

  const mgr = journalSubsFor(db as unknown as object);
  useEffect(() => {
    const releases = key.map((m) => mgr.hold(m));
    return () => {
      for (const release of releases) release();
    };
  }, [mgr, key]);

  /**
   * `isLoading` deliberately reflects only the LOCAL read, never "has this month
   * finished its first sync". Gating on first sync looks right online and is a
   * trap offline: `waitForFirstSync` never resolves without a connection, so the
   * day panel sat on "Loading…" forever with the note already in local SQLite —
   * caught by the offline e2e. The title no longer needs that gate anyway: it is
   * blank until the ENTRY exists, which is a fact the local read establishes.
   */
  // The rows come from the provider's one journal read, opened at boot — not a
  // watch of this hook's own, which queued behind every read already open and
  // kept the note on "Loading…" for seconds (see `journalQ` in the provider).
  const journal = useJournalRead();
  const overlay = useOverlayRead();
  useHoldReady(journal.isLoading);
  const effects = overlay.byTable.get('journal_entries') ?? EMPTY_EFFECTS;
  const entries = useMemo(() => {
    const rows = effects.length === 0 ? journal.rows : (mergeTable(journal.rows, effects) as Row[]);
    return rows
      .filter((r) => r['deleted_at'] == null && key.includes(String(r['month_key'] ?? '')))
      .map(journalEntryOf)
      .sort((a, b) => (a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : 0));
  }, [journal.rows, effects, key]);
  return { entries, isLoading: journal.isLoading, isSettled: !journal.isLoading && !overlay.isLoading };
}

export interface JournalDayRead {
  entry: JournalEntry | null;
  isLoading: boolean;
  /**
   * The day has actually been READ — so `entry` (and each of its fields) is the
   * live value, and `entry === null` means "this day has no note", not "not yet".
   * The title default keys off this: "Untitled" is a claim that the note has
   * NO title, and that must be a fact rather than an assumption.
   */
  isSettled: boolean;
}

export interface PeriodNotesRead {
  /** Every live week, month and quarter note, oldest first. */
  notes: PeriodNote[];
  isLoading: boolean;
  /** As `JournalDayRead.isSettled`: a note that is not here does not exist. */
  isSettled: boolean;
}

/**
 * The Journal's week, month and quarter notes (`period_notes`, migration 0043). They are
 * always synced, so unlike the notes of days there is no month to hold. Overlay-merged.
 */
export function usePeriodNotes(): PeriodNotesRead {
  const { data, isLoading, isSettled } = useRowsRead('SELECT * FROM period_notes WHERE deleted_at IS NULL');
  const notes = useMemo(() => periodNotesOf(data), [data]);
  return useMemo(() => ({ notes, isLoading, isSettled }), [notes, isLoading, isSettled]);
}
const periodNotesOf = sharedMemo((rows: readonly Row[]): PeriodNote[] =>
  rows.map(toPeriodNote).sort((a, b) => (a.starts_on < b.starts_on ? -1 : a.starts_on > b.starts_on ? 1 : 0)),
);

/** The note of one period (or null). `startsOn` is its start, as `notePeriodStart` names it. */
export function usePeriodNote(period: NotePeriod, startsOn: string): { entry: PeriodNote | null; isLoading: boolean; isSettled: boolean } {
  const { notes, isLoading, isSettled } = usePeriodNotes();
  const entry = useMemo(() => notes.find((n) => n.period === period && n.starts_on === startsOn) ?? null, [notes, period, startsOn]);
  return { entry, isLoading, isSettled };
}

/** One day's note (or null), derived from its month subscription (D3). */
export function useJournalDay(date: string): JournalDayRead {
  const months = useMemo(() => [date.slice(0, 7)], [date]);
  const { entries, isLoading, isSettled } = useJournalMonths(months);
  const entry = useMemo(() => entries.find((e) => e.entry_date === date) ?? null, [entries, date]);
  return { entry, isLoading, isSettled };
}
