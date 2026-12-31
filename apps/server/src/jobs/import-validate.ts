/**
 * import.validate (§13.1, M6): a DRY-RUN over a portable export manifest. It
 * validates the format, counts rows, and detects rows whose id already exists for
 * this user (an import would overwrite/merge them), then emits `import_warning`
 * review items summarising the findings. It writes NO data rows — only the
 * informational review item(s). The actual restore is import-restore.ts (M13), and
 * rows are read the same way here (import-rows.ts): ids in one spelling (V-01), and
 * those that would be left out counted. An id in use by another account is not
 * mentioned: which ids exist elsewhere is nobody's to ask (V-02).
 */
import { randomUUID } from 'node:crypto';

import { ROW_SCHEMA_VERSION, exportManifestSchema, type ImportConflict, type ImportReport } from '@prisms/core';
import { sync_review_items, tables } from '@prisms/db';
import { and, eq } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { anyId } from '../scoped-tree';
import { storable } from '../storable';

import type { JobClock } from './clock';
import { columnsOf, isRowId, prepareRow, RESTORE_ORDER, rowProblem, SERVER_OWNED, type RestoredTable } from './import-rows';

async function emitImportWarning(
  db: PostgresJsDatabase,
  userId: string,
  at: string,
  title: string,
  detail: typeof sync_review_items.$inferInsert.detail,
): Promise<void> {
  await db.insert(sync_review_items).values({
    id: randomUUID(),
    user_id: userId,
    command_id: null,
    item_type: 'import_warning',
    severity: 'warning',
    title: storable(title),
    detail: storable(detail),
    status: 'open',
    source_kind: 'server_job',
    created_at: at,
    updated_at: at,
  });
}

export async function runImportValidate(
  db: PostgresJsDatabase,
  userId: string,
  manifest: unknown,
  clock: JobClock,
): Promise<ImportReport> {
  const at = new Date(clock.now()).toISOString();

  const parsed = exportManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    const warnings = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).slice(0, 10);
    await emitImportWarning(db, userId, at, 'Import file is not a valid prisms-export', { warnings });
    return { format_ok: false, row_counts: {}, conflicts: [], warnings };
  }
  const m = parsed.data;

  const row_counts: Record<string, number> = {};
  for (const [name, rows] of Object.entries(m.tables)) row_counts[name] = rows.length;

  const warnings: string[] = [];
  if (m.schema_version > ROW_SCHEMA_VERSION) {
    warnings.push(`export schema_version ${m.schema_version} is newer than this server (${ROW_SCHEMA_VERSION}); unknown columns would be ignored`);
  }

  const conflicts: ImportConflict[] = [];
  for (const [name, rows] of Object.entries(m.tables)) {
    if (name === 'user_settings' || (SERVER_OWNED as readonly string[]).includes(name)) continue; // one row, no id; or not restored at all
    if (!(RESTORE_ORDER as readonly string[]).includes(name)) {
      warnings.push(`unknown table '${name}' would be ignored on import`);
      continue;
    }
    const table = (tables as Record<string, PgTable>)[name]!;
    const cols = columnsOf(name);
    const ids: string[] = [];
    let invalid = 0;
    let why = '';
    for (const row of rows) {
      const { values } = prepareRow(name as RestoredTable, row, cols, userId, null, at);
      const problem = isRowId(values['id']) ? rowProblem(name as RestoredTable, values) : 'id: not a UUID';
      if (problem === null) {
        ids.push(values['id'] as string);
        continue;
      }
      invalid += 1;
      why ||= problem;
    }
    if (invalid > 0) warnings.push(`${invalid} row(s) of '${name}' are not valid and would be left out (${why})`);
    if (ids.length === 0) continue;
    const existing = (await db
      .select({ id: cols['id']! })
      .from(table)
      .where(and(eq(cols['user_id']!, userId), anyId(cols['id']!, ids)))) as { id: string }[];
    const existingIds = new Set(existing.map((e) => e.id));
    for (const id of ids) {
      if (existingIds.has(id)) conflicts.push({ table: name, id, reason: 'a row with this id already exists; import would overwrite or merge it' });
    }
  }

  if (conflicts.length > 0 || warnings.length > 0) {
    await emitImportWarning(db, userId, at, `Import dry-run found ${conflicts.length} conflict(s) and ${warnings.length} warning(s)`, {
      conflicts: conflicts.slice(0, 100),
      warnings,
    });
  }

  return { format_ok: true, row_counts, conflicts, warnings };
}
