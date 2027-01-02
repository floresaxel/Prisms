/**
 * PowerSync local schema (§7.3, §12.3): mirrors the synced server tables for
 * the on-device SQLite. PowerSync stores loosely (text/integer); timestamps
 * and jsonb live as text and are parsed by core selectors. Every table the
 * sync rules stream down (§7.3) is present except command_log and the
 * server-internal ones.
 */
import { Schema, Table, column } from '@powersync/common';

// Indexes: only for a WHERE this app sends (test/schema-indexes.test.ts), as each one costs a
// little on every synced row. PowerSync adds and drops them when it opens the database, and
// leaves the rows alone: nothing is synced again, and a write still waiting here stays.

const nodes = new Table(
  {
    user_id: column.text,
    parent_id: column.text,
    node_type: column.text,
    title: column.text,
    description: column.text,
    sort_order: column.text,
    start_date: column.text,
    due_date: column.text,
    estimate_minutes: column.integer,
    completed_at: column.text,
    completion_disposition: column.text,
    completed_in_block_id: column.text,
    habit_id: column.text,
    attributes: column.text,
    // the numbers in a task's ID, and the template it came from (core domain/task-ref.ts)
    ref_number: column.integer,
    template_id: column.text,
    template_number: column.integer,
    // §7.8 provenance (server-assigned, streamed via SELECT *) — surfaced so the
    // UI can answer "why does this exist?" for tasks (M9). Absent on legacy rows
    // → the mapper defaults source_kind='legacy' ("origin unknown").
    created_by_command_id: column.text,
    last_modified_by_command_id: column.text,
    source_kind: column.text,
    source_id: column.text,
    source_detail: column.text,
    created_at: column.text,
    updated_at: column.text,
    deleted_at: column.text,
  },
  { indexes: { by_created: ['created_at'] } },
);

const edges = new Table({
  user_id: column.text,
  predecessor_id: column.text,
  successor_id: column.text,
  edge_type: column.text,
  lag_minutes: column.integer,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const schedule_blocks = new Table({
  user_id: column.text,
  task_id: column.text,
  starts_at: column.text,
  ends_at: column.text,
  anchor_type: column.text,
  block_kind: column.text,
  title: column.text,
  note: column.text,
  blocks_others: column.integer,
  planned_minutes: column.integer,
  all_day: column.integer,
  color: column.text,
  // focus time: the pooled tasks' ids, JSON (0042)
  focus_tasks: column.text,
  // where an event is: {lat, lon, label}, JSON (0045)
  place: column.text,
  rrule: column.text,
  status: column.text,
  suggestion_reason: column.text,
  computed_at: column.text,
  external_event_id: column.text,
  // §7.5 suggestion lifecycle — so the agenda reflects supersession and the
  // optimistic accept can mirror the server transaction (M9).
  suggestion_batch_id: column.text,
  replaces_block_id: column.text,
  superseded_at: column.text,
  // §7.8 provenance — "why is this suggestion here?" (source_kind='scheduler').
  created_by_command_id: column.text,
  last_modified_by_command_id: column.text,
  source_kind: column.text,
  source_id: column.text,
  source_detail: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const time_entries = new Table({
  user_id: column.text,
  task_id: column.text,
  started_at: column.text,
  ended_at: column.text,
  original_started_at: column.text,
  original_ended_at: column.text,
  edited: column.integer,
  focus_factor: column.real,
  completed_session: column.integer,
  planned: column.integer,
  device_id: column.text,
  /**
   * The command that last wrote this row (§7.8; server-stamped, already streamed
   * by the `SELECT *`). Without it `reconcileConfirmed` confirmed a clock-out on
   * row PRESENCE — an open entry is always present — so the stop left the overlay
   * the moment the server acked it and the timer showed as RUNNING again until the
   * closed row synced down. With sync stalled (a clock change expiring the sync
   * token) that was for good, and every retry was refused as "not running".
   */
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const habits = new Table({
  user_id: column.text,
  vision_id: column.text,
  title: column.text,
  rrule: column.text,
  streak_mode: column.text,
  daily_target_minutes: column.integer,
  mastery_target_hours: column.integer,
  level_thresholds_hours: column.text,
  quota_node_id: column.text,
  quota_minutes: column.integer,
  starts_on: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const habit_completions = new Table({
  user_id: column.text,
  habit_id: column.text,
  occurrence_date: column.text,
  completed_at: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const tags = new Table({
  user_id: column.text,
  label: column.text,
  habit_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const tag_placements = new Table({
  user_id: column.text,
  block_id: column.text,
  tag_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const tag_answers = new Table({
  user_id: column.text,
  placement_id: column.text,
  value: column.text,
  answered_at: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

/** A markdown note on a calendar day (§6.0, J3). Synced via the lazy
 *  `journal_month` stream — a fresh device holds zero rows until a month is viewed. */
const journal_entries = new Table({
  user_id: column.text,
  entry_date: column.text,
  month_key: column.text,
  content: column.text,
  // read-only flag for the day, synced (migration 0013) — SQLite has no boolean,
  // so it rides as 0/1 like every other synced flag.
  locked: column.integer,
  // user-editable heading (migration 0014); '' = untitled.
  title: column.text,
  /**
   * Free-text note tags (migration 0016); a JSON array, shipped as text.
   *
   * It sat on `decision_boards` by mistake from #37 until 2026-11-19, so the
   * replica's view of a note never had it: a tag showed only while the note's
   * own write was still held in the overlay, and vanished once the synced row
   * took over. The data was streamed all along (`SELECT *`), so declaring it here
   * is the whole fix — PowerSync rebuilds the view, no resync needed.
   */
  tags: column.text,
  /**
   * The command that last wrote this row (§7.8, server-stamped on every write and
   * already streamed by the `SELECT *`). Declared so the overlay store can tell
   * "the row has caught up with my write" from "the row is here": without it,
   * `reconcileConfirmed` confirmed a journal edit on row PRESENCE, which a note
   * that already synced always has — so a lock (or a rename) was dropped from the
   * overlay the moment the server acked it, and the note flicked back to its old
   * state until the locked row arrived. The e2e caught the toggle reading
   * "unlocked" inside that window, with no unlock ever sent (CI, PR #27).
   */
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

/** The note of a week, a month or a quarter (migration 0043). Always-on synced (the
 *  `active` tier). `tags` is a JSON array, as text. */
const period_notes = new Table({
  user_id: column.text,
  period: column.text,
  starts_on: column.text,
  content: column.text,
  locked: column.integer,
  title: column.text,
  tags: column.text,
  // stamped by the server; lets the overlay see its own write arrive (`reconcileConfirmed`)
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

/** A checklist step under a task (§6.0, W3/D4). Always-on synced (the `active`
 *  tier), so the whole set is local; `useTaskSteps` reads it per task. */
const task_steps = new Table(
  {
    user_id: column.text,
    task_id: column.text,
    title: column.text,
    done: column.integer,
    sort_order: column.text,
    created_at: column.text,
    updated_at: column.text,
    deleted_at: column.text,
  },
  { indexes: { by_task: ['task_id'] } },
);

/** A finished break (migration 0018). Always-on synced (the `active` tier);
 *  the journal's day log reads them (`useDayLog`). Written once by `break.log`. */
const breaks = new Table({
  user_id: column.text,
  started_at: column.text,
  ended_at: column.text,
  planned_minutes: column.integer,
  // stamped by the server; lets the overlay see its own write arrive (`reconcileConfirmed`)
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

/** A saved plan for the Agenda (migration 0033). Always-on synced (the `active`
 *  tier). `dates`, `active_on` and `slots` are JSON text here. */
const agenda_plans = new Table({
  user_id: column.text,
  letter: column.text,
  name: column.text,
  dates: column.text,
  active_on: column.text,
  slots: column.text,
  sort_order: column.text,
  // stamped by the server; lets the overlay see its own write arrive (`reconcileConfirmed`)
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

/** A change of the account's timezone (migration 0021). Always-on synced (the
 *  `active` tier); the journal day log reads them. Written once by `timezone.change`. */
const timezone_changes = new Table({
  user_id: column.text,
  changed_at: column.text,
  from_timezone: column.text,
  to_timezone: column.text,
  cause: column.text,
  // stamped by the server; lets the overlay see its own write arrive (`reconcileConfirmed`)
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const decision_boards = new Table({
  user_id: column.text,
  title: column.text,
  // what was chosen on the board (migration 0034); JSON text here
  plan: column.text,
  // stamped by the server; lets the overlay see its own write arrive (`reconcileConfirmed`)
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const decision_criteria = new Table({
  user_id: column.text,
  board_id: column.text,
  label: column.text,
  weight: column.real,
  // what Prisms scores it from (migration 0034); null = the user scores it
  source: column.text,
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const decision_scores = new Table({
  user_id: column.text,
  criterion_id: column.text,
  project_id: column.text,
  score: column.real,
  last_modified_by_command_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const sprints = new Table({
  user_id: column.text,
  title: column.text,
  starts_on: column.text,
  ends_on: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const sprint_memberships = new Table({
  user_id: column.text,
  sprint_id: column.text,
  node_id: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const automation_rules = new Table({
  user_id: column.text,
  trigger: column.text,
  conditions: column.text,
  actions: column.text,
  enabled: column.integer,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const blocker_rules = new Table({
  user_id: column.text,
  scope: column.text,
  predicate: column.text,
  label: column.text,
  enabled: column.integer,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const external_facts = new Table({
  user_id: column.text,
  kind: column.text,
  key: column.text,
  payload: column.text,
  computed_at: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const computed_aggregates = new Table({
  user_id: column.text,
  subject_kind: column.text,
  subject_id: column.text,
  metric: column.text,
  value: column.text,
  computed_at: column.text,
  computed_by: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const diagram_layouts = new Table({
  user_id: column.text,
  diagram_id: column.text,
  node_id: column.text,
  x: column.real,
  y: column.real,
  group_id: column.text,
  collapsed: column.integer,
  computed_at: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const diagram_groups = new Table({
  user_id: column.text,
  diagram_id: column.text,
  label: column.text,
  color: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

const user_settings = new Table({
  day_reset_hour: column.integer,
  timezone: column.text,
  weather_location: column.text,
  // Annex L. SQLite has no boolean: 0/1, and ABSENT means ON (the DDL default),
  // so a client that has not synced settings yet still shows the day log.
  journal_day_log: column.integer,
  // "Use this device's timezone" (0022): 0/1, ABSENT means ON (the DDL default).
  timezone_follow_device: column.integer,
  // Reserved hours (0031): JSON [{start, end}] minutes; ABSENT/null means the default (20:00 → 08:00).
  reserved_hours: column.text,
  focus_factor_enabled: column.integer,
  updated_at: column.text,
});

/**
 * The durable conflict/rejection inbox (§7.13). SERVER-OWNED: the dispatcher (M5)
 * and jobs (M6) create items; they stream down here (M4) for the review inbox.
 * The client never CREATES these (a rejection just drops the overlay; the item
 * arrives via sync). It only CLOSES them — via the `review.resolve`/`review.dismiss`
 * commands (M10), i.e. an overlay effect + a named envelope, never a row patch —
 * so it stays out of LOCAL_ONLY_TABLE_NAMES (it is synced, not local-only) and the
 * only-trusted-write-path invariant holds.
 */
const sync_review_items = new Table({
  user_id: column.text,
  command_id: column.text,
  item_type: column.text,
  severity: column.text,
  title: column.text,
  detail: column.text,
  status: column.text,
  created_at: column.text,
  updated_at: column.text,
  deleted_at: column.text,
});

/** The synced tables (§7.3): the canonical replica streamed down from Postgres. */
const syncedTables = {
  nodes,
  edges,
  schedule_blocks,
  time_entries,
  habits,
  habit_completions,
  tags,
  tag_placements,
  tag_answers,
  journal_entries,
  period_notes,
  task_steps,
  breaks,
  timezone_changes,
  agenda_plans,
  decision_boards,
  decision_criteria,
  decision_scores,
  sprints,
  sprint_memberships,
  automation_rules,
  blocker_rules,
  external_facts,
  computed_aggregates,
  diagram_layouts,
  diagram_groups,
  user_settings,
  sync_review_items,
};

export { sync_review_items };

/**
 * The synced-table contract: exactly the rows the sync rules stream down. The
 * two-layer overlay tables (below) are deliberately NOT here — they are
 * client-local and must never be uploaded as row patches (1.3 §7.2, R15).
 */
export const appSchema = new Schema(syncedTables);

// --- Two-layer client store (1.3 §7.2a, R15) — LOCAL-ONLY -------------------
// `client_commands` is the pending-command upload queue; `overlay_effects` is
// each command's optimistic row effects that the read-merge applies over the
// replica. Both are `localOnly` so PowerSync never enqueues them in the CRUD
// upload batch — the only trusted upload is the named command envelope read from
// `client_commands` (see upload-commands.ts). `sync_review_items` is NOT here: it
// is server-owned and SYNCED down (above). M5 creates the items; the client reads
// them and closes them through the `review.resolve`/`review.dismiss` commands (M10)
// — an overlay effect + envelope, never a direct row patch.

/** Pending-command queue. `id` = the client-minted UUIDv7 (V2, §7.2b). */
export const client_commands = new Table(
  {
    name: column.text,
    hlc: column.text,
    payload: column.text, // JSON
    status: column.text, // pending | applied | rejected
    created_at: column.text,
    reject_code: column.text,
    reject_reason: column.text,
    // §8/§7.11 command-envelope version axes + §7.2e causal deps, stamped at
    // enqueue (captures the minting version) and sent verbatim in the envelope
    // (R6). Local-only, so this is NOT a synced-schema change.
    command_version: column.integer,
    schema_version: column.integer,
    client_version: column.text,
    depends_on: column.text, // JSON array of prior client_commands ids (§7.2e)
  },
  { localOnly: true, indexes: { by_status: ['status'] } },
);

/** Per-command optimistic row effects merged over the replica on read (§7.2). */
export const overlay_effects = new Table(
  {
    command_id: column.text,
    hlc: column.text,
    table_name: column.text,
    row_id: column.text,
    op: column.text, // insert | update | delete
    fields: column.text, // JSON
    seq: column.integer,
    created_at: column.text,
  },
  // Not (table_name, row_id): read through it, a table's effects would come back by row id
  // instead of in the order they were written, and that order is the one new rows are listed in.
  { localOnly: true, indexes: { by_command: ['command_id'], by_row: ['row_id'] } },
);

/**
 * Tasks › Recently deleted, kept on THIS device (local-first): a snapshot of
 * every task or capture deleted here, taken at delete time — the deleted rows
 * of one cascade and their checklist steps, as they were. The server's
 * tombstones only reach a device through the lazy `history` stream, so without
 * this a deletion made here could not be listed, or restored on screen, while
 * sync is down. `id` = the deleted root node's id. Pruned after 30 days; a
 * snapshot whose node is live again (restored here or elsewhere) is just not
 * listed. Cleared with the rest of the local data on sign-out.
 */
export const deleted_snapshots = new Table(
  {
    deleted_at: column.text, // ISO, when it was deleted on this device
    nodes: column.text, // JSON: the deleted node rows, root first, then its cascade
    steps: column.text, // JSON: those tasks' live checklist step rows
  },
  { localOnly: true },
);

/** The local-only overlay table names — asserted absent from `appSchema`. */
export const LOCAL_ONLY_TABLE_NAMES = ['client_commands', 'overlay_effects', 'deleted_snapshots'] as const;

/**
 * The full on-device schema: the synced replica PLUS the local-only overlay
 * tables. PowerSync is opened with this so the overlay tables exist in SQLite,
 * while `appSchema` stays the clean synced contract.
 */
export const clientSchema = new Schema({
  ...syncedTables,
  client_commands,
  overlay_effects,
  deleted_snapshots,
});

/** Every table the device has, by name — what a watched query can be reading. */
export const CLIENT_TABLE_NAMES: readonly string[] = clientSchema.tables.map((table) => table.name);
