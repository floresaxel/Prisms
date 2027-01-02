/**
 * Persistent client read layer (1.4 §7.14, Fix A; M11).
 *
 * v1.0 mounted every screen's reactive subscriptions per navigation: a single
 * screen could open 12+ `SELECT *` watches, and `useFactContext` fanned out 9 of
 * them, so a tab switch cold-re-subscribed and rebuilt the fact/tree index every
 * time (the visible read-path flash).
 *
 * `PrismsDataProvider` is mounted ONCE above the router (inside
 * `PowerSyncContext.Provider`, above the route switch) and owns, for the whole
 * authenticated session:
 *   - one merged (replica + overlay) subscription per provider-shared table (the
 *     9 base tables of the Table→Owner Matrix), plus a single `overlay_effects`
 *     subscription partitioned in memory (so the merge stays the two-layer read
 *     of §7.2 without a per-table overlay watch);
 *   - the derived `FactContext`/`TreeIndex`, built once and memoized on the row
 *     sets — NOT rebuilt on navigation or on the 1s `now` tick.
 * Screens read this warm context by reference; navigating creates/closes no
 * shared subscription and re-runs no base derivation.
 *
 * It does NOT change the db identity used by writers: `createCommands` still
 * binds to the live `usePowerSync()` db (M8), so the command-envelope upload and
 * overlay rollback are unchanged. A later §7.12 `StatusIndex` would live here as a
 * single session-scoped member (status is still computed live in selectors today).
 */
import { createContext, useContext, useDeferredValue, useEffect, useMemo, useRef, type ReactNode } from 'react';

import { useStatus } from '@powersync/react';
import { consumedMinutesByTask, type FactContext, type OverlayEffect, type ScheduleBlock, type TimeEntry, type TreeIndex } from '@prisms/core';

import { archivedIds, focusFactorOn, fullTimeEntryOf, maintain, mergeOnce, newEngine, NO_OVERLAY, scheduleBlockOf, sliceOverlay, timeEntryOf, type Merged, type SharedRows } from './shared-rows';
import { useQuery, type SharedQuery } from './shared-query';
import { isWarmPoolDb, WarmQueryPool, type Row } from './warm-query-pool';

export type { SharedRows } from './shared-rows';

const EMPTY_ROWS: Row[] = [];

/** Parse an `overlay_effects` row into the pure-core effect shape (shared with `useRows`). */
export const toOverlayEffect = (r: Row): OverlayEffect => {
  const raw = r['fields'];
  let fields: OverlayEffect['fields'] = {};
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      fields = JSON.parse(raw) as OverlayEffect['fields'];
    } catch {
      fields = {};
    }
  }
  return {
    command_id: String(r['command_id']),
    hlc: String(r['hlc']),
    table: String(r['table_name']),
    row_id: String(r['row_id']),
    op: r['op'] as OverlayEffect['op'],
    fields,
    seq: Number(r['seq'] ?? 0),
  };
};

/**
 * The pending optimistic effects, as the provider's ONE `overlay_effects`
 * subscription read them. Screen-local reads merge their table's slice from here
 * rather than each opening an overlay watch of its own: a watch is a round-trip
 * to the database worker, and eleven of them asking the same table the same
 * question were a third of the queries a cold load made before its first row.
 */
export interface OverlayRead {
  /** Pending effects by `table_name`; a table with none has no entry. */
  byTable: ReadonlyMap<string, readonly OverlayEffect[]>;
  /** No overlay result yet this session — a merged read may still be missing a pending write. */
  isLoading: boolean;
  isFetching: boolean;
}

/**
 * Every journal note on this device, as the provider's one `journal_entries` read
 * has it (replica rows only; `useJournalMonths` merges the overlay and filters to
 * its months). Only the months something has held are synced down, so this stays
 * small.
 */
export interface JournalRead {
  rows: Row[];
  /** No result yet this session. */
  isLoading: boolean;
  isFetching: boolean;
}

export interface PrismsData {
  /** The session-scoped fact context (built once, memoized on the shared rows). */
  factContext: FactContext;
  /** The session-scoped tree index (= `factContext.tree`). */
  tree: TreeIndex;
  /**
   * Ids of every archived roadmap and every node under it. They are NOT in `tree` or `factContext`:
   * only the archive views (useFullNodeTree) read them.
   */
  archived: ReadonlySet<string>;
  /** The merged shared row sets. */
  rows: SharedRows;
  /** Pre-mapped time entries (memoized once per rows.time_entries change); each counts in full while the focus factor is off. */
  mappedTimeEntries: readonly TimeEntry[];
  /** Pre-mapped schedule blocks (memoized once per rows.schedule_blocks change). */
  mappedScheduleBlocks: readonly ScheduleBlock[];
  /** Pre-split consumed minutes per task (memoized once per time_entries change). */
  consumedByTask: ReadonlyMap<string, number>;
  /** The shared overlay read, for the screen-local merges in `hooks.ts`. */
  overlay: OverlayRead;
  /** The journal notes, read at boot (see `journalQ`). */
  journal: JournalRead;
  /** A shared subscription is refetching (any base table). */
  isFetching: boolean;
  /**
   * §7.14: first base result produced AND (PowerSync first sync complete this
   * session OR a base row already exists). Grounds M12's skeleton gating so a
   * fresh empty-replica login shows a skeleton, an offline populated reload does
   * not stick on one. Exposed here; consumed by the screens in M12 (Fix C).
   */
  isHydrated: boolean;
  /**
   * Every provider-owned local read (the 9 base tables + journal + overlay) has
   * produced its initial result. Used by initial boot reveal so blur-in waits
   * briefly for all shared tables rather than streaming them in after nodes.
   */
  isReady: boolean;
  /** Shared warm deduplicated query pool, this provider's reads and the screen-local ones (null when db lacks customQuery). */
  queryPool: WarmQueryPool | null;
}

/** What every screen's lists are made of: the merged shared rows and what is derived from them. */
export type CoreData = Pick<PrismsData, 'factContext' | 'tree' | 'archived' | 'rows' | 'mappedTimeEntries' | 'mappedScheduleBlocks' | 'consumedByTask'>;
/** Where the session's reads stand. */
export type SessionRead = Pick<PrismsData, 'isFetching' | 'isHydrated' | 'isReady'>;

/**
 * The same data in slices, each a context of its own, so a component re-renders for the
 * slice it reads: a note, a tag answer or a boot flag changes nothing for a task list.
 * `all` is every slice in one, for `usePrismsData`.
 */
interface Bundle {
  all: PrismsData;
  core: CoreData;
  overlay: OverlayRead;
  journal: JournalRead;
  session: SessionRead;
  pool: WarmQueryPool | null;
}

const BundleContext = createContext<Bundle | null>(null);
const CoreContext = createContext<CoreData | null>(null);
const OverlayContext = createContext<OverlayRead | null>(null);
const JournalContext = createContext<JournalRead | null>(null);
const SessionContext = createContext<SessionRead | null>(null);
const PoolContext = createContext<WarmQueryPool | null>(null);

function Scope({ bundle, children }: { bundle: Bundle; children: ReactNode }) {
  return (
    <BundleContext.Provider value={bundle}>
      <PoolContext.Provider value={bundle.pool}>
        <SessionContext.Provider value={bundle.session}>
          <JournalContext.Provider value={bundle.journal}>
            <OverlayContext.Provider value={bundle.overlay}>
              <CoreContext.Provider value={bundle.core}>{children}</CoreContext.Provider>
            </OverlayContext.Provider>
          </JournalContext.Provider>
        </SessionContext.Provider>
      </PoolContext.Provider>
    </BundleContext.Provider>
  );
}

export function PrismsDataProvider({ children, db }: { children: ReactNode; db?: unknown }) {
  const status = useStatus();

  const queryPool = useMemo(() => (isWarmPoolDb(db) ? new WarmQueryPool(db) : null), [db]);
  useEffect(() => {
    queryPool?.keep();
    return () => queryPool?.release();
  }, [queryPool]);

  // ONE overlay subscription for the whole store, partitioned by table in memory.
  const overlayQ = useQuery<Row>(queryPool, 'SELECT command_id, hlc, table_name, row_id, op, fields, seq FROM overlay_effects');
  const overlayRows = overlayQ.data ?? EMPTY_ROWS;
  const slicesRef = useRef(NO_OVERLAY);
  const overlayByTable = useMemo(() => (slicesRef.current = sliceOverlay(slicesRef.current, overlayRows, toOverlayEffect)).byTable, [overlayRows]);

  /**
   * The journal notes, read HERE rather than by the screen that shows them. Every
   * watched query is a turn on the database worker's one connection, and they are
   * served in the order they were opened, a few hundred milliseconds apart while
   * sync is connecting. Opened by the Agenda's note panel on mount, this read
   * queued behind every screen-local read the shell had already opened, and the
   * note sat on "Loading…" for seconds after the calendar had drawn — an empty
   * day included. Opened second, it lands with the calendar's own data.
   */
  const journalQ = useQuery<Row>(queryPool, 'SELECT * FROM journal_entries WHERE deleted_at IS NULL');
  const journal = useMemo<JournalRead>(
    () => ({ rows: journalQ.isLoading ? EMPTY_ROWS : (journalQ.data ?? EMPTY_ROWS), isLoading: journalQ.isLoading, isFetching: journalQ.isFetching }),
    [journalQ.data, journalQ.isLoading, journalQ.isFetching],
  );

  // The 9 provider-shared base subscriptions. `nodes` is unfiltered (tombstones
  // included for Dashboard); the rest match the v1.0 per-hook active filters.
  const nodesQ = useQuery<Row>(queryPool, 'SELECT * FROM nodes');
  const edgesQ = useQuery<Row>(queryPool, 'SELECT * FROM edges WHERE deleted_at IS NULL');
  const entriesQ = useQuery<Row>(queryPool, 'SELECT * FROM time_entries WHERE deleted_at IS NULL');
  const blocksQ = useQuery<Row>(queryPool, 'SELECT * FROM schedule_blocks WHERE deleted_at IS NULL');
  const sprintsQ = useQuery<Row>(queryPool, 'SELECT * FROM sprints WHERE deleted_at IS NULL');
  const membershipsQ = useQuery<Row>(queryPool, 'SELECT * FROM sprint_memberships WHERE deleted_at IS NULL');
  const blockersQ = useQuery<Row>(queryPool, 'SELECT * FROM blocker_rules WHERE deleted_at IS NULL');
  const factsQ = useQuery<Row>(queryPool, 'SELECT * FROM external_facts WHERE deleted_at IS NULL');
  const settingsQ = useQuery<Row>(queryPool, 'SELECT * FROM user_settings LIMIT 1');

  // Merge each table's replica rows with its overlay slice (the §7.2 two-layer
  // read), in ONE memo so the whole shared row-set is a single stable object that
  // only changes when a replica table or the overlay does. A table whose rows and
  // pending effects are both the ones it had is not merged again, and the prior
  // SharedRows reference is kept when every shared table's merged array kept its
  // exact identity (e.g. a screen-local overlay write to journal_entries or habits).
  const mergedRef = useRef<Partial<Record<keyof SharedRows, Merged>>>({});
  const prevRowsRef = useRef<SharedRows | null>(null);
  const rows = useMemo<SharedRows>(() => {
    /**
     * A table that has not been read yet is NOT an empty table, and nothing is
     * merged onto it. The ten reads resolve one at a time, the overlay first, so
     * for a few milliseconds at every boot the pending effects are in hand and
     * the rows they patch are not. Merging in that gap turned a pending UPDATE
     * into a row made only of its changed columns — a clocked-out time entry
     * with no start — which threw in the fact index below and blanked the app.
     * And because that happened at boot, the upload that would have cleared the
     * pending command never ran: every reload hit it again.
     */
    const mergeFor = (q: SharedQuery<Row>, table: keyof SharedRows, upsert = false): Row[] => {
      const replica = q.data ?? EMPTY_ROWS;
      if (q.isLoading) return replica;
      const merged = mergeOnce(mergedRef.current[table], replica, overlayByTable.get(table), upsert);
      mergedRef.current[table] = merged;
      return merged.rows;
    };
    const next: SharedRows = {
      nodes: mergeFor(nodesQ, 'nodes'),
      edges: mergeFor(edgesQ, 'edges'),
      time_entries: mergeFor(entriesQ, 'time_entries'),
      schedule_blocks: mergeFor(blocksQ, 'schedule_blocks'),
      sprints: mergeFor(sprintsQ, 'sprints'),
      sprint_memberships: mergeFor(membershipsQ, 'sprint_memberships'),
      blocker_rules: mergeFor(blockersQ, 'blocker_rules'),
      external_facts: mergeFor(factsQ, 'external_facts'),
      // the one table the server creates on first write: until it has, the
      // pending `settings.update` IS the settings row
      user_settings: mergeFor(settingsQ, 'user_settings', true),
    };
    const prev = prevRowsRef.current;
    if (
      prev !== null &&
      prev.nodes === next.nodes &&
      prev.edges === next.edges &&
      prev.time_entries === next.time_entries &&
      prev.schedule_blocks === next.schedule_blocks &&
      prev.sprints === next.sprints &&
      prev.sprint_memberships === next.sprint_memberships &&
      prev.blocker_rules === next.blocker_rules &&
      prev.external_facts === next.external_facts &&
      prev.user_settings === next.user_settings
    ) {
      return prev;
    }
    prevRowsRef.current = next;
    return next;
    // Each read is named by its `data` and `isLoading`, not by the query object,
    // whose identity changes on every render.
  }, [
    nodesQ.data, nodesQ.isLoading,
    edgesQ.data, edgesQ.isLoading,
    entriesQ.data, entriesQ.isLoading,
    blocksQ.data, blocksQ.isLoading,
    sprintsQ.data, sprintsQ.isLoading,
    membershipsQ.data, membershipsQ.isLoading,
    blockersQ.data, blockersQ.isLoading,
    factsQ.data, factsQ.isLoading,
    settingsQ.data, settingsQ.isLoading,
    overlayByTable,
  ]);

  // The single fact/tree derivation — seeded ONCE, then incrementally maintained
  // (S8-F1, shared-rows.ts). The engine persists across renders in a ref; the memo
  // recomputes only when the merged `rows` change (not on the screen-local `now`
  // tick), and returns a fresh FactContext identity over the live,
  // incrementally-patched maps when something it holds did change.
  const engineRef = useRef(newEngine());
  const archivedRef = useRef<ReadonlySet<string>>(new Set());
  const archived = useMemo(() => (archivedRef.current = archivedIds(archivedRef.current, rows.nodes)), [rows.nodes]);
  const factContext = useMemo(() => maintain(engineRef.current, rows, archived), [rows, archived]);

  // every total on every screen adds up these, so the focus factor is switched off here, once
  const byFocus = useMemo(() => focusFactorOn(rows.user_settings), [rows.user_settings]);
  const mappedTimeEntries = useMemo(() => rows.time_entries.map(byFocus ? timeEntryOf : fullTimeEntryOf), [rows.time_entries, byFocus]);
  const mappedScheduleBlocks = useMemo(() => rows.schedule_blocks.map(scheduleBlockOf), [rows.schedule_blocks]);
  const consumedByTask = useMemo(() => consumedMinutesByTask(mappedTimeEntries), [mappedTimeEntries]);

  const isFetching =
    overlayQ.isFetching ||
    nodesQ.isFetching ||
    edgesQ.isFetching ||
    entriesQ.isFetching ||
    blocksQ.isFetching ||
    sprintsQ.isFetching ||
    membershipsQ.isFetching ||
    blockersQ.isFetching ||
    factsQ.isFetching ||
    settingsQ.isFetching;

  // §7.14 isHydrated: a base result has been produced AND (first sync done OR a
  // row already exists locally). The `hasSynced` conjunct avoids the empty-before-
  // first-sync flash; the row-exists disjunct avoids a stuck skeleton on an
  // offline populated reload. "A base result" means EVERY base read has answered
  // (settings included): the reads resolve one at a time, and a screen that
  // shows figures derived from settings (My Day's time left, computed from the
  // day-reset hour and timezone) or from time entries would otherwise show the
  // defaults' numbers for a moment, then change.
  const firstResult =
    !overlayQ.isLoading &&
    !nodesQ.isLoading &&
    !edgesQ.isLoading &&
    !entriesQ.isLoading &&
    !blocksQ.isLoading &&
    !sprintsQ.isLoading &&
    !membershipsQ.isLoading &&
    !blockersQ.isLoading &&
    !factsQ.isLoading &&
    !settingsQ.isLoading;
  const anyRow =
    rows.nodes.length > 0 ||
    rows.edges.length > 0 ||
    rows.time_entries.length > 0 ||
    rows.schedule_blocks.length > 0 ||
    rows.user_settings.length > 0 ||
    rows.sprints.length > 0 ||
    rows.blocker_rules.length > 0;
  const isHydrated = firstResult && (status.hasSynced === true || anyRow);
  const isReady =
    !overlayQ.isLoading &&
    !journalQ.isLoading &&
    !nodesQ.isLoading &&
    !edgesQ.isLoading &&
    !entriesQ.isLoading &&
    !blocksQ.isLoading &&
    !sprintsQ.isLoading &&
    !membershipsQ.isLoading &&
    !blockersQ.isLoading &&
    !factsQ.isLoading &&
    !settingsQ.isLoading;

  const overlay = useMemo<OverlayRead>(
    () => ({ byTable: overlayByTable, isLoading: overlayQ.isLoading, isFetching: overlayQ.isFetching }),
    [overlayByTable, overlayQ.isLoading, overlayQ.isFetching],
  );

  const core = useMemo<CoreData>(
    () => ({ factContext, tree: factContext.tree, archived, rows, mappedTimeEntries, mappedScheduleBlocks, consumedByTask }),
    [factContext, archived, rows, mappedTimeEntries, mappedScheduleBlocks, consumedByTask],
  );
  const session = useMemo<SessionRead>(() => ({ isFetching, isHydrated, isReady }), [isFetching, isHydrated, isReady]);
  const bundle = useMemo<Bundle>(
    () => ({ all: { ...core, overlay, journal, ...session, queryPool }, core, overlay, journal, session, pool: queryPool }),
    [core, overlay, journal, session, queryPool],
  );

  return <Scope bundle={bundle}>{children}</Scope>;
}

/**
 * The same data a moment later, for a part of the app that is not the one being
 * looked at: React works it out in time that is left over, so a change shows first
 * where it was made. With `on` false the data is passed on as it is. Every slice
 * comes from the same moment, whichever one a component reads.
 */
export function PrismsDataLater({ on, children }: { on: boolean; children: ReactNode }) {
  const live = provided(useContext(BundleContext));
  const late = useDeferredValue(live);
  return <Scope bundle={on ? late : live}>{children}</Scope>;
}

function provided<T>(value: T | null): T {
  if (value === null) throw new Error('usePrismsData must be used within a PrismsDataProvider');
  return value;
}

/**
 * Read the warm session-scoped shared data (must be under `PrismsDataProvider`). It
 * changes with ANY of the shared reads; a component on screen all the time should read
 * one slice of it (below) instead.
 */
export const usePrismsData = (): PrismsData => provided(useContext(BundleContext)).all;

/** The merged shared rows, the fact index and what is derived from them. */
export const useCoreData = (): CoreData => provided(useContext(CoreContext));
/** The pending optimistic effects, by table. */
export const useOverlayRead = (): OverlayRead => provided(useContext(OverlayContext));
/** The journal notes. */
export const useJournalRead = (): JournalRead => provided(useContext(JournalContext));
/** Where the session's reads stand. */
export const useSessionRead = (): SessionRead => provided(useContext(SessionContext));
/** Every provider-owned local read has produced its first result (`PrismsData.isReady`). */
export const useSharedReady = (): boolean => useSessionRead().isReady;
/** The warm query pool; null without one (unit tests), and outside the provider. */
export const useQueryPool = (): WarmQueryPool | null => useContext(PoolContext);