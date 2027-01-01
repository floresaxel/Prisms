/**
 * import.restore (§13.1, R20; M13): the explicit import transaction that RESTORES
 * a portable export's rows as DATA — it never re-executes historical commands.
 *
 * Contract:
 *   - Ownership is server-assigned (R17): every restored row's `user_id` is forced
 *     to the importing user; a forged/foreign exported user_id is ignored.
 *   - Imported fact rows are stamped `source_kind='import'` + `source_detail` import
 *     metadata (§7.8), so provenance answers "restored from an import".
 *   - Deterministic convergence (§7.10): an id already present is resolved by HLC —
 *     a strictly-newer local row is KEPT (import skipped); otherwise the import
 *     overwrites. Either way a subsequent local write dominates (client HLC floor).
 *   - `command_history` is restored into `command_log` as non-replayable records
 *     (insert-if-absent; never dispatched).
 *   - A row is checked like a command would be (import-rows.ts), and points only at rows
 *     of this account, here already or in the same file (V-02). One that does not is left
 *     out, and so is what the server works out for itself (V-11).
 *   - Conflicts, rows left out and unsupported input create `import_warning` review
 *     items (§7.13). None says whether an id is in use by ANOTHER account.
 *
 * Rows are restored in FK-dependency order; `nodes` are additionally ordered
 * parent-before-child for their self-FK. The whole restore is one transaction.
 */
import { randomUUID } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';

import {
  addDays,
  ALLOWED_PARENT_TYPES,
  checkRule,
  exportManifestSchema,
  hlcCompareEncoded,
  importSourceDetail,
  isPersonalVision,
  isSupportedExportVersion,
  LEGACY_HLC,
  MANIFEST_JSON_LIMITS,
  MAX_RULES_PER_USER,
  PARENTLESS_ALLOWED,
  PERSONAL_VISION_KEY,
  ROW_SCHEMA_VERSION,
  withPersonalMark,
  type AutomationRule,
  type ImportConflict,
  type NodeType,
} from '@prisms/core';
import { automation_rules, command_log, nodes, sync_review_items, tables, user_settings } from '@prisms/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { anyId, type Tx } from '../scoped-tree';
import { storable } from '../storable';

import type { JobClock } from './clock';
import {
  columnProblem,
  columnsOf,
  isObject,
  isRowId,
  prepareRow,
  REFERENCES,
  RESTORE_ORDER,
  rowProblem,
  SERVER_OWNED,
  shownId,
  type Reference,
  type RestoredTable,
  type Row,
} from './import-rows';

export interface ImportRestoreResult {
  ok: boolean;
  restored: Record<string, number>;
  conflicts: ImportConflict[];
  warnings: string[];
  reviewItemIds: string[];
}

/**
 * Order `nodes` so a parent always precedes its children (self-FK parent_id).
 * Templates come first: a task's template number is read off its template.
 */
function nodesParentFirst(rows: Row[]): Row[] {
  const byId = new Map<string, Row>();
  for (const r of rows) if (typeof r['id'] === 'string') byId.set(r['id'] as string, r);
  const out: Row[] = [];
  const done = new Set<string>();
  // V-04: up the chain in a loop, since a file can make it as long as it likes. Marking a
  // row as it is met also ends a chain that bites its own tail.
  const visit = (r: Row): void => {
    const chain: Row[] = [];
    for (let at: Row | undefined = r; at !== undefined; at = byId.get(at['parent_id'] as string)) {
      const id = at['id'];
      if (typeof id !== 'string' || done.has(id)) break;
      done.add(id);
      chain.push(at);
    }
    for (const row of chain.reverse()) out.push(row); // one by one: a spread this long is a call with too many arguments
  };
  for (const r of rows) if (r['node_type'] === 'template') visit(r);
  for (const r of rows) visit(r);
  return out;
}

/** What an import may overwrite: not the id, nor whose row it is (V-01), nor the numbers in a task's ID (given once, migration 0030). */
const settable = (v: Row): Row => {
  const { id: _id, user_id: _user, ref_number: _ref, template_number: _template, ...rest } = v;
  void [_id, _user, _ref, _template];
  return rest;
};

/** How many rows one INSERT carries (the driver takes 65,534 parameters; the widest table has some 30 columns). */
const INSERT_BATCH = 500;

/**
 * Upsert rows by id, many to a statement, in the order given: parents, and templates
 * before the tasks made from them, are what the numbering trigger and the type check
 * look up. Rows go together only when they carry the same columns, since those are the
 * ones an existing row gets; and never the same id twice, which one statement refuses.
 *
 * The caller has looked up whose each id is. The statement asks once more (V-01): a row
 * of another account is left as it is, even if that lookup should ever miss one.
 */
function batchedUpsert(tx: Tx, table: PgTable, cols: Record<string, PgColumn>, userId: string) {
  let batch: Row[] = [];
  let columns = '';
  const ids = new Set<string>();
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const set = Object.fromEntries(Object.keys(settable(batch[0]!)).map((key) => [key, sql`excluded.${sql.identifier(cols[key]!.name)}`]));
    await tx
      .insert(table)
      .values(batch as (typeof table.$inferInsert)[])
      .onConflictDoUpdate({ target: cols['id']!, set, setWhere: eq(cols['user_id']!, userId) });
    batch = [];
    ids.clear();
  };
  const add = async (values: Row): Promise<void> => {
    const id = String(values['id']).toLowerCase();
    const given = Object.keys(values).join();
    if (batch.length === INSERT_BATCH || given !== columns || ids.has(id)) await flush();
    columns = given;
    ids.add(id);
    batch.push(values);
  };
  return { add, flush };
}

/**
 * An account has exactly one Personal vision, made with it. An export from ANOTHER
 * account carries that account's own, so restoring it as it is would make a second.
 * It becomes this account's instead: its id is rewritten to ours wherever it
 * appears (roadmaps' parent, habits' vision, outcomes waiting on it), so what it
 * held lands under our Personal vision. An export of this same account is untouched.
 *
 * Also says which id is the Personal vision's from here on: ours, or the file's when
 * this account has none.
 */
async function adoptPersonalVision<T extends Record<string, Row[] | undefined>>(tx: Tx, userId: string, exported: T): Promise<{ exported: T; personalId: string | null }> {
  const mine = (await tx.select().from(nodes).where(and(eq(nodes.user_id, userId), eq(nodes.node_type, 'vision'), isNull(nodes.deleted_at)))).find((n) =>
    isPersonalVision(n),
  );
  // V-04: only a real id is looked for. Anything shorter ("", "a") occurs in every other text.
  const theirs = (exported['nodes'] ?? [])
    .filter((r) => isPersonalVision(r as Parameters<typeof isPersonalVision>[0]))
    .map((r) => r['id'])
    .filter(isRowId)
    .map((id) => id.toLowerCase());
  if (!mine) return { exported, personalId: theirs[0] ?? null };
  const from = new Set(theirs.filter((id) => id !== mine.id));
  if (from.size === 0) return { exported, personalId: mine.id };
  const swapped = Object.entries(exported).map(([name, rows]) => [name, rows?.map((row) => withIdReplaced(row, from, mine.id))]);
  return { exported: Object.fromEntries(swapped) as T, personalId: mine.id };
}

/**
 * `row` with every value and key that IS one of the ids `from` turned into `to` (not
 * one inside a longer text). A row that has none comes back as it is, not copied: a file
 * can be tens of megabytes. Walks with a list, not by calling itself, and no deeper than
 * a manifest may be.
 */
function withIdReplaced(row: Row, from: ReadonlySet<string>, to: string): Row {
  type Holder = Record<string, unknown>;
  const isOne = (v: unknown): boolean => typeof v === 'string' && v.length === to.length && from.has(v.toLowerCase());

  const seek: { v: object; depth: number }[] = [{ v: row, depth: 1 }];
  let found = false;
  while (seek.length > 0 && !found) {
    const { v, depth } = seek.pop()!;
    for (const [key, item] of Object.entries(v)) {
      if (isOne(key) || isOne(item)) found = true;
      else if (typeof item === 'object' && item !== null && depth < MANIFEST_JSON_LIMITS.depth) seek.push({ v: item, depth: depth + 1 });
    }
  }
  if (!found) return row;

  const copy: Holder = {};
  const work: { source: object; target: Holder; depth: number }[] = [{ source: row, target: copy, depth: 1 }];
  while (work.length > 0) {
    const { source, target, depth } = work.pop()!;
    for (const [key, item] of Object.entries(source)) {
      const at = isOne(key) ? to : key;
      if (typeof item === 'object' && item !== null && depth < MANIFEST_JSON_LIMITS.depth) {
        const next = (Array.isArray(item) ? [] : {}) as Holder;
        target[at] = next;
        work.push({ source: item, target: next, depth: depth + 1 });
      } else {
        target[at] = isOne(item) ? to : item;
      }
    }
  }
  return copy;
}

/** How many rows are checked before the event loop (which also serves everyone else) gets a turn. */
const ROWS_PER_TURN = 1_000;

async function emitImportWarning(tx: Tx, userId: string, at: string, title: string, detail: Row): Promise<string> {
  const id = randomUUID();
  await tx.insert(sync_review_items).values({
    id,
    user_id: userId,
    command_id: null,
    item_type: 'import_warning',
    severity: 'warning',
    title: storable(title),
    detail: storable(detail) as typeof sync_review_items.$inferInsert.detail,
    status: 'open',
    source_kind: 'server_job',
    created_at: at,
    updated_at: at,
  });
  return id;
}

export async function runImportRestore(
  db: PostgresJsDatabase,
  userId: string,
  manifestInput: unknown,
  clock: JobClock,
): Promise<ImportRestoreResult> {
  const at = new Date(clock.now()).toISOString();

  const parsed = exportManifestSchema.safeParse(manifestInput);
  if (!parsed.success) {
    const warnings = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).slice(0, 10);
    const reviewItemIds = await db.transaction((tx) => emitImportWarning(tx, userId, at, 'Import file is not a valid prisms-export', { warnings }).then((x) => [x]));
    return { ok: false, restored: {}, conflicts: [], warnings, reviewItemIds };
  }
  const m = parsed.data;
  if (!isSupportedExportVersion(m.format_version)) {
    const warnings = [`export format version ${m.format_version} is not supported (this server: 1)`];
    const reviewItemIds = await db.transaction((tx) => emitImportWarning(tx, userId, at, 'Import format version not supported', { warnings }).then((x) => [x]));
    return { ok: false, restored: {}, conflicts: [], warnings, reviewItemIds };
  }

  const detail = importSourceDetail(m) as Row;
  const restored: Record<string, number> = {};
  const conflicts: ImportConflict[] = [];
  const warnings: string[] = [];
  const reviewItemIds: string[] = [];

  if (m.schema_version > ROW_SCHEMA_VERSION) {
    warnings.push(`export schema_version ${m.schema_version} is newer than this server (${ROW_SCHEMA_VERSION}); unknown columns were ignored`);
  }
  const known: readonly string[] = [...RESTORE_ORDER, ...SERVER_OWNED, 'user_settings'];
  for (const name of Object.keys(m.tables)) {
    if (!known.includes(name)) warnings.push(`unknown table '${name}' was ignored on import`);
  }

  await db.transaction(async (tx) => {
    const { exported, personalId } = await adoptPersonalVision(tx, userId, m.tables);

    // Every row as it would be written, so ids are in one spelling before any is looked up.
    const rowsOf = new Map<RestoredTable, Row[]>();
    const inFile = new Map<RestoredTable, Set<string>>();
    const cut = new Map<string, number>();
    const tally = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const name of RESTORE_ORDER) {
      const cols = columnsOf(name);
      const rows: Row[] = [];
      const ids = new Set<string>();
      for (const row of exported[name] ?? []) {
        const { values, cut: over } = prepareRow(name, row, cols, userId, detail, at);
        if (!isRowId(values['id'])) {
          conflicts.push({ table: name, id: shownId(row['id']), reason: 'invalid row skipped (id: not a UUID)' });
          continue;
        }
        for (const column of over) tally(cut, `${name}.${column}`);
        rows.push(values);
        ids.add(values['id']);
      }
      rowsOf.set(name, rows);
      inFile.set(name, ids);
    }

    // Whose each id is. `id` is a GLOBAL primary key, so existing rows are looked up
    // WITHOUT a user filter: a colliding id owned by ANOTHER account must be skipped (never
    // stolen via the id-targeted upsert). Same-account collisions resolve by HLC.
    interface Existing { user_id: string; hlc: string; fromFile?: true }
    const existing = new Map<RestoredTable, Map<string, Existing>>();
    /** Rows of this account that a row may point at: here before, or restored so far. */
    const mine = new Map<RestoredTable, Set<string>>(RESTORE_ORDER.map((name) => [name, new Set()]));
    const nodeTypes = new Map<string, NodeType>();
    const readRows = async (name: RestoredTable, ids: readonly string[], onlyMine: boolean) => {
      const table = (tables as Record<string, PgTable>)[name]!;
      const cols = columnsOf(name);
      return (await tx
        .select({ id: cols['id']!, user_id: cols['user_id']!, hlc: cols['hlc']!, ...(name === 'nodes' ? { node_type: cols['node_type']! } : {}) })
        .from(table)
        .where(onlyMine ? and(eq(cols['user_id']!, userId), anyId(cols['id']!, ids)) : anyId(cols['id']!, ids))) as { id: string; user_id: string; hlc: string; node_type?: NodeType }[];
    };
    const outside = new Map<RestoredTable, Set<string>>();
    for (const name of RESTORE_ORDER) {
      const found = new Map<string, Existing>();
      const ids = [...inFile.get(name)!];
      for (const e of ids.length > 0 ? await readRows(name, ids, false) : []) {
        found.set(e.id, { user_id: e.user_id, hlc: e.hlc });
        if (e.user_id !== userId) continue;
        mine.get(name)!.add(e.id);
        if (e.node_type) nodeTypes.set(e.id, e.node_type);
      }
      existing.set(name, found);
      for (const ref of REFERENCES[name] ?? []) {
        for (const row of rowsOf.get(name)!) {
          const id = row[ref.column];
          if (!isRowId(id) || inFile.get(ref.table)!.has(id)) continue;
          if (!outside.has(ref.table)) outside.set(ref.table, new Set());
          outside.get(ref.table)!.add(id);
        }
      }
    }
    for (const [name, ids] of outside) {
      for (const e of await readRows(name, [...ids], true)) {
        mine.get(name)!.add(e.id);
        if (e.node_type) nodeTypes.set(e.id, e.node_type);
      }
    }

    /**
     * V-02: may this row point there? A link that is a foreign key needs its target in place
     * by now (the tables go in that order). Any other may point at a row still to come, as
     * long as it is not someone else's. A foreign id and one that is nowhere read the same.
     */
    const isOurs = (ref: Reference, id: string): boolean => {
      if (mine.get(ref.table)!.has(id)) return true;
      if (ref.otherwise === 'skip') return false;
      const owner = existing.get(ref.table)!.get(id)?.user_id;
      return inFile.get(ref.table)!.has(id) && (owner === undefined || owner === userId);
    };

    // automation rules answer for each other: one may set off the next
    const rules: AutomationRule[] = rowsOf.get('automation_rules')!.length
      ? ((await tx.select().from(automation_rules).where(and(eq(automation_rules.user_id, userId), isNull(automation_rules.deleted_at)))) as AutomationRule[])
      : [];

    /** What the rest of the server counts on, beyond the row itself (V-11). May straighten the row. */
    const invariantProblem = (name: RestoredTable, row: Row): string | null => {
      if (name === 'nodes') {
        const type = row['node_type'] as NodeType;
        const parent = row['parent_id'] ?? null;
        if (row['id'] === personalId) {
          if (type !== 'vision' || (row['deleted_at'] ?? null) !== null) return 'the Personal vision is part of every account and cannot be removed';
          if (isObject(row['attributes'])) row['attributes'] = withPersonalMark(row['attributes'], true);
        } else if (isObject(row['attributes']) && PERSONAL_VISION_KEY in row['attributes']) {
          row['attributes'] = withPersonalMark(row['attributes'], false); // only the account itself makes one
        }
        if (parent === null) return PARENTLESS_ALLOWED[type] ? null : `parent_id: a ${type} requires a parent`;
        const parentType = nodeTypes.get(parent as string);
        return parentType !== undefined && ALLOWED_PARENT_TYPES[type].includes(parentType) ? null : `parent_id: a ${type} cannot sit there`;
      }
      if (name === 'automation_rules') {
        const others = rules.filter((r) => r.id !== row['id']);
        const live = (row['deleted_at'] ?? null) === null;
        if (live && others.length >= MAX_RULES_PER_USER) return `an account has at most ${MAX_RULES_PER_USER} automation rules`;
        const checked = checkRule({ trigger: row['trigger'] as AutomationRule['trigger'], conditions: row['conditions'], actions: row['actions'] }, live ? others : []);
        return checked.ok ? null : checked.error.message;
      }
      return null;
    };

    // id + hlc fact tables, in FK order
    const unlinked = new Map<string, number>();
    let seen = 0;
    for (const name of RESTORE_ORDER) {
      const rows = rowsOf.get(name)!;
      if (rows.length === 0) continue;
      const known = existing.get(name)!;
      const upsert = batchedUpsert(tx, (tables as Record<string, PgTable>)[name]!, columnsOf(name), userId);
      let count = 0;
      for (const values of name === 'nodes' ? nodesParentFirst(rows) : rows) {
        if ((seen += 1) % ROWS_PER_TURN === 0) await breathe();
        const id = values['id'] as string;
        const skip = (reason: string) => conflicts.push({ table: name, id, reason });
        const here = known.get(id);
        const incomingHlc = String(values['hlc'] ?? LEGACY_HLC);
        if (here !== undefined && here.user_id !== userId) {
          skip('id conflict; import skipped');
          continue;
        }
        if (here !== undefined && hlcCompareEncoded(here.hlc, incomingHlc) >= 0) {
          skip(here.fromFile ? 'listed more than once in the file; the newest was kept' : 'a newer local row was kept (LWW); import skipped');
          continue;
        }

        const cleared: string[] = [];
        let problem = rowProblem(name, values);
        for (const ref of problem === null ? (REFERENCES[name] ?? []) : []) {
          const target = values[ref.column];
          if (target === null || target === undefined || isOurs(ref, target as string)) continue;
          if (ref.otherwise === 'skip') {
            problem = `${ref.column}: points at nothing in this file or account`;
            break;
          }
          for (const column of ref.otherwise) values[column] = null;
          cleared.push(`${name}.${ref.column}`);
        }
        problem ??= invariantProblem(name, values);
        if (problem === null && name === 'habits' && typeof values['starts_on'] === 'string') {
          // Conservative UTC+14 upper bound so a valid local "today" in any timezone is accepted
          // while future dates (e.g., 2099-01-01) are rejected like dispatcher startsAhead().
          const latestToday = addDays(at.slice(0, 10), 1);
          if (values['starts_on'] > latestToday) problem = 'starts_on: cannot be in the future';
        }
        if (problem === null && name === 'schedule_blocks' && Array.isArray(values['focus_tasks'])) {
          const ownNodes = mine.get('nodes')!;
          const seenIds = new Set<string>();
          const kept: string[] = [];
          for (const raw of values['focus_tasks']) {
            if (typeof raw !== 'string') continue;
            const id = raw.toLowerCase();
            if (seenIds.has(id)) continue;
            const type = nodeTypes.get(id);
            if (!ownNodes.has(id) || (type !== 'task' && type !== 'activity')) continue;
            seenIds.add(id);
            kept.push(id);
          }
          if (kept.length !== values['focus_tasks'].length) {
            values['focus_tasks'] = kept;
            cleared.push('schedule_blocks.focus_tasks');
          }
        }
        if (problem !== null) {
          skip(`invalid row skipped (${problem})`);
          continue;
        }

        for (const column of cleared) tally(unlinked, column);
        if (here !== undefined && !here.fromFile) skip('existing row overwritten by newer imported row');
        known.set(id, { user_id: userId, hlc: incomingHlc, fromFile: true }); // the next row with this id is settled against this one
        mine.get(name)!.add(id);
        if (name === 'nodes') nodeTypes.set(id, values['node_type'] as NodeType);
        if (name === 'automation_rules') {
          const at = rules.findIndex((r) => r.id === id);
          if (at >= 0) rules.splice(at, 1);
          if ((values['deleted_at'] ?? null) === null) rules.push({ enabled: true, deleted_at: null, ...values } as unknown as AutomationRule);
        }
        await upsert.add(values);
        count += 1;
      }
      await upsert.flush();
      restored[name] = count;
    }
    for (const [column, n] of unlinked) warnings.push(`${n} link(s) to something not in this file or account were left out (${column})`);
    for (const [column, n] of cut) warnings.push(`${n} text(s) longer than allowed were shortened (${column})`);

    // user_settings — singleton keyed by user_id, no hlc (LWW by updated_at)
    const settings = m.tables['user_settings'];
    if (settings && settings.length > 0) {
      const { values } = prepareRow('user_settings', settings[0]!, columnsOf('user_settings'), userId, null, at);
      // each setting stands on its own: one that is not valid is left as it was here
      for (const column of Object.keys(values)) {
        const problem = column === 'user_id' ? null : columnProblem('user_settings', column, values[column]);
        if (problem === null) continue;
        delete values[column];
        warnings.push(`a setting was not valid and was left out (${problem})`);
      }
      values['updated_at'] ??= at;
      const current = (await tx.select({ updated_at: user_settings.updated_at }).from(user_settings).where(eq(user_settings.user_id, userId))) as { updated_at: string }[];
      if (current[0] && String(current[0].updated_at) >= String(values['updated_at'])) {
        conflicts.push({ table: 'user_settings', id: userId, reason: 'newer local settings kept (LWW); import skipped' });
      } else {
        await tx
          .insert(user_settings)
          .values(values as typeof user_settings.$inferInsert)
          .onConflictDoUpdate({ target: user_settings.user_id, set: settable(values) });
        restored['user_settings'] = 1;
      }
    }

    // command_history → command_log, non-replayable (insert-if-absent, never dispatched)
    if (m.command_history && m.command_history.length > 0) {
      const cols = columnsOf('command_log');
      const records: Row[] = [];
      for (const row of m.command_history) {
        if ((seen += 1) % ROWS_PER_TURN === 0) await breathe();
        const { values } = prepareRow('command_log', row, cols, userId, null, at);
        if (isRowId(values['id']) && rowProblem('command_log', values) === null) records.push(values);
      }
      const left = m.command_history.length - records.length;
      if (left > 0) warnings.push(`${left} record(s) of the command history were not valid and were left out`);
      for (let i = 0; i < records.length; i += INSERT_BATCH) {
        await tx
          .insert(command_log)
          .values(records.slice(i, i + INSERT_BATCH) as (typeof command_log.$inferInsert)[])
          .onConflictDoNothing();
      }
      restored['command_log'] = records.length;
    }

    if (conflicts.length > 0 || warnings.length > 0) {
      const id = await emitImportWarning(tx, userId, at, `Import restored data with ${conflicts.length} conflict(s) and ${warnings.length} warning(s)`, {
        conflicts: conflicts.slice(0, 100),
        warnings,
      });
      reviewItemIds.push(id);
    }
  });

  return { ok: true, restored, conflicts, warnings, reviewItemIds };
}
