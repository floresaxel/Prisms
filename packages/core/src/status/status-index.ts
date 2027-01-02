/**
 * Incremental, fact-keyed `StatusIndex` (1.3 §7.12). The pure `statusOf`/
 * `taskStatus` stays the canonical reference; this index maintains the SAME
 * derived value per task node WITHOUT a full table scan per command.
 *
 * `apply(effects)` ingests the minimal effects of a command (the overlay /
 * server effect summary) and recomputes status only for the affected nodes and
 * their dependency neighbours — never unrelated nodes. Correctness is pinned by
 * a property test: rebuilding from scratch equals the incrementally maintained
 * value over any effect stream.
 *
 * Reverse-dependency model (which fact change invalidates which task's status):
 *  - a node's `completed_at`      → itself + its edge successors (FS/SS gates);
 *  - a node's time entries        → itself (ongoing/SS) + its successors;
 *  - an edge insert/delete        → the successor (its incoming set changed);
 *  - a committed schedule block    → its task (scheduled);
 *  - a sprint membership          → the node + its descendants (sprint is
 *                                   inherited from ancestors);
 *  - a sprint's dates             → its members + their descendants;
 *  - `parent_id` (move)           → the node + its descendants (ancestor set);
 *  - blocker rules                → all tasks (rules can match broadly, rare);
 *  - weather facts                → all tasks IF a blocker rule reads weather;
 *  - `project.phase` blockers     → execution-fact changes fan out to all tasks
 *                                   (phase aggregates a project's whole subtree).
 *
 * `now` is fixed at construction (the per-`now` tick is the read-path concern,
 * M11/M12); fact effects drive `apply`.
 */
import type { BlockerRule, Edge, ExternalFact, Node, ScheduleBlock, Sprint, SprintMembership, TimeEntry } from '../domain/entities';
import { blockTaskIds, readFocusTasks, readPlace, SYNC_ROW_DEFAULTS } from '../domain/entities';
import type { Uuid } from '../domain/primitives';
import { compareSiblings, descendantsOf, findAncestor, type TreeIndex } from '../graph/tree';
import { outgoingEdges, type EdgeIndex } from '../graph/dag';
import { trackRevision } from '../graph/revision';
import { bucketDate } from '../time/bucket';
import { isoToEpochMillis, type Instant } from '../time/instant';

import { DEFAULT_DAY_RESET_HOUR, DEFAULT_TIMEZONE, type FactContext, type FactRows } from './context';
import { evaluateRoadmapMilestones, readRoadmapMilestones } from './milestones';
import { blockerScopeSchema, referencesExternalFacts } from './predicate';
import { taskStatus, type TaskStatus } from './status';

/** A row effect the index can apply (the OverlayEffect / server effect shape). */
export interface StatusEffect {
  readonly table: string;
  readonly op: 'insert' | 'update' | 'delete';
  readonly row_id: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface StatusApplyResult {
  /** Task nodes whose status VALUE changed. */
  readonly changed: Uuid[];
  /** Task nodes recomputed — the touch set (must stay local; instrumented). */
  readonly recomputed: Uuid[];
}

const str = (v: unknown): string | null => (v == null ? null : String(v));

/** Loose jsonb: overlay effects store JSON as TEXT; merged server rows arrive parsed. */
const looseJson = (v: unknown): Record<string, unknown> => {
  if (typeof v === 'string') {
    if (v.length === 0) return {};
    try {
      return JSON.parse(v) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return v == null ? {} : (v as Record<string, unknown>);
};

/**
 * §7.8: the convergence/provenance columns carried through the index, so nodes
 * exposed by `freshView()` still answer "why does this exist?" after a
 * mid-session apply (a sync-down insert or a provenance re-stamp). Only the
 * keys PRESENT in the effect are coerced — partial overlay patches leave the
 * row's existing values (or `SYNC_ROW_DEFAULTS`) intact.
 */
function syncNodeFields(f: Readonly<Record<string, unknown>>, out: Record<string, unknown> = {}): Partial<Node> {
  if (f['hlc'] != null) out['hlc'] = String(f['hlc']);
  if (f['schema_version'] != null) out['schema_version'] = Number(f['schema_version']);
  if ('created_by_command_id' in f) out['created_by_command_id'] = str(f['created_by_command_id']);
  if ('last_modified_by_command_id' in f) out['last_modified_by_command_id'] = str(f['last_modified_by_command_id']);
  if (f['source_kind'] != null) out['source_kind'] = String(f['source_kind']);
  if ('source_id' in f) out['source_id'] = str(f['source_id']);
  if ('source_detail' in f) out['source_detail'] = looseJson(f['source_detail']);
  return out as Partial<Node>;
}

function toNode(id: Uuid, f: Readonly<Record<string, unknown>>): Node {
  return {
    ...SYNC_ROW_DEFAULTS,
    ...syncNodeFields(f),
    id,
    user_id: String(f['user_id'] ?? ''),
    parent_id: str(f['parent_id']),
    node_type: f['node_type'] as Node['node_type'],
    title: String(f['title'] ?? ''),
    description: String(f['description'] ?? ''),
    sort_order: String(f['sort_order'] ?? ''),
    start_date: str(f['start_date']),
    due_date: str(f['due_date']),
    estimate_minutes: f['estimate_minutes'] == null ? null : Number(f['estimate_minutes']),
    completed_at: str(f['completed_at']),
    completion_disposition: (f['completed_at'] == null ? null : (f['completion_disposition'] ?? 'completed')) as Node['completion_disposition'],
    completed_in_block_id: str(f['completed_in_block_id']),
    habit_id: str(f['habit_id']),
    ref_number: f['ref_number'] == null ? null : Number(f['ref_number']),
    template_id: str(f['template_id']),
    template_number: f['template_number'] == null ? null : Number(f['template_number']),
    attributes: (f['attributes'] == null ? {} : looseJson(f['attributes'])) as Node['attributes'],
    created_at: String(f['created_at'] ?? ''),
    updated_at: String(f['updated_at'] ?? ''),
    deleted_at: str(f['deleted_at']),
  };
}

export class StatusIndex {
  private readonly nodes = new Map<Uuid, Node>();
  private readonly childrenByParent = new Map<Uuid | null, Node[]>();
  // Sibling lists are maintained in insertion order for status derivation (which
  // is order-agnostic); `freshView()` lazily re-sorts only the lists changed
  // since the last view so the exposed tree matches `buildTreeIndex` order
  // (compareSiblings: sort_order, id) without an O(all) resort per change.
  private readonly dirtyChildLists = new Set<Uuid | null>();
  private readonly edgesById = new Map<Uuid, Edge>();
  private readonly incoming = new Map<Uuid, Edge[]>();
  private readonly outgoing = new Map<Uuid, Edge[]>();
  private readonly entries = new Map<Uuid, TimeEntry>();
  private readonly openByTask = new Map<Uuid, Map<Uuid, TimeEntry>>();
  private readonly entryCountByTask = new Map<Uuid, number>();
  // per-task entry starts (entryId → started_at ms) so `earliestEntryStart`
  // recomputes the SS/SF lag reference (§7.6) after a removal without a scan.
  private readonly entryStartsByTask = new Map<Uuid, Map<Uuid, Instant>>();
  private readonly blocks = new Map<Uuid, ScheduleBlock>();
  private readonly committedEndsByTask = new Map<Uuid, Map<Uuid, number>>();
  private readonly sprints = new Map<Uuid, Sprint>();
  private readonly memberships = new Map<Uuid, SprintMembership>();
  private readonly sprintIdsByNode = new Map<Uuid, Set<Uuid>>();
  private readonly membersBySprint = new Map<Uuid, Set<Uuid>>();
  // reference count per (node, sprint) pair so two memberships of the same pair
  // don't drop the link when only one is removed (mirrors the Set-of-rows rebuild).
  private readonly sprintPairCount = new Map<string, number>();
  private readonly blockerRules = new Map<Uuid, BlockerRule>();
  private readonly externalFacts = new Map<Uuid, ExternalFact>();
  private weatherByKey = new Map<string, ExternalFact>();
  private weatherBySegment = new Map<string, ExternalFact>();
  private enabledBlockers: BlockerRule[] = [];
  private usesProjectPhase = false;
  private usesWeather = false;
  private readonly roadmapIdsWithMilestones = new Set<Uuid>();
  // Instrumentation (S2-F5): `update` effects skipped because the row was not in
  // the index. Inserts are the ONLY unknown-row entry path — a stray update must
  // not fabricate a default-stuffed ghost row.
  private unknownUpdateSkips = 0;

  private dayResetHour: number;
  private timezone: string;
  private readonly now: Instant;
  // When false, the index maintains ONLY the fact/tree maps (the FactContext
  // view) and skips the per-node status pass — the read layer (§7.14) consumes
  // the view and derives status live with the screen's `now`, so it never reads
  // `statusByNode`. Default true keeps the standalone incremental-status behaviour.
  private readonly trackStatus: boolean;

  // When false (view-only mode only), `apply` keeps the maps up to date and does
  // not work out which tasks an effect reaches: `recomputed` comes back empty.
  private readonly reportTouched: boolean;
  // Answers kept about this index (roadmap gates, project phases) hold only until
  // it is next patched: every change they depend on counts here (graph/revision.ts).
  private readonly factsRevision = trackRevision(this.nodes);
  private readonly edgesRevision = trackRevision(this.outgoing);

  private readonly statusByNode = new Map<Uuid, TaskStatus>();
  private readonly tree: TreeIndex;
  private readonly edgeIndex: EdgeIndex;
  private readonly view: FactContext;

  constructor(
    rows: FactRows,
    now: Instant,
    settings?: { day_reset_hour?: number; timezone?: string },
    options?: { trackStatus?: boolean; reportTouched?: boolean },
  ) {
    this.now = now;
    this.trackStatus = options?.trackStatus ?? true;
    this.reportTouched = this.trackStatus || (options?.reportTouched ?? true);
    this.dayResetHour = settings?.day_reset_hour ?? rows.user_settings?.day_reset_hour ?? DEFAULT_DAY_RESET_HOUR;
    this.timezone = settings?.timezone ?? rows.user_settings?.timezone ?? DEFAULT_TIMEZONE;

    this.tree = { byId: this.nodes, childrenByParent: this.childrenByParent };
    this.edgeIndex = { byId: this.edgesById, incoming: this.incoming, outgoing: this.outgoing };
    // A FactContext that reads the live, incrementally-maintained maps.
    // dayResetHour/timezone are kept in sync on a settings.update (applyOne).
    this.view = {
      tree: this.tree,
      edgeIndex: this.edgeIndex,
      dayResetHour: this.dayResetHour,
      timezone: this.timezone,
      node: (id) => this.nodes.get(id),
      openEntryFor: (taskId) => this.openEntryFor(taskId),
      hasAnyEntry: (nodeId) => (this.entryCountByTask.get(nodeId) ?? 0) > 0,
      earliestEntryStart: (taskId) => this.earliestEntryStart(taskId),
      hasCommittedBlockAtOrAfter: (taskId, at) => {
        const ends = this.committedEndsByTask.get(taskId);
        if (!ends) return false;
        for (const e of ends.values()) if (e > at) return true;
        return false;
      },
      inActiveSprint: (nodeId, at) => this.inActiveSprint(nodeId, at),
      enabledBlockerRules: () => this.enabledBlockers,
      weatherFact: (key) => {
        if (this.weatherStale) this.refreshWeather();
        return this.weatherByKey.get(key) ?? this.weatherBySegment.get(key);
      },
      today: (at) => this.today(at),
    };

    this.build(rows);
  }

  /** Status of a task node, or undefined for a non-task / missing node. */
  statusOf(id: Uuid): TaskStatus | undefined {
    return this.statusByNode.get(id);
  }

  /** A read-only snapshot of every tracked task status. */
  allStatuses(): ReadonlyMap<Uuid, TaskStatus> {
    return this.statusByNode;
  }

  /** Instrumentation (S2-F5): count of unknown-row `update` effects ignored. */
  get skippedUnknownUpdates(): number {
    return this.unknownUpdateSkips;
  }

  // --- initial full build ----------------------------------------------------

  private build(rows: FactRows): void {
    // (a copy: the caller may go on changing its own rows, and tells of it through `apply`)
    for (const n of rows.nodes) if (n.deleted_at === null) this.addNode({ ...n });
    for (const e of rows.edges ?? []) if (e.deleted_at === null) this.addEdge(e);
    for (const t of rows.time_entries ?? []) if (t.deleted_at === null) this.addEntry(t);
    for (const b of rows.schedule_blocks ?? []) if (b.deleted_at === null) this.addBlock(b);
    for (const s of rows.sprints ?? []) if (s.deleted_at === null) this.sprints.set(s.id, s);
    for (const m of rows.sprint_memberships ?? []) if (m.deleted_at === null) this.addMembership(m);
    for (const r of rows.blocker_rules ?? []) if (r.deleted_at === null) this.blockerRules.set(r.id, r);
    for (const f of rows.external_facts ?? []) if (f.deleted_at === null) this.externalFacts.set(f.id, f);
    this.refreshBlockers();
    if (this.trackStatus) {
      for (const node of this.nodes.values()) {
        if (node.node_type === 'task') this.statusByNode.set(node.id, taskStatus(node, this.view, this.now));
      }
    }
  }

  /**
   * A FRESH FactContext identity wrapping the live, incrementally-maintained
   * maps (§7.14/S8-F1). The read layer calls this after `apply()` so React
   * consumers memoized on the context (or its `tree`/`edgeIndex`) re-run — while
   * the underlying maps were patched incrementally, NOT rebuilt.
   */
  freshView(): FactContext {
    // re-sort only sibling lists changed since the last view (drop-in tree order).
    if (this.dirtyChildLists.size > 0) this.factsRevision.n += 1;
    for (const parentId of this.dirtyChildLists) {
      this.childrenByParent.get(parentId)?.sort(compareSiblings);
    }
    this.dirtyChildLists.clear();
    return {
      ...this.view,
      tree: { byId: this.nodes, childrenByParent: this.childrenByParent },
      edgeIndex: { byId: this.edgesById, incoming: this.incoming, outgoing: this.outgoing },
    };
  }

  // --- derived-map maintenance ----------------------------------------------

  private addNode(node: Node): void {
    // a row given twice: the last one is the node, and it is in one list only (as buildTreeIndex has it)
    const before = this.nodes.get(node.id);
    if (before) this.removeChild(before.parent_id, before.id);
    this.factsRevision.n += 1;
    this.nodes.set(node.id, node);
    this.addChild(node);
    this.syncRoadmapMilestoneMembership(node);
  }

  private addChild(node: Node): void {
    const list = this.childrenByParent.get(node.parent_id);
    if (list) list.push(node);
    else this.childrenByParent.set(node.parent_id, [node]);
    this.dirtyChildLists.add(node.parent_id); // new sibling → re-sort on next view
  }

  private removeChild(parentId: Uuid | null, id: Uuid): void {
    const list = this.childrenByParent.get(parentId);
    if (!list) return;
    const i = list.findIndex((n) => n.id === id);
    if (i >= 0) list.splice(i, 1);
    if (list.length === 0) this.childrenByParent.delete(parentId);
  }

  private addEdge(edge: Edge): void {
    this.edgesRevision.n += 1;
    this.edgesById.set(edge.id, edge);
    (this.outgoing.get(edge.predecessor_id) ?? this.outgoing.set(edge.predecessor_id, []).get(edge.predecessor_id)!).push(edge);
    (this.incoming.get(edge.successor_id) ?? this.incoming.set(edge.successor_id, []).get(edge.successor_id)!).push(edge);
  }

  private removeEdge(id: Uuid): Edge | undefined {
    const edge = this.edgesById.get(id);
    if (!edge) return undefined;
    this.edgesRevision.n += 1;
    this.edgesById.delete(id);
    const out = this.outgoing.get(edge.predecessor_id);
    if (out) {
      const i = out.findIndex((e) => e.id === id);
      if (i >= 0) out.splice(i, 1);
    }
    const inc = this.incoming.get(edge.successor_id);
    if (inc) {
      const i = inc.findIndex((e) => e.id === id);
      if (i >= 0) inc.splice(i, 1);
    }
    return edge;
  }

  private addEntry(entry: TimeEntry): void {
    this.factsRevision.n += 1; // a running timer is part of a project's phase
    this.entries.set(entry.id, entry);
    this.entryCountByTask.set(entry.task_id, (this.entryCountByTask.get(entry.task_id) ?? 0) + 1);
    const starts = this.entryStartsByTask.get(entry.task_id) ?? new Map<Uuid, Instant>();
    starts.set(entry.id, isoToEpochMillis(entry.started_at));
    this.entryStartsByTask.set(entry.task_id, starts);
    if (entry.ended_at === null) {
      const open = this.openByTask.get(entry.task_id) ?? new Map<Uuid, TimeEntry>();
      open.set(entry.id, entry);
      this.openByTask.set(entry.task_id, open);
    }
  }

  private removeEntry(id: Uuid): TimeEntry | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.factsRevision.n += 1;
    this.entries.delete(id);
    const count = (this.entryCountByTask.get(entry.task_id) ?? 1) - 1;
    if (count <= 0) this.entryCountByTask.delete(entry.task_id);
    else this.entryCountByTask.set(entry.task_id, count);
    const starts = this.entryStartsByTask.get(entry.task_id);
    if (starts) {
      starts.delete(id);
      if (starts.size === 0) this.entryStartsByTask.delete(entry.task_id);
    }
    const open = this.openByTask.get(entry.task_id);
    if (open?.delete(id) && open.size === 0) this.openByTask.delete(entry.task_id);
    return entry;
  }

  /** Earliest `started_at` ms across a task's tracked entries (§7.6 SS/SF lag). */
  private earliestEntryStart(taskId: Uuid): Instant | undefined {
    const starts = this.entryStartsByTask.get(taskId);
    if (!starts || starts.size === 0) return undefined;
    let min: Instant | undefined;
    for (const ms of starts.values()) if (min === undefined || ms < min) min = ms;
    return min;
  }

  private openEntryFor(taskId: Uuid): TimeEntry | undefined {
    const open = this.openByTask.get(taskId);
    if (!open || open.size === 0) return undefined;
    let winner: TimeEntry | undefined;
    for (const e of open.values()) if (!winner || e.started_at > winner.started_at) winner = e;
    return winner;
  }

  private addBlock(block: ScheduleBlock): void {
    this.factsRevision.n += 1; // booked work is part of a project's phase
    this.blocks.set(block.id, block);
    if (block.status !== 'committed') return;
    for (const taskId of blockTaskIds(block)) {
      const ends = this.committedEndsByTask.get(taskId) ?? new Map<Uuid, number>();
      ends.set(block.id, isoToEpochMillis(block.ends_at));
      this.committedEndsByTask.set(taskId, ends);
    }
  }

  private removeBlock(id: Uuid): ScheduleBlock | undefined {
    const block = this.blocks.get(id);
    if (!block) return undefined;
    this.factsRevision.n += 1;
    this.blocks.delete(id);
    for (const taskId of blockTaskIds(block)) {
      const ends = this.committedEndsByTask.get(taskId);
      if (ends?.delete(id) && ends.size === 0) this.committedEndsByTask.delete(taskId);
    }
    return block;
  }

  private addMembership(m: SprintMembership): void {
    this.memberships.set(m.id, m);
    const key = `${m.node_id}:${m.sprint_id}`;
    const count = (this.sprintPairCount.get(key) ?? 0) + 1;
    this.sprintPairCount.set(key, count);
    if (count > 1) return; // pair already linked by another membership
    (this.sprintIdsByNode.get(m.node_id) ?? this.sprintIdsByNode.set(m.node_id, new Set()).get(m.node_id)!).add(m.sprint_id);
    (this.membersBySprint.get(m.sprint_id) ?? this.membersBySprint.set(m.sprint_id, new Set()).get(m.sprint_id)!).add(m.node_id);
  }

  private removeMembership(id: Uuid): SprintMembership | undefined {
    const m = this.memberships.get(id);
    if (!m) return undefined;
    this.memberships.delete(id);
    const key = `${m.node_id}:${m.sprint_id}`;
    const count = (this.sprintPairCount.get(key) ?? 1) - 1;
    if (count > 0) {
      this.sprintPairCount.set(key, count);
      return m; // another membership still links this pair
    }
    this.sprintPairCount.delete(key);
    const sprintIds = this.sprintIdsByNode.get(m.node_id);
    if (sprintIds?.delete(m.sprint_id) && sprintIds.size === 0) this.sprintIdsByNode.delete(m.node_id);
    const members = this.membersBySprint.get(m.sprint_id);
    if (members?.delete(m.node_id) && members.size === 0) this.membersBySprint.delete(m.sprint_id);
    return m;
  }

  private inActiveSprint(nodeId: Uuid, at: Instant): boolean {
    const day = this.today(at);
    if (this.sprintIdsByNode.size === 0) return false;
    const inSprint = (id: Uuid): boolean => {
      const sprintIds = this.sprintIdsByNode.get(id);
      if (!sprintIds) return false;
      for (const sprintId of sprintIds) {
        const sprint = this.sprints.get(sprintId);
        if (sprint && sprint.starts_on <= day && day <= sprint.ends_on) return true;
      }
      return false;
    };
    return inSprint(nodeId) || findAncestor(this.tree, nodeId, (a) => inSprint(a.id)) !== undefined;
  }

  // a pass over the tasks asks about one instant, thousands of times
  private todayAt: Instant | null = null;
  private todayIs = '';
  private today(at: Instant): string {
    if (at !== this.todayAt) {
      this.todayIs = bucketDate(at, this.dayResetHour, this.timezone);
      this.todayAt = at;
    }
    return this.todayIs;
  }

  private refreshBlockers(): void {
    this.enabledBlockers = [...this.blockerRules.values()].filter((r) => r.deleted_at === null && r.enabled);
    const json = JSON.stringify(this.enabledBlockers.map((r) => r.predicate));
    this.usesProjectPhase = json.includes('project.phase');
    this.usesWeather = json.includes('weather.');
  }

  // The weather maps are read again when one is next asked for, not once per row:
  // a week of forecasts arrives together.
  private weatherStale = true;

  private refreshWeather(): void {
    this.weatherStale = false;
    this.weatherByKey = new Map();
    this.weatherBySegment = new Map();
    for (const fact of this.externalFacts.values()) {
      if (fact.deleted_at !== null || fact.kind !== 'weather_forecast') continue;
      this.weatherByKey.set(fact.key, fact);
      const segment = fact.key.split('/').at(-1);
      if (segment !== undefined) {
        const existing = this.weatherBySegment.get(segment);
        if (!existing || fact.computed_at > existing.computed_at) this.weatherBySegment.set(segment, fact);
      }
    }
  }

  private allTaskIds(): Uuid[] {
    const ids: Uuid[] = [];
    for (const n of this.nodes.values()) if (n.node_type === 'task') ids.push(n.id);
    return ids;
  }

  private successorsOf(nodeId: Uuid): Uuid[] {
    return outgoingEdges(this.edgeIndex, nodeId).map((e) => e.successor_id);
  }

  private descendantIds(nodeId: Uuid): Uuid[] {
    return descendantsOf(this.tree, nodeId).map((n) => n.id);
  }

  /** Nearest ancestor-or-self project of a node — the source `project.phase`
   *  resolves to (predicate.ts). null when the node has no ancestor project. */
  private containingProjectId(node: Node | undefined): Uuid | null {
    if (!node) return null;
    if (node.node_type === 'project') return node.id;
    return findAncestor(this.tree, node.id, (a) => a.node_type === 'project')?.id ?? null;
  }

  /**
   * §7.12 fan-out scoping (S2-F4). When a `project.phase` blocker is enabled, an
   * execution-fact change under a node changes only its containing project's
   * phase, so only tasks in THAT project's subtree can flip — NOT every task in
   * the account. Returns a correct superset (all task-descendants of the project),
   * computed while the tree is intact (safe to call before a delete mutates it).
   */
  private phaseImpactTaskIds(node: Node | undefined): Uuid[] {
    const projectId = this.containingProjectId(node);
    if (projectId === null) return [];
    const out: Uuid[] = [];
    for (const d of this.descendantIds(projectId)) {
      if (this.nodes.get(d)?.node_type === 'task') out.push(d);
    }
    return out;
  }

  private dirtyPhaseImpact(node: Node | undefined, dirty: Set<Uuid>): void {
    if (!this.usesProjectPhase) return;
    for (const t of this.phaseImpactTaskIds(node)) dirty.add(t);
  }

  private syncRoadmapMilestoneMembership(node: Node): void {
    if (node.node_type !== 'roadmap') {
      this.roadmapIdsWithMilestones.delete(node.id);
      return;
    }
    if (readRoadmapMilestones(node.attributes).length > 0) this.roadmapIdsWithMilestones.add(node.id);
    else this.roadmapIdsWithMilestones.delete(node.id);
  }

  private containingRoadmapId(node: Node | undefined): Uuid | null {
    if (!node) return null;
    if (node.node_type === 'roadmap') return node.id;
    return findAncestor(this.tree, node.id, (a) => a.node_type === 'roadmap')?.id ?? null;
  }

  private roadmapTaskIds(roadmapId: Uuid): Uuid[] {
    const out: Uuid[] = [];
    for (const d of this.descendantIds(roadmapId)) {
      if (this.nodes.get(d)?.node_type === 'task') out.push(d);
    }
    return out;
  }

  private roadmapDownstreamTaskIds(roadmapId: Uuid): Uuid[] {
    const roadmap = this.nodes.get(roadmapId);
    if (!roadmap || roadmap.node_type !== 'roadmap') return [];
    const evalResult = evaluateRoadmapMilestones(this.tree, this.edgeIndex, roadmap);
    const out: Uuid[] = [];
    const seen = new Set<Uuid>();
    for (const m of evalResult.milestones) {
      for (const pid of m.downstreamProjectIds) {
        if (seen.has(pid)) continue;
        seen.add(pid);
        for (const d of this.descendantIds(pid)) {
          if (this.nodes.get(d)?.node_type === 'task') out.push(d);
        }
      }
    }
    return out;
  }

  private dirtyEdgeRoadmapMilestones(edge: Edge, dirty: Set<Uuid>): void {
    if (this.roadmapIdsWithMilestones.size === 0) return;
    const touchedRoadmaps = new Set<Uuid>();
    for (const endpointId of [edge.predecessor_id, edge.successor_id]) {
      const rid = this.containingRoadmapId(this.nodes.get(endpointId));
      if (rid && this.roadmapIdsWithMilestones.has(rid)) touchedRoadmaps.add(rid);
    }
    for (const rid of touchedRoadmaps) {
      for (const t of this.roadmapTaskIds(rid)) dirty.add(t);
    }
  }

  /**
   * §7.12 fan-out scoping (S2-F4). A weather-fact change invalidates only tasks
   * in the SCOPE of a weather-reading blocker rule — a subtree-scoped rule touches
   * just its subtree; only a genuinely global rule (no `subtree_of`) fans out to
   * all tasks. (Weather effects arrive on infrequent sync-down, not per command.)
   */
  private dirtyWeatherImpact(dirty: Set<Uuid>): void {
    if (!this.usesWeather) return;
    const roots: Uuid[] = [];
    for (const r of this.enabledBlockers) {
      if (!referencesExternalFacts(r.predicate)) continue;
      const scope = blockerScopeSchema.safeParse(r.scope);
      const root = scope.success ? scope.data.subtree_of : undefined;
      if (root === undefined) {
        for (const t of this.allTaskIds()) dirty.add(t); // global rule → every task
        return;
      }
      roots.push(root);
    }
    for (const root of roots) {
      if (this.nodes.get(root)?.node_type === 'task') dirty.add(root);
      for (const d of this.descendantIds(root)) {
        if (this.nodes.get(d)?.node_type === 'task') dirty.add(d);
      }
    }
  }

  // --- apply -----------------------------------------------------------------

  apply(effects: readonly StatusEffect[]): StatusApplyResult {
    const dirty = new Set<Uuid>();
    let after: StatusEffect | null = null;
    for (const effect of effects) {
      this.applyOne(effect, after, dirty);
      after = effect;
    }
    return this.recompute(dirty);
  }

  private applyOne(effect: StatusEffect, after: StatusEffect | null, dirty: Set<Uuid>): void {
    const id = effect.row_id;
    switch (effect.table) {
      case 'nodes':
        return this.applyNode(effect, dirty);
      case 'edges':
        return this.applyEdge(effect, dirty);
      case 'time_entries':
        return this.applyEntry(effect, dirty);
      case 'schedule_blocks':
        return this.applyBlock(effect, dirty);
      case 'sprint_memberships':
        return this.applyMembership(effect, dirty);
      case 'sprints':
        return this.applySprint(effect, dirty);
      case 'blocker_rules':
        return this.applyBlockerRule(effect, dirty);
      case 'external_facts':
        return this.applyExternalFact(effect, after, dirty);
      case 'user_settings': {
        if (effect.fields['day_reset_hour'] != null) this.dayResetHour = Number(effect.fields['day_reset_hour']);
        if (effect.fields['timezone'] != null) this.timezone = String(effect.fields['timezone']);
        const view = this.view as { dayResetHour: number; timezone: string };
        view.dayResetHour = this.dayResetHour;
        view.timezone = this.timezone;
        this.todayAt = null;
        if (this.reportTouched) for (const t of this.allTaskIds()) dirty.add(t);
        return;
      }
      default:
        // a table that does not influence status (tags, decisions, …) is ignored.
        void id;
        return;
    }
  }

  private applyNode(effect: StatusEffect, dirty: Set<Uuid>): void {
    const id = effect.row_id;
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      const existed = this.nodes.get(id);
      // capture impact while the tree is intact (before deletion)
      const phaseTasks = existed && this.reportTouched && this.usesProjectPhase ? this.phaseImpactTaskIds(existed) : [];
      const gated = this.reportTouched && this.roadmapIdsWithMilestones.size > 0;
      const oldRoadmapId = existed && gated ? this.containingRoadmapId(existed) : null;
      const hadRoadmapMilestones = gated && existed?.node_type === 'roadmap' && this.roadmapIdsWithMilestones.has(existed.id);
      const milestoneTasks = hadRoadmapMilestones
        ? this.roadmapTaskIds(existed!.id)
        : oldRoadmapId && this.roadmapIdsWithMilestones.has(oldRoadmapId)
          ? this.roadmapDownstreamTaskIds(oldRoadmapId)
          : [];
      if (existed) {
        this.removeChild(existed.parent_id, id);
        this.nodes.delete(id);
        this.factsRevision.n += 1;
        this.roadmapIdsWithMilestones.delete(id);
        if (this.reportTouched) for (const s of this.successorsOf(id)) dirty.add(s);
      }
      this.statusByNode.delete(id);
      for (const t of phaseTasks) dirty.add(t);
      for (const t of milestoneTasks) dirty.add(t);
      return;
    }
    const existing = this.nodes.get(id);
    if (!existing) {
      if (effect.op !== 'insert') {
        this.unknownUpdateSkips += 1; // S2-F5: never fabricate a ghost from an update
        return;
      }
      const stored = toNode(id, effect.fields);
      this.addNode(stored);
      if (!this.reportTouched) return;
      dirty.add(id);
      if (stored.node_type === 'roadmap' && this.roadmapIdsWithMilestones.has(stored.id)) {
        for (const t of this.roadmapTaskIds(stored.id)) dirty.add(t);
      } else if (this.roadmapIdsWithMilestones.size > 0) {
        const rid = this.containingRoadmapId(stored);
        if (rid && this.roadmapIdsWithMilestones.has(rid)) {
          for (const t of this.roadmapDownstreamTaskIds(rid)) dirty.add(t);
        }
      }
    } else {
      const parentChanged = 'parent_id' in effect.fields && str(effect.fields['parent_id']) !== existing.parent_id;
      const completedChanged = 'completed_at' in effect.fields && str(effect.fields['completed_at']) !== existing.completed_at;
      const dispositionChanged = 'completion_disposition' in effect.fields && str(effect.fields['completion_disposition']) !== existing.completion_disposition;
      const sortChanged = 'sort_order' in effect.fields && String(effect.fields['sort_order']) !== existing.sort_order;
      const attrsChanged = 'attributes' in effect.fields;
      const gated = this.reportTouched && this.roadmapIdsWithMilestones.size > 0;
      const hadRoadmapMilestones = gated && existing.node_type === 'roadmap' && this.roadmapIdsWithMilestones.has(existing.id);
      const preRoadmapTasks = hadRoadmapMilestones && (attrsChanged || parentChanged) ? this.roadmapTaskIds(existing.id) : [];
      // which projects come after a milestone depends on where things are, not on what is
      // done: only a move (or a retype) has a "before" the "after" below does not cover
      const typeChanged = 'node_type' in effect.fields && effect.fields['node_type'] !== existing.node_type;
      const preMilestoneRoadmapId =
        gated && (parentChanged || (typeChanged && (completedChanged || dispositionChanged))) ? this.containingRoadmapId(existing) : null;
      const preMilestoneDownstream =
        preMilestoneRoadmapId && this.roadmapIdsWithMilestones.has(preMilestoneRoadmapId)
          ? this.roadmapDownstreamTaskIds(preMilestoneRoadmapId)
          : [];

      // a new object takes the old one's place, so whoever kept a node knows by its
      // identity alone whether anything about it has changed
      const node = this.patched(existing, effect.fields);
      this.factsRevision.n += 1;
      this.nodes.set(id, node);
      if (parentChanged) {
        this.removeChild(existing.parent_id, id);
        this.addChild(node);
      } else {
        const siblings = this.childrenByParent.get(existing.parent_id);
        const at = siblings?.indexOf(existing) ?? -1;
        if (siblings && at >= 0) siblings[at] = node;
        if (sortChanged) this.dirtyChildLists.add(existing.parent_id); // reorder → re-sort siblings
      }
      this.syncRoadmapMilestoneMembership(node);
      if (parentChanged && this.reportTouched) for (const d of this.descendantIds(id)) dirty.add(d);
      if (!this.reportTouched) return;
      dirty.add(id);
      if (completedChanged) for (const s of this.successorsOf(id)) dirty.add(s);
      if (completedChanged) this.dirtyPhaseImpact(node, dirty);

      if (node.node_type === 'roadmap' && (hadRoadmapMilestones || this.roadmapIdsWithMilestones.has(id))) {
        for (const t of preRoadmapTasks) dirty.add(t);
        for (const t of this.roadmapTaskIds(id)) dirty.add(t);
      } else if (this.roadmapIdsWithMilestones.size > 0 && (parentChanged || completedChanged || dispositionChanged)) {
        for (const t of preMilestoneDownstream) dirty.add(t);
        const postRoadmapId = this.containingRoadmapId(node);
        if (postRoadmapId && this.roadmapIdsWithMilestones.has(postRoadmapId)) {
          for (const t of this.roadmapDownstreamTaskIds(postRoadmapId)) dirty.add(t);
        }
      }
    }
  }

  /** A copy of the node with the columns present in an update's fields, coerced. */
  private patched(node: Node, f: Readonly<Record<string, unknown>>): Node {
    const out: Record<string, unknown> = { ...node };
    for (const key of ['parent_id', 'node_type', 'title', 'description', 'sort_order', 'start_date', 'due_date', 'completed_at', 'completion_disposition', 'completed_in_block_id', 'habit_id', 'deleted_at', 'ref_number', 'template_id', 'template_number'] as const) {
      if (key in f) out[key] = f[key];
    }
    out['parent_id'] ??= null; // the sibling lists are kept by it: no parent is null, never undefined
    if ('attributes' in f) out['attributes'] = f['attributes'] == null ? {} : looseJson(f['attributes']);
    if ('estimate_minutes' in f) out['estimate_minutes'] = f['estimate_minutes'] == null ? null : Number(f['estimate_minutes']);
    // The server's created_at replaces the optimistic one when a new row syncs
    // down: the browser stamps a pending create with its own clock, which can
    // trail the server's, so until then a just-made task could sort as older
    // than ones made a moment before it (newest-first lists put it last).
    if (f['created_at'] != null && f['created_at'] !== '') out['created_at'] = String(f['created_at']);
    // … and its updated_at, which says when the task was last edited (Tasks › By recency)
    if (f['updated_at'] != null && f['updated_at'] !== '') out['updated_at'] = String(f['updated_at']);
    // §7.8: propagate provenance/convergence columns present in the update
    // (e.g. a server re-stamp syncing down) — status ignores them, but
    // `freshView()` consumers (the "why?" affordance) read them off the node.
    syncNodeFields(f, out);
    return out as unknown as Node;
  }

  private applyEdge(effect: StatusEffect, dirty: Set<Uuid>): void {
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      const removed = this.removeEdge(effect.row_id);
      if (removed && this.reportTouched) {
        dirty.add(removed.successor_id);
        this.dirtyEdgeRoadmapMilestones(removed, dirty);
      }
      return;
    }
    const known = this.edgesById.has(effect.row_id);
    if (known) {
      const old = this.removeEdge(effect.row_id);
      if (old && this.reportTouched) {
        dirty.add(old.successor_id);
        this.dirtyEdgeRoadmapMilestones(old, dirty);
      }
    } else if (effect.op !== 'insert') {
      this.unknownUpdateSkips += 1; // S2-F5
      return;
    }
    const edge = { id: effect.row_id, ...effect.fields } as unknown as Edge;
    this.addEdge(edge);
    if (!this.reportTouched) return;
    dirty.add(edge.successor_id);
    this.dirtyEdgeRoadmapMilestones(edge, dirty);
  }

  private applyEntry(effect: StatusEffect, dirty: Set<Uuid>): void {
    const markTask = (taskId: Uuid) => {
      if (!this.reportTouched) return;
      dirty.add(taskId);
      for (const s of this.successorsOf(taskId)) dirty.add(s);
      this.dirtyPhaseImpact(this.nodes.get(taskId), dirty);
    };
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      const removed = this.removeEntry(effect.row_id);
      if (removed) markTask(removed.task_id);
      return;
    }
    const existing = this.entries.get(effect.row_id);
    if (!existing && effect.op !== 'insert') {
      this.unknownUpdateSkips += 1; // S2-F5
      return;
    }
    if (existing) this.removeEntry(effect.row_id);
    const entry = { id: effect.row_id, ...(existing ?? {}), ...effect.fields } as unknown as TimeEntry;
    this.addEntry(entry);
    markTask(entry.task_id);
  }

  private applyBlock(effect: StatusEffect, dirty: Set<Uuid>): void {
    const markTask = (taskId: Uuid) => {
      if (!this.reportTouched) return;
      dirty.add(taskId);
      this.dirtyPhaseImpact(this.nodes.get(taskId), dirty);
    };
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      const removed = this.removeBlock(effect.row_id);
      if (removed) for (const taskId of blockTaskIds(removed)) markTask(taskId);
      return;
    }
    const existing = this.blocks.get(effect.row_id);
    if (!existing && effect.op !== 'insert') {
      this.unknownUpdateSkips += 1; // S2-F5
      return;
    }
    if (existing) this.removeBlock(effect.row_id);
    const block = { id: effect.row_id, ...(existing ?? {}), ...effect.fields } as unknown as ScheduleBlock;
    // a local effect carries the pool as the store keeps it, JSON text
    if ('focus_tasks' in effect.fields) block.focus_tasks = readFocusTasks(effect.fields['focus_tasks']);
    if ('place' in effect.fields) block.place = readPlace(effect.fields['place']);
    this.addBlock(block);
    for (const taskId of new Set([...(existing ? blockTaskIds(existing) : []), ...blockTaskIds(block)])) markTask(taskId);
  }

  private applyMembership(effect: StatusEffect, dirty: Set<Uuid>): void {
    const mark = (nodeId: Uuid) => {
      if (!this.reportTouched) return;
      dirty.add(nodeId);
      for (const d of this.descendantIds(nodeId)) dirty.add(d);
    };
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      const removed = this.removeMembership(effect.row_id);
      if (removed) mark(removed.node_id);
      return;
    }
    const existing = this.memberships.get(effect.row_id);
    if (!existing && effect.op !== 'insert') {
      this.unknownUpdateSkips += 1; // S2-F5
      return;
    }
    if (existing) this.removeMembership(effect.row_id);
    const m = { id: effect.row_id, ...(existing ?? {}), ...effect.fields } as unknown as SprintMembership;
    this.addMembership(m);
    mark(m.node_id);
  }

  private applySprint(effect: StatusEffect, dirty: Set<Uuid>): void {
    const markMembers = (sprintId: Uuid) => {
      if (!this.reportTouched) return;
      for (const nodeId of this.membersBySprint.get(sprintId) ?? []) {
        dirty.add(nodeId);
        for (const d of this.descendantIds(nodeId)) dirty.add(d);
      }
    };
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      this.sprints.delete(effect.row_id);
      markMembers(effect.row_id);
      return;
    }
    const existing = this.sprints.get(effect.row_id);
    if (!existing && effect.op !== 'insert') {
      this.unknownUpdateSkips += 1; // S2-F5
      return;
    }
    this.sprints.set(effect.row_id, { id: effect.row_id, ...(existing ?? {}), ...effect.fields } as unknown as Sprint);
    markMembers(effect.row_id);
  }

  private applyBlockerRule(effect: StatusEffect, dirty: Set<Uuid>): void {
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      this.blockerRules.delete(effect.row_id);
    } else {
      const existing = this.blockerRules.get(effect.row_id);
      this.blockerRules.set(effect.row_id, { id: effect.row_id, ...(existing ?? {}), ...effect.fields } as unknown as BlockerRule);
    }
    this.refreshBlockers();
    if (this.reportTouched) for (const t of this.allTaskIds()) dirty.add(t); // blocker rules can match broadly
  }

  private applyExternalFact(effect: StatusEffect, after: StatusEffect | null, dirty: Set<Uuid>): void {
    if (effect.op === 'delete' || effect.fields['deleted_at'] != null) {
      this.externalFacts.delete(effect.row_id);
    } else {
      const existing = this.externalFacts.get(effect.row_id);
      this.externalFacts.set(effect.row_id, { id: effect.row_id, ...(existing ?? {}), ...effect.fields } as unknown as ExternalFact);
    }
    this.weatherStale = true;
    // (one fact right after another reaches the same tasks again)
    if (this.reportTouched && after?.table !== effect.table) this.dirtyWeatherImpact(dirty);
  }

  private recompute(dirty: Set<Uuid>): StatusApplyResult {
    const changed: Uuid[] = [];
    const recomputed: Uuid[] = [];
    for (const id of dirty) {
      const node = this.nodes.get(id);
      if (!node || node.node_type !== 'task') {
        if (this.trackStatus && this.statusByNode.delete(id)) changed.push(id);
        continue;
      }
      recomputed.push(id); // the touch set — reported in both modes (S2-F4 gate)
      // view-only mode maintains the maps but derives no status (the read layer
      // computes status live with the screen's `now`), so skip the taskStatus call.
      if (!this.trackStatus) continue;
      const next = taskStatus(node, this.view, this.now);
      if (this.statusByNode.get(id) !== next) {
        this.statusByNode.set(id, next);
        changed.push(id);
      }
    }
    return { changed, recomputed };
  }
}
