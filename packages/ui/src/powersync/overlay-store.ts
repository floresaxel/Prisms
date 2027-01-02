/**
 * Two-layer client store — the overlay repository (1.3 §7.2, §7.2a; R15).
 *
 * A thin typed repository over the local-only `client_commands` /
 * `overlay_effects` / `sync_review_items` tables (schema.ts). It is defined
 * against a minimal `SqlExecutor` so the SAME SQL runs on PowerSync's SQLite in
 * the app AND on a plain SQLite handle in the convergence/integration harness —
 * the spike exercises the real statements without a browser.
 *
 * Invariant: `overlay_effects` only ever holds effects of still-`pending`
 * commands. Reconciling an applied command (its identical canonical row has
 * synced back) and rolling back a rejected one both delete the effects, so the
 * read-merge never double-applies.
 */
import {
  defaultCommandMeta,
  mergeTable,
  type OverlayEffect,
  type OverlayRow,
  type ClientCommand,
} from '@prisms/core';

/**
 * A queued command enriched with the §8/§7.11 version axes + §7.2e causal deps
 * stamped at enqueue. `pendingCommands()` returns these so `upload-commands`
 * sends a complete envelope (`command_version`/`schema_version`/`depends_on`);
 * the server enforces the schema-version floor against it (§7.11).
 */
export interface PendingCommand extends ClientCommand {
  readonly command_version: number;
  readonly schema_version: number;
  readonly client_version: string | null;
  readonly depends_on: readonly string[];
}

/** The slice of a SQLite handle the overlay store needs (PowerSync satisfies it). */
export interface SqlTx {
  execute(sql: string, params?: unknown[]): Promise<unknown>;
  getAll<T = OverlayRow>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface SqlExecutor extends SqlTx {
  writeTransaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T>;
}

export interface ReviewItem {
  id: string;
  item_type: string;
  severity: string;
  title: string;
  detail: string;
  status: string;
  command_id: string;
  created_at: string;
}

/** An authoritative row a command wrote, per the `/sync/upload` ack (D5). */
export interface AckEffect {
  table: string;
  row_id: string;
  op: 'insert' | 'update' | 'delete';
}

/** The repository the writer (execute.ts) and uploader (upload-commands.ts) use. */
export interface OverlayStore {
  /**
   * One txn (R15): append the pending command + its optimistic effects. Stamps
   * the §8/§7.11 version axes (via `defaultCommandMeta`) and the §7.2e
   * `dependsOn` causal deps R5's write path derives (default none).
   */
  enqueue(command: ClientCommand, effects: readonly OverlayEffect[], dependsOn?: readonly string[]): Promise<void>;
  /** Pending commands in HLC (causal) order — the upload set (with versions). */
  pendingCommands(): Promise<PendingCommand[]>;
  /** Pending overlay effects for one table — the read-merge input. */
  effectsFor(table: string): Promise<OverlayEffect[]>;
  /** Canonical replica rows for one table. */
  replicaRows(table: string): Promise<OverlayRow[]>;
  // The next three read what a command needs instead of the whole table. A store without
  // them (the in-memory ones in tests) is asked for the whole table, with the same answer.
  /** One canonical row (`replicaRows` without the rest of the table). */
  replicaRow?(table: string, id: string): Promise<OverlayRow | undefined>;
  /** Canonical nodes created on or after a date (`YYYY-MM-DD`): id and created_at only. */
  nodesCreatedSince?(date: string): Promise<OverlayRow[]>;
  /** The still-held inserts of any of these rows. */
  insertsOf?(rowIds: readonly string[]): Promise<{ table_name: string; row_id: string; command_id: string }[]>;
  /**
   * Applied/noop ack (§7.2d): mark the command `applied` but KEEP its overlay
   * effects — they stay applied in the merged read until the identical canonical
   * row syncs down, so there is NO revert-flicker between ack and download
   * (S7-F6). `reconcileConfirmed` drops them once the canonical row arrives.
   *
   * D5: `effects` is the server's authoritative `{table,row_id,op}` per command.
   * When it targets a DIFFERENT row than the client optimistically minted (two
   * offline devices minted ids for the SAME new day → the server converged onto
   * one), the local overlay effect's `row_id` (and its `fields.id`) is rewritten
   * to the server's id so `reconcileConfirmed` clears it when the canonical row
   * arrives — instead of ghosting forever on a minted id that never syncs down.
   */
  markApplied(commandId: string, effects?: readonly AckEffect[]): Promise<void>;
  /** `markApplied` for a whole batch of acks, in a few statements and one change event. */
  markAppliedMany?(acks: readonly { id: string; effects?: readonly AckEffect[] }[]): Promise<void>;
  /**
   * Drop the overlay of every `applied` command whose canonical rows have now
   * arrived (present + carrying `last_modified_by_command_id === id`, or gone/
   * tombstoned for a delete), and prune `rejected` command rows older than 30
   * days (S7-F9). Returns the cleared command ids, and — when the store settles
   * (`OverlayStoreOptions.settleMs`) — how many have arrived but are still
   * waiting out the settle, so the caller can come back for them. Idempotent.
   */
  reconcileConfirmed(nowMs?: number): Promise<{ cleared: string[]; settling?: number }>;
  /**
   * Rejected: drop the overlay (rollback) + mark the command. The durable review
   * item is SERVER-created (M5) and syncs down (§7.13) — the client writes none
   * (sync_review_items is a synced, server-owned table, never a client write).
   */
  rollbackRejected(args: { commandId: string; rejectCode?: string; rejectReason?: string }): Promise<void>;
  /** Open review items (the inbox), newest first — the synced server-owned inbox. */
  reviewItems(): Promise<ReviewItem[]>;
}

const parseJson = (value: unknown, fallback: unknown): unknown => {
  if (typeof value !== 'string' || value.length === 0) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

/**
 * A UUIDv7 — the version nibble sits at index 14, and only v7 carries the
 * leading millisecond timestamp that makes ids sort by mint time.
 */
const isUuidV7 = (id: string): boolean => id.length === 36 && id[14] === '7';

/**
 * `stamp` was minted AFTER `commandId`, i.e. the row already carries a write the
 * server took later than ours. Ordering is only readable when BOTH ids are v7:
 * a v4 id (an import, a seeded fixture, anything not minted by `newId`) is
 * random, so comparing it would be a coin flip. Unreadable → not superseded,
 * which falls back to the exact-stamp wait this replaced.
 */
const supersedes = (stamp: string, commandId: string): boolean =>
  isUuidV7(stamp) && isUuidV7(commandId) && stamp > commandId;

/**
 * SQLite's answer when a query names a table this build's schema does not have.
 *
 * An effect can outlive its table: a build (a feature branch) wrote a held
 * effect into a table, and a later build without that table now runs on the
 * same local database. PowerSync defines its tables as views from the schema, so
 * the view is simply gone.
 */
const isMissingTable = (error: unknown): boolean =>
  /no such (table|view)/i.test(error instanceof Error ? error.message : String(error));

const toPendingCommand = (r: OverlayRow): PendingCommand => ({
  id: String(r['id']),
  name: String(r['name']),
  hlc: String(r['hlc']),
  payload: parseJson(r['payload'], null) as ClientCommand['payload'],
  status: r['status'] as ClientCommand['status'],
  created_at: String(r['created_at'] ?? ''),
  // Legacy rows (pre-R6) lack the version columns → default to the current axes.
  command_version: r['command_version'] == null ? defaultCommandMeta().command_version : Number(r['command_version']),
  schema_version: r['schema_version'] == null ? defaultCommandMeta().schema_version : Number(r['schema_version']),
  client_version: r['client_version'] == null ? null : String(r['client_version']),
  depends_on: (parseJson(r['depends_on'], []) as string[]) ?? [],
});

const toEffect = (r: OverlayRow): OverlayEffect => ({
  command_id: String(r['command_id']),
  hlc: String(r['hlc']),
  table: String(r['table_name']),
  row_id: String(r['row_id']),
  op: r['op'] as OverlayEffect['op'],
  fields: parseJson(r['fields'], {}) as OverlayEffect['fields'],
  seq: Number(r['seq'] ?? 0),
});

const toReviewItem = (r: OverlayRow): ReviewItem => ({
  id: String(r['id']),
  item_type: String(r['item_type']),
  severity: String(r['severity']),
  title: String(r['title']),
  detail: String(r['detail'] ?? ''),
  status: String(r['status']),
  command_id: String(r['command_id'] ?? ''),
  created_at: String(r['created_at'] ?? ''),
});

/** Bound parameters per statement: far under SQLite's limit on every engine the app runs on. */
const PER_STATEMENT = 200;
/** Rows per multi-row insert (nine parameters each). */
const PER_INSERT = 50;
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(',');
function* slices<T>(items: readonly T[], size = PER_STATEMENT): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/** An overlay effect a command still holds, as reconciliation looks at it. */
interface Held {
  command_id: string;
  table_name: string;
  row_id: string;
  op: string;
}
const rowKey = (e: Held): string => `${e.table_name} ${e.row_id}`;

/** How often the long-dead rejected rows are looked for. */
const PRUNE_EVERY_MS = 3_600_000;

export interface OverlayStoreOptions {
  /**
   * How long a command's write must have been in the replica before its overlay
   * is dropped (default 0: at once).
   *
   * Dropping it the instant the stamped row is in SQLite races every screen that
   * reads the two separately — the replica through one watched query, the
   * overlay through another. The row's arrival and the overlay's removal each
   * re-run their own query, a throttle apart; when the overlay's lands first,
   * that screen renders one frame with NEITHER: the old row and no pending
   * write. A placed block vanished for a frame and its task came back into the
   * to-do list, under the pointer of the next drag (CI, PR #27). Holding the
   * overlay a little longer costs nothing — over its own stamped row it changes
   * no value — and by then every replica query has caught up.
   *
   * The arrival time is kept in memory: a reload just starts the wait again.
   */
  settleMs?: number;
}

/** The production overlay store: real SQL over the local-only tables. */
export function createSqlOverlayStore(sql: SqlExecutor, options: OverlayStoreOptions = {}): OverlayStore {
  const settleMs = options.settleMs ?? 0;
  /** command id → when this store first found all of its writes in the replica. */
  const arrivedAt = new Map<string, number>();
  let prunedAt = -Infinity;

  /** The overlay effects each of these commands still holds. */
  const heldBy = async (commandIds: readonly string[]): Promise<Map<string, Held[]>> => {
    const out = new Map<string, Held[]>(commandIds.map((id) => [id, []]));
    if (commandIds.length === 1) {
      const id = commandIds[0]!;
      const rows = await sql.getAll<Omit<Held, 'command_id'>>('SELECT table_name, row_id, op FROM overlay_effects WHERE command_id = ?', [id]);
      out.set(id, rows.map((r) => ({ ...r, command_id: id })));
      return out;
    }
    for (const ids of slices(commandIds)) {
      const rows = await sql.getAll<Held>(`SELECT command_id, table_name, row_id, op FROM overlay_effects WHERE command_id IN (${marks(ids.length)})`, ids);
      for (const r of rows) out.get(r.command_id)?.push(r);
    }
    return out;
  };

  /**
   * The canonical rows these effects are about, by table then id.
   *
   * One unreadable effect must not stop the whole pass.
   *
   * This used to throw straight out of `reconcileConfirmed`, and the uploader
   * calls it BEFORE it sends anything, so a single held effect on a table this
   * build no longer has (a timezone change made on a branch build, then a reload
   * into main) stopped every later upload, silently, for good: the chip said
   * "syncing…" and nothing left the device.
   *
   * A `'missing'` table counts as arrived. The command is `applied`, so the
   * server already has it, and this build cannot show or confirm that row anyway;
   * holding the effect only strands it. Any other failure makes the table
   * `'unreadable'`: its commands wait for the next pass, and the rest go on.
   */
  const canonicalOf = async (effects: readonly Held[]): Promise<Map<string, Map<string, OverlayRow> | 'missing' | 'unreadable'>> => {
    const wanted = new Map<string, Set<string>>();
    for (const e of effects) wanted.set(e.table_name, (wanted.get(e.table_name) ?? new Set()).add(e.row_id));
    const out = new Map<string, Map<string, OverlayRow> | 'missing' | 'unreadable'>();
    for (const [table, ids] of wanted) {
      try {
        const rows = new Map<string, OverlayRow>();
        // `table_name` is a catalog constant (never user input) — no injection.
        for (const some of slices([...ids])) {
          for (const r of await sql.getAll(`SELECT * FROM ${table} WHERE id IN (${marks(some.length)})`, some)) rows.set(String(r['id']), r);
        }
        out.set(table, rows);
      } catch (error) {
        out.set(table, isMissingTable(error) ? 'missing' : 'unreadable');
      }
    }
    return out;
  };

  /** The row this effect is about is not in the replica, or is a tombstone there. */
  const isGone = (e: Held, canonical: Awaited<ReturnType<typeof canonicalOf>>): boolean => {
    const rows = canonical.get(e.table_name);
    if (!(rows instanceof Map)) return true;
    const row = rows.get(e.row_id);
    return !row || row['deleted_at'] != null;
  };

  /** Have all of this command's writes come down? */
  const hasArrived = (commandId: string, effects: readonly Held[], canonical: Awaited<ReturnType<typeof canonicalOf>>): boolean => {
    for (const e of effects) {
      const rows = canonical.get(e.table_name)!;
      if (rows === 'missing') continue;
      if (rows === 'unreadable') return false;
      const row = rows.get(e.row_id);
      if (e.op === 'delete') {
        // Confirmed once the row is gone or tombstoned — or is here with a write the server
        // took after the delete: it was restored, and both came down together (an Undo right
        // after a delete). The replica then never shows it gone, and waiting for that held
        // the delete for good, hiding on this device a row that is there on all the others.
        if (row && row['deleted_at'] == null && !supersedes(String(row['last_modified_by_command_id'] ?? ''), commandId)) return false;
        continue;
      }
      // insert/update: confirmed once the row is present, not tombstoned, and
      // (when the table carries provenance) stamped by THIS command (V2). A
      // table without last_modified_by_command_id falls back to presence.
      if (!row || row['deleted_at'] != null) return false;
      /**
       * Confirmed when the row is stamped by THIS command — or by one that
       * came AFTER it.
       *
       * A row records only its LAST modifier, so two commands touching the
       * same row left the earlier one unable to ever match: it waited on a
       * stamp that had already moved on. Its overlay was then held forever,
       * and since `mergeRow` replays effects over the canonical row in HLC
       * order, that stranded older effect kept overwriting the newer truth
       * underneath it — the row said 9, the screen said 3, permanently, and
       * a reload made it worse rather than better because the queue was
       * empty and nothing ran reconciliation again.
       *
       * Client command ids are UUIDv7, so they sort by mint time: a stamp
       * GREATER than ours is a write the server took after ours, which
       * means the row already carries work newer than the effect we are
       * holding, and holding it can only revert. Anything else — an older
       * stamp, or an id whose ordering is unreadable — is the old value
       * still on its way down, so keep waiting, which is the revert-flicker
       * this design exists to avoid (S7-F6).
       *
       * Ordering across devices is only as good as their clocks; a skewed
       * peer can at worst make this clear one beat early (a flicker), where
       * before it could strand an overlay permanently.
       */
      const stamp = row['last_modified_by_command_id'];
      if (stamp != null && String(stamp) !== commandId && !supersedes(String(stamp), commandId)) return false;
    }
    return true;
  };

  const markAppliedMany = async (acks: readonly { id: string; effects?: readonly AckEffect[] }[]): Promise<void> => {
    // D5: reconcile a divergent authoritative row id. When the server applied
    // a command onto a DIFFERENT row than the client optimistically minted,
    // rewrite the local overlay effect's row_id (+ fields.id, + insert→update) to
    // the server's id so reconcileConfirmed clears it on canonical arrival. Only
    // an UNAMBIGUOUS single effect on a table can be a minted-id upsert
    // (journal.write / tag.answer …); a multi-effect command is left untouched.
    interface Local {
      id: string;
      command_id: string;
      table_name: string;
      row_id: string;
      fields: string;
    }
    const local = new Map<string, Local[]>();
    for (const some of slices(acks.filter((a) => a.effects && a.effects.length > 0))) {
      const ids = some.map((a) => a.id);
      const rows = await sql.getAll<Local>(`SELECT id, command_id, table_name, row_id, fields FROM overlay_effects WHERE command_id IN (${marks(ids.length)})`, ids);
      for (const l of rows) {
        const list = local.get(l.command_id);
        if (list) list.push(l);
        else local.set(l.command_id, [l]);
      }
    }
    const plain: string[] = [];
    const divergent: { id: string; rewrites: { effectId: string; rowId: string; fields: string }[] }[] = [];
    for (const { id, effects } of acks) {
      const rewrites: { effectId: string; rowId: string; fields: string }[] = [];
      for (const ack of effects ?? []) {
        const matches = (local.get(id) ?? []).filter((l) => l.table_name === ack.table);
        if (matches.length !== 1) continue;
        const m = matches[0]!;
        if (m.row_id === ack.row_id) continue; // no divergence
        const fields = { ...(parseJson(m.fields, {}) as Record<string, unknown>), id: ack.row_id };
        rewrites.push({ effectId: m.id, rowId: ack.row_id, fields: JSON.stringify(fields) });
      }
      if (rewrites.length === 0) plain.push(id);
      else divergent.push({ id, rewrites });
    }
    if (divergent.length > 0) {
      // Rewrite the overlay effect(s) + flip status atomically.
      await sql.writeTransaction(async (tx) => {
        for (const { id, rewrites } of divergent) {
          for (const r of rewrites) {
            await tx.execute("UPDATE overlay_effects SET row_id = ?, op = 'update', fields = ? WHERE id = ?", [r.rowId, r.fields, r.effectId]);
          }
          await tx.execute("UPDATE client_commands SET status = 'applied' WHERE id = ?", [id]);
        }
      });
    }
    // Common case (no divergence): one statement flips them all; the overlay
    // stays until reconcileConfirmed drops it on canonical arrival (no flicker).
    for (const ids of slices(plain)) await sql.execute(`UPDATE client_commands SET status = 'applied' WHERE id IN (${marks(ids.length)})`, ids);
  };

  return {
    async enqueue(command, effects, dependsOn = []) {
      // §8/§7.11: stamp the version axes at enqueue (the minting version) + the
      // §7.2e causal deps R5's write path derives. Persisted so the upload sends
      // a complete envelope and a reload survives with versions intact.
      const meta = defaultCommandMeta([...dependsOn]);
      await sql.writeTransaction(async (tx) => {
        await tx.execute(
          'INSERT INTO client_commands (id, name, hlc, payload, status, created_at, command_version, schema_version, client_version, depends_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            command.id,
            command.name,
            command.hlc,
            JSON.stringify(command.payload),
            command.status,
            command.created_at,
            meta.command_version,
            meta.schema_version,
            null,
            JSON.stringify([...dependsOn]),
          ],
        );
        // many rows a statement: deleting a project of 200 tasks is 200 effects, and each statement is a trip to the worker
        for (const some of slices(effects, PER_INSERT)) {
          await tx.execute(
            `INSERT INTO overlay_effects (id, command_id, hlc, table_name, row_id, op, fields, seq, created_at) VALUES ${some.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
            some.flatMap((e) => [`${e.command_id}:${e.seq}`, e.command_id, e.hlc, e.table, e.row_id, e.op, JSON.stringify(e.fields), e.seq, command.created_at]),
          );
        }
      });
    },
    async pendingCommands() {
      const rows = await sql.getAll("SELECT * FROM client_commands WHERE status = 'pending' ORDER BY hlc");
      return rows.map(toPendingCommand);
    },
    async effectsFor(table) {
      const rows = await sql.getAll('SELECT * FROM overlay_effects WHERE table_name = ?', [table]);
      return rows.map(toEffect);
    },
    async replicaRows(table) {
      // `table` is an internal constant (never user input); no injection surface.
      return sql.getAll(`SELECT * FROM ${table}`);
    },
    async replicaRow(table, id) {
      const [row] = await sql.getAll(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [id]);
      return row;
    },
    async nodesCreatedSince(date) {
      return sql.getAll('SELECT id, created_at FROM nodes WHERE created_at >= ?', [date]);
    },
    async insertsOf(rowIds) {
      const out: { table_name: string; row_id: string; command_id: string }[] = [];
      for (const ids of slices(rowIds)) {
        out.push(...(await sql.getAll<{ table_name: string; row_id: string; command_id: string }>(`SELECT table_name, row_id, command_id FROM overlay_effects WHERE op = 'insert' AND row_id IN (${marks(ids.length)})`, ids)));
      }
      return out;
    },
    async markApplied(commandId, effects) {
      return markAppliedMany([{ id: commandId, effects }]);
    },
    markAppliedMany,
    async reconcileConfirmed(nowMs = Date.now()) {
      const cleared: string[] = [];
      let settling = 0;
      const applied = await sql.getAll<{ id: string }>("SELECT id FROM client_commands WHERE status = 'applied'");
      // forget arrival times of commands that are no longer waiting here at all
      const stillApplied = new Set(applied.map((a) => a.id));
      for (const id of arrivedAt.keys()) if (!stillApplied.has(id)) arrivedAt.delete(id);
      if (applied.length > 0) {
        const held = await heldBy(applied.map((a) => a.id));
        const canonical = await canonicalOf([...held.values()].flat());
        /** Rows a delete confirmed in THIS pass has settled: every other overlay on them goes with it. */
        const settled = new Set<string>();
        const done: { commandId: string; deleted: Held[] }[] = [];
        for (const { id: commandId } of applied) {
          const effects = held.get(commandId)!.filter((e) => !settled.has(rowKey(e)));
          if (!hasArrived(commandId, effects, canonical)) {
            arrivedAt.delete(commandId);
            continue;
          }
          // Arrived — but give every reader of the replica time to see it first (settleMs).
          const since = arrivedAt.get(commandId) ?? nowMs;
          if (nowMs - since < settleMs) {
            arrivedAt.set(commandId, since);
            settling += 1;
            continue;
          }
          // A confirmed DELETE supersedes every overlay still held for that row.
          // Without this, writing a row and deleting it before the canonical row
          // has synced down strands the earlier insert effect forever: its row
          // can never "arrive" (it is gone server-side), so the insert/update
          // branch above waits on it indefinitely and the merged read keeps
          // resurrecting a note the user deleted. Clearing an insert on absence
          // ALONE would be wrong — absence is also just "not downloaded yet",
          // which is exactly the revert-flicker this design avoids (S7-F6) — so
          // it is scoped to rows a CONFIRMED delete has settled.
          // (one that was restored since settles nothing: what is held after it still stands)
          const deleted = effects.filter((e) => e.op === 'delete' && isGone(e, canonical));
          for (const e of deleted) settled.add(rowKey(e));
          done.push({ commandId, deleted });
        }
        if (done.length > 0) {
          // all of them in one transaction: every reader hears of one change, not of one per command
          await sql.writeTransaction(async (tx) => {
            for (const { commandId, deleted } of done) {
              for (const e of deleted) {
                await tx.execute('DELETE FROM overlay_effects WHERE table_name = ? AND row_id = ?', [e.table_name, e.row_id]);
              }
              await tx.execute('DELETE FROM overlay_effects WHERE command_id = ?', [commandId]);
              await tx.execute('DELETE FROM client_commands WHERE id = ?', [commandId]);
            }
          });
          for (const { commandId } of done) {
            arrivedAt.delete(commandId);
            cleared.push(commandId);
          }
        }
      }
      // S7-F9: prune long-dead rejected rows (their effects were dropped on reject). The first
      // pass of a session always looks; the ones after it, every few seconds, need not.
      if (nowMs - prunedAt >= PRUNE_EVERY_MS) {
        prunedAt = nowMs;
        const cutoff = new Date(nowMs - 30 * 86_400_000).toISOString();
        await sql.execute("DELETE FROM client_commands WHERE status = 'rejected' AND created_at < ?", [cutoff]);
      }
      return settling > 0 ? { cleared, settling } : { cleared };
    },    async rollbackRejected({ commandId, rejectCode, rejectReason }) {
      // only the local overlay tables — the server-owned review item syncs down.
      await sql.writeTransaction(async (tx) => {
        await tx.execute('DELETE FROM overlay_effects WHERE command_id = ?', [commandId]);
        await tx.execute('UPDATE client_commands SET status = ?, reject_code = ?, reject_reason = ? WHERE id = ?', [
          'rejected',
          rejectCode ?? null,
          rejectReason ?? null,
          commandId,
        ]);
      });
    },
    async reviewItems() {
      const rows = await sql.getAll("SELECT * FROM sync_review_items WHERE status = 'open' AND deleted_at IS NULL ORDER BY created_at DESC");
      return rows.map(toReviewItem);
    },
  };
}

/**
 * The merged read (1.3 §7.2): canonical replica + pending overlay for one
 * table. The UI reads this instead of the raw replica so optimistic edits show
 * instantly and roll back when their overlay is dropped.
 */
export async function readMergedRows(store: OverlayStore, table: string): Promise<OverlayRow[]> {
  const [replica, effects] = await Promise.all([store.replicaRows(table), store.effectsFor(table)]);
  return mergeTable(replica, effects);
}

/**
 * Single rows of a table as the user sees them now: each the row `readMergedRows` would hold,
 * without reading the rest. The table's pending effects are read once, however many are asked for.
 */
export function mergedRowsOneByOne(store: OverlayStore, table: string): (id: string) => Promise<OverlayRow | undefined> {
  let all: Promise<OverlayRow[]> | undefined;
  if (!store.replicaRow) return async (id) => (await (all ??= readMergedRows(store, table))).find((r) => r['id'] === id);
  let pending: Promise<OverlayEffect[]> | undefined;
  return async (id) => {
    const [row, effects] = await Promise.all([store.replicaRow!(table, id), (pending ??= store.effectsFor(table))]);
    return mergeTable(
      row ? [row] : [],
      effects.filter((e) => e.row_id === id),
    ).find((r) => r['id'] === id);
  };
}

/** One row as the user sees it now. */
export const readMergedRow = (store: OverlayStore, table: string, id: string): Promise<OverlayRow | undefined> => mergedRowsOneByOne(store, table)(id);