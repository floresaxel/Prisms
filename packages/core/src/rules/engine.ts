/**
 * Rules engine (§9) — pure transactional output: returns the rows to write;
 * the server automation backstop commits them atomically in Postgres (§9.1,
 * R4).
 *
 * Determinism (§2.7, §9.4): output ids are UUIDv5 over
 * `rule_id:trigger_node_id:slot`, timestamps derive from the triggering
 * fact (completed_at for task_completed, created_at for task_created),
 * rules evaluate in id order and slots ascending — duplicate server backstop
 * runs for the same trigger produce byte-identical rows.
 *
 * Fixpoint: spawned tasks are `task_created` events for the next wave, up to
 * MAX_DEPTH cascade levels; deeper matches set `depthLimited` and stop.
 * Replay safety: outputs whose rows already exist (same UUIDv5 id, or the
 * same dependency pair) are skipped — re-running a trigger is a no-op, and
 * partially-synced outputs are completed rather than duplicated.
 *
 * Size (V-06): depth alone bounds nothing much, since each task a rule makes can set
 * off a rule that makes twenty more. One trigger makes at most MAX_TOTAL_SPAWNED_NODES
 * tasks in all, and past that the run stops where it is (`limitReached`).
 */
import type { AutomationRule, Edge, Node } from '../domain/entities';
import { MAX_DESCRIPTION_LENGTH, MAX_TITLE_LENGTH, SYNC_ROW_DEFAULTS } from '../domain/entities';
import { uuidV5 } from '../domain/ids';
import type { IsoDateTime, Uuid } from '../domain/primitives';
import { findEdgeBetween } from '../graph/dag';
import { sortOrdersBetween } from '../graph/order';
import { buildFactContext, type FactContext, type FactRows } from '../status/context';
import { evalParsedPredicate, parsePredicate, type PredicateNode } from '../status/predicate';
import { isoToEpochMillis } from '../time/instant';

import {
  automationActionsSchema,
  interpolate,
  resolveTriggerDate,
  TEMPLATE_VERSION,
  type AutomationAction,
} from './actions';

export const MAX_DEPTH = 5;
/**
 * V-06: the most tasks, and the most dependencies, one trigger may make over the whole
 * cascade. Tasks found already there count as well: they are this trigger's output from
 * an earlier run, and a re-run must stop where that one did rather than go on from there.
 */
export const MAX_TOTAL_SPAWNED_NODES = 100;
export const MAX_TOTAL_SPAWNED_EDGES = 100;

export interface TriggerEvent {
  kind: 'task_completed' | 'task_created';
  node: Node;
}

export interface RulesEngineInput {
  trigger: TriggerEvent;
  rules: readonly AutomationRule[];
  /** The local fact set — spawned rows are layered on top per wave. */
  rows: FactRows;
}

/** Per-spawned-row attribution (§7.8 provenance: which rule + slot produced it). */
export interface SpawnProvenance {
  /** The spawned node or edge id. */
  id: Uuid;
  rule_id: Uuid;
  slot: number;
  /** §10.2: the rule's data-version at spawn time (`automation_rules.rule_version`). */
  rule_version: number;
  /** §10.2: the code-level action-template version (`TEMPLATE_VERSION`). */
  template_version: number;
}

export interface RulesEngineOutput {
  nodes: Node[];
  edges: Edge[];
  /** Rule ids that fired, in execution order (audit/debug). */
  firedRuleIds: Uuid[];
  /** True when a cascade reached MAX_DEPTH and was cut off. */
  depthLimited: boolean;
  /** True when the run stopped at MAX_TOTAL_SPAWNED_NODES or MAX_TOTAL_SPAWNED_EDGES (V-06). */
  limitReached: boolean;
  /** Attribution for each spawned node/edge id → its producing rule + slot (§7.8). */
  provenance: SpawnProvenance[];
  /**
   * Would-be nodes whose deterministic id already exists (replays). NOT inserted;
   * the §10.2 backstop compares their content against the existing row to detect
   * rule/template version drift.
   */
  replayedNodes: Node[];
}

/** §9.4: spawned.id = uuidv5(PRISMS_NS, rule_id + ':' + trigger_node_id + ':' + slot). */
export function spawnedTaskId(ruleId: Uuid, triggerNodeId: Uuid, slot: number): Uuid {
  return uuidV5(`${ruleId}:${triggerNodeId}:${slot}`);
}

/** Deterministic id for the edge a slot's `edge_from_slot` produces. */
export function spawnedEdgeId(ruleId: Uuid, triggerNodeId: Uuid, slot: number): Uuid {
  return uuidV5(`${ruleId}:${triggerNodeId}:${slot}:edge`);
}

/**
 * §10.2 (V6) canonical content of a spawned NODE — the template-determined
 * fields only (NOT id/provenance/hlc/timestamps). UUIDv5 guarantees the same id
 * across devices, not the same content; the backstop compares this to detect
 * rule/template version drift. Fixed key order ⇒ a stable, comparable string.
 */
export function spawnedNodeContent(
  n: Pick<Node, 'node_type' | 'title' | 'description' | 'parent_id' | 'due_date' | 'estimate_minutes' | 'habit_id'>,
): string {
  return JSON.stringify({
    node_type: n.node_type,
    title: n.title,
    description: n.description,
    parent_id: n.parent_id,
    due_date: n.due_date,
    estimate_minutes: n.estimate_minutes,
    habit_id: n.habit_id,
  });
}

/** §10.2 canonical content of a spawned EDGE (the `edge_from_slot` fields). */
export function spawnedEdgeContent(
  e: Pick<Edge, 'predecessor_id' | 'successor_id' | 'edge_type' | 'lag_minutes'>,
): string {
  return JSON.stringify({
    predecessor_id: e.predecessor_id,
    successor_id: e.successor_id,
    edge_type: e.edge_type,
    lag_minutes: e.lag_minutes,
  });
}

/** The instant every §9.3 computation on this trigger reads (never the wall clock). */
function triggerInstantIso(trigger: TriggerEvent): IsoDateTime {
  if (trigger.kind === 'task_completed' && trigger.node.completed_at !== null) {
    return trigger.node.completed_at;
  }
  return trigger.node.created_at;
}

/** An enabled rule, its conditions read once and its actions when it first fires. */
interface ReadyRule {
  readonly rule: AutomationRule;
  readonly conditions: PredicateNode | null;
  /** By slot; null = malformed (the rule is skipped); undefined = not read yet. */
  actions: readonly AutomationAction[] | null | undefined;
}

function actionsOf(ready: ReadyRule): readonly AutomationAction[] | null {
  if (ready.actions === undefined) {
    const parsed = automationActionsSchema.safeParse(ready.rule.actions);
    ready.actions = parsed.success ? [...parsed.data].sort((a, b) => a.slot - b.slot) : null;
  }
  return ready.actions;
}

/**
 * A FactContext that indexes its rows when it is first asked something. Most rules
 * look at the triggering task alone and most triggers fire nothing, so on most
 * check-offs the whole account's rows need no indexing at all.
 */
function contextWhenAsked(rows: () => FactRows): FactContext {
  let built: FactContext | null = null;
  const ctx = (): FactContext => (built ??= buildFactContext(rows()));
  return {
    get tree() { return ctx().tree; },
    get edgeIndex() { return ctx().edgeIndex; },
    get dayResetHour() { return ctx().dayResetHour; },
    get timezone() { return ctx().timezone; },
    node: (id) => ctx().node(id),
    openEntryFor: (id) => ctx().openEntryFor(id),
    hasAnyEntry: (id) => ctx().hasAnyEntry(id),
    earliestEntryStart: (id) => ctx().earliestEntryStart(id),
    hasCommittedBlockAtOrAfter: (id, now) => ctx().hasCommittedBlockAtOrAfter(id, now),
    inActiveSprint: (id, now) => ctx().inActiveSprint(id, now),
    enabledBlockerRules: () => ctx().enabledBlockerRules(),
    weatherFact: (key) => ctx().weatherFact(key),
    today: (now) => ctx().today(now),
  };
}

export function runAutomations(input: RulesEngineInput): RulesEngineOutput {
  const enabledRules = input.rules
    .filter((rule) => rule.deleted_at === null && rule.enabled)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((rule): ReadyRule => ({ rule, conditions: parsePredicate(rule.conditions), actions: undefined }));
  /** The rules a wave's events can set off: a wave none of them listens to ends the run. */
  const listening = (events: readonly TriggerEvent[]): boolean =>
    events.some((event) => enabledRules.some(({ rule }) => rule.trigger === event.kind));

  const spawnedNodes: Node[] = [];
  const spawnedEdges: Edge[] = [];
  const spawnedById = new Map<Uuid, Node>();
  const spawnedPairs = new Set<string>();
  /** Base rows + everything spawned up to now (and nothing spawned later, whenever it is asked). */
  const contextNow = (): FactContext => {
    const nodeCount = spawnedNodes.length;
    const edgeCount = spawnedEdges.length;
    return contextWhenAsked(() => ({
      ...input.rows,
      nodes: [...input.rows.nodes, ...spawnedNodes.slice(0, nodeCount)],
      edges: [...(input.rows.edges ?? []), ...spawnedEdges.slice(0, edgeCount)],
    }));
  };
  const firedRuleIds: Uuid[] = [];
  const spawnedProvenance: SpawnProvenance[] = [];
  const replayedNodes: Node[] = [];

  let queue: TriggerEvent[] = [input.trigger];
  let wave = 1;
  let limitReached = false;

  cascade: while (listening(queue) && wave <= MAX_DEPTH) {
    // Context for this wave: base rows + everything spawned so far.
    const ctx = contextNow();
    const nextQueue: TriggerEvent[] = [];

    for (const trigger of queue) {
      const baseIso = triggerInstantIso(trigger);
      const baseInstant = isoToEpochMillis(baseIso);

      for (const ready of enabledRules) {
        const { rule } = ready;
        if (rule.trigger !== trigger.kind) continue;
        // Unknown (offline-unverifiable) conditions do not fire — spawning is
        // the conservative direction here, unlike blockers (§9.2).
        if (evalParsedPredicate(ready.conditions, trigger.node, ctx, baseInstant) !== 'true') {
          continue;
        }
        const actions = actionsOf(ready);
        if (actions === null) continue; // malformed stored rule: skip deterministically

        const slotOrders = sortOrdersBetween(null, null, actions.length);
        const nodeIdBySlot = new Map<number, Uuid>();
        let fired = false;

        for (const [index, action] of actions.entries()) {
          if (spawnedNodes.length + replayedNodes.length >= MAX_TOTAL_SPAWNED_NODES || spawnedEdges.length >= MAX_TOTAL_SPAWNED_EDGES) {
            limitReached = true;
            if (fired) firedRuleIds.push(rule.id);
            break cascade;
          }
          const id = spawnedTaskId(rule.id, trigger.node.id, action.slot);
          nodeIdBySlot.set(action.slot, id);

          // Build the would-be node regardless of existence, so the §10.2 backstop
          // can compare CONTENT even when the deterministic id already exists.
          const template = action.template;
          const parentMode = template.parent ?? 'same_as_trigger';
          const node: Node = {
            id,
            user_id: trigger.node.user_id,
            created_at: baseIso,
            updated_at: baseIso,
            deleted_at: null,
            ...SYNC_ROW_DEFAULTS,
            parent_id:
              parentMode === 'same_as_trigger' ? trigger.node.parent_id : parentMode,
            node_type: 'task',
            title: interpolate(template.title, trigger.node, MAX_TITLE_LENGTH),
            description:
              template.description === undefined
                ? ''
                : interpolate(template.description, trigger.node, MAX_DESCRIPTION_LENGTH),
            sort_order: slotOrders[index]!,
            start_date: null,
            due_date:
              template.due === undefined
                ? null
                : resolveTriggerDate(template.due, trigger.node, ctx),
            estimate_minutes: template.estimate_minutes ?? null,
            completed_at: null,
            completion_disposition: null,
            completed_in_block_id: null,
            habit_id:
              parentMode === 'same_as_trigger' ? trigger.node.habit_id : null,
            attributes: {},
            ref_number: null, // the database numbers it on insert
            template_id: null,
            template_number: null,
          };
          spawnedProvenance.push({ id, rule_id: rule.id, slot: action.slot, rule_version: rule.rule_version, template_version: TEMPLATE_VERSION });

          const existing = ctx.node(id) ?? spawnedById.get(id);
          if (existing !== undefined) {
            // Replay: the row is already there. Record the would-be content for
            // §10.2 drift detection, but cascade through the REAL existing node so
            // a re-run completes partially-synced descendants (all dedupe).
            replayedNodes.push(node);
            nextQueue.push({ kind: 'task_created', node: existing });
          } else {
            spawnedNodes.push(node);
            spawnedById.set(id, node);
            fired = true;
            nextQueue.push({ kind: 'task_created', node });
          }

          const fromSlot = action.template.edge_from_slot;
          if (fromSlot !== undefined) {
            const predecessorId = nodeIdBySlot.get(fromSlot) ??
              spawnedTaskId(rule.id, trigger.node.id, fromSlot);
            const successorId = id;
            const edgeExists =
              spawnedPairs.has(`${predecessorId}>${successorId}`) ||
              findEdgeBetween(ctx.edgeIndex, predecessorId, successorId) !== undefined;
            if (!edgeExists) {
              const edgeId = spawnedEdgeId(rule.id, trigger.node.id, action.slot);
              spawnedEdges.push({
                id: edgeId,
                user_id: trigger.node.user_id,
                created_at: baseIso,
                updated_at: baseIso,
                deleted_at: null,
                ...SYNC_ROW_DEFAULTS,
                predecessor_id: predecessorId,
                successor_id: successorId,
                edge_type: action.template.edge_type ?? 'FS',
                lag_minutes: action.template.lag_minutes ?? 0,
              });
              spawnedPairs.add(`${predecessorId}>${successorId}`);
              spawnedProvenance.push({ id: edgeId, rule_id: rule.id, slot: action.slot, rule_version: rule.rule_version, template_version: TEMPLATE_VERSION });
              fired = true;
            }
          }
        }

        if (fired) firedRuleIds.push(rule.id);
      }
    }

    queue = nextQueue;
    wave += 1;
  }

  // Triggers left after MAX_DEPTH waves were not executed. The flag is set
  // only when one of them would actually have fired a rule (precise, no
  // false alarm when the cascade merely *ended* on the last allowed wave).
  let depthLimited = false;
  if (!limitReached && listening(queue)) {
    const ctx = contextNow();
    depthLimited = queue.some((trigger) =>
      enabledRules.some(
        ({ rule, conditions }) =>
          rule.trigger === trigger.kind &&
          evalParsedPredicate(
            conditions,
            trigger.node,
            ctx,
            isoToEpochMillis(triggerInstantIso(trigger)),
          ) === 'true',
      ),
    );
  }

  return { nodes: spawnedNodes, edges: spawnedEdges, firedRuleIds, depthLimited, limitReached, provenance: spawnedProvenance, replayedNodes };
}
