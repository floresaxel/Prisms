/**
 * Portable export/import manifest schemas (1.3 §13.1, R20). PURE (§16).
 * M1 defines the wire shapes; M6 (`import.validate`/`backup.snapshot`) and M13
 * (client import/export) consume them.
 *
 * Import RESTORES rows as data — it does NOT replay command history. The export
 * carries a high-water HLC so an importer advances its clock past it and HLC
 * monotonicity is preserved. Secrets (auth/provider) are never exported.
 */
import { deviceIdSchema, hlcStringSchema, isoDateTimeSchema, jsonObjectSchema, MAX_JSON_DEPTH, withinJsonLimits, type JsonLimits } from '../domain/primitives';
import { z } from 'zod';

export const EXPORT_FORMAT = 'prisms-export';
export const EXPORT_FORMAT_VERSION = 1;

// SEC-3/F17: ceilings on a restore. `POST /sync/import` accepts 32 MB, and
// runImportRestore turns the whole manifest into ONE transaction — every row is
// an individual INSERT … ON CONFLICT, and each table's ids become a single
// `IN (…)` list. Unbounded, that is a long-running write txn holding locks on a
// single-node deployment. These bounds are well above a real personal dataset.
export const MAX_IMPORT_TABLES = 64;
export const MAX_IMPORT_ROWS_PER_TABLE = 200_000;
export const MAX_IMPORT_COMMAND_HISTORY = 200_000;

/**
 * V-04: ceilings on the JSON itself, checked before the recursive schemas run (deep
 * nesting overflows their stack, on the server and in the browser that reads the file
 * first). A row is one level of the table's list, a column another, and a command's
 * payload holds a free-form field one level further in: hence the room above
 * MAX_JSON_DEPTH. A real 32 MB export has well under two million values.
 *
 * No string limit: a file this account exported has to come back, and the history in
 * it may hold a command refused for its length. Each row's columns are checked when
 * it is restored.
 */
export const MANIFEST_JSON_LIMITS: JsonLimits = { depth: MAX_JSON_DEPTH + 6, nodes: 4_000_000 };
const bounded = withinJsonLimits(MANIFEST_JSON_LIMITS);

/**
 * A versioned portable export. `tables` is rows-as-data keyed by table name;
 * `command_history` is included for recoverability but is non-replayable.
 */
export const exportManifestSchema = z.strictObject({
  format: z.literal(EXPORT_FORMAT),
  format_version: z.number().int().positive(),
  schema_version: z.number().int().nonnegative(),
  exported_at: isoDateTimeSchema,
  device_id: deviceIdSchema,
  /** Max HLC in the export; an importer advances its clock past this (monotonicity). */
  hlc_high_water: hlcStringSchema,
  tables: bounded.pipe(
    z
      .record(z.string().max(200), z.array(jsonObjectSchema).max(MAX_IMPORT_ROWS_PER_TABLE))
      .refine((t) => Object.keys(t).length <= MAX_IMPORT_TABLES, `an export may not carry more than ${MAX_IMPORT_TABLES} tables`),
  ),
  command_history: bounded.pipe(z.array(jsonObjectSchema).max(MAX_IMPORT_COMMAND_HISTORY)).optional(),
});
export type ExportManifest = z.infer<typeof exportManifestSchema>;

/**
 * Export format versions this build can import (R11): explicit support, never a
 * silent schema guess. A newer file is an explicit unsupported-version error at
 * the import boundary (client + server share this check).
 */
export function isSupportedExportVersion(formatVersion: number): boolean {
  return Number.isInteger(formatVersion) && formatVersion >= 1 && formatVersion <= EXPORT_FORMAT_VERSION;
}

/**
 * The `source_detail` stamped on every imported row alongside `source_kind='import'`
 * (§7.8/§13.1): which export the row came from, so provenance ("why does this
 * exist?") can answer "restored from an import" for post-import rows.
 */
export function importSourceDetail(
  m: Pick<ExportManifest, 'device_id' | 'exported_at' | 'format_version'>,
): Record<string, unknown> {
  return {
    imported: true,
    imported_from_device: m.device_id,
    exported_at: m.exported_at,
    export_format_version: m.format_version,
  };
}

/** A single conflict surfaced by a dry-run import (becomes an import_warning, §7.13). */
export const importConflictSchema = z.strictObject({
  table: z.string(),
  id: z.string(),
  reason: z.string(),
});
export type ImportConflict = z.infer<typeof importConflictSchema>;

/** The dry-run import validation report (§13.1; M6 `import.validate`). */
export const importReportSchema = z.strictObject({
  format_ok: z.boolean(),
  row_counts: z.record(z.string(), z.number().int().nonnegative()),
  conflicts: z.array(importConflictSchema),
  warnings: z.array(z.string()),
});
export type ImportReport = z.infer<typeof importReportSchema>;
