/**
 * Command dispatcher — the §8 write path, full §8.1 catalog (s11), with the
 * §7.3/§7.4 convergence rules (s12).
 *
 * Pipeline per command: (1) Zod parse against the catalog schema → (2)
 * ownership: every referenced row's user_id must equal the token user → (3)
 * invariant checks from @prisms/core → (4) apply via Drizzle in a transaction
 * → (5) append command_log. The command id is the idempotency key.
 *
 * Convergence (s12):
 * - Same-field conflicts resolve by HLC, not arrival order (§7.3): field
 *   updates pass through `lwwFields`, which only writes a field when the
 *   command's HLC beats the last writer's (tracked in command_field_versions).
 * - Creates are idempotent by row id (§9.4): a row that already exists is a
 *   converged no-op, so duplicate server automation backstops agree.
 * - Double clock-in resolves by §7.4 (latest started_at stays open).
 */
import {
  COMMAND_SCHEMAS,
  appendJournalText,
  asEpochMillis,
  buildEdgeIndex,
  buildFactContext,
  buildTreeIndex,
  checkActivityPromote,
  checkAdjustEntry,
  resolveAdjustFields,
  checkBlockCreate,
  checkBlockMove,
  checkBlockUpdate,
  checkClockOut,
  checkCompletion,
  checkDeleteEntry,
  checkEdgeCreate,
  checkHabitQuotaNode,
  checkHabitVision,
  checkNodeCreate,
  checkNodeDelete,
  checkNodeMove,
  checkNodeRestore,
  checkNodeRetype,
  checkRule,
  checkStepParent,
  hlcParse,
  incomingEdges,
  isBlockedForAcceptance,
  isClientTooOld,
  isCommandName,
  isPersonalVision,
  MAX_OPEN_TIMERS,
  MAX_RULES_PER_USER,
  readRoadmapMilestones,
  referencesExternalFacts,
  renormalizedOrders,
  resolveOpenTimeEntries,
  runAutomations,
  softDeleteClosure,
  // not in alphabetical place on purpose: split focus (#36) adds MAX_OPEN_TIMERS
  // right after isCommandName, and two inserts on the same line merge as a conflict
  normalizeJournalTags,
  restoreClosure,
  stripTrustFields,
  withPersonalMark,
  uploadRequestSchema,
  validateBlockerRule,
  ROW_SCHEMA_VERSION,
  MAX_JOURNAL_CONTENT_LENGTH,
  type CommandName,
  type CommandOutcome,
  type DomainError,
  type Edge as CoreEdge,
  type EdgeIndex,
  type FactContext,
  type Node as CoreNode,
  type Result,
  type TreeIndex,
} from '@prisms/core';
import {
  automation_rules,
  blocker_rules,
  agenda_plans,
  breaks,
  command_field_versions,
  command_log,
  decision_boards,
  decision_criteria,
  decision_scores,
  diagram_groups,
  diagram_layouts,
  edges,
  external_facts,
  habit_completions,
  habits,
  journal_entries,
  nodes,
  period_notes,
  schedule_blocks,
  sprint_memberships,
  sprints,
  sync_review_items,
  tag_answers,
  tag_placements,
  tags,
  task_steps,
  time_entries,
  timezone_changes,
  user_settings,
} from '@prisms/db';
import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, inArray, lt, ne, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { z } from 'zod';

import { loadEnabledRules, mayFire } from './automation-scope';
import { isRetryableError, isUniqueViolation } from './pg-error';
import type { ConsumeEntry, RateLimiter } from './rate-limit';
import { anyId, loadLive, loadTreeScope, loadUp, type TreeScope, type Tx } from './scoped-tree';
import { errorSummary, storable } from './storable';
import { isKnownTimezone } from './timezone';

type Db = PostgresJsDatabase;
type Payload<N extends CommandName> = z.infer<(typeof COMMAND_SCHEMAS)[N]>;

export interface BackstopJob {
  userId: string;
  trigger: 'task_created' | 'task_completed';
  nodeId: string;
}

/**
 * A compact §7.2f effect summary written to `command_log.effects` (S4-F3/D3):
 * which rows a command created/updated/deleted (+ the field names it wrote),
 * and — for automation-spawned rows — the user command that triggered them.
 * User-facing recoverability + undo groundwork; not a replacement for the facts.
 */
interface EffectSummary {
  table: string;
  row_id: string;
  op: 'insert' | 'update' | 'delete';
  fields?: readonly string[];
  triggering_command_id?: string;
}

type HandlerRejected = { status: 'rejected'; code: string; reason: string };
type HandlerOut = { status: 'applied'; backstop?: BackstopJob } | HandlerRejected;

/** A command envelope as received (§7.2e adds depends_on; §8 adds versions). */
interface Cmd {
  id: string;
  name: string;
  hlc: string;
  payload: unknown;
  depends_on?: readonly string[];
  command_version?: number;
  schema_version?: number;
  client_version?: string;
}

/** What command_log holds of a command: enough to answer the same command sent again. */
interface Logged {
  user_id: string;
  result: string;
}

/** The lowest client row schema_version the server still accepts (§7.11). */
const MIN_CLIENT_SCHEMA_VERSION = ROW_SCHEMA_VERSION;

/** The FactContext-backing tables the per-batch context cache tracks (S4-F2). */
const CONTEXT_TABLES = ['nodes', 'edges', 'time_entries', 'schedule_blocks', 'sprints', 'sprint_memberships', 'blocker_rules', 'external_facts', 'user_settings'] as const;
type ContextTable = (typeof CONTEXT_TABLES)[number];

/**
 * Which context tables a command may write — the per-batch cache invalidates
 * these after the command applies (S4-F2). MUST be a SUPERSET of the command's
 * actual context writes; a command ABSENT here invalidates ALL context tables
 * (the safe default). Over-invalidation only costs a reload, never correctness.
 * Verbs writing only non-context tables (habit_*, decision, automation_rules,
 * diagram, tags, review) are absent → they invalidate all (safe; they don't
 * read the heavy context anyway). node.create/check_off/activity.promote include
 * `edges` because their task_created/completed automation may spawn edges.
 */
const CONTEXT_WRITES: Partial<Record<CommandName, readonly ContextTable[]>> = {
  'node.create': ['nodes', 'edges'],
  'node.check_off': ['nodes', 'edges', 'time_entries'], // + closes the task's open timers
  'activity.promote': ['nodes', 'edges'],
  'node.rename': ['nodes'],
  'node.set_description': ['nodes'],
  'node.set_attributes': ['nodes'],
  'node.move': ['nodes'],
  'node.retype': ['nodes'],
  'node.set_dates': ['nodes'],
  'node.set_estimate': ['nodes'],
  'node.reorder': ['nodes'],
  'node.uncheck': ['nodes'],
  'node.soft_delete': ['nodes'],
  'node.restore': ['nodes'],
  'edge.create': ['edges'],
  'edge.delete': ['edges'],
  'block.create': ['schedule_blocks'],
  'block.move': ['schedule_blocks'],
  'block.update': ['schedule_blocks'],
  'block.set_anchor': ['schedule_blocks'],
  'block.delete': ['schedule_blocks'],
  'block.accept_suggestion': ['schedule_blocks'],
  'block.reject_suggestion': ['schedule_blocks'],
  'timer.clock_in': ['time_entries'],
  'timer.clock_out': ['time_entries'],
  'timer.review': ['time_entries'],
  'timer.adjust': ['time_entries'],
  'timer.delete': ['time_entries'],
  // logged breaks live in schedule_blocks so agenda + journal share one model
  'break.log': ['schedule_blocks'],
  // the account's zone moves every "today" — the record itself is not a context table
  'timezone.change': ['user_settings'],
  'settings.update': ['user_settings'],
  // task_steps is NOT a context table (steps have no status/schedule/estimate,
  // D4) — a step command invalidates NO context, so an explicit empty set beats
  // the absent-means-invalidate-all default.
  'step.add': [],
  'step.rename': [],
  'step.toggle': [],
  'step.reorder': [],
  'step.remove': [],
  // a saved plan is no fact any check reads (using it is block commands)
  'plan.create': [],
  'plan.update': [],
  'plan.delete': [],
};

/** Map a rejection code to the review-item it produces (§7.13). */
function reviewItemFor(code: string) {
  if (code === 'E_CLIENT_TOO_OLD') return { item_type: 'schema_version_block', severity: 'error' } as const;
  if (code === 'E_DEPENDENCY_REJECTED') return { item_type: 'dependency_rejection', severity: 'warning' } as const;
  if (code === 'E_STALE_SUGGESTION') return { item_type: 'stale_suggestion', severity: 'warning' } as const;
  return { item_type: 'command_rejection', severity: 'warning' } as const;
}

export type UploadResponse =
  | { kind: 'parse_error'; issues: unknown }
  | { kind: 'rate_limited'; verb: string; retryAfterSeconds: number }
  | { kind: 'ok'; results: CommandOutcome[] };

export interface Dispatcher {
  handleUpload(userId: string, body: unknown): Promise<UploadResponse>;
}

const reject = (code: string, reason: string): HandlerRejected => ({ status: 'rejected', code, reason });
/** V-02: a row of another account reads as one that is not there. Telling the two apart would say which ids are in use. */
const ownershipReject = (kind: string, id: string, row: { user_id: string } | undefined, userId: string): HandlerRejected | null =>
  row?.user_id === userId ? null : reject('E_NOT_FOUND', `${kind} ${id} not found`);

/**
 * V-07: names that are no command share one small budget, whatever they are: a budget each
 * would be no limit at all to someone making names up. And all of an account's commands
 * together have one, several times a single verb's.
 */
const UNKNOWN_VERB_LIMIT = 20;
const ALL_VERBS_FACTOR = 5;
/** An upload carries up to 100 commands, and one that could never fit would be retried forever. */
const MIN_ALL_VERBS_LIMIT = 100;

/** V-07: the most a rejected command keeps of its payload in the log. */
const MAX_REJECTED_PAYLOAD_BYTES = 8 * 1024;
function rejectedPayload(payload: unknown): unknown {
  const bytes = Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8');
  return bytes > MAX_REJECTED_PAYLOAD_BYTES ? { _truncated: true, bytes } : payload;
}
const fromCheck = (result: Result<void, DomainError>): HandlerRejected | null =>
  result.ok ? null : reject(result.error.code, result.error.message);

export function createDispatcher(
  db: Db,
  limiter: RateLimiter,
  options: {
    enqueueBackstop?: (job: BackstopJob) => void | Promise<void>;
    nowIso?: () => string;
    /** S4-F2 kill-switch / perf-test baseline: the whole account loaded again for each command (no scoped reads, no reuse). */
    disableBatchCache?: boolean;
    /**
     * Leave a rejection out of the Review inbox (§7.13). For a caller that is told of it
     * there and then and puts it right itself (the MCP tools): an assistant's wrong guess
     * is not something for the user to review. It is still in command_log.
     */
    quietRejections?: boolean;
  } = {},
): Dispatcher {
  const nowIso = options.nowIso ?? (() => new Date().toISOString());

  const one = async <T>(rows: Promise<T[]>): Promise<T | undefined> => (await rows)[0];
  /**
   * SEC-7/F13: ownership-check an OPTIONAL habit reference. null/undefined is a
   * legitimate "no habit" and passes; a named habit must exist and belong to the
   * command's user. Returns a rejection, or null when the reference is fine.
   */
  const ownHabitRef = async (tx: Tx, habitId: string | null | undefined, userId: string): Promise<HandlerRejected | null> => {
    if (habitId === null || habitId === undefined) return null;
    return ownershipReject('habit', habitId, await one(tx.select().from(habits).where(eq(habits.id, habitId)).limit(1)), userId);
  };
  const loadNodeRow = (tx: Tx, id: string) => one(tx.select().from(nodes).where(eq(nodes.id, id)).limit(1));
  const loadStepRow = (tx: Tx, id: string) => one(tx.select().from(task_steps).where(eq(task_steps.id, id)).limit(1));
  const loadPlanRow = (tx: Tx, id: string) => one(tx.select().from(agenda_plans).where(eq(agenda_plans.id, id)).limit(1));
  const loadPeriodNote = (tx: Tx, id: string) => one(tx.select().from(period_notes).where(eq(period_notes.id, id)).limit(1));
  const loadDecisionScoreByPair = (tx: Tx, criterionId: string, projectId: string) =>
    one(
      tx
        .select()
        .from(decision_scores)
        .where(and(eq(decision_scores.criterion_id, criterionId), eq(decision_scores.project_id, projectId)))
        .limit(1),
    );
  const loadLayoutByPair = (tx: Tx, diagramId: string, nodeId: string) =>
    one(
      tx
        .select()
        .from(diagram_layouts)
        .where(and(eq(diagram_layouts.diagram_id, diagramId), eq(diagram_layouts.node_id, nodeId)))
        .limit(1),
    );
  // tag placement/answer dedupe by their live (non-deleted) natural keys — the
  // partial unique indexes (WHERE deleted_at IS NULL) are the DB backstop.
  const loadTagPlacementByPair = (tx: Tx, blockId: string, tagId: string) =>
    one(
      tx
        .select()
        .from(tag_placements)
        .where(and(eq(tag_placements.block_id, blockId), eq(tag_placements.tag_id, tagId), isNull(tag_placements.deleted_at)))
        .limit(1),
    );
  const loadTagAnswerByPlacement = (tx: Tx, placementId: string) =>
    one(
      tx
        .select()
        .from(tag_answers)
        .where(and(eq(tag_answers.placement_id, placementId), isNull(tag_answers.deleted_at)))
        .limit(1),
    );
  const loadTreeRaw = async (tx: Tx, userId: string): Promise<TreeIndex> =>
    buildTreeIndex(await tx.select().from(nodes).where(and(eq(nodes.user_id, userId), isNull(nodes.deleted_at))));
  const loadEdgeIndexRaw = async (tx: Tx, userId: string) =>
    buildEdgeIndex(await tx.select().from(edges).where(and(eq(edges.user_id, userId), isNull(edges.deleted_at))));
  // The full FactContext for server-side status checks (blocked-task clock-in §8,
  // when a blocker rule or a roadmap milestone needs it). The 9 table reads run
  // CONCURRENTLY (S4-F2: was 9 sequential round-trips per gated command).
  const loadFactContextRaw = async (tx: Tx, userId: string): Promise<FactContext> => {
    const [nodeRows, edgeRows, entryRows, blockRows, sprintRows, membershipRows, blockerRows, factRows, settings] = await Promise.all([
      tx.select().from(nodes).where(and(eq(nodes.user_id, userId), isNull(nodes.deleted_at))),
      tx.select().from(edges).where(and(eq(edges.user_id, userId), isNull(edges.deleted_at))),
      tx.select().from(time_entries).where(and(eq(time_entries.user_id, userId), isNull(time_entries.deleted_at))),
      tx.select().from(schedule_blocks).where(and(eq(schedule_blocks.user_id, userId), isNull(schedule_blocks.deleted_at))),
      tx.select().from(sprints).where(and(eq(sprints.user_id, userId), isNull(sprints.deleted_at))),
      tx.select().from(sprint_memberships).where(and(eq(sprint_memberships.user_id, userId), isNull(sprint_memberships.deleted_at))),
      tx.select().from(blocker_rules).where(and(eq(blocker_rules.user_id, userId), isNull(blocker_rules.deleted_at))),
      tx.select().from(external_facts).where(and(eq(external_facts.user_id, userId), isNull(external_facts.deleted_at))),
      one(tx.select().from(user_settings).where(eq(user_settings.user_id, userId)).limit(1)),
    ]);
    return buildFactContext({
      nodes: nodeRows,
      edges: edgeRows,
      time_entries: entryRows,
      schedule_blocks: blockRows,
      sprints: sprintRows,
      sprint_memberships: membershipRows,
      blocker_rules: blockerRows,
      external_facts: factRows,
      user_settings: settings ?? null,
    });
  };

  /**
   * §7.2/§7.5: each command applies in its own transaction, but a whole upload
   * BATCH is one user's sequential commands — so the heavy per-command context
   * loads (`loadTree`/`loadFactContext`, each an O(all-rows) read at 100k) can be
   * memoized ACROSS the batch and reloaded only when a prior command wrote the
   * underlying table (S4-F2). The built artifacts (tree/edgeIndex/factContext) are
   * cached lazily; `invalidate(tables)` clears the ones depending on a written
   * table. Commands read the context BEFORE they write (invariant checks), so the
   * cache always reflects the latest COMMITTED state per table; the in-txn
   * automation reads fresh (uncached) because it must see the handler's own write.
   *
   * Most checks need only a corner of the tree, and `treeFor` reads just that.
   * `wholeAccount` (the kill-switch) answers every check from the full account
   * instead: the reference the scoped reads are compared with.
   */
  class BatchContext {
    private treeP?: Promise<TreeIndex>;
    private edgeIndexP?: Promise<EdgeIndex>;
    private factP?: Promise<FactContext>;
    constructor(readonly wholeAccount = false) {}
    /** A tree holding at least what `scope` names. */
    treeFor(tx: Tx, userId: string, scope: TreeScope): Promise<TreeIndex> {
      return this.wholeAccount ? this.tree(tx, userId) : loadTreeScope(tx, userId, scope);
    }
    tree(tx: Tx, userId: string): Promise<TreeIndex> {
      return (this.treeP ??= loadTreeRaw(tx, userId));
    }
    edgeIndex(tx: Tx, userId: string): Promise<EdgeIndex> {
      return (this.edgeIndexP ??= loadEdgeIndexRaw(tx, userId));
    }
    factContext(tx: Tx, userId: string): Promise<FactContext> {
      return (this.factP ??= loadFactContextRaw(tx, userId));
    }
    /** Clear cached artifacts that depend on any of the written context tables. */
    invalidate(tables: readonly ContextTable[]): void {
      if (tables.length === 0) return;
      if (tables.includes('nodes')) this.treeP = undefined;
      if (tables.includes('edges')) this.edgeIndexP = undefined;
      this.factP = undefined; // FactContext aggregates all 9 tables
    }
    invalidateAll(): void {
      this.treeP = this.edgeIndexP = this.factP = undefined;
    }
  }

  /**
   * §10.1 automation, run SYNCHRONOUSLY inside the command transaction and
   * re-applied authoritatively by the server. The pure rules engine computes
   * the full fixpoint (MAX_DEPTH=5) over the live fact set; spawned rows are
   * deterministic (UUIDv5) so two devices' triggers converge and a replay is a
   * structural no-op (ON CONFLICT DO NOTHING on the id). The async
   * automation-backstop (M6) is now only a drift/offline-gap safety-net.
   * Provenance is server-assigned: source_kind='automation', the triggering
   * command id, and the trigger in source_detail.
   */
  async function runAutomationInTx(tx: Tx, job: BackstopJob, commandId: string, hlc: string, effects: EffectSummary[]): Promise<void> {
    // The usual case is no rule for this trigger, and then this one small query is all of it.
    const rules = await loadEnabledRules(tx, job.userId);
    if (!rules.some((r) => r.trigger === job.trigger)) return;
    const triggerNode = (await loadNodeRow(tx, job.nodeId)) as CoreNode | undefined;
    if (!triggerNode || triggerNode.deleted_at !== null) return;
    if (!(await mayFire(tx, job.userId, job.trigger, triggerNode, rules))) return;
    const [nodeRows, edgeRows] = await Promise.all([
      tx.select().from(nodes).where(and(eq(nodes.user_id, job.userId), isNull(nodes.deleted_at))),
      tx.select().from(edges).where(and(eq(edges.user_id, job.userId), isNull(edges.deleted_at))),
    ]);
    const out = runAutomations({
      trigger: { kind: job.trigger, node: triggerNode },
      rules,
      rows: { nodes: nodeRows as CoreNode[], edges: edgeRows as CoreEdge[] },
    });
    // §7.13: a cascade cut off at MAX_DEPTH, or at the number of tasks one trigger may
    // make (V-06), is surfaced as a warning (rare; deep or wide fan-out).
    if (out.depthLimited || out.limitReached) {
      const at = nowIso();
      await tx.insert(sync_review_items).values({
        id: randomUUID(),
        user_id: job.userId,
        command_id: commandId,
        item_type: 'sync_warning',
        severity: 'warning',
        title: out.limitReached ? 'Automation made as many tasks as one trigger may and was stopped' : 'Automation cascade reached the depth limit and was truncated',
        detail: { trigger_node_id: job.nodeId, reason: out.limitReached ? 'max_spawned' : 'max_depth' },
        status: 'open',
        source_kind: 'server_job',
        created_at: at,
        updated_at: at,
      });
    }
    if (out.nodes.length === 0 && out.edges.length === 0) return;

    // §6.7: spawned rows are server-authoritative but must still satisfy the
    // hierarchy (I1) + justification (I3) invariants the user write-path enforces
    // — a rule whose template targets a type-illegal or absent parent must not
    // commit an invariant-violating row. Validate against live + spawned nodes
    // and drop any spawn that fails (and any edge that would dangle off it).
    const tree = buildTreeIndex([...(nodeRows as CoreNode[]), ...out.nodes]);
    const liveIds = new Set((nodeRows as CoreNode[]).map((n) => n.id));
    const keptNodeIds = new Set<string>();
    const keepNodes = out.nodes.filter((n) => {
      if (fromCheck(checkNodeCreate(tree, n))) return false; // I1/I3 violation → drop
      keptNodeIds.add(n.id);
      return true;
    });
    const endpointOk = (id: string) => liveIds.has(id) || keptNodeIds.has(id);
    const keepEdges = out.edges.filter((e) => endpointOk(e.predecessor_id) && endpointOk(e.successor_id));

    // §7.8 server-assigned provenance: real version-of-record hlc + current row
    // schema_version (not the engine's legacy sentinel/defaults), source_kind
    // 'automation', and the producing rule + slot.
    const provById = new Map(out.provenance.map((p) => [p.id, p]));
    const stampProv = <T extends { id: string }>(row: T) => {
      const p = provById.get(row.id);
      return {
        ...row,
        hlc,
        schema_version: ROW_SCHEMA_VERSION,
        source_kind: 'automation' as const,
        source_id: p?.rule_id ?? null,
        created_by_command_id: commandId,
        last_modified_by_command_id: commandId,
        // §10.2: attribute the rule + template version that produced the row so a
        // later drift item can name both generations (S3-F4).
        source_detail: {
          trigger_command_id: commandId,
          trigger_node_id: job.nodeId,
          action_slot: p?.slot ?? null,
          rule_version: p?.rule_version ?? null,
          template_version: p?.template_version ?? null,
        },
      };
    };

    // §10.1: automation is authoritative but best-effort — a residual stored-rule
    // defect must NOT roll back the user's command. Run the inserts in a SAVEPOINT
    // so any failure rolls back only the automation; the enqueued backstop (M6)
    // retries. Bare onConflictDoNothing() skips on ANY unique index (the id PK and
    // the §7.7 partial endpoint index on edges), not just the id.
    const spawned: EffectSummary[] = [];
    try {
      await tx.transaction(async (sp) => {
        for (const node of keepNodes) {
          const r = await sp.insert(nodes).values(stampProv(node) as typeof nodes.$inferInsert).onConflictDoNothing();
          if ((r.count ?? 0) > 0) spawned.push({ table: 'nodes', row_id: node.id, op: 'insert', triggering_command_id: commandId });
        }
        for (const edge of keepEdges) {
          const r = await sp.insert(edges).values(stampProv(edge) as typeof edges.$inferInsert).onConflictDoNothing();
          if ((r.count ?? 0) > 0) spawned.push({ table: 'edges', row_id: edge.id, op: 'insert', triggering_command_id: commandId });
        }
      });
      // §7.2f: record the actually-inserted spawns (a replay's no-op skips) only
      // after the SAVEPOINT committed, attributed to the triggering command (S4-F3).
      effects.push(...spawned);
    } catch {
      // automation rolled back atomically; the command + command_log still commit.
    }
  }

  /**
   * §7.13: when a field write LOSES last-writer-wins to a strictly-newer writer
   * and its value materially differs from the winner, surface an `hlc_conflict`
   * review item that preserves the losing value so the user can reconcile. The
   * materiality check (value actually differs) keeps convergent re-writes — same
   * value, older HLC — from creating noise. The winning value is read with safe
   * identifier quoting; `table`/`field` are internal catalog constants, not input.
   */
  async function maybeHlcConflict(
    tx: Tx,
    userId: string,
    table: string,
    rowId: string,
    field: string,
    losingValue: unknown,
    winningHlc: string,
    losingHlc: string,
  ): Promise<void> {
    // A device is never in conflict with itself: its own earlier write losing to
    // its own later one is just typing (two keystrokes into a new note, each
    // minting the day's row before the first one's id came back). Only a write
    // from ANOTHER device can be prose the user would want to recover.
    const winner = hlcParse(winningHlc);
    const loser = hlcParse(losingHlc);
    if (winner.ok && loser.ok && winner.value.deviceId === loser.value.deviceId) return;
    // V-20: user_settings is keyed by its user, and has no `id` to ask for
    const key = sql.identifier(table === 'user_settings' ? 'user_id' : 'id');
    const res = (await tx.execute(
      sql`SELECT ${sql.identifier(field)} AS v FROM ${sql.identifier(table)} WHERE ${key} = ${rowId} AND user_id = ${userId} LIMIT 1`,
    )) as unknown as { v: unknown }[];
    const winningValue = res[0]?.v;
    if (winningValue === undefined) return;
    if (JSON.stringify(winningValue) === JSON.stringify(losingValue)) return; // not materially different
    const at = nowIso();
    await tx.insert(sync_review_items).values({
      id: randomUUID(),
      user_id: userId,
      command_id: null,
      item_type: 'hlc_conflict',
      severity: 'warning',
      title: `A concurrent edit to ${table}.${field} won; your older value was not applied`,
      detail: { table, row_id: rowId, field, winning_value: winningValue, losing_value: losingValue, winning_hlc: winningHlc, losing_hlc: losingHlc } as typeof sync_review_items.$inferInsert.detail,
      status: 'open',
      source_kind: 'system',
      created_at: at,
      updated_at: at,
    });
  }

  /**
   * §7.3 last-writer-wins by HLC. Returns the subset of `candidate` fields
   * whose incoming HLC beats the recorded last writer (and records the new
   * winner). HLC strings are zero-padded so lexical compare == HLC order.
   * Losing fields are not written; a strictly-older material loss raises an
   * `hlc_conflict` item (§7.13).
   */
  async function lwwFields<T extends Record<string, unknown>>(
    tx: Tx,
    hlc: string,
    userId: string,
    table: string,
    rowId: string,
    candidate: T,
  ): Promise<Partial<T>> {
    const winning: Partial<T> = {};
    const keys = Object.keys(candidate) as (keyof T & string)[];
    if (keys.length === 0) return winning;
    const versions = await tx
      .select({ field: command_field_versions.field, hlc: command_field_versions.hlc })
      .from(command_field_versions)
      .where(and(eq(command_field_versions.table_name, table), eq(command_field_versions.row_id, rowId), inArray(command_field_versions.field, keys)));
    const lastHlc = new Map(versions.map((v) => [v.field, v.hlc]));
    for (const key of keys) {
      const current = lastHlc.get(key);
      if (current === undefined || hlc > current) {
        winning[key] = candidate[key];
      } else if (hlc < current) {
        // strictly older than the recorded winner → a losing concurrent write.
        // (hlc === current is an idempotent replay/tie, not a conflict.)
        await maybeHlcConflict(tx, userId, table, rowId, key, candidate[key], current, hlc);
      }
    }
    // `in`, not truthiness: a winning value is often null
    const won = keys.filter((key) => key in winning);
    if (won.length > 0) {
      await tx
        .insert(command_field_versions)
        .values(won.map((field) => ({ user_id: userId, table_name: table, row_id: rowId, field, hlc })))
        .onConflictDoUpdate({
          target: [command_field_versions.table_name, command_field_versions.row_id, command_field_versions.field],
          set: { hlc },
        });
    }
    return winning;
  }

  async function runHandler(name: CommandName, tx: Tx, userId: string, deviceId: string, commandId: string, hlc: string, payload: unknown, batchCtx: BatchContext, effects: EffectSummary[]): Promise<HandlerOut> {
    const now = nowIso();
    /** Record a §7.2f effect summary entry (S4-F3). */
    const rec = (table: string, rowId: string, op: 'insert' | 'update' | 'delete', fields?: readonly string[]): void => {
      effects.push(fields && fields.length ? { table, row_id: rowId, op, fields } : { table, row_id: rowId, op });
    };
    const nowMs = asEpochMillis(Date.parse(now));
    /** A day no timezone has reached yet (the furthest ahead is UTC+14). */
    const startsAhead = (day: string | null | undefined): boolean => day != null && day > new Date(nowMs + 14 * 3_600_000).toISOString().slice(0, 10);
    // §7.2c server-assigned trust fields. `sys` stamps every update (the row's
    // last writer + hlc); `born` adds create-time provenance for inserts. The
    // command id is the provenance link (== command_log.id, §7.2b). Client
    // values for these are stripped before parse. (user_settings is exempt.)
    const sys = { updated_at: now, last_modified_by_command_id: commandId, hlc };
    const born = { ...sys, created_by_command_id: commandId, source_kind: 'user' as const, schema_version: ROW_SCHEMA_VERSION };
    const applied = (backstop?: BackstopJob): HandlerOut => ({ status: 'applied', backstop });
    /** What one task waits on: its incoming edges, the live nodes before it and their clocked time. Null when nothing comes before it. */
    const dependencyFacts = async (task: CoreNode): Promise<FactContext | null> => {
      const incoming = await tx.select().from(edges).where(and(eq(edges.user_id, userId), eq(edges.successor_id, task.id), isNull(edges.deleted_at)));
      if (incoming.length === 0) return null;
      const ids = [...new Set(incoming.map((e) => e.predecessor_id))];
      const [before, entries] = await Promise.all([
        loadLive(tx, userId, ids),
        tx.select().from(time_entries).where(and(eq(time_entries.user_id, userId), anyId(time_entries.task_id, ids), isNull(time_entries.deleted_at))),
      ]);
      return buildFactContext({ nodes: before, edges: incoming, time_entries: entries });
    };
    /** §7.6 completion gate — load the context only when the task has predecessors. */
    const completionGate = async (task: CoreNode): Promise<HandlerOut | null> => {
      if (batchCtx.wholeAccount) {
        if (incomingEdges(await batchCtx.edgeIndex(tx, userId), task.id).length === 0) return null;
        return fromCheck(checkCompletion(task, await batchCtx.factContext(tx, userId), nowMs));
      }
      const facts = await dependencyFacts(task);
      return facts === null ? null : fromCheck(checkCompletion(task, facts, nowMs));
    };
    /**
     * `isBlockedForAcceptance` for a clock-in. What the task waits on answers it,
     * unless a blocker rule (weather ones never count here) or a milestone of its
     * roadmap has a say: those read the whole account.
     */
    const blockedForClockIn = async (task: CoreNode): Promise<boolean> => {
      if (!batchCtx.wholeAccount) {
        const [above, rules] = await Promise.all([
          // from the parent, not the task: a deleted task still sits in its roadmap
          loadUp(tx, userId, task.parent_id === null ? [] : [task.parent_id]),
          tx
            .select({ predicate: blocker_rules.predicate })
            .from(blocker_rules)
            .where(and(eq(blocker_rules.user_id, userId), eq(blocker_rules.enabled, true), isNull(blocker_rules.deleted_at))),
        ]);
        const readsAccount =
          rules.some((r) => !referencesExternalFacts(r.predicate)) ||
          above.some((n) => n.node_type === 'roadmap' && readRoadmapMilestones(n.attributes).length > 0);
        if (!readsAccount) {
          const facts = await dependencyFacts(task);
          return facts !== null && isBlockedForAcceptance(task, facts, nowMs);
        }
      }
      return isBlockedForAcceptance(task, await batchCtx.factContext(tx, userId), nowMs);
    };
    // §9.4 idempotent create: an existing row (same user) is a converged no-op.
    const convergeOrOwn = (existing: { user_id: string } | undefined, kind: string, id: string): HandlerOut | null =>
      !existing ? null : existing.user_id === userId ? { status: 'applied' } : reject('E_DUPLICATE', `${kind} ${id} cannot be created: the id is taken`);
    /** The tasks put into a focus session must be the user's own live tasks. Null when they all are. */
    const foreignFocusTask = async (ids: readonly string[]): Promise<HandlerOut | null> => {
      if (ids.length === 0) return null;
      const lower = ids.map((id) => id.toLowerCase());
      const rows = await tx
        .select({ id: nodes.id, user_id: nodes.user_id, node_type: nodes.node_type, deleted_at: nodes.deleted_at })
        .from(nodes)
        .where(anyId(nodes.id, lower));
      for (const id of lower) {
        const row = rows.find((r) => r.id === id);
        const own = ownershipReject('task', id, row, userId);
        if (own) return own;
        if (row!.deleted_at !== null) return reject('E_NOT_FOUND', `task ${id} was deleted`);
        if (row!.node_type !== 'task' && row!.node_type !== 'activity') return reject('E_NOT_FOUND', `${id} is not a task`);
      }
      return null;
    };
    /** Ownership-checked, HLC-filtered single-row field update on `nodes`. */
    const updateNode = async (id: string, fields: Record<string, unknown>): Promise<HandlerOut> => {
      const own = ownershipReject('node', id, await loadNodeRow(tx, id), userId);
      if (own) return own;
      const win = await lwwFields(tx, hlc, userId, 'nodes', id, fields);
      const changed = Object.keys(win);
      if (changed.length > 0) {
        await tx.update(nodes).set({ ...win, ...sys }).where(eq(nodes.id, id));
        rec('nodes', id, 'update', changed);
      }
      return applied();
    };
    /** Ownership + parent-task gate (D4) then an HLC-filtered field update on `task_steps`. */
    const updateStep = async (id: string, fields: Record<string, unknown>): Promise<HandlerOut> => {
      const step = await loadStepRow(tx, id);
      const own = ownershipReject('step', id, step, userId);
      if (own) return own;
      const bad = fromCheck(checkStepParent((await loadNodeRow(tx, step!.task_id)) as CoreNode | undefined, step!.task_id));
      if (bad) return bad;
      const win = await lwwFields(tx, hlc, userId, 'task_steps', id, fields);
      const changed = Object.keys(win);
      if (changed.length > 0) {
        await tx.update(task_steps).set({ ...win, ...sys }).where(eq(task_steps.id, id));
        rec('task_steps', id, 'update', changed);
      }
      return applied();
    };

    switch (name) {
      // --- nodes ------------------------------------------------------------
      case 'node.create': {
        const p = payload as Payload<'node.create'>;
        const conv = convergeOrOwn(await loadNodeRow(tx, p.id), 'node', p.id);
        if (conv) return conv;
        const bad = fromCheck(checkNodeCreate(await batchCtx.treeFor(tx, userId, { up: [p.parent_id], visions: p.node_type === 'vision' }), p));
        if (bad) return bad;
        // SEC-7/F13: a referenced habit must exist and be OURS. `nodes.habit_id`
        // carries no FK, and I3 justification only tests `habit_id !== null` —
        // so any uuid satisfied "this task traces to a real habit". Same check
        // tag.create already performs before writing its own habit_id.
        const ownHabit = await ownHabitRef(tx, p.habit_id, userId);
        if (ownHabit) return ownHabit;
        await tx.insert(nodes).values({
          id: p.id,
          user_id: userId,
          parent_id: p.parent_id ?? null,
          node_type: p.node_type,
          title: p.title,
          description: p.description ?? '',
          sort_order: p.sort_order,
          start_date: p.start_date ?? null,
          due_date: p.due_date ?? null,
          estimate_minutes: p.estimate_minutes ?? null,
          habit_id: p.habit_id ?? null,
          // only the account itself makes the Personal vision (migration 0029)
          attributes: withPersonalMark(p.attributes ?? {}, false),
          // ref_number and template_number are the database's to give (migration 0030),
          // which also drops a template_id that is not a template of this account
          template_id: p.node_type === 'task' ? (p.template_id ?? null) : null,
          ...born,
        });
        rec('nodes', p.id, 'insert');
        return applied(p.node_type === 'task' ? { userId, trigger: 'task_created', nodeId: p.id } : undefined);
      }
      case 'node.rename': {
        const p = payload as Payload<'node.rename'>;
        return updateNode(p.id, { title: p.title });
      }
      case 'node.set_description': {
        const p = payload as Payload<'node.set_description'>;
        return updateNode(p.id, { description: p.description });
      }
      case 'node.set_attributes': {
        const p = payload as Payload<'node.set_attributes'>;
        // One LWW field for the whole bag (the verb replaces, never merges), so
        // two devices editing a vision's colour and horizon converge on one of
        // the two bags rather than a half-and-half node neither device wrote.
        // The Personal mark is the server's: whatever the bag says, it stays as stored.
        const personal = isPersonalVision((await loadNodeRow(tx, p.id)) as CoreNode | undefined);
        return updateNode(p.id, { attributes: withPersonalMark(p.attributes, personal) });
      }
      case 'node.move': {
        const p = payload as Payload<'node.move'>;
        const own = ownershipReject('node', p.id, await loadNodeRow(tx, p.id), userId);
        if (own) return own;
        const bad = fromCheck(checkNodeMove(await batchCtx.treeFor(tx, userId, { up: [p.id, p.new_parent_id] }), p));
        if (bad) return bad;
        const win = await lwwFields(tx, hlc, userId, 'nodes', p.id, { parent_id: p.new_parent_id, sort_order: p.sort_order });
        if (Object.keys(win).length > 0) {
          await tx.update(nodes).set({ ...win, ...sys }).where(eq(nodes.id, p.id));
          rec('nodes', p.id, 'update', Object.keys(win));
        }
        return applied();
      }
      case 'node.retype': {
        const p = payload as Payload<'node.retype'>;
        const own = ownershipReject('node', p.id, await loadNodeRow(tx, p.id), userId);
        if (own) return own;
        const bad = fromCheck(checkNodeRetype(await batchCtx.treeFor(tx, userId, { up: [p.id], childrenOf: p.id, visions: p.node_type === 'vision' }), p));
        if (bad) return bad;
        const win = await lwwFields(tx, hlc, userId, 'nodes', p.id, { node_type: p.node_type });
        if (Object.keys(win).length > 0) {
          await tx.update(nodes).set({ ...win, ...sys }).where(eq(nodes.id, p.id));
          rec('nodes', p.id, 'update', Object.keys(win));
        }
        return applied();
      }
      case 'node.set_dates': {
        const p = payload as Payload<'node.set_dates'>;
        const candidate: Record<string, unknown> = {};
        if ('start_date' in p) candidate['start_date'] = p.start_date ?? null;
        if ('due_date' in p) candidate['due_date'] = p.due_date ?? null;
        return updateNode(p.id, candidate);
      }
      case 'node.set_estimate': {
        const p = payload as Payload<'node.set_estimate'>;
        return updateNode(p.id, { estimate_minutes: p.estimate_minutes });
      }
      case 'node.reorder': {
        const p = payload as Payload<'node.reorder'>;
        return updateNode(p.id, { sort_order: p.sort_order });
      }
      case 'node.check_off': {
        const p = payload as Payload<'node.check_off'>;
        const row = await loadNodeRow(tx, p.id);
        const own = ownershipReject('node', p.id, row, userId);
        if (own) return own;
        // §7.6: cannot complete while an FF/FS/SF predecessor requirement is unmet.
        if (row!.completed_at === null) {
          const gate = await completionGate(row as CoreNode);
          if (gate) return gate;
        }
        // Phase 3: when a completing-in block is named, it must exist and be owned
        // (any owned committed block — an unscheduled task may be logged into one).
        if (p.completed_in_block_id != null) {
          const ownBlock = ownershipReject('block', p.completed_in_block_id, await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.completed_in_block_id)).limit(1)), userId);
          if (ownBlock) return ownBlock;
        }
        const win = await lwwFields(tx, hlc, userId, 'nodes', p.id, {
          completed_at: p.completed_at,
          completion_disposition: p.disposition ?? 'completed',
          completed_in_block_id: p.completed_in_block_id ?? null,
        });
        if (Object.keys(win).length > 0) {
          await tx.update(nodes).set({ ...win, ...sys }).where(eq(nodes.id, p.id));
          rec('nodes', p.id, 'update', Object.keys(win));
        }
        // I8: a done task is never clocked in. Stop every timer still open on it —
        // whichever device started it, even one that was offline when the client
        // clocked out — at the completion instant, floored at start + 1 s (I6).
        const running = await tx
          .select({ id: time_entries.id, started_at: time_entries.started_at })
          .from(time_entries)
          .where(and(eq(time_entries.user_id, userId), eq(time_entries.task_id, p.id), isNull(time_entries.ended_at), isNull(time_entries.deleted_at)));
        const doneMs = Date.parse(p.completed_at);
        for (const e of running) {
          const startMs = new Date(e.started_at).getTime();
          const end = doneMs > startMs ? p.completed_at : new Date(startMs + 1000).toISOString();
          await tx.update(time_entries).set({ ended_at: end, ...sys }).where(eq(time_entries.id, e.id));
        }
        return applied(row!.node_type === 'task' ? { userId, trigger: 'task_completed', nodeId: p.id } : undefined);
      }
      case 'node.uncheck': {
        const p = payload as Payload<'node.uncheck'>;
        return updateNode(p.id, { completed_at: null, completion_disposition: null, completed_in_block_id: null });
      }
      case 'node.soft_delete': {
        const p = payload as Payload<'node.soft_delete'>;
        const own = ownershipReject('node', p.id, await loadNodeRow(tx, p.id), userId);
        if (own) return own;
        const tree = await batchCtx.treeFor(tx, userId, { subtreeOf: p.id });
        const bad = fromCheck(checkNodeDelete(tree, p.id));
        if (bad) return bad;
        const ids = softDeleteClosure(tree, p.id); // I10
        if (ids.length > 0) {
          await tx.update(nodes).set({ deleted_at: now, ...sys }).where(and(eq(nodes.user_id, userId), inArray(nodes.id, ids)));
          for (const id of ids) rec('nodes', id, 'delete');
          // D4 cascade: soft-delete the checklist steps of every deleted task.
          const stepRows = await tx
            .select({ id: task_steps.id })
            .from(task_steps)
            .where(and(eq(task_steps.user_id, userId), inArray(task_steps.task_id, ids), isNull(task_steps.deleted_at)));
          if (stepRows.length > 0) {
            await tx
              .update(task_steps)
              .set({ deleted_at: now, ...sys })
              .where(and(eq(task_steps.user_id, userId), inArray(task_steps.task_id, ids), isNull(task_steps.deleted_at)));
            for (const s of stepRows) rec('task_steps', s.id, 'delete');
          }
        }
        return applied();
      }
      case 'node.restore': {
        // The inverse of node.soft_delete: the node, the descendants its cascade
        // took (same deleted_at stamp — restoreClosure), and those tasks' steps
        // deleted by that same cascade. A node that is already live is a no-op.
        const p = payload as Payload<'node.restore'>;
        const row = await loadNodeRow(tx, p.id);
        const own = ownershipReject('node', p.id, row, userId);
        if (own) return own;
        const bad = fromCheck(checkNodeRestore(await batchCtx.treeFor(tx, userId, { up: [row!.parent_id], visions: row!.node_type === 'vision' }), p.id, row as CoreNode));
        if (bad) return bad;
        const stamp = row!.deleted_at;
        if (stamp === null) return applied();
        const sameCascade = await tx.select().from(nodes).where(and(eq(nodes.user_id, userId), eq(nodes.deleted_at, stamp)));
        const ids = restoreClosure(sameCascade as CoreNode[], p.id);
        if (ids.length > 0) {
          await tx.update(nodes).set({ deleted_at: null, ...sys }).where(and(eq(nodes.user_id, userId), inArray(nodes.id, ids)));
          for (const id of ids) rec('nodes', id, 'update', ['deleted_at']);
          const stepRows = await tx
            .select({ id: task_steps.id })
            .from(task_steps)
            .where(and(eq(task_steps.user_id, userId), inArray(task_steps.task_id, ids), eq(task_steps.deleted_at, stamp)));
          if (stepRows.length > 0) {
            await tx
              .update(task_steps)
              .set({ deleted_at: null, ...sys })
              .where(and(eq(task_steps.user_id, userId), inArray(task_steps.id, stepRows.map((s) => s.id))));
            for (const s of stepRows) rec('task_steps', s.id, 'update', ['deleted_at']);
          }
        }
        return applied();
      }
      case 'activity.promote': {
        const p = payload as Payload<'activity.promote'>;
        const own = ownershipReject('activity', p.id, await loadNodeRow(tx, p.id), userId);
        if (own) return own;
        const bad = fromCheck(checkActivityPromote(await batchCtx.treeFor(tx, userId, { up: [p.id, p.parent_id] }), p));
        if (bad) return bad;
        // SEC-7/F13: as in node.create — promoting "via habit" must name a habit
        // we own, or the I3 justification it satisfies is fictional.
        const ownHabit = await ownHabitRef(tx, p.habit_id, userId);
        if (ownHabit) return ownHabit;
        const win = await lwwFields(tx, hlc, userId, 'nodes', p.id, { node_type: 'task' as const, parent_id: p.parent_id ?? null, habit_id: p.habit_id ?? null });
        if (Object.keys(win).length > 0) {
          await tx.update(nodes).set({ ...win, ...sys }).where(eq(nodes.id, p.id));
          rec('nodes', p.id, 'update', Object.keys(win));
        }
        return applied({ userId, trigger: 'task_created', nodeId: p.id });
      }

      // --- edges ------------------------------------------------------------
      case 'edge.create': {
        const p = payload as Payload<'edge.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(edges).where(eq(edges.id, p.id)).limit(1)), 'edge', p.id);
        if (conv) return conv;
        const bad = fromCheck(checkEdgeCreate(await batchCtx.treeFor(tx, userId, { up: [p.predecessor_id, p.successor_id] }), await batchCtx.edgeIndex(tx, userId), p));
        if (bad) return bad;
        await tx.insert(edges).values({
          id: p.id,
          user_id: userId,
          predecessor_id: p.predecessor_id,
          successor_id: p.successor_id,
          edge_type: p.edge_type ?? 'FS',
          lag_minutes: p.lag_minutes ?? 0,
          ...born,
        });
        rec('edges', p.id, 'insert');
        return applied();
      }
      case 'edge.delete': {
        const p = payload as Payload<'edge.delete'>;
        const row = await one(tx.select().from(edges).where(eq(edges.id, p.id)).limit(1));
        const own = ownershipReject('edge', p.id, row, userId);
        if (own) return own;
        await tx.update(edges).set({ deleted_at: now, ...sys }).where(eq(edges.id, p.id));
        rec('edges', p.id, 'delete');
        return applied();
      }

      // --- schedule blocks --------------------------------------------------
      case 'block.create': {
        const p = payload as Payload<'block.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1)), 'block', p.id);
        if (conv) return conv;
        const kind = p.block_kind ?? (p.task_id ? 'task' : 'timeblock');
        let task: CoreNode | undefined;
        if (kind === 'task') {
          if (!p.task_id) return reject('E_NOT_FOUND', 'task not found');
          const loaded = await loadNodeRow(tx, p.task_id);
          const own = ownershipReject('task', p.task_id, loaded, userId);
          if (own) return own;
          task = loaded as CoreNode;
        }
        const bad = fromCheck(checkBlockCreate(task, p.task_id ?? null, p));
        if (bad) return bad;
        const focusTasks = p.focus_tasks == null ? null : p.focus_tasks.map((id) => id.toLowerCase());
        const pool = await foreignFocusTask(focusTasks ?? []);
        if (pool) return pool;
        await tx.insert(schedule_blocks).values({
          id: p.id,
          user_id: userId,
          task_id: kind === 'task' ? p.task_id! : null,
          starts_at: p.starts_at,
          ends_at: p.ends_at,
          anchor_type: p.anchor_type ?? 'none',
          block_kind: kind,
          title: kind === 'task' ? null : (p.title?.trim() ?? (kind === 'break' ? 'Break' : null)),
          note: p.note ?? '',
          blocks_others: p.blocks_others ?? false,
          planned_minutes: p.planned_minutes ?? null,
          all_day: p.all_day ?? false,
          color: p.color ?? null,
          focus_tasks: focusTasks,
          place: kind === 'task' ? null : (p.place ?? null),
          status: 'committed',
          ...born,
        });
        rec('schedule_blocks', p.id, 'insert');
        return applied();
      }
      case 'block.move': {
        const p = payload as Payload<'block.move'>;
        const block = await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1));
        const own = ownershipReject('block', p.id, block, userId);
        if (own) return own;
        const task = block!.task_id ? await loadNodeRow(tx, block!.task_id) : undefined;
        const bad = fromCheck(checkBlockMove(block!, p.id, task as CoreNode | undefined, p));
        if (bad) return bad;
        const win = await lwwFields(tx, hlc, userId, 'schedule_blocks', p.id, {
          starts_at: p.starts_at,
          ends_at: p.ends_at,
          ...(p.all_day !== undefined ? { all_day: p.all_day } : {}),
        });
        if (Object.keys(win).length > 0) await tx.update(schedule_blocks).set({ ...win, ...sys }).where(eq(schedule_blocks.id, p.id));
        return applied();
      }
      case 'block.update': {
        const p = payload as Payload<'block.update'>;
        const block = await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1));
        const own = ownershipReject('block', p.id, block, userId);
        if (own) return own;
        const nextKind =
          p.block_kind ??
          (p.task_id !== undefined ? (p.task_id ? 'task' : 'timeblock') : block!.block_kind);
        const nextTaskId =
          p.task_id !== undefined ? p.task_id : nextKind !== 'task' ? null : block!.task_id;
        let targetTask: CoreNode | undefined;
        if (nextKind === 'task' && nextTaskId) {
          const loaded = await loadNodeRow(tx, nextTaskId);
          const taskOwn = ownershipReject('task', nextTaskId, loaded, userId);
          if (taskOwn) return taskOwn;
          targetTask = loaded as CoreNode;
        }
        const bad = fromCheck(checkBlockUpdate(block!, p.id, targetTask, p));
        if (bad) return bad;
        if (p.focus_tasks != null) {
          if (nextKind !== 'timeblock') return reject('E_PARSE', 'only a timeblock holds focus tasks');
          // (those it holds already were checked when they went in)
          const held = new Set((block!.focus_tasks ?? []).map((id) => id.toLowerCase()));
          const nextIds = p.focus_tasks.map((id) => id.toLowerCase());
          const pool = await foreignFocusTask(nextIds.filter((id) => !held.has(id)));
          if (pool) return pool;
        }
        const candidate: Record<string, unknown> = {};
        if (p.block_kind !== undefined || p.task_id !== undefined) {
          candidate['block_kind'] = nextKind;
          candidate['task_id'] = nextTaskId;
          // a task's own block (or a break) pools nothing
          if (nextKind !== 'timeblock' && block!.focus_tasks !== null) candidate['focus_tasks'] = null;
          if (nextKind === 'task') {
            candidate['title'] = null;
          } else if (p.title !== undefined) {
            candidate['title'] = p.title?.trim() ?? null;
          }
        } else if (p.title !== undefined) {
          candidate['title'] = block!.block_kind === 'task' ? null : (p.title?.trim() ?? null);
        }
        if (p.note !== undefined) candidate['note'] = p.note;
        if (p.blocks_others !== undefined) candidate['blocks_others'] = p.blocks_others;
        if (p.starts_at !== undefined) candidate['starts_at'] = p.starts_at;
        if (p.ends_at !== undefined) candidate['ends_at'] = p.ends_at;
        if (p.anchor_type !== undefined) candidate['anchor_type'] = p.anchor_type;
        if (p.color !== undefined) candidate['color'] = p.color;
        if (p.focus_tasks !== undefined) candidate['focus_tasks'] = p.focus_tasks === null ? null : p.focus_tasks.map((id) => id.toLowerCase());
        // a task keeps its place itself: its block has none, nor has one that has just become a task's
        if (nextKind === 'task' ? block!.place !== null : p.place !== undefined) candidate['place'] = nextKind === 'task' ? null : p.place;
        const win = await lwwFields(tx, hlc, userId, 'schedule_blocks', p.id, candidate);
        if (Object.keys(win).length > 0) {
          await tx.update(schedule_blocks).set({ ...win, ...sys }).where(eq(schedule_blocks.id, p.id));
          rec('schedule_blocks', p.id, 'update', Object.keys(win));
        }
        return applied();
      }
      case 'block.set_anchor': {
        const p = payload as Payload<'block.set_anchor'>;
        const block = await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1));
        const own = ownershipReject('block', p.id, block, userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'schedule_blocks', p.id, { anchor_type: p.anchor_type });
        if (Object.keys(win).length > 0) await tx.update(schedule_blocks).set({ ...win, ...sys }).where(eq(schedule_blocks.id, p.id));
        return applied();
      }
      case 'block.delete': {
        const p = payload as Payload<'block.delete'>;
        const block = await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1));
        const own = ownershipReject('block', p.id, block, userId);
        if (own) return own;
        await tx.update(schedule_blocks).set({ deleted_at: now, ...sys }).where(eq(schedule_blocks.id, p.id));
        return applied();
      }
      case 'block.accept_suggestion': {
        // §7.5 accept transaction, run atomically inside the command txn.
        const p = payload as Payload<'block.accept_suggestion'>;
        const block = await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1));
        const own = ownershipReject('block', p.id, block, userId);
        if (own) return own;
        // not superseded or deleted (a stale batch cannot be accepted).
        if (block!.deleted_at !== null || block!.superseded_at !== null) {
          return reject('E_STALE_SUGGESTION', `suggestion ${p.id} is superseded or deleted (§7.5)`);
        }
        // already committed ⇒ converged no-op (idempotent accept).
        if (block!.status !== 'suggested') return applied();
        // the task must not be done (I8).
        if (block!.task_id !== null) {
          const task = await loadNodeRow(tx, block!.task_id);
          if (task && task.completed_at !== null) return reject('E_DONE_IMMUTABLE', `task ${block!.task_id} is done (I8)`);
        }
        // normalize timestamptz strings the way timer.clock_in does (postgres-js
        // returns "YYYY-MM-DD HH:MM:SS+00"); compare numerically.
        const toMs = (s: string) => new Date(s).getTime();
        const startMs = toMs(block!.starts_at);
        const endMs = toMs(block!.ends_at);
        const overlaps = (s: string, e: string) => startMs < toMs(e) && toMs(s) < endMs;
        // reject if it overlaps an anchored committed block (I9). The query keeps a
        // millisecond's room on both sides; `overlaps` decides.
        const anchored = await tx
          .select({ id: schedule_blocks.id, starts_at: schedule_blocks.starts_at, ends_at: schedule_blocks.ends_at })
          .from(schedule_blocks)
          .where(
            and(
              eq(schedule_blocks.user_id, userId),
              eq(schedule_blocks.status, 'committed'),
              isNull(schedule_blocks.deleted_at),
              ne(schedule_blocks.anchor_type, 'none'),
              ne(schedule_blocks.id, block!.id),
              lt(schedule_blocks.starts_at, new Date(endMs + 1).toISOString()),
              gt(schedule_blocks.ends_at, new Date(startMs - 1).toISOString()),
            ),
          )
          // as stored, the order a full read gives: the first one found is the one the rejection names
          .orderBy(sql`ctid`);
        for (const b of anchored) {
          if (overlaps(b.starts_at, b.ends_at)) {
            return reject('E_SUGGESTION_OVERLAPS_ANCHOR', `suggestion overlaps anchored block ${b.id} (I9)`);
          }
        }
        // soft-delete the flexible block this suggestion replaces, if any.
        if (block!.replaces_block_id !== null) {
          await tx
            .update(schedule_blocks)
            .set({ deleted_at: now, ...sys })
            .where(and(eq(schedule_blocks.id, block!.replaces_block_id), eq(schedule_blocks.user_id, userId)));
        }
        // promote to committed; a committed block carries no suggestion metadata (§7.5).
        await tx
          .update(schedule_blocks)
          .set({ status: 'committed', suggestion_reason: null, suggestion_batch_id: null, replaces_block_id: null, superseded_at: null, ...sys })
          .where(eq(schedule_blocks.id, block!.id));
        // supersede other live suggestions for the same task that overlap it.
        if (block!.task_id !== null) {
          const siblings = await tx
            .select()
            .from(schedule_blocks)
            .where(
              and(
                eq(schedule_blocks.user_id, userId),
                eq(schedule_blocks.task_id, block!.task_id),
                eq(schedule_blocks.status, 'suggested'),
                isNull(schedule_blocks.deleted_at),
                isNull(schedule_blocks.superseded_at),
              ),
            );
          for (const o of siblings) {
            if (o.id === block!.id) continue;
            if (overlaps(o.starts_at, o.ends_at)) {
              await tx.update(schedule_blocks).set({ superseded_at: now, ...sys }).where(eq(schedule_blocks.id, o.id));
            }
          }
        }
        return applied();
      }
      case 'block.reject_suggestion': {
        // §7.5: soft-delete only the suggestion.
        const p = payload as Payload<'block.reject_suggestion'>;
        const block = await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1));
        const own = ownershipReject('block', p.id, block, userId);
        if (own) return own;
        await tx.update(schedule_blocks).set({ deleted_at: now, ...sys }).where(eq(schedule_blocks.id, p.id));
        return applied();
      }

      // --- time tracking ----------------------------------------------------
      case 'timer.clock_in': {
        const p = payload as Payload<'timer.clock_in'>;
        const conv = convergeOrOwn(await one(tx.select().from(time_entries).where(eq(time_entries.id, p.entry_id)).limit(1)), 'time entry', p.entry_id);
        if (conv) return conv;
        const task = await loadNodeRow(tx, p.task_id);
        const own = ownershipReject('task', p.task_id, task, userId);
        if (own) return own;
        if ((task as CoreNode).completed_at !== null) return reject('E_DONE_IMMUTABLE', `task ${p.task_id} is done (I8)`);
        // §8/§10.3/R19: clocking into a blocked task is rejected unless force —
        // but ONLY dependency/non-external blocking gates acceptance.
        // `isBlockedForAcceptance` excludes weather-reading blocker rules, so an
        // advisory-weather-only-blocked task clocks in WITHOUT force (external
        // facts must never cause a rejection or divergence, V10). The display
        // path (client badges) still shows it weather-blocked/unverified.
        if (!p.force && (await blockedForClockIn(task as CoreNode))) {
          return reject('E_BLOCKED_TASK', `task ${p.task_id} is blocked; clock in with force to override (§8)`);
        }

        // I5 under split focus: one open entry per task, ≤ MAX_OPEN_TIMERS per user.
        // Normalize stored timestamps to ISO so they compare correctly with the
        // ISO payload (Postgres returns "YYYY-MM-DD HH:MM:SS+00").
        const openRows = await tx
          .select({ id: time_entries.id, task_id: time_entries.task_id, started_at: time_entries.started_at, device_id: time_entries.device_id })
          .from(time_entries)
          .where(and(eq(time_entries.user_id, userId), isNull(time_entries.ended_at), isNull(time_entries.deleted_at)));
        const open = openRows.map((r) => ({ ...r, started_at: new Date(r.started_at).toISOString() }));
        const insertEntry = async (endedAt: string | null): Promise<void> => {
          await tx.insert(time_entries).values({
            id: p.entry_id,
            user_id: userId,
            task_id: p.task_id,
            started_at: p.started_at,
            ended_at: endedAt,
            completed_session: endedAt === null ? undefined : null,
            planned: p.planned ?? true,
            device_id: deviceId,
            ...born,
          });
          rec('time_entries', p.entry_id, 'insert');
        };

        // On the SAME device the rules are straight rejections: that device saw
        // what was running when it clocked in.
        const otherTasks = new Set(open.filter((o) => o.task_id !== p.task_id).map((o) => o.task_id));
        if (open.some((o) => o.task_id === p.task_id && o.device_id === deviceId)) {
          return reject('E_TIMER_ALREADY_RUNNING', `a timer is already running on task ${p.task_id} on this device (I5)`);
        }
        if (otherTasks.size >= MAX_OPEN_TIMERS && open.some((o) => o.task_id !== p.task_id && o.device_id === deviceId)) {
          return reject('E_TIMER_LIMIT', `at most ${MAX_OPEN_TIMERS} timers can run at once (I5)`);
        }
        // §7.4: a cross-device offline race — the same task opened twice, or more
        // than MAX_OPEN_TIMERS between devices — resolves deterministically.
        const res = resolveOpenTimeEntries([...open, { id: p.entry_id, task_id: p.task_id, started_at: p.started_at }]);
        if (!res) {
          await insertEntry(null);
          return applied();
        }
        // An exact started_at tie would close an entry at its own start, which I6
        // (and the DB CHECK) forbid; refuse the clock-in rather than corrupt a row.
        const startOf = new Map<string, string>([...open.map((o) => [o.id, o.started_at] as const), [p.entry_id, p.started_at]]);
        if (res.closures.some((c) => c.ended_at <= startOf.get(c.id)!)) {
          return reject(otherTasks.size >= MAX_OPEN_TIMERS ? 'E_TIMER_LIMIT' : 'E_TIMER_ALREADY_RUNNING', 'a timer started at the same instant on another device (I5)');
        }
        for (const c of res.closures) {
          if (c.id === p.entry_id) continue;
          await tx.update(time_entries).set({ ended_at: c.ended_at, completed_session: null, ...sys }).where(eq(time_entries.id, c.id));
          rec('time_entries', c.id, 'update', ['ended_at', 'completed_session']);
        }
        await insertEntry(res.closures.find((c) => c.id === p.entry_id)?.ended_at ?? null);
        return applied();
      }
      case 'timer.clock_out': {
        const p = payload as Payload<'timer.clock_out'>;
        const entry = await one(tx.select().from(time_entries).where(eq(time_entries.id, p.entry_id)).limit(1));
        const own = ownershipReject('time entry', p.entry_id, entry, userId);
        if (own) return own;
        // Idempotent: stopping a timer that is already stopped keeps the first end.
        // A device whose view lagged (sync not down yet, a clock that jumped) would
        // otherwise be told "not running" for a timer it just stopped, and be stuck.
        // The row is still stamped, so this command's overlay sees it arrive.
        if (entry && entry.ended_at !== null) {
          await tx.update(time_entries).set({ ...sys }).where(eq(time_entries.id, p.entry_id));
          return applied();
        }
        const bad = fromCheck(checkClockOut(entry, p.entry_id, p));
        if (bad) return bad;
        await tx.update(time_entries).set({ ended_at: p.ended_at, ...sys }).where(eq(time_entries.id, p.entry_id));
        return applied();
      }
      case 'timer.adjust': {
        // Long-session review / task time log: correct when a session started or ended,
        // or restore original recorded timestamps (`restore: true`).
        const p = payload as Payload<'timer.adjust'>;
        const entry = await one(tx.select().from(time_entries).where(eq(time_entries.id, p.entry_id)).limit(1));
        const own = ownershipReject('time entry', p.entry_id, entry, userId);
        if (own) return own;
        const norm = entry ? normEntry(entry) : undefined;
        const bad = fromCheck(checkAdjustEntry(norm, p.entry_id, p, nowMs));
        if (bad) return bad;
        const patch = resolveAdjustFields(norm!, p);
        await tx
          .update(time_entries)
          .set({ ...patch, ...sys })
          .where(eq(time_entries.id, p.entry_id));
        return applied();
      }
      case 'timer.delete': {
        // Task time log: take a closed session off the log (soft delete; idempotent).
        const p = payload as Payload<'timer.delete'>;
        const entry = await one(tx.select().from(time_entries).where(eq(time_entries.id, p.entry_id)).limit(1));
        const own = ownershipReject('time entry', p.entry_id, entry, userId);
        if (own) return own;
        if (entry && entry.deleted_at !== null) {
          await tx.update(time_entries).set({ ...sys }).where(eq(time_entries.id, p.entry_id));
          return applied();
        }
        const bad = fromCheck(checkDeleteEntry(entry ? normEntry(entry) : undefined, p.entry_id));
        if (bad) return bad;
        await tx.update(time_entries).set({ deleted_at: now, ...sys }).where(eq(time_entries.id, p.entry_id));
        return applied();
      }
      case 'timer.review': {
        const p = payload as Payload<'timer.review'>;
        const entry = await one(tx.select().from(time_entries).where(eq(time_entries.id, p.entry_id)).limit(1));
        const own = ownershipReject('time entry', p.entry_id, entry, userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'time_entries', p.entry_id, { focus_factor: p.focus_factor, completed_session: p.completed_session });
        if (Object.keys(win).length > 0) await tx.update(time_entries).set({ ...win, ...sys }).where(eq(time_entries.id, p.entry_id));
        if (p.completed_session && entry!.ended_at !== null) {
          const task = await loadNodeRow(tx, entry!.task_id);
          if (task && task.user_id === userId && task.completed_at === null) {
            // §7.6: a review that would complete the task is gated like node.check_off.
            const gate = await completionGate(task as CoreNode);
            if (gate) return gate;
            const winC = await lwwFields(tx, hlc, userId, 'nodes', task.id, { completed_at: entry!.ended_at, completion_disposition: 'completed' as const });
            if (Object.keys(winC).length > 0) await tx.update(nodes).set({ ...winC, ...sys }).where(eq(nodes.id, task.id));
            return applied({ userId, trigger: 'task_completed', nodeId: task.id });
          }
        }
        return applied();
      }

      // --- habits -----------------------------------------------------------
      case 'habit.create': {
        const p = payload as Payload<'habit.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(habits).where(eq(habits.id, p.id)).limit(1)), 'habit', p.id);
        if (conv) return conv;
        if (startsAhead(p.starts_on)) return reject('E_INVALID_INTERVAL', 'a habit cannot start on a day still to come');
        const tree = await batchCtx.treeFor(tx, userId, { up: [p.vision_id, p.quota_node_id] });
        const bad = fromCheck(checkHabitVision(tree, p.vision_id));
        if (bad) return bad;
        if (p.quota_node_id != null) {
          const badQ = fromCheck(checkHabitQuotaNode(tree, p.vision_id, p.quota_node_id));
          if (badQ) return badQ;
        }
        await tx.insert(habits).values({
          id: p.id,
          user_id: userId,
          vision_id: p.vision_id,
          title: p.title,
          rrule: p.rrule,
          streak_mode: p.streak_mode,
          daily_target_minutes: p.daily_target_minutes ?? null,
          mastery_target_hours: p.mastery_target_hours ?? null,
          level_thresholds_hours: p.level_thresholds_hours ?? [],
          quota_node_id: p.quota_node_id ?? null,
          quota_minutes: p.quota_minutes ?? null,
          starts_on: p.starts_on ?? null,
          ...born,
        });
        return applied();
      }
      case 'habit.update': {
        const p = payload as Payload<'habit.update'>;
        const existing = await one(tx.select().from(habits).where(eq(habits.id, p.id)).limit(1));
        const own = ownershipReject('habit', p.id, existing, userId);
        if (own) return own;
        if (startsAhead(p.starts_on)) return reject('E_INVALID_INTERVAL', 'a habit cannot start on a day still to come');
        if (p.quota_node_id != null) {
          const badQ = fromCheck(checkHabitQuotaNode(await batchCtx.treeFor(tx, userId, { up: [existing!.vision_id, p.quota_node_id] }), existing!.vision_id, p.quota_node_id));
          if (badQ) return badQ;
        }
        const candidate: Record<string, unknown> = {};
        if (p.title !== undefined) candidate['title'] = p.title;
        if (p.rrule !== undefined) candidate['rrule'] = p.rrule;
        if (p.streak_mode !== undefined) candidate['streak_mode'] = p.streak_mode;
        if ('daily_target_minutes' in p) candidate['daily_target_minutes'] = p.daily_target_minutes ?? null;
        if ('mastery_target_hours' in p) candidate['mastery_target_hours'] = p.mastery_target_hours ?? null;
        if (p.level_thresholds_hours !== undefined) candidate['level_thresholds_hours'] = p.level_thresholds_hours;
        if ('quota_node_id' in p) {
          // the pair moves together (payload refine + DB CHECK): never LWW-split it
          candidate['quota_node_id'] = p.quota_node_id ?? null;
          candidate['quota_minutes'] = p.quota_minutes ?? null;
        }
        if ('starts_on' in p) candidate['starts_on'] = p.starts_on ?? null;
        const win = await lwwFields(tx, hlc, userId, 'habits', p.id, candidate);
        if (Object.keys(win).length > 0) await tx.update(habits).set({ ...win, ...sys }).where(eq(habits.id, p.id));
        return applied();
      }
      case 'habit.delete': {
        const p = payload as Payload<'habit.delete'>;
        const own = ownershipReject('habit', p.id, await one(tx.select().from(habits).where(eq(habits.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(habits).set({ deleted_at: now, ...sys }).where(eq(habits.id, p.id));
        return applied();
      }
      case 'habit.check_off': {
        const p = payload as Payload<'habit.check_off'>;
        const conv = convergeOrOwn(await one(tx.select().from(habit_completions).where(eq(habit_completions.id, p.id)).limit(1)), 'habit completion', p.id);
        if (conv) return conv;
        const own = ownershipReject('habit', p.habit_id, await one(tx.select().from(habits).where(eq(habits.id, p.habit_id)).limit(1)), userId);
        if (own) return own;
        await tx
          .insert(habit_completions)
          .values({ id: p.id, user_id: userId, habit_id: p.habit_id, occurrence_date: p.occurrence_date, completed_at: p.completed_at, ...born })
          // partial unique index (§7.7): the arbiter predicate must match.
          .onConflictDoNothing({ target: [habit_completions.habit_id, habit_completions.occurrence_date], where: isNull(habit_completions.deleted_at) });
        return applied();
      }
      case 'habit.uncheck': {
        const p = payload as Payload<'habit.uncheck'>;
        const own = ownershipReject('habit completion', p.id, await one(tx.select().from(habit_completions).where(eq(habit_completions.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(habit_completions).set({ deleted_at: now, ...sys }).where(eq(habit_completions.id, p.id));
        return applied();
      }

      // --- sprints ----------------------------------------------------------
      case 'sprint.create': {
        const p = payload as Payload<'sprint.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(sprints).where(eq(sprints.id, p.id)).limit(1)), 'sprint', p.id);
        if (conv) return conv;
        await tx.insert(sprints).values({ id: p.id, user_id: userId, title: p.title, starts_on: p.starts_on, ends_on: p.ends_on, ...born });
        return applied();
      }
      case 'sprint.add_node': {
        const p = payload as Payload<'sprint.add_node'>;
        const conv = convergeOrOwn(await one(tx.select().from(sprint_memberships).where(eq(sprint_memberships.id, p.id)).limit(1)), 'sprint membership', p.id);
        if (conv) return conv;
        const ownS = ownershipReject('sprint', p.sprint_id, await one(tx.select().from(sprints).where(eq(sprints.id, p.sprint_id)).limit(1)), userId);
        if (ownS) return ownS;
        const ownN = ownershipReject('node', p.node_id, await loadNodeRow(tx, p.node_id), userId);
        if (ownN) return ownN;
        await tx.insert(sprint_memberships).values({ id: p.id, user_id: userId, sprint_id: p.sprint_id, node_id: p.node_id, ...born }).onConflictDoNothing({ target: [sprint_memberships.sprint_id, sprint_memberships.node_id], where: isNull(sprint_memberships.deleted_at) });
        return applied();
      }
      case 'sprint.remove_node': {
        const p = payload as Payload<'sprint.remove_node'>;
        const own = ownershipReject('sprint membership', p.id, await one(tx.select().from(sprint_memberships).where(eq(sprint_memberships.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(sprint_memberships).set({ deleted_at: now, ...sys }).where(eq(sprint_memberships.id, p.id));
        return applied();
      }
      case 'sprint.delete': {
        const p = payload as Payload<'sprint.delete'>;
        const own = ownershipReject('sprint', p.id, await one(tx.select().from(sprints).where(eq(sprints.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(sprints).set({ deleted_at: now, ...sys }).where(eq(sprints.id, p.id));
        return applied();
      }

      // --- decision board ---------------------------------------------------
      case 'board.create': {
        const p = payload as Payload<'board.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(decision_boards).where(eq(decision_boards.id, p.id)).limit(1)), 'board', p.id);
        if (conv) return conv;
        await tx.insert(decision_boards).values({ id: p.id, user_id: userId, title: p.title, ...born });
        return applied();
      }
      case 'board.update': {
        const { id, ...patch } = payload as Payload<'board.update'>;
        const own = ownershipReject('board', id, await one(tx.select().from(decision_boards).where(eq(decision_boards.id, id)).limit(1)), userId);
        if (own) return own;
        // the plan is one LWW field: the verb replaces it whole, never merges
        const win = await lwwFields(tx, hlc, userId, 'decision_boards', id, patch);
        if (Object.keys(win).length > 0) await tx.update(decision_boards).set({ ...win, ...sys }).where(eq(decision_boards.id, id));
        return applied();
      }
      case 'criterion.create': {
        const p = payload as Payload<'criterion.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(decision_criteria).where(eq(decision_criteria.id, p.id)).limit(1)), 'criterion', p.id);
        if (conv) return conv;
        const own = ownershipReject('board', p.board_id, await one(tx.select().from(decision_boards).where(eq(decision_boards.id, p.board_id)).limit(1)), userId);
        if (own) return own;
        await tx.insert(decision_criteria).values({ id: p.id, user_id: userId, board_id: p.board_id, label: p.label, weight: p.weight, source: p.source ?? null, ...born });
        return applied();
      }
      case 'criterion.rename': {
        const p = payload as Payload<'criterion.rename'>;
        const own = ownershipReject('criterion', p.id, await one(tx.select().from(decision_criteria).where(eq(decision_criteria.id, p.id)).limit(1)), userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'decision_criteria', p.id, { label: p.label });
        if (Object.keys(win).length > 0) await tx.update(decision_criteria).set({ ...win, ...sys }).where(eq(decision_criteria.id, p.id));
        return applied();
      }
      case 'criterion.delete': {
        const p = payload as Payload<'criterion.delete'>;
        const own = ownershipReject('criterion', p.id, await one(tx.select().from(decision_criteria).where(eq(decision_criteria.id, p.id)).limit(1)), userId);
        if (own) return own;
        // its scores go with it: one left behind would keep the retention purge from ever reclaiming the criterion (FK)
        await tx.update(decision_scores).set({ deleted_at: now, ...sys }).where(and(eq(decision_scores.criterion_id, p.id), isNull(decision_scores.deleted_at)));
        await tx.update(decision_criteria).set({ deleted_at: now, ...sys }).where(eq(decision_criteria.id, p.id));
        return applied();
      }
      case 'criterion.set_weight': {
        const p = payload as Payload<'criterion.set_weight'>;
        const own = ownershipReject('criterion', p.id, await one(tx.select().from(decision_criteria).where(eq(decision_criteria.id, p.id)).limit(1)), userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'decision_criteria', p.id, { weight: p.weight });
        if (Object.keys(win).length > 0) await tx.update(decision_criteria).set({ ...win, ...sys }).where(eq(decision_criteria.id, p.id));
        return applied();
      }
      case 'score.set': {
        const p = payload as Payload<'score.set'>;
        const criterion = await one(tx.select().from(decision_criteria).where(eq(decision_criteria.id, p.criterion_id)).limit(1));
        const own = ownershipReject('criterion', p.criterion_id, criterion, userId);
        if (own) return own;
        // taken off the board meanwhile (another device): a live score on it would hold up the purge
        if (criterion!.deleted_at !== null) return reject('E_NOT_FOUND', `criterion ${p.criterion_id} was removed`);
        const project = await loadNodeRow(tx, p.project_id);
        const ownProject = ownershipReject('project', p.project_id, project, userId);
        if (ownProject) return ownProject;
        if (project!.node_type !== 'project') return reject('E_HIERARCHY', `score.set project_id must reference a project, not a ${project!.node_type}`);

        const existingById = await one(tx.select().from(decision_scores).where(eq(decision_scores.id, p.id)).limit(1));
        const ownExisting = existingById ? ownershipReject('score', p.id, existingById, userId) : null;
        if (ownExisting) return ownExisting;
        if (existingById && (existingById.criterion_id !== p.criterion_id || existingById.project_id !== p.project_id)) {
          return reject('E_DUPLICATE', 'score.set id already belongs to a different criterion/project pair');
        }

        const existing = existingById ?? (await loadDecisionScoreByPair(tx, p.criterion_id, p.project_id));
        if (!existing) {
          await tx.insert(decision_scores).values({ id: p.id, user_id: userId, criterion_id: p.criterion_id, project_id: p.project_id, score: p.score, ...born });
          await lwwFields(tx, hlc, userId, 'decision_scores', p.id, { score: p.score });
        } else {
          const win = await lwwFields(tx, hlc, userId, 'decision_scores', existing.id, { score: p.score });
          if (Object.keys(win).length > 0) await tx.update(decision_scores).set({ ...win, ...sys }).where(eq(decision_scores.id, existing.id));
        }
        return applied();
      }

      // --- tags (confirmable event tags) ------------------------------------
      case 'tag.create': {
        const p = payload as Payload<'tag.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(tags).where(eq(tags.id, p.id)).limit(1)), 'tag', p.id);
        if (conv) return conv;
        if (p.habit_id != null) {
          const ownHabit = ownershipReject('habit', p.habit_id, await one(tx.select().from(habits).where(eq(habits.id, p.habit_id)).limit(1)), userId);
          if (ownHabit) return ownHabit;
        }
        await tx.insert(tags).values({ id: p.id, user_id: userId, label: p.label, habit_id: p.habit_id ?? null, ...born });
        return applied();
      }
      case 'tag.rename': {
        const p = payload as Payload<'tag.rename'>;
        const own = ownershipReject('tag', p.id, await one(tx.select().from(tags).where(eq(tags.id, p.id)).limit(1)), userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'tags', p.id, { label: p.label });
        if (Object.keys(win).length > 0) await tx.update(tags).set({ ...win, ...sys }).where(eq(tags.id, p.id));
        return applied();
      }
      case 'tag.delete': {
        const p = payload as Payload<'tag.delete'>;
        const own = ownershipReject('tag', p.id, await one(tx.select().from(tags).where(eq(tags.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(tags).set({ deleted_at: now, ...sys }).where(eq(tags.id, p.id));
        return applied();
      }
      case 'tag.place': {
        const p = payload as Payload<'tag.place'>;
        const conv = convergeOrOwn(await one(tx.select().from(tag_placements).where(eq(tag_placements.id, p.id)).limit(1)), 'tag placement', p.id);
        if (conv) return conv;
        const ownBlock = ownershipReject('block', p.block_id, await one(tx.select().from(schedule_blocks).where(eq(schedule_blocks.id, p.block_id)).limit(1)), userId);
        if (ownBlock) return ownBlock;
        const ownTag = ownershipReject('tag', p.tag_id, await one(tx.select().from(tags).where(eq(tags.id, p.tag_id)).limit(1)), userId);
        if (ownTag) return ownTag;
        // Placing on a block whose task is already done is allowed (the core scenario).
        // Converged no-op if the live (block, tag) pair is already placed.
        if (await loadTagPlacementByPair(tx, p.block_id, p.tag_id)) return applied();
        await tx.insert(tag_placements).values({ id: p.id, user_id: userId, block_id: p.block_id, tag_id: p.tag_id, ...born });
        return applied();
      }
      case 'tag.unplace': {
        const p = payload as Payload<'tag.unplace'>;
        const own = ownershipReject('tag placement', p.id, await one(tx.select().from(tag_placements).where(eq(tag_placements.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(tag_placements).set({ deleted_at: now, ...sys }).where(eq(tag_placements.id, p.id));
        return applied();
      }
      case 'tag.answer': {
        const p = payload as Payload<'tag.answer'>;
        const ownPlacement = ownershipReject('tag placement', p.placement_id, await one(tx.select().from(tag_placements).where(eq(tag_placements.id, p.placement_id)).limit(1)), userId);
        if (ownPlacement) return ownPlacement;
        const existingById = await one(tx.select().from(tag_answers).where(eq(tag_answers.id, p.id)).limit(1));
        const ownExisting = existingById ? ownershipReject('tag answer', p.id, existingById, userId) : null;
        if (ownExisting) return ownExisting;
        if (existingById && existingById.placement_id !== p.placement_id) {
          return reject('E_DUPLICATE', 'tag.answer id already belongs to a different placement');
        }
        // upsert keyed by placement (one live answer per placement); LWW the value.
        const existing = existingById ?? (await loadTagAnswerByPlacement(tx, p.placement_id));
        if (!existing) {
          await tx.insert(tag_answers).values({ id: p.id, user_id: userId, placement_id: p.placement_id, value: p.value, answered_at: p.answered_at, ...born });
          await lwwFields(tx, hlc, userId, 'tag_answers', p.id, { value: p.value, answered_at: p.answered_at });
        } else {
          const win = await lwwFields(tx, hlc, userId, 'tag_answers', existing.id, { value: p.value, answered_at: p.answered_at });
          if (Object.keys(win).length > 0) await tx.update(tag_answers).set({ ...win, ...sys }).where(eq(tag_answers.id, existing.id));
        }
        return applied();
      }
      case 'tag.clear_answer': {
        const p = payload as Payload<'tag.clear_answer'>;
        const own = ownershipReject('tag answer', p.id, await one(tx.select().from(tag_answers).where(eq(tag_answers.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(tag_answers).set({ deleted_at: now, ...sys }).where(eq(tag_answers.id, p.id));
        return applied();
      }

      // --- journal (a note on any calendar day, D4) -------------------------
      case 'journal.write': {
        const p = payload as Payload<'journal.write'>;
        // month_key is SERVER-derived from entry_date (never client-supplied); a
        // date::text cast is DateStyle-dependent, so derive it in JS (D1/D3).
        const month_key = p.entry_date.slice(0, 7);
        const existingById = await one(tx.select().from(journal_entries).where(eq(journal_entries.id, p.id)).limit(1));
        const ownExisting = existingById ? ownershipReject('journal entry', p.id, existingById, userId) : null;
        if (ownExisting) return ownExisting;
        // a known id rebound to a DIFFERENT day is a client bug, not an upsert (tag.answer's guard).
        if (existingById && existingById.entry_date !== p.entry_date) {
          return reject('E_DUPLICATE', 'journal.write id already belongs to a different day');
        }
        // Upsert keyed by the day (one live note per (user, entry_date)); LWW the content.
        const liveByDay = () =>
          one(
            tx
              .select()
              .from(journal_entries)
              .where(and(eq(journal_entries.user_id, userId), eq(journal_entries.entry_date, p.entry_date), isNull(journal_entries.deleted_at)))
              .limit(1),
          );
        let live = existingById ?? (await liveByDay());
        if (!live) {
          // No live row yet: insert, GUARDING the §7.7 partial-unique arbiter race —
          // a concurrent upload may create the same day between our lookup and this
          // insert. onConflictDoNothing turns that unique violation into 0 rows so we
          // fall through to the merge path instead of erroring or dropping content
          // (D4; habit.check_off's bare DoNothing would silently drop the loser).
          const inserted = await tx
            .insert(journal_entries)
            .values({ id: p.id, user_id: userId, entry_date: p.entry_date, month_key, content: p.content, ...born })
            .onConflictDoNothing({ target: [journal_entries.user_id, journal_entries.entry_date], where: isNull(journal_entries.deleted_at) })
            .returning({ id: journal_entries.id });
          if (inserted.length > 0) {
            await lwwFields(tx, hlc, userId, 'journal_entries', p.id, { content: p.content });
            rec('journal_entries', p.id, 'insert');
            return applied();
          }
          live = await liveByDay(); // lost the race — merge onto the row that won it
          if (!live) return applied();
        }

        // Merge content onto the live row. `crossDevice` = a DIFFERENT id already owns
        // this day (two offline devices minted ids for the same new day → D5); a
        // same-id write is the user editing their own note (never a conflict).
        const crossDevice = live.id !== p.id;
        const priorContent = live.content;
        const priorHlc = crossDevice
          ? (
              await one(
                tx
                  .select({ hlc: command_field_versions.hlc })
                  .from(command_field_versions)
                  .where(
                    and(
                      eq(command_field_versions.table_name, 'journal_entries'),
                      eq(command_field_versions.row_id, live.id),
                      eq(command_field_versions.field, 'content'),
                    ),
                  )
                  .limit(1),
              )
            )?.hlc ?? live.hlc
          : live.hlc;
        const win = await lwwFields(tx, hlc, userId, 'journal_entries', live.id, { content: p.content });
        if (Object.keys(win).length > 0) {
          await tx.update(journal_entries).set({ ...win, ...sys }).where(eq(journal_entries.id, live.id));
          rec('journal_entries', live.id, 'update', Object.keys(win));
          // The incoming content WON. If it overwrote a DIFFERENT device's materially
          // different prose, surface the overwritten text so it stays recoverable —
          // the generic lwwFields conflict only fires when the INCOMING write loses (D2).
          if (crossDevice && priorContent !== p.content) {
            await maybeHlcConflict(tx, userId, 'journal_entries', live.id, 'content', priorContent, hlc, priorHlc);
          }
        } else {
          // Incoming content LOST — lwwFields already surfaced it (maybeHlcConflict).
          // Still record the authoritative row so the client rewrites its overlay id
          // (the optimistic insert of a losing duplicate) and reconciles it away (D5).
          rec('journal_entries', live.id, 'update', []);
        }
        return applied();
      }
      case 'journal.append': {
        // A log line (a finished break) added to the END of the day's note, on the
        // note as the SERVER holds it — so prose this device has not synced yet is
        // kept, never replaced. Mints the row (with `p.id`) when the day has none.
        const p = payload as Payload<'journal.append'>;
        const month_key = p.entry_date.slice(0, 7);
        const byId = await one(tx.select().from(journal_entries).where(eq(journal_entries.id, p.id)).limit(1));
        const ownById = byId ? ownershipReject('journal entry', p.id, byId, userId) : null;
        if (ownById) return ownById;
        if (byId && byId.entry_date !== p.entry_date) return reject('E_DUPLICATE', 'journal.append id already belongs to a different day');
        const liveDay = () =>
          one(
            tx
              .select()
              .from(journal_entries)
              .where(and(eq(journal_entries.user_id, userId), eq(journal_entries.entry_date, p.entry_date), isNull(journal_entries.deleted_at)))
              .limit(1),
          );
        let row = byId && byId.deleted_at === null ? byId : await liveDay();
        if (!row) {
          const inserted = await tx
            .insert(journal_entries)
            .values({ id: p.id, user_id: userId, entry_date: p.entry_date, month_key, content: p.text, ...born })
            .onConflictDoNothing({ target: [journal_entries.user_id, journal_entries.entry_date], where: isNull(journal_entries.deleted_at) })
            .returning({ id: journal_entries.id });
          if (inserted.length > 0) {
            await lwwFields(tx, hlc, userId, 'journal_entries', p.id, { content: p.text });
            rec('journal_entries', p.id, 'insert');
            return applied();
          }
          row = await liveDay(); // a concurrent write created the day — append to it
          if (!row) return applied();
        }
        const next = appendJournalText(row.content, p.text);
        if (next.length > MAX_JOURNAL_CONTENT_LENGTH) return reject('E_TOO_LONG', 'the note is full — the line was not added');
        // An append is never "older" than the text it extends: it always lands, and
        // the content's version moves forward only (a later edit still wins after it).
        await tx.update(journal_entries).set({ content: next, ...sys }).where(eq(journal_entries.id, row.id));
        await tx
          .insert(command_field_versions)
          .values({ user_id: userId, table_name: 'journal_entries', row_id: row.id, field: 'content', hlc })
          .onConflictDoUpdate({
            target: [command_field_versions.table_name, command_field_versions.row_id, command_field_versions.field],
            set: { hlc: sql`GREATEST(${command_field_versions.hlc}, ${hlc})` },
          });
        rec('journal_entries', row.id, 'update', ['content']);
        return applied();
      }
      case 'journal.set_locked': {
        const p = payload as Payload<'journal.set_locked'>;
        // Acts on an existing row and never mints one: an empty note is not
        // stored, so there is nothing to lock on a day that holds nothing. Only
        // ever touches `locked`, so a lock racing an edit of the same day settles
        // per FIELD and neither clobbers the other.
        const lockRow = await one(tx.select().from(journal_entries).where(eq(journal_entries.id, p.id)).limit(1));
        const ownLock = ownershipReject('journal entry', p.id, lockRow, userId);
        if (ownLock) return ownLock;
        const winLock = await lwwFields(tx, hlc, userId, 'journal_entries', p.id, { locked: p.locked });
        if (Object.keys(winLock).length > 0) {
          await tx.update(journal_entries).set({ ...winLock, ...sys }).where(eq(journal_entries.id, p.id));
          rec('journal_entries', p.id, 'update', Object.keys(winLock));
        } else {
          rec('journal_entries', p.id, 'update', []);
        }
        return applied();
      }
      case 'journal.set_title': {
        const p = payload as Payload<'journal.set_title'>;
        // A title belongs to a note that exists — an empty note is never stored —
        // so unlike set_locked this never mints a row.
        const row = await one(tx.select().from(journal_entries).where(eq(journal_entries.id, p.id)).limit(1));
        const ownTitle = ownershipReject('journal entry', p.id, row, userId);
        if (ownTitle) return ownTitle;
        const winTitle = await lwwFields(tx, hlc, userId, 'journal_entries', p.id, { title: p.title });
        if (Object.keys(winTitle).length > 0) {
          await tx.update(journal_entries).set({ ...winTitle, ...sys }).where(eq(journal_entries.id, p.id));
          rec('journal_entries', p.id, 'update', Object.keys(winTitle));
        } else {
          rec('journal_entries', p.id, 'update', []);
        }
        return applied();
      }
      case 'journal.set_tags': {
        const p = payload as Payload<'journal.set_tags'>;
        // Like a title, tags belong to a note that exists — never mints a row.
        const row = await one(tx.select().from(journal_entries).where(eq(journal_entries.id, p.id)).limit(1));
        const ownTags = ownershipReject('journal entry', p.id, row, userId);
        if (ownTags) return ownTags;
        // Re-normalised here so a hand-built payload cannot store non-canonical
        // tags; the list is one LWW field, so two devices converge on one list.
        const winTags = await lwwFields(tx, hlc, userId, 'journal_entries', p.id, { tags: normalizeJournalTags(p.tags) });
        if (Object.keys(winTags).length > 0) {
          await tx.update(journal_entries).set({ ...winTags, ...sys }).where(eq(journal_entries.id, p.id));
          rec('journal_entries', p.id, 'update', Object.keys(winTags));
        } else {
          rec('journal_entries', p.id, 'update', []);
        }
        return applied();
      }
      case 'journal.delete': {
        const p = payload as Payload<'journal.delete'>;
        const own = ownershipReject('journal entry', p.id, await one(tx.select().from(journal_entries).where(eq(journal_entries.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(journal_entries).set({ deleted_at: now, ...sys }).where(eq(journal_entries.id, p.id));
        rec('journal_entries', p.id, 'delete');
        return applied();
      }

      // --- period notes (the note of a week, a month or a quarter, 0043) -----
      case 'period_note.write': {
        // An upsert keyed by the period, as `journal.write` is by the day. See there for
        // the insert race, and for two devices that each began the same new note.
        const p = payload as Payload<'period_note.write'>;
        const byId = await loadPeriodNote(tx, p.id);
        const own = byId ? ownershipReject('period note', p.id, byId, userId) : null;
        if (own) return own;
        if (byId && (byId.period !== p.period || byId.starts_on !== p.starts_on)) return reject('E_DUPLICATE', 'period_note.write id already belongs to a different period');
        const liveNote = () =>
          one(
            tx
              .select()
              .from(period_notes)
              .where(and(eq(period_notes.user_id, userId), eq(period_notes.period, p.period), eq(period_notes.starts_on, p.starts_on), isNull(period_notes.deleted_at)))
              .limit(1),
          );
        let live = byId ?? (await liveNote());
        if (!live) {
          const inserted = await tx
            .insert(period_notes)
            .values({ id: p.id, user_id: userId, period: p.period, starts_on: p.starts_on, content: p.content, ...born })
            .onConflictDoNothing({ target: [period_notes.user_id, period_notes.period, period_notes.starts_on], where: isNull(period_notes.deleted_at) })
            .returning({ id: period_notes.id });
          if (inserted.length > 0) {
            await lwwFields(tx, hlc, userId, 'period_notes', p.id, { content: p.content });
            rec('period_notes', p.id, 'insert');
            return applied();
          }
          live = await liveNote();
          if (!live) return applied();
        }
        const other = live.id !== p.id; // another device's row for the same period
        const [written] = other
          ? await tx
              .select({ hlc: command_field_versions.hlc })
              .from(command_field_versions)
              .where(and(eq(command_field_versions.table_name, 'period_notes'), eq(command_field_versions.row_id, live.id), eq(command_field_versions.field, 'content')))
              .limit(1)
          : [];
        const win = await lwwFields(tx, hlc, userId, 'period_notes', live.id, { content: p.content });
        if (Object.keys(win).length > 0) {
          await tx.update(period_notes).set({ ...win, ...sys }).where(eq(period_notes.id, live.id));
          // what this write replaced was typed elsewhere: kept in the review inbox
          if (other && live.content !== p.content) await maybeHlcConflict(tx, userId, 'period_notes', live.id, 'content', live.content, hlc, written?.hlc ?? live.hlc);
        }
        // recorded even when it lost, so the client learns which row holds the note
        rec('period_notes', live.id, 'update', Object.keys(win));
        return applied();
      }
      case 'period_note.update': {
        const { id, ...patch } = payload as Payload<'period_note.update'>;
        const own = ownershipReject('period note', id, await loadPeriodNote(tx, id), userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'period_notes', id, { ...patch, ...(patch.tags && { tags: normalizeJournalTags(patch.tags) }) });
        if (Object.keys(win).length > 0) await tx.update(period_notes).set({ ...win, ...sys }).where(eq(period_notes.id, id));
        rec('period_notes', id, 'update', Object.keys(win));
        return applied();
      }
      case 'period_note.delete': {
        const p = payload as Payload<'period_note.delete'>;
        const own = ownershipReject('period note', p.id, await loadPeriodNote(tx, p.id), userId);
        if (own) return own;
        await tx.update(period_notes).set({ deleted_at: now, ...sys }).where(eq(period_notes.id, p.id));
        rec('period_notes', p.id, 'delete');
        return applied();
      }

      // --- task steps (checklist on a task, W3/D4) --------------------------
      case 'break.log': {
        // A finished break recorded as a unified non-task timeblock (block_kind='break').
        // Check both schedule_blocks and legacy breaks for idempotent replay convergence.
        const p = payload as Payload<'break.log'>;
        const existingBlock = await one(
          tx.select({ user_id: schedule_blocks.user_id }).from(schedule_blocks).where(eq(schedule_blocks.id, p.id)).limit(1),
        );
        const existingLegacy = existingBlock
          ? undefined
          : await one(tx.select({ user_id: breaks.user_id }).from(breaks).where(eq(breaks.id, p.id)).limit(1));
        const conv = convergeOrOwn(existingBlock ?? existingLegacy, 'break', p.id);
        if (conv) return conv;
        const startMs = Date.parse(p.started_at);
        const endMs = Date.parse(p.ended_at);
        if (endMs < startMs) return reject('E_INVALID_INTERVAL', 'a break cannot end before it starts');
        // schedule_blocks enforces ends_at > starts_at (I6); keep zero-length instant breaks valid
        const storedEndsAt = endMs === startMs ? new Date(startMs + 1000).toISOString() : p.ended_at;
        await tx.insert(schedule_blocks).values({
          id: p.id,
          user_id: userId,
          task_id: null,
          starts_at: p.started_at,
          ends_at: storedEndsAt,
          anchor_type: 'none',
          block_kind: 'break',
          title: 'Break',
          note: '',
          blocks_others: false,
          planned_minutes: p.planned_minutes,
          status: 'committed',
          ...born,
        });
        rec('schedule_blocks', p.id, 'insert');
        return applied();
      }
      case 'timezone.change': {
        // The account's timezone changes: record it (once — a replay converges on the
        // same row) and move user_settings.timezone, last write wins like
        // settings.update. Clocked time is stored as instants, so nothing else moves.
        const p = payload as Payload<'timezone.change'>;
        const conv = convergeOrOwn(await one(tx.select({ user_id: timezone_changes.user_id }).from(timezone_changes).where(eq(timezone_changes.id, p.id)).limit(1)), 'timezone change', p.id);
        if (conv) return conv;
        if (!isKnownTimezone(p.to_timezone)) return reject('E_INVALID_TIMEZONE', `"${p.to_timezone}" is not a timezone this server knows`);
        await tx.insert(timezone_changes).values({
          id: p.id,
          user_id: userId,
          changed_at: p.changed_at,
          from_timezone: p.from_timezone,
          to_timezone: p.to_timezone,
          cause: p.cause,
          ...born,
        });
        rec('timezone_changes', p.id, 'insert');
        const win = await lwwFields(tx, hlc, userId, 'user_settings', userId, { timezone: p.to_timezone });
        if (Object.keys(win).length > 0) {
          await tx
            .insert(user_settings)
            .values({ user_id: userId, updated_at: now, ...(win as Record<string, unknown>) } as typeof user_settings.$inferInsert)
            .onConflictDoUpdate({ target: user_settings.user_id, set: { updated_at: now, ...win } });
        }
        return applied();
      }
      case 'step.add': {
        const p = payload as Payload<'step.add'>;
        const conv = convergeOrOwn(await loadStepRow(tx, p.id), 'step', p.id);
        if (conv) return conv;
        // I1 parent typing + I8 freeze (+ ownership) on the parent task.
        const parent = await loadNodeRow(tx, p.task_id);
        const ownParent = ownershipReject('task', p.task_id, parent, userId);
        if (ownParent) return ownParent;
        const bad = fromCheck(checkStepParent(parent as CoreNode | undefined, p.task_id));
        if (bad) return bad;
        await tx.insert(task_steps).values({ id: p.id, user_id: userId, task_id: p.task_id, title: p.title, done: false, sort_order: p.sort_order, ...born });
        rec('task_steps', p.id, 'insert');
        return applied();
      }
      case 'step.rename': {
        const p = payload as Payload<'step.rename'>;
        return updateStep(p.id, { title: p.title });
      }
      case 'step.toggle': {
        const p = payload as Payload<'step.toggle'>;
        return updateStep(p.id, { done: p.done });
      }
      case 'step.reorder': {
        const p = payload as Payload<'step.reorder'>;
        return updateStep(p.id, { sort_order: p.sort_order });
      }
      case 'step.remove': {
        const p = payload as Payload<'step.remove'>;
        const step = await loadStepRow(tx, p.id);
        const own = ownershipReject('step', p.id, step, userId);
        if (own) return own;
        // freeze on a done parent (I8 spirit); a cascade delete (node.soft_delete) bypasses this.
        const bad = fromCheck(checkStepParent((await loadNodeRow(tx, step!.task_id)) as CoreNode | undefined, step!.task_id));
        if (bad) return bad;
        await tx.update(task_steps).set({ deleted_at: now, ...sys }).where(eq(task_steps.id, p.id));
        rec('task_steps', p.id, 'delete');
        return applied();
      }

      // --- agenda plans (0033) ----------------------------------------------
      // The slots name tasks and blocks by id but nothing is read through them here:
      // a task or block that is gone is skipped by the client, and using a plan goes
      // through block.move / block.create, which check ownership themselves.
      case 'plan.create': {
        const p = payload as Payload<'plan.create'>;
        const conv = convergeOrOwn(await loadPlanRow(tx, p.id), 'plan', p.id);
        if (conv) return conv;
        await tx.insert(agenda_plans).values({
          id: p.id,
          user_id: userId,
          letter: p.letter,
          name: p.name,
          dates: p.dates,
          active_on: p.active_on ?? [],
          slots: p.slots,
          sort_order: p.sort_order,
          ...born,
        });
        rec('agenda_plans', p.id, 'insert');
        return applied();
      }
      case 'plan.update': {
        const { id, ...patch } = payload as Payload<'plan.update'>;
        const own = ownershipReject('plan', id, await loadPlanRow(tx, id), userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'agenda_plans', id, patch);
        const changed = Object.keys(win);
        if (changed.length > 0) {
          await tx.update(agenda_plans).set({ ...win, ...sys }).where(eq(agenda_plans.id, id));
          rec('agenda_plans', id, 'update', changed);
        }
        return applied();
      }
      case 'plan.delete': {
        const p = payload as Payload<'plan.delete'>;
        const own = ownershipReject('plan', p.id, await loadPlanRow(tx, p.id), userId);
        if (own) return own;
        await tx.update(agenda_plans).set({ deleted_at: now, ...sys }).where(eq(agenda_plans.id, p.id));
        rec('agenda_plans', p.id, 'delete');
        return applied();
      }

      // --- automation & blocker rules ---------------------------------------
      case 'rule.create': {
        const p = payload as Payload<'rule.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(automation_rules).where(eq(automation_rules.id, p.id)).limit(1)), 'rule', p.id);
        if (conv) return conv;
        const existingRules = await tx.select().from(automation_rules).where(and(eq(automation_rules.user_id, userId), isNull(automation_rules.deleted_at)));
        if (existingRules.length >= MAX_RULES_PER_USER) return reject('E_RULE_LIMIT', `an account has at most ${MAX_RULES_PER_USER} automation rules`);
        const bad = fromCheck(checkRule({ trigger: p.trigger, conditions: p.conditions, actions: p.actions }, existingRules));
        if (bad) return bad;
        await tx.insert(automation_rules).values({ id: p.id, user_id: userId, trigger: p.trigger, conditions: p.conditions, actions: p.actions, enabled: p.enabled ?? true, ...born });
        return applied();
      }
      case 'rule.update': {
        const p = payload as Payload<'rule.update'>;
        const row = await one(tx.select().from(automation_rules).where(eq(automation_rules.id, p.id)).limit(1));
        const own = ownershipReject('rule', p.id, row, userId);
        if (own) return own;
        const merged = { trigger: p.trigger ?? row!.trigger, conditions: p.conditions ?? row!.conditions, actions: p.actions ?? row!.actions };
        const others = await tx.select().from(automation_rules).where(and(eq(automation_rules.user_id, userId), isNull(automation_rules.deleted_at)));
        const bad = fromCheck(checkRule(merged, others.filter((r) => r.id !== p.id)));
        if (bad) return bad;
        const candidate: Record<string, unknown> = {};
        if (p.trigger !== undefined) candidate['trigger'] = p.trigger;
        if (p.conditions !== undefined) candidate['conditions'] = p.conditions;
        if (p.actions !== undefined) candidate['actions'] = p.actions;
        const win = await lwwFields(tx, hlc, userId, 'automation_rules', p.id, candidate);
        if (Object.keys(win).length > 0) await tx.update(automation_rules).set({ ...win, ...sys }).where(eq(automation_rules.id, p.id));
        return applied();
      }
      case 'rule.toggle': {
        const p = payload as Payload<'rule.toggle'>;
        const own = ownershipReject('rule', p.id, await one(tx.select().from(automation_rules).where(eq(automation_rules.id, p.id)).limit(1)), userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'automation_rules', p.id, { enabled: p.enabled });
        if (Object.keys(win).length > 0) await tx.update(automation_rules).set({ ...win, ...sys }).where(eq(automation_rules.id, p.id));
        return applied();
      }
      case 'rule.delete': {
        const p = payload as Payload<'rule.delete'>;
        const own = ownershipReject('rule', p.id, await one(tx.select().from(automation_rules).where(eq(automation_rules.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(automation_rules).set({ deleted_at: now, ...sys }).where(eq(automation_rules.id, p.id));
        return applied();
      }
      case 'blocker.create': {
        const p = payload as Payload<'blocker.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(blocker_rules).where(eq(blocker_rules.id, p.id)).limit(1)), 'blocker', p.id);
        if (conv) return conv;
        const bad = fromCheck(validateBlockerRule(p));
        if (bad) return bad;
        await tx.insert(blocker_rules).values({ id: p.id, user_id: userId, scope: p.scope, predicate: p.predicate, label: p.label, enabled: p.enabled ?? true, ...born });
        return applied();
      }
      case 'blocker.update': {
        const p = payload as Payload<'blocker.update'>;
        const own = ownershipReject('blocker', p.id, await one(tx.select().from(blocker_rules).where(eq(blocker_rules.id, p.id)).limit(1)), userId);
        if (own) return own;
        const bad = fromCheck(validateBlockerRule(p));
        if (bad) return bad;
        const candidate: Record<string, unknown> = {};
        if (p.scope !== undefined) candidate['scope'] = p.scope;
        if (p.predicate !== undefined) candidate['predicate'] = p.predicate;
        if (p.label !== undefined) candidate['label'] = p.label;
        const win = await lwwFields(tx, hlc, userId, 'blocker_rules', p.id, candidate);
        if (Object.keys(win).length > 0) await tx.update(blocker_rules).set({ ...win, ...sys }).where(eq(blocker_rules.id, p.id));
        return applied();
      }
      case 'blocker.toggle': {
        const p = payload as Payload<'blocker.toggle'>;
        const own = ownershipReject('blocker', p.id, await one(tx.select().from(blocker_rules).where(eq(blocker_rules.id, p.id)).limit(1)), userId);
        if (own) return own;
        const win = await lwwFields(tx, hlc, userId, 'blocker_rules', p.id, { enabled: p.enabled });
        if (Object.keys(win).length > 0) await tx.update(blocker_rules).set({ ...win, ...sys }).where(eq(blocker_rules.id, p.id));
        return applied();
      }
      case 'blocker.delete': {
        const p = payload as Payload<'blocker.delete'>;
        const own = ownershipReject('blocker', p.id, await one(tx.select().from(blocker_rules).where(eq(blocker_rules.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(blocker_rules).set({ deleted_at: now, ...sys }).where(eq(blocker_rules.id, p.id));
        return applied();
      }

      // --- diagram layout & groups ------------------------------------------
      case 'layout.set_position': {
        const p = payload as Payload<'layout.set_position'>;
        const ownDiagram = ownershipReject('diagram', p.diagram_id, await loadNodeRow(tx, p.diagram_id), userId);
        if (ownDiagram) return ownDiagram;
        const own = ownershipReject('node', p.node_id, await loadNodeRow(tx, p.node_id), userId);
        if (own) return own;
        if (p.group_id !== undefined && p.group_id !== null) {
          const group = await one(tx.select().from(diagram_groups).where(eq(diagram_groups.id, p.group_id)).limit(1));
          const ownGroup = ownershipReject('group', p.group_id, group, userId);
          if (ownGroup) return ownGroup;
          if (group!.diagram_id !== p.diagram_id) return reject('E_HIERARCHY', 'layout group must belong to the same diagram');
        }
        const existing = await loadLayoutByPair(tx, p.diagram_id, p.node_id);
        const fields = { x: p.x, y: p.y, group_id: p.group_id ?? null };
        if (!existing) {
          const id = randomUUID();
          await tx.insert(diagram_layouts).values({ id, user_id: userId, diagram_id: p.diagram_id, node_id: p.node_id, ...fields, ...born });
          await lwwFields(tx, hlc, userId, 'diagram_layouts', id, fields);
        } else {
          const ownLayout = ownershipReject('layout', existing.id, existing, userId);
          if (ownLayout) return ownLayout;
          const win = await lwwFields(tx, hlc, userId, 'diagram_layouts', existing.id, fields);
          if (Object.keys(win).length > 0) await tx.update(diagram_layouts).set({ ...win, ...sys }).where(eq(diagram_layouts.id, existing.id));
        }
        return applied();
      }
      case 'layout.set_collapsed': {
        const p = payload as Payload<'layout.set_collapsed'>;
        const ownDiagram = ownershipReject('diagram', p.diagram_id, await loadNodeRow(tx, p.diagram_id), userId);
        if (ownDiagram) return ownDiagram;
        const own = ownershipReject('node', p.node_id, await loadNodeRow(tx, p.node_id), userId);
        if (own) return own;
        const existing = await loadLayoutByPair(tx, p.diagram_id, p.node_id);
        if (!existing) {
          const id = randomUUID();
          await tx.insert(diagram_layouts).values({ id, user_id: userId, diagram_id: p.diagram_id, node_id: p.node_id, x: 0, y: 0, collapsed: p.collapsed, ...born });
          await lwwFields(tx, hlc, userId, 'diagram_layouts', id, { collapsed: p.collapsed });
        } else {
          const ownLayout = ownershipReject('layout', existing.id, existing, userId);
          if (ownLayout) return ownLayout;
          const win = await lwwFields(tx, hlc, userId, 'diagram_layouts', existing.id, { collapsed: p.collapsed });
          if (Object.keys(win).length > 0) await tx.update(diagram_layouts).set({ ...win, ...sys }).where(eq(diagram_layouts.id, existing.id));
        }
        return applied();
      }
      case 'layout.renormalize_order': {
        // §7.10a: deterministic, idempotent sort_order cleanup over a sibling
        // group. Reassign clean, evenly-spaced fractions in canonical order;
        // HLC-LWW so a concurrent reorder with a later HLC still wins.
        const p = payload as Payload<'layout.renormalize_order'>;
        const rows = await tx.select({ id: nodes.id, user_id: nodes.user_id }).from(nodes).where(anyId(nodes.id, p.node_ids));
        const rowById = new Map(rows.map((r) => [r.id, r]));
        for (const id of p.node_ids) {
          const own = ownershipReject('node', id, rowById.get(id.toLowerCase()), userId);
          if (own) return own;
        }
        // `lwwFields` for the whole group at once
        const versions = await tx
          .select({ row_id: command_field_versions.row_id, hlc: command_field_versions.hlc })
          .from(command_field_versions)
          .where(and(eq(command_field_versions.table_name, 'nodes'), eq(command_field_versions.field, 'sort_order'), anyId(command_field_versions.row_id, p.node_ids)));
        const lastHlc = new Map(versions.map((v) => [v.row_id, v.hlc]));
        const orders = renormalizedOrders(p.node_ids.length);
        const wonIds: string[] = [];
        const wonOrders: string[] = [];
        for (const [i, given] of p.node_ids.entries()) {
          const id = given.toLowerCase();
          const current = lastHlc.get(id);
          if (current === undefined || hlc > current) {
            wonIds.push(id);
            wonOrders.push(orders[i]!);
            lastHlc.set(id, hlc); // an id listed twice keeps its first place
          } else if (hlc < current) {
            await maybeHlcConflict(tx, userId, 'nodes', id, 'sort_order', orders[i]!, current, hlc);
          }
        }
        if (wonIds.length > 0) {
          await tx.execute(sql`
            INSERT INTO command_field_versions (user_id, table_name, row_id, field, hlc)
            SELECT ${userId}::uuid, 'nodes', x, 'sort_order', ${hlc}::text FROM unnest(${sql.param(wonIds)}::uuid[]) AS x
            ON CONFLICT (table_name, row_id, field) DO UPDATE SET hlc = excluded.hlc`);
          await tx.execute(sql`
            UPDATE nodes SET sort_order = v.sort_order, updated_at = ${now}::timestamptz, last_modified_by_command_id = ${commandId}::uuid, hlc = ${hlc}::text
            FROM unnest(${sql.param(wonIds)}::uuid[], ${sql.param(wonOrders)}::text[]) AS v(id, sort_order) WHERE nodes.id = v.id`);
        }
        return applied();
      }
      case 'group.create': {
        const p = payload as Payload<'group.create'>;
        const conv = convergeOrOwn(await one(tx.select().from(diagram_groups).where(eq(diagram_groups.id, p.id)).limit(1)), 'group', p.id);
        if (conv) return conv;
        const ownDiagram = ownershipReject('diagram', p.diagram_id, await loadNodeRow(tx, p.diagram_id), userId);
        if (ownDiagram) return ownDiagram;
        await tx.insert(diagram_groups).values({ id: p.id, user_id: userId, diagram_id: p.diagram_id, label: p.label, color: p.color ?? null, ...born });
        return applied();
      }
      case 'group.update': {
        const p = payload as Payload<'group.update'>;
        const own = ownershipReject('group', p.id, await one(tx.select().from(diagram_groups).where(eq(diagram_groups.id, p.id)).limit(1)), userId);
        if (own) return own;
        const candidate: Record<string, unknown> = {};
        if (p.label !== undefined) candidate['label'] = p.label;
        if ('color' in p) candidate['color'] = p.color ?? null;
        const win = await lwwFields(tx, hlc, userId, 'diagram_groups', p.id, candidate);
        if (Object.keys(win).length > 0) await tx.update(diagram_groups).set({ ...win, ...sys }).where(eq(diagram_groups.id, p.id));
        return applied();
      }
      case 'group.delete': {
        const p = payload as Payload<'group.delete'>;
        const own = ownershipReject('group', p.id, await one(tx.select().from(diagram_groups).where(eq(diagram_groups.id, p.id)).limit(1)), userId);
        if (own) return own;
        await tx.update(diagram_groups).set({ deleted_at: now, ...sys }).where(eq(diagram_groups.id, p.id));
        return applied();
      }

      // --- review inbox (§7.13) ---------------------------------------------
      case 'review.resolve':
      case 'review.dismiss': {
        // Close a durable review item. Server-owned trust fields (status is one)
        // are assigned here, not by the client; the client only names WHICH item
        // and HOW (resolve vs dismiss) via the verb.
        const p = payload as Payload<'review.resolve'>;
        const item = await one(tx.select().from(sync_review_items).where(eq(sync_review_items.id, p.id)).limit(1));
        const own = ownershipReject('review item', p.id, item, userId);
        if (own) return own;
        const status = name === 'review.resolve' ? ('resolved' as const) : ('dismissed' as const);
        // §7.10 HLC-LWW on the terminal status so a concurrent resolve/dismiss on
        // two devices converges deterministically (later HLC wins); resolved_at
        // records the close time.
        const win = await lwwFields(tx, hlc, userId, 'sync_review_items', p.id, { status });
        if (Object.keys(win).length > 0) {
          await tx.update(sync_review_items).set({ status, resolved_at: now, ...sys }).where(eq(sync_review_items.id, p.id));
        }
        return applied();
      }

      // --- settings ---------------------------------------------------------
      case 'settings.update': {
        const p = payload as Payload<'settings.update'>;
        // V-20: like timezone.change. An unknown zone makes every job that works out this account's day throw.
        if (p.timezone !== undefined && !isKnownTimezone(p.timezone)) return reject('E_INVALID_TIMEZONE', `"${p.timezone}" is not a timezone this server knows`);
        const candidate: Record<string, unknown> = {};
        if (p.day_reset_hour !== undefined) candidate['day_reset_hour'] = p.day_reset_hour;
        if (p.timezone !== undefined) candidate['timezone'] = p.timezone;
        if (p.weather_location !== undefined) candidate['weather_location'] = p.weather_location;
        // EXPLICIT field list: a settings field missing here applies as a silent
        // no-op — the command succeeds and nothing changes (Annex L).
        if (p.journal_day_log !== undefined) candidate['journal_day_log'] = p.journal_day_log;
        if (p.timezone_follow_device !== undefined) candidate['timezone_follow_device'] = p.timezone_follow_device;
        if (p.reserved_hours !== undefined) candidate['reserved_hours'] = p.reserved_hours;
        if (p.focus_factor_enabled !== undefined) candidate['focus_factor_enabled'] = p.focus_factor_enabled;
        const win = await lwwFields(tx, hlc, userId, 'user_settings', userId, candidate);
        if (Object.keys(win).length === 0) return applied(); // every field lost LWW
        await tx
          .insert(user_settings)
          .values({ user_id: userId, updated_at: now, ...(win as Record<string, unknown>) } as typeof user_settings.$inferInsert)
          .onConflictDoUpdate({ target: user_settings.user_id, set: { updated_at: now, ...win } });
        return applied();
      }
    }
  }

  /** Log a command rejected outside a transaction. False when it was logged before (the same command in another upload): that answer stands. */
  async function logRejection(userId: string, deviceId: string, cmd: Cmd, rejectReason: string): Promise<boolean> {
    const res = await db
      .insert(command_log)
      .values({
        id: cmd.id,
        user_id: userId,
        name: cmd.name,
        payload: rejectedPayload(cmd.payload) as never,
        device_id: deviceId,
        hlc: cmd.hlc,
        command_version: cmd.command_version ?? 1,
        // absent schema_version records as 0 (below-floor), matching the §7.11 gate.
        schema_version: cmd.schema_version ?? 0,
        client_version: cmd.client_version ?? null,
        depends_on: cmd.depends_on ? [...cmd.depends_on] : [],
        result: 'rejected',
        reject_reason: rejectReason,
      })
      .onConflictDoNothing();
    return (res.count ?? 0) > 0;
  }

  /** Create a durable review item for a rejection (§7.13); returns its id. */
  async function createReviewItem(userId: string, cmd: Cmd, code: string, reason: string): Promise<string> {
    const id = randomUUID();
    const at = nowIso();
    const { item_type, severity } = reviewItemFor(code);
    await db.insert(sync_review_items).values({
      id,
      user_id: userId,
      command_id: cmd.id,
      item_type,
      severity,
      title: `${cmd.name} rejected (${code})`,
      detail: { reject_code: code, reason, ...(cmd.depends_on ? { depends_on: [...cmd.depends_on] } : {}) },
      status: 'open',
      created_at: at,
      updated_at: at,
      hlc: cmd.hlc,
      schema_version: ROW_SCHEMA_VERSION,
      source_kind: 'system',
      created_by_command_id: cmd.id,
      last_modified_by_command_id: cmd.id,
    });
    return id;
  }

  /**
   * §7.2e causal check, run in HLC order. A command whose `depends_on` lists a
   * command rejected in this batch (or previously, for this user) is
   * `dependency_rejected`. A dependency is satisfied only if it already applied
   * (earlier in this batch, or a prior applied/noop command of THIS user). Any
   * other id — unknown to the server, belonging to another user, a self-
   * reference, or in this batch but not yet applied (out of HLC order) — is
   * `unknown_target`. The lookup is user-scoped so depends_on cannot probe
   * another user's command ids.
   */
  async function causalReject(userId: string, cmd: Cmd, rejectedInBatch: ReadonlySet<string>, appliedInBatch: ReadonlySet<string>): Promise<HandlerRejected | null> {
    const deps = cmd.depends_on ?? [];
    let earlier: ReadonlyMap<string, string> | undefined; // read once, when a dependency outside this batch first comes up
    for (const dep of deps) {
      if (rejectedInBatch.has(dep)) return reject('E_DEPENDENCY_REJECTED', `depends on ${dep}, which was rejected`);
      if (appliedInBatch.has(dep)) continue; // satisfied earlier in this batch
      earlier ??= new Map(
        (
          await db
            .select({ id: command_log.id, result: command_log.result })
            .from(command_log)
            .where(and(anyId(command_log.id, deps), eq(command_log.user_id, userId)))
        ).map((r) => [r.id, r.result]),
      );
      const prior = earlier.get(dep.toLowerCase());
      if (prior === 'rejected') return reject('E_DEPENDENCY_REJECTED', `depends on ${dep}, which was rejected`);
      if (prior === undefined) return reject('E_UNKNOWN_TARGET', `depends on ${dep}, which is unknown or not yet applied`);
      // applied/noop — satisfied
    }
    return null;
  }

  /** The command_log rows of these commands, by (lowercase) id: whichever account they belong to. */
  async function readLogged(ids: readonly string[]): Promise<Map<string, Logged>> {
    const rows = await db
      .select({ id: command_log.id, user_id: command_log.user_id, result: command_log.result })
      .from(command_log)
      .where(anyId(command_log.id, ids));
    return new Map(rows.map((r) => [r.id, { user_id: r.user_id, result: r.result }]));
  }

  /** The answer to a command that was already logged: what the first run returned, never a second run. */
  function answerLogged(userId: string, cmd: Cmd, prior: Logged): CommandOutcome {
    if (prior.user_id !== userId) {
      return { id: cmd.id, result: 'rejected', reject_code: 'E_DUPLICATE', reject_reason: 'the command id is taken' };
    }
    return { id: cmd.id, result: 'noop', original_result: prior.result === 'applied' ? 'applied' : 'rejected' };
  }

  async function handleCommand(
    userId: string,
    deviceId: string,
    cmd: Cmd,
    rejectedInBatch: ReadonlySet<string>,
    appliedInBatch: ReadonlySet<string>,
    batchCtx: BatchContext,
    logged: Map<string, Logged>,
  ): Promise<CommandOutcome> {
    const key = cmd.id.toLowerCase();
    const prior = logged.get(key);
    if (prior) return answerLogged(userId, cmd, prior);
    /** `logged` was read when the batch began; the log itself says when the same command came in with another upload since. */
    const loggedSince = async (): Promise<CommandOutcome | null> => {
      const since = (await readLogged([cmd.id])).get(key);
      if (!since) return null;
      logged.set(key, since);
      return answerLogged(userId, cmd, since);
    };
    /** Reject outside the command's transaction (it was never opened, or it rolled back). */
    const rejectLogged = async (code: string, reason: string, logReason = reason): Promise<CommandOutcome> => {
      if (!(await logRejection(userId, deviceId, cmd, `${code}: ${logReason}`))) {
        const answered = await loggedSince();
        if (answered) return answered;
      }
      logged.set(key, { user_id: userId, result: 'rejected' });
      return { id: cmd.id, result: 'rejected', reject_code: code, reject_reason: reason };
    };

    // §7.11 schema floor: a client below the floor is rejected, never guessed. An
    // ABSENT schema_version is treated as below-floor (0) — a client that omits it
    // can't be trusted to be at the current row shape (S4-F1). Safe because clients
    // have emitted schema_version since R6 (D7: client-first, this rejection second).
    const clientSchemaVersion = cmd.schema_version ?? 0;
    if (isClientTooOld(clientSchemaVersion, MIN_CLIENT_SCHEMA_VERSION)) {
      const reason =
        cmd.schema_version === undefined
          ? `client sent no schema_version (required; floor is ${MIN_CLIENT_SCHEMA_VERSION})`
          : `client schema_version ${cmd.schema_version} is below the floor ${MIN_CLIENT_SCHEMA_VERSION}`;
      return rejectLogged('E_CLIENT_TOO_OLD', reason);
    }

    // §7.2e causal dependency / unknown-target gate.
    const causal = await causalReject(userId, cmd, rejectedInBatch, appliedInBatch);
    if (causal) return rejectLogged(causal.code, causal.reason);

    if (!isCommandName(cmd.name)) return rejectLogged('E_UNKNOWN_COMMAND', `unknown command "${cmd.name}"`, 'unknown command');
    // §7.2c: strip server-owned trust fields BEFORE validation — a client that
    // supplies user_id/provenance/hlc/schema_version is not rejected; the values
    // are dropped and the server assigns its own.
    const parsed = COMMAND_SCHEMAS[cmd.name].safeParse(stripTrustFields(cmd.payload));
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return rejectLogged('E_PARSE', first ? `${first.path.join('.') || 'payload'}: ${first.message}` : 'invalid payload');
    }

    try {
      const { out, effects: appliedEffects } = await db.transaction(async (tx) => {
        // §7.2f effect summary the handler + automation accumulate (S4-F3).
        const effects: EffectSummary[] = [];
        const result = await runHandler(cmd.name as CommandName, tx, userId, deviceId, cmd.id, cmd.hlc, parsed.data, batchCtx, effects);
        // §10.1: run automation to fixpoint in the SAME txn (authoritative).
        if (result.status === 'applied' && result.backstop) await runAutomationInTx(tx, result.backstop, cmd.id, cmd.hlc, effects);
        await tx.insert(command_log).values({
          id: cmd.id,
          user_id: userId,
          name: cmd.name,
          // what was read out of the payload, not what else came with it (V-07)
          payload: (result.status === 'applied' ? parsed.data : rejectedPayload(parsed.data)) as never,
          device_id: deviceId,
          hlc: cmd.hlc,
          command_version: cmd.command_version ?? 1,
          // a command that reaches the txn passed the floor, so schema_version is
          // present; 0 is the below-floor sentinel that never gets here.
          schema_version: cmd.schema_version ?? 0,
          client_version: cmd.client_version ?? null,
          depends_on: cmd.depends_on ? [...cmd.depends_on] : [],
          // §7.2f (S4-F3): the compact per-command effect summary. Empty on a
          // rejection (the handler returned before writing).
          effects: (result.status === 'applied' ? effects : []) as never,
          result: result.status === 'applied' ? 'applied' : 'rejected',
          reject_reason: result.status === 'rejected' ? `${result.code}: ${result.reason}` : null,
        });
        return { out: result, effects };
      });
      logged.set(key, { user_id: userId, result: out.status });
      if (out.status === 'applied') {
        // S4-F2: this command committed — drop the cached context artifacts that
        // depend on the tables it wrote so the next command in the batch reloads
        // fresh (unlisted command → invalidate all, the safe default).
        batchCtx.invalidate(CONTEXT_WRITES[cmd.name as CommandName] ?? CONTEXT_TABLES);
        if (out.backstop && options.enqueueBackstop) await options.enqueueBackstop(out.backstop);
        // §7.2b: the provenance id stamped on every created/updated row == the
        // command id, so the optimistic overlay reconciles without identity churn.
        // D5: the authoritative {table,row_id,op} effects ride the ack so a client
        // whose optimistic row id diverged (two devices, same new day) can rewrite
        // its overlay to the server's id and reconcile instead of ghosting.
        return {
          id: cmd.id,
          result: 'applied' as const,
          created_by_command_id: cmd.id,
          ...(appliedEffects.length
            ? { effects: appliedEffects.map((e) => ({ table: e.table, row_id: e.row_id, op: e.op })) }
            : {}),
        };
      }
      return { id: cmd.id, result: 'rejected', reject_code: out.code, reject_reason: out.reason };
    } catch (error) {
      if (isUniqueViolation(error)) {
        const answered = await loggedSince();
        if (answered) return answered;
      }
      // Transient infra (connection / serialization / deadlock) → rethrow so the
      // upload 500s and the client keeps the command pending for retry.
      if (isRetryableError(error)) throw error;
      // S4-F8: a poison command (a data/logic error) must NOT 500 the whole batch
      // and wedge the device's queue. Its txn already rolled back (no partial
      // effects); reject it E_INTERNAL + a linked review item (created by the
      // caller) and let the batch continue. The real cause is logged server-side;
      // the client sees only a generic reason (no internal-error leak).
      const detail = errorSummary(error);
      return rejectLogged('E_INTERNAL', 'internal error applying the command', detail);
    }
  }

  return {
    async handleUpload(userId, body): Promise<UploadResponse> {
      const parsed = uploadRequestSchema.safeParse(body);
      if (!parsed.success) return { kind: 'parse_error', issues: parsed.error.issues };
      const { device_id, commands } = storable(parsed.data);

      const perVerb = new Map<string, number>();
      let unknown = 0;
      for (const { name } of commands) {
        if (isCommandName(name)) perVerb.set(name, (perVerb.get(name) ?? 0) + 1);
        else unknown += 1;
      }
      // Every budget the batch draws on, asked for at once: a 429 takes nothing from any.
      const budgets = new Map<string, ConsumeEntry>([...perVerb].map(([verb, count]) => [verb, { key: `${userId}:${verb}`, count }]));
      // (a batch with more than the limit counts as the limit: refused outright, a client
      // newer than this server would send the same batch again forever)
      if (unknown > 0) budgets.set('(unknown)', { key: `${userId}:__unknown__`, count: Math.min(unknown, UNKNOWN_VERB_LIMIT), limit: UNKNOWN_VERB_LIMIT });
      budgets.set('(all)', { key: `${userId}:__all__`, count: commands.length, limit: Math.max(limiter.limit * ALL_VERBS_FACTOR, MIN_ALL_VERBS_LIMIT) });
      const budget = limiter.consumeAll([...budgets.values()]);
      if (!budget.allowed) {
        const verb = [...budgets].find(([, entry]) => entry.key === budget.key)?.[0] ?? '(all)';
        return { kind: 'rate_limited', verb, retryAfterSeconds: budget.retryAfterSeconds };
      }

      // §7.2e: apply in HLC order per device (commands carry a monotonic HLC).
      const ordered = [...commands].sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0));
      const rejectedInBatch = new Set<string>();
      const appliedInBatch = new Set<string>();
      const byId = new Map<string, CommandOutcome>();
      // One context cache for the whole batch (S4-F2); the baseline uses a fresh,
      // whole-account one per command (no cross-command reuse).
      const batchCtx = new BatchContext();
      // the commands of this batch that ran before, read once and kept up as it goes
      const logged = await readLogged(ordered.map((c) => c.id));
      for (const cmd of ordered) {
        const outcome = await handleCommand(userId, device_id, cmd, rejectedInBatch, appliedInBatch, options.disableBatchCache ? new BatchContext(true) : batchCtx, logged);
        if (outcome.result === 'rejected') {
          rejectedInBatch.add(cmd.id);
          // §7.13: every server rejection produces a durable review item.
          if (!options.quietRejections) outcome.review_item_ids = [await createReviewItem(userId, cmd, outcome.reject_code ?? 'E_INTERNAL', outcome.reject_reason ?? '')];
        } else if (outcome.result === 'applied') {
          appliedInBatch.add(cmd.id);
        }
        byId.set(cmd.id, outcome);
      }
      // respond in request order (clients match by id; keep it deterministic).
      return { kind: 'ok', results: commands.map((c) => byId.get(c.id)!) };
    },
  };
}

/**
 * A time_entries row's instants as ISO strings for the core checks: Postgres
 * hands them back as "YYYY-MM-DD HH:MM:SS+00", which does not compare with an
 * ISO payload.
 */
function normEntry(e: {
  started_at: unknown;
  ended_at: unknown;
  original_started_at?: unknown;
  original_ended_at?: unknown;
  deleted_at: unknown;
}): {
  started_at: string;
  ended_at: string | null;
  original_started_at: string | null;
  original_ended_at: string | null;
  deleted_at: string | null;
} {
  const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());
  return {
    started_at: iso(e.started_at)!,
    ended_at: iso(e.ended_at),
    original_started_at: iso(e.original_started_at),
    original_ended_at: iso(e.original_ended_at),
    deleted_at: iso(e.deleted_at),
  };
}
