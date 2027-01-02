/**
 * The provider's derivations as plain functions of (what was there, what is read now), so
 * that whatever did not change keeps its identity all the way down: a write to one table
 * leaves every other table's rows, the fact index and each memo over them alone.
 */
import {
  archivedSubtreeIds,
  asEpochMillis,
  countedInFull,
  DEFAULT_FOCUS_FACTOR_ENABLED,
  isArchivedRoadmap,
  mergeTable,
  PROJECT_ASIDE_KEY,
  ROADMAP_ARCHIVED_KEY,
  StatusIndex,
  type FactContext,
  type FactRows,
  type Node,
  type OverlayEffect,
  type StatusEffect,
} from '@prisms/core';

import {
  attributesOf,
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
import { keepRows, rowEqual, type Row } from './warm-query-pool';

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

/** `map`, asked once per row object: a row that did not change gives the same entity again. */
export function perRow<T extends object>(map: (r: Row) => T): (r: Row) => T {
  const seen = new WeakMap<Row, T>();
  return (r) => {
    let out = seen.get(r);
    if (out === undefined) seen.set(r, (out = map(r)));
    return out;
  };
}
export const edgeOf = perRow(toEdge);
export const timeEntryOf = perRow(toTimeEntry);
/** `timeEntryOf` with the focus factor switched off in Settings. */
export const fullTimeEntryOf = perRow((r) => countedInFull(timeEntryOf(r)));
/** Whether the account counts sessions by their focus factor. */
export const focusFactorOn = (settings: readonly Row[]): boolean => (settings[0] ? toUserSettings(settings[0]).focus_factor_enabled : DEFAULT_FOCUS_FACTOR_ENABLED);
export const scheduleBlockOf = perRow(toScheduleBlock);

// ── the overlay, by table ──

export interface OverlaySlices {
  byKey: ReadonlyMap<string, { row: Row; effect: OverlayEffect }>;
  byTable: ReadonlyMap<string, readonly OverlayEffect[]>;
}
export const NO_OVERLAY: OverlaySlices = { byKey: new Map(), byTable: new Map() };

/** The pending effects by table. A table whose effects are the ones it had keeps its very array. */
export function sliceOverlay(prev: OverlaySlices, rows: readonly Row[], toEffect: (r: Row) => OverlayEffect): OverlaySlices {
  const byKey = new Map<string, { row: Row; effect: OverlayEffect }>();
  const lists = new Map<string, OverlayEffect[]>();
  for (const row of rows) {
    const key = `${String(row['command_id'])}:${String(row['seq'])}`;
    const was = prev.byKey.get(key);
    const kept = was !== undefined && rowEqual(was.row, row) ? was : { row, effect: toEffect(row) };
    byKey.set(key, kept);
    const list = lists.get(kept.effect.table);
    if (list) list.push(kept.effect);
    else lists.set(kept.effect.table, [kept.effect]);
  }
  let same = lists.size === prev.byTable.size;
  const byTable = new Map<string, readonly OverlayEffect[]>();
  for (const [table, list] of lists) {
    const was = prev.byTable.get(table);
    if (was !== undefined && was.length === list.length && was.every((x, i) => x === list[i])) byTable.set(table, was);
    else {
      byTable.set(table, list);
      same = false;
    }
  }
  return { byKey, byTable: same ? prev.byTable : byTable };
}

/** One table's merged rows, worked out again only when its replica or its effects changed. */
export interface Merged {
  replica: readonly Row[];
  effects: readonly OverlayEffect[] | undefined;
  rows: Row[];
}
export function mergeOnce(prev: Merged | undefined, replica: Row[], effects: readonly OverlayEffect[] | undefined, upsert = false): Merged {
  if (prev !== undefined && prev.replica === replica && prev.effects === effects) return prev;
  if (!effects || effects.length === 0) return { replica, effects, rows: replica };
  // merging makes a new object of every row with a pending write: keep the ones that say the same as before
  return { replica, effects, rows: keepRows(prev?.rows ?? [], mergeTable(replica, effects, { upsert }) as Row[]) };
}

// ── the archive ──

const NONE: ReadonlySet<string> = new Set();

/**
 * Every archived roadmap and every node under it, and what is under a project set aside
 * (graph/archive.ts); the set it was, while it holds the same ids. The read layer leaves them out exactly as it leaves out tombstones,
 * so no working list, worklist or picker sees them; the archive views read them back through
 * `archived`. Free (no allocation) while no roadmap is archived.
 */
export function archivedIds(prev: ReadonlySet<string>, rows: readonly Row[]): ReadonlySet<string> {
  // (the path a roadmap decision didn't take is archived the same way, by the same key;
  // a project set aside for a while hides only what is under it)
  const holds = (r: Row) => r['node_type'] === 'roadmap' || r['node_type'] === 'project';
  const marked = (r: Row) => {
    if (!holds(r) || r['deleted_at'] != null) return false;
    const bag = String(r['attributes'] ?? '');
    return bag.includes(ROADMAP_ARCHIVED_KEY) || bag.includes(PROJECT_ASIDE_KEY);
  };
  if (!rows.some(marked)) return NONE;
  // only what archivedSubtreeIds reads, so no node's JSON is parsed for nothing
  const nodes = rows.map((r) => ({
    id: String(r['id']),
    parent_id: r['parent_id'] == null ? null : String(r['parent_id']),
    node_type: r['node_type'] as Node['node_type'],
    attributes: holds(r) ? attributesOf(r) : {},
    deleted_at: r['deleted_at'] == null ? null : String(r['deleted_at']),
  }));
  const out = archivedSubtreeIds(nodes);
  // the archived roadmaps themselves too: no picker offers a roadmap to add work to that nobody would see
  for (const n of nodes) if (n.deleted_at === null && isArchivedRoadmap(n)) out.add(n.id);
  return out.size === prev.size && [...out].every((id) => prev.has(id)) ? prev : out;
}

// ── the fact index ──
//
// Seeding builds the ENTIRE FactContext, and every optimistic write changes the overlay, so
// it must not run per keystroke. A `StatusIndex` is seeded ONCE and then fed the minimal
// diff of the merged rows; consumers get a FRESH FactContext identity over the live maps
// when something in them changed, and the one they had when nothing did. The diff is
// correct-by-construction: it always reconciles the index to the current merged rows, so
// reconcile/rollback need no special handling.

/** The 8 id-keyed shared tables and their raw→core mappers (user_settings is special). */
const TABLES = [
  ['nodes', toNode],
  ['edges', edgeOf],
  ['time_entries', timeEntryOf],
  ['schedule_blocks', scheduleBlockOf],
  ['sprints', toSprint],
  ['sprint_memberships', toMembership],
  ['blocker_rules', toBlockerRule],
  ['external_facts', toExternalFact],
] as const;
type Key = (typeof TABLES)[number][0];

export interface Engine {
  index: StatusIndex | null;
  view: FactContext | null;
  /** What the index was last brought up to, per table: the raw rows, compared by identity. */
  tables: Map<Key, { rows: readonly Row[]; hidden: ReadonlySet<string>; byId: Map<string, Row> }>;
  /** Last settings row identity (to detect a settings change). */
  settingsRaw: Row | undefined;
}
export const newEngine = (): Engine => ({ index: null, view: null, tables: new Map(), settingsRaw: undefined });

/** The index needs a `now` for a status pass it does not run in view-only mode. */
const SEED_NOW = asEpochMillis(0);
/** Past this many changes, or when most of what will be held is new (a table's first read), building anew is cheaper than applying. */
const REBUILD_THRESHOLD = 5000;
const FIRST_LOAD = 500;

const asFields = (o: unknown): StatusEffect['fields'] => o as StatusEffect['fields'];

/** A table's active rows by id: tombstones are left out (like buildFactContext), and so is the archive. */
const liveById = (rows: readonly Row[], hidden: ReadonlySet<string>): Map<string, Row> => {
  const byId = new Map<string, Row>();
  for (const r of rows) {
    if (r['deleted_at'] != null) continue;
    const id = String(r['id']);
    if (!hidden.has(id)) byId.set(id, r);
  }
  return byId;
};

/** Full (re)seed of the index + per-table state from the current merged rows. */
function seed(engine: Engine, rows: SharedRows, hidden: ReadonlySet<string>): FactContext {
  const facts: Record<string, unknown> = {};
  engine.tables = new Map();
  for (const [key, map] of TABLES) {
    const out = key === 'nodes' ? hidden : NONE;
    const byId = liveById(rows[key], out);
    engine.tables.set(key, { rows: rows[key], hidden: out, byId });
    facts[key] = Array.from(byId.values(), map as (r: Row) => object);
  }
  const settings = rows.user_settings[0];
  facts['user_settings'] = settings ? toUserSettings(settings) : null;
  // (screens work statuses out with their own clock, so neither they nor what a change reaches is kept here)
  engine.index = new StatusIndex(facts as unknown as FactRows, SEED_NOW, undefined, { trackStatus: false, reportTouched: false });
  engine.settingsRaw = settings;
  engine.view = engine.index.freshView();
  return engine.view;
}

/** The index brought up to these rows. The same context back when nothing it holds changed. */
export function maintain(engine: Engine, rows: SharedRows, hidden: ReadonlySet<string>): FactContext {
  if (engine.index === null || engine.view === null) return seed(engine, rows, hidden);
  const effects: StatusEffect[] = [];
  const tables = new Map(engine.tables);
  let held = 0;
  for (const [key, map] of TABLES) {
    const was = engine.tables.get(key)!;
    held += was.byId.size;
    const out = key === 'nodes' ? hidden : NONE;
    if (was.rows === rows[key] && was.hidden === out) continue;
    const byId = liveById(rows[key], out);
    for (const [id, r] of byId) {
      const before = was.byId.get(id);
      if (before !== r) effects.push({ table: key, op: before === undefined ? 'insert' : 'update', row_id: id, fields: asFields(map(r)) });
    }
    for (const id of was.byId.keys()) if (!byId.has(id)) effects.push({ table: key, op: 'delete', row_id: id, fields: {} });
    tables.set(key, { rows: rows[key], hidden: out, byId });
  }
  const settings = rows.user_settings[0];
  if (settings !== engine.settingsRaw && settings) effects.push({ table: 'user_settings', op: 'update', row_id: 'settings', fields: asFields(toUserSettings(settings)) });
  if (effects.length > REBUILD_THRESHOLD || (effects.length > FIRST_LOAD && effects.length > held)) return seed(engine, rows, hidden);
  engine.tables = tables;
  engine.settingsRaw = settings;
  if (effects.length === 0) return engine.view;
  engine.index.apply(effects);
  engine.view = engine.index.freshView();
  return engine.view;
}