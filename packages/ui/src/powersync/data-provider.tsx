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

import { useQuery, useStatus } from '@powersync/react';
import {
  archivedSubtreeIds,
  asEpochMillis,
  consumedMinutesByTask,
  isArchivedRoadmap,
  mergeTable,
  PROJECT_ASIDE_KEY,
  ROADMAP_ARCHIVED_KEY,
  StatusIndex,
  type FactContext,
  type FactRows,
  type OverlayEffect,
  type ScheduleBlock,
  type StatusEffect,
  type TimeEntry,
  type TreeIndex,
} from '@prisms/core';

import {
  toBlockerRule,
  toEdge,
  toExternalFact,
  toMembership,
  toNode,
  toScheduleBlock,
  toSprint,
  toTimeEntry,
  toUserSettings,
} from './rows';
import { isWarmPoolDb, WarmQueryPool } from './warm-query-pool';

type Row = Record<string, unknown>;

/** Shared watch options: suppress redundant `isFetching: true -> false` double-renders per query. */
const WATCH_OPTS = { reportFetching: false } as const;
const EMPTY_ROWS: Row[] = [];
const EMPTY_OVERLAY_MAP = new Map<string, OverlayEffect[]>();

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

// --- incremental FactContext engine (§7.12/§7.14, S8-F1) --------------------
//
// v1.0/M11 rebuilt the ENTIRE FactContext (`buildFactContext`, ~65ms at 100k) on
// every change to the merged rows — and every optimistic write changes the
// overlay, so it ran per keystroke. This engine seeds a `StatusIndex` ONCE, then
// feeds it the minimal diff of the merged rows on each change (apply is O(dirty),
// ~0.02ms) and hands consumers a FRESH FactContext identity over the live maps.
// The diff is correct-by-construction: it always reconciles the index to the
// current merged rows, so reconcile/rollback need no special handling.

/** The index needs a `now` for a status pass it does not run in view-only mode. */
const SEED_NOW = asEpochMillis(0);
/** A change larger than this reseeds (a big sync-down) rather than applying deltas. */
const REBUILD_THRESHOLD = 5000;

type Mapped = Record<string, unknown>;
const asFields = (o: unknown): StatusEffect['fields'] => o as StatusEffect['fields'];

/** The 8 id-keyed shared tables and their raw→core mappers (user_settings is special). */
const SHARED_TABLES: ReadonlyArray<{ key: keyof SharedRows; table: string; map: (r: Row) => Mapped }> = [
  { key: 'nodes', table: 'nodes', map: (r) => toNode(r) as unknown as Mapped },
  { key: 'edges', table: 'edges', map: (r) => toEdge(r) as unknown as Mapped },
  { key: 'time_entries', table: 'time_entries', map: (r) => toTimeEntry(r) as unknown as Mapped },
  { key: 'schedule_blocks', table: 'schedule_blocks', map: (r) => toScheduleBlock(r) as unknown as Mapped },
  { key: 'sprints', table: 'sprints', map: (r) => toSprint(r) as unknown as Mapped },
  { key: 'sprint_memberships', table: 'sprint_memberships', map: (r) => toMembership(r) as unknown as Mapped },
  { key: 'blocker_rules', table: 'blocker_rules', map: (r) => toBlockerRule(r) as unknown as Mapped },
  { key: 'external_facts', table: 'external_facts', map: (r) => toExternalFact(r) as unknown as Mapped },
];

interface Engine {
  index: StatusIndex | null;
  /** Per table: active row id → { raw (for identity diff), mapped (core entity) }. */
  tables: Map<string, Map<string, { raw: Row; mapped: Mapped }>>;
  /** Last settings row identity (to detect a settings change). */
  settingsRaw: Row | undefined;
}

/** Diff a table's current active rows against the prior state → minimal effects. */
function diffTable(
  prev: Map<string, { raw: Row; mapped: Mapped }>,
  table: string,
  rows: readonly Row[],
  map: (r: Row) => Mapped,
  hidden: ReadonlySet<string> = NONE_HIDDEN,
): { effects: StatusEffect[]; next: Map<string, { raw: Row; mapped: Mapped }> } {
  const effects: StatusEffect[] = [];
  const next = new Map<string, { raw: Row; mapped: Mapped }>();
  const seen = new Set<string>();
  for (const raw of rows) {
    if (raw['deleted_at'] != null) continue; // tombstone: excluded (like buildFactContext)
    const id = String(raw['id']);
    if (hidden.has(id)) continue; // archived: excluded the same way (graph/archive.ts)
    seen.add(id);
    const p = prev.get(id);
    if (p && p.raw === raw) {
      next.set(id, p); // identity-stable row → unchanged, reuse the mapped entity
      continue;
    }
    const mapped = map(raw);
    next.set(id, { raw, mapped });
    effects.push({ table, op: p ? 'update' : 'insert', row_id: id, fields: asFields(mapped) });
  }
  for (const id of prev.keys()) if (!seen.has(id)) effects.push({ table, op: 'delete', row_id: id, fields: {} });
  return { effects, next };
}

/** Full (re)seed of the index + per-table state from the current merged rows. */
function seed(engine: Engine, rows: SharedRows, hidden: ReadonlySet<string>): void {
  const factRows: Record<string, unknown> = {};
  engine.tables = new Map();
  for (const { key, table, map } of SHARED_TABLES) {
    const byId = new Map<string, { raw: Row; mapped: Mapped }>();
    const mapped: Mapped[] = [];
    for (const raw of rows[key]) {
      if (raw['deleted_at'] != null) continue;
      if (key === 'nodes' && hidden.has(String(raw['id']))) continue;
      const m = map(raw);
      byId.set(String(raw['id']), { raw, mapped: m });
      mapped.push(m);
    }
    engine.tables.set(table, byId);
    factRows[key] = mapped;
  }
  const settingsRow = rows.user_settings[0];
  factRows['user_settings'] = settingsRow ? toUserSettings(settingsRow) : null;
  engine.index = new StatusIndex(factRows as unknown as FactRows, SEED_NOW, undefined, { trackStatus: false });
  engine.settingsRaw = settingsRow;
}

const NONE_HIDDEN: ReadonlySet<string> = new Set();

/**
 * Every archived roadmap and every node under it, and what is under a project set aside
 * (graph/archive.ts). The read layer leaves
 * them out exactly as it leaves out tombstones, so no working list, worklist or
 * picker sees them; the archive views read them back through `archived`.
 * Free (no allocation) while no roadmap is archived.
 */
function archivedNodeIds(rows: readonly Row[]): ReadonlySet<string> {
  // (the path a roadmap decision didn't take is archived the same way, by the same key;
  // a project set aside for a while hides only what is under it)
  const marked = rows.some((r) => {
    if ((r['node_type'] !== 'roadmap' && r['node_type'] !== 'project') || r['deleted_at'] != null) return false;
    const bag = JSON.stringify(r['attributes'] ?? '');
    return bag.includes(ROADMAP_ARCHIVED_KEY) || bag.includes(PROJECT_ASIDE_KEY);
  });
  if (!marked) return NONE_HIDDEN;
  const nodes = rows.map((r) => {
    const n = toNode(r);
    const keep = n.node_type === 'roadmap' || n.node_type === 'project';
    return { id: n.id, parent_id: n.parent_id, node_type: n.node_type, attributes: keep ? n.attributes : {}, deleted_at: n.deleted_at };
  });
  const out = archivedSubtreeIds(nodes);
  // the archived roadmaps themselves too: no picker offers a roadmap to add work to that nobody would see
  for (const n of nodes) if (n.deleted_at === null && isArchivedRoadmap(n)) out.add(n.id);
  return out;
}

/** Maintain the index for the current merged rows and return a fresh FactContext. */
function maintain(engine: Engine, rows: SharedRows, hidden: ReadonlySet<string>): FactContext {
  if (engine.index === null) {
    seed(engine, rows, hidden);
    return engine.index!.freshView();
  }
  const effects: StatusEffect[] = [];
  const nextTables = new Map<string, Map<string, { raw: Row; mapped: Mapped }>>();
  for (const { key, table, map } of SHARED_TABLES) {
    const prev = engine.tables.get(table) ?? new Map();
    const { effects: e, next } = diffTable(prev, table, rows[key], map, key === 'nodes' ? hidden : NONE_HIDDEN);
    for (const ef of e) effects.push(ef);
    nextTables.set(table, next);
  }
  const settingsRow = rows.user_settings[0];
  if (settingsRow !== engine.settingsRaw && settingsRow) {
    effects.push({ table: 'user_settings', op: 'update', row_id: 'settings', fields: asFields(toUserSettings(settingsRow)) });
  }
  if (effects.length > REBUILD_THRESHOLD) {
    seed(engine, rows, hidden); // a big change (e.g. first sync-down) → cheaper to rebuild
  } else {
    if (effects.length) engine.index.apply(effects);
    engine.tables = nextTables;
    engine.settingsRaw = settingsRow;
  }
  return engine.index.freshView();
}

/** The provider-shared merged row sets (Table→Owner Matrix). Raw rows; consumers map. */
export interface SharedRows {
  /** UNFILTERED (incl. tombstones) so Dashboard's soft-delete-inclusive burndown works. */
  nodes: Row[];
  edges: Row[];
  time_entries: Row[];
  /** All active blocks (every status); consumers derive the `committed` view. */
  schedule_blocks: Row[];
  sprints: Row[];
  sprint_memberships: Row[];
  blocker_rules: Row[];
  external_facts: Row[];
  user_settings: Row[];
}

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
  /** Pre-mapped time entries (memoized once per rows.time_entries change). */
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
  /** Shared warm deduplicated query pool for screen-local reads (null when db lacks customQuery). */
  queryPool: WarmQueryPool | null;
}

const PrismsDataContext = createContext<PrismsData | null>(null);

export function PrismsDataProvider({ children, db }: { children: ReactNode; db?: unknown }) {
  const status = useStatus();

  const queryPool = useMemo(() => (isWarmPoolDb(db) ? new WarmQueryPool(db) : null), [db]);
  useEffect(() => () => queryPool?.dispose(), [queryPool]);

  // ONE overlay subscription for the whole store, partitioned by table in memory.
  const overlayQ = useQuery<Row>('SELECT command_id, hlc, table_name, row_id, op, fields, seq FROM overlay_effects', [], WATCH_OPTS);
  const overlayRows = overlayQ.data ?? EMPTY_ROWS;
  const overlayByTable = useMemo(() => {
    if (overlayRows.length === 0) return EMPTY_OVERLAY_MAP;
    const m = new Map<string, OverlayEffect[]>();
    for (const r of overlayRows) {
      const e = toOverlayEffect(r);
      const list = m.get(e.table);
      if (list) list.push(e);
      else m.set(e.table, [e]);
    }
    return m;
  }, [overlayRows]);

  /**
   * The journal notes, read HERE rather than by the screen that shows them. Every
   * watched query is a turn on the database worker's one connection, and they are
   * served in the order they were opened, a few hundred milliseconds apart while
   * sync is connecting. Opened by the Agenda's note panel on mount, this read
   * queued behind every screen-local read the shell had already opened, and the
   * note sat on "Loading…" for seconds after the calendar had drawn — an empty
   * day included. Opened second, it lands with the calendar's own data.
   */
  const journalQ = useQuery<Row>('SELECT * FROM journal_entries WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const journal = useMemo<JournalRead>(
    () => ({ rows: journalQ.isLoading ? EMPTY_ROWS : (journalQ.data ?? EMPTY_ROWS), isLoading: journalQ.isLoading, isFetching: journalQ.isFetching }),
    [journalQ.data, journalQ.isLoading, journalQ.isFetching],
  );

  // The 9 provider-shared base subscriptions. `nodes` is unfiltered (tombstones
  // included for Dashboard); the rest match the v1.0 per-hook active filters.
  const nodesQ = useQuery<Row>('SELECT * FROM nodes', [], WATCH_OPTS);
  const edgesQ = useQuery<Row>('SELECT * FROM edges WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const entriesQ = useQuery<Row>('SELECT * FROM time_entries WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const blocksQ = useQuery<Row>('SELECT * FROM schedule_blocks WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const sprintsQ = useQuery<Row>('SELECT * FROM sprints WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const membershipsQ = useQuery<Row>('SELECT * FROM sprint_memberships WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const blockersQ = useQuery<Row>('SELECT * FROM blocker_rules WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const factsQ = useQuery<Row>('SELECT * FROM external_facts WHERE deleted_at IS NULL', [], WATCH_OPTS);
  const settingsQ = useQuery<Row>('SELECT * FROM user_settings LIMIT 1', [], WATCH_OPTS);

  // Merge each table's replica rows with its overlay slice (the §7.2 two-layer
  // read), in ONE memo so the whole shared row-set is a single stable object that
  // only changes when a replica table or the overlay does. Preserve the prior
  // SharedRows reference when every shared table's merged array kept its exact
  // identity (e.g. a screen-local overlay write to journal_entries or habits).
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
    const mergeFor = (q: { data?: Row[]; isLoading: boolean }, table: string, upsert = false): Row[] => {
      const replica = q.data ?? EMPTY_ROWS;
      if (q.isLoading) return replica;
      const eff = overlayByTable.get(table);
      return eff && eff.length ? (mergeTable(replica, eff, { upsert }) as Row[]) : replica;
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
  // (S8-F1). The engine persists across renders in a ref; the memo recomputes
  // only when the merged `rows` change (not on the screen-local `now` tick), and
  // returns a fresh FactContext identity over the live, incrementally-patched maps.
  const engineRef = useRef<Engine>({ index: null, tables: new Map(), settingsRaw: undefined });
  const archived = useMemo(() => archivedNodeIds(rows.nodes), [rows.nodes]);
  const factContext = useMemo(() => maintain(engineRef.current, rows, archived), [rows, archived]);

  const mappedTimeEntries = useMemo(() => rows.time_entries.map(toTimeEntry), [rows.time_entries]);
  const mappedScheduleBlocks = useMemo(() => rows.schedule_blocks.map(toScheduleBlock), [rows.schedule_blocks]);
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

  const value = useMemo<PrismsData>(
    () => ({
      factContext,
      tree: factContext.tree,
      archived,
      rows,
      mappedTimeEntries,
      mappedScheduleBlocks,
      consumedByTask,
      overlay,
      journal,
      isFetching,
      isHydrated,
      isReady,
      queryPool,
    }),
    [factContext, archived, rows, mappedTimeEntries, mappedScheduleBlocks, consumedByTask, overlay, journal, isFetching, isHydrated, isReady, queryPool],
  );

  return <PrismsDataContext.Provider value={value}>{children}</PrismsDataContext.Provider>;
}

/**
 * The same data a moment later, for a part of the app that is not the one being
 * looked at: React works it out in time that is left over, so a change shows first
 * where it was made. With `on` false the data is passed on as it is.
 */
export function PrismsDataLater({ on, children }: { on: boolean; children: ReactNode }) {
  const live = usePrismsData();
  const late = useDeferredValue(live);
  return <PrismsDataContext.Provider value={on ? late : live}>{children}</PrismsDataContext.Provider>;
}

/** Read the warm session-scoped shared data (must be under `PrismsDataProvider`). */
export function usePrismsData(): PrismsData {
  const value = useContext(PrismsDataContext);
  if (value === null) throw new Error('usePrismsData must be used within a PrismsDataProvider');
  return value;
}
