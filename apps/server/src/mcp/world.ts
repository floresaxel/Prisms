/**
 * What the MCP tools read: one consistent snapshot of the account, with everything
 * Prisms derives (statuses, phases, progress, archived work) worked out by the same
 * core functions the apps use, so an assistant sees what the user sees.
 *
 * `tree` and `ctx` leave out archived work and what is under a project set aside,
 * as every working list does; `full` is every live row.
 */
import {
  addDays,
  allDayDates,
  ancestorsOf,
  archivedSubtreeIds,
  asEpochMillis,
  blockingMilestonesForTask,
  buildFactContext,
  buildTreeIndex,
  bucketDate,
  canonicalCompletion,
  compareSiblings,
  consumedMinutesByTask,
  countedInFull,
  evaluateBlockerRules,
  incomingEdges,
  isArchivedProject,
  isAsideProject,
  isProjectComplete,
  isQuotaHabit,
  localInstant,
  loggedMinutesByProject,
  outgoingEdges,
  projectAsideUntil,
  projectPhase,
  readTaskDetails,
  reservedHoursSchema,
  roadmapArchivedAt,
  roadmapDisplayTitle,
  splitEntrySummaries,
  taskRef,
  taskStatus,
  templateRef,
  windowsFromReserved,
  type Edge,
  type EpochMillis,
  type FactContext,
  type Habit,
  type HabitCompletion,
  type IsoDate,
  type NamedWindow,
  type Node,
  type NodeType,
  type ScheduleBlock,
  type Sprint,
  type SprintMembership,
  type StepsByTask,
  type TaskStatus,
  type TaskStep,
  type TimeEntry,
  type TreeIndex,
  type UserSettings,
} from '@prisms/core';
import {
  blocker_rules,
  edges,
  external_facts,
  habit_completions,
  habits,
  nodes,
  schedule_blocks,
  sprint_memberships,
  sprints,
  task_steps,
  time_entries,
  user_settings,
} from '@prisms/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { clockedHours, hours, localTime, oneLine, ToolError } from './values';

const PG_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/;

/** A row with Postgres's timestamps ("2026-12-28 10:00:00+00") as the ISO strings core compares. */
export function isoRow<T extends object>(row: T): T {
  const out = { ...row } as Record<string, unknown>;
  for (const [k, v] of Object.entries(out)) if (typeof v === 'string' && k.endsWith('_at') && PG_TIME.test(v)) out[k] = new Date(v).toISOString();
  return out as T;
}

export type Settings = Pick<UserSettings, 'day_reset_hour' | 'timezone' | 'reserved_hours' | 'weather_location' | 'journal_day_log' | 'timezone_follow_device' | 'focus_factor_enabled'>;
const DEFAULT_SETTINGS: Settings = {
  day_reset_hour: 4,
  timezone: 'America/New_York',
  reserved_hours: null,
  weather_location: null,
  journal_day_log: true,
  timezone_follow_device: true,
  focus_factor_enabled: true,
};

const TYPE_WORD: Record<NodeType, string> = {
  vision: 'vision',
  roadmap: 'roadmap',
  project: 'project',
  milestone: 'task group',
  task: 'task',
  activity: 'capture',
  template: 'template',
};
export const wordFor = (type: NodeType): string => TYPE_WORD[type];

const a = (what: string): string => (/^[aeiou]/i.test(what) ? `an ${what}` : `a ${what}`);

/** How far back Review lists sessions with no focus (ui CLOCK_LOG_DAYS). */
const REVIEW_DAYS = 14;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_ID = /^#?(?:T(\d+)-)?(\d+)$/i;
const TEMPLATE_ID = /^#?T(\d+)$/i;

export class World {
  readonly full: TreeIndex;
  readonly tree: TreeIndex;
  readonly ctx: FactContext;
  readonly hidden: ReadonlySet<string>;
  readonly today: IsoDate;
  readonly tz: string;
  readonly steps: ReadonlyMap<string, readonly TaskStep[]>;
  readonly logged: ReadonlyMap<string, number>;
  readonly loggedByProject: ReadonlyMap<string, number>;
  /** The time on the clock per task and per project: before focus, and before timers side by side share it. */
  readonly clocked: ReadonlyMap<string, number>;
  /** What each session adds to the totals. */
  private readonly counted: ReadonlyMap<string, { effectiveMinutes: number; split: boolean }>;
  private readonly statuses = new Map<string, TaskStatus>();

  private constructor(
    readonly now: EpochMillis,
    readonly settings: Settings,
    /** Every row, deleted ones included. */
    readonly allNodes: readonly Node[],
    readonly edges: readonly Edge[],
    /** With the focus factor off, each counts in full here; `recordedFocus` has what is stored. */
    readonly entries: readonly TimeEntry[],
    readonly blocks: readonly ScheduleBlock[],
    readonly sprints: readonly Sprint[],
    readonly memberships: readonly SprintMembership[],
    readonly habits: readonly Habit[],
    readonly completions: readonly HabitCompletion[],
    stepRows: readonly TaskStep[],
    blockers: readonly (typeof blocker_rules.$inferSelect)[],
    facts: readonly (typeof external_facts.$inferSelect)[],
    /** The focus each session was given, whether or not it counts now. */
    private readonly focusOf: ReadonlyMap<string, number | null>,
  ) {
    this.tz = settings.timezone;
    this.hidden = archivedSubtreeIds(allNodes);
    const working = allNodes.filter((n) => !this.hidden.has(n.id));
    this.full = buildTreeIndex(allNodes);
    this.ctx = buildFactContext({
      nodes: working,
      edges,
      time_entries: entries,
      schedule_blocks: blocks,
      sprints,
      sprint_memberships: memberships,
      blocker_rules: blockers,
      external_facts: facts,
      user_settings: settings,
    });
    this.tree = this.ctx.tree;
    this.today = bucketDate(now, settings.day_reset_hour, settings.timezone);
    const steps = new Map<string, TaskStep[]>();
    for (const s of [...stepRows].sort((a, b) => (a.sort_order < b.sort_order ? -1 : a.sort_order > b.sort_order ? 1 : a.id < b.id ? -1 : 1))) {
      const list = steps.get(s.task_id);
      if (list) list.push(s);
      else steps.set(s.task_id, [s]);
    }
    this.steps = steps;
    this.logged = consumedMinutesByTask(entries, now);
    this.loggedByProject = loggedMinutesByProject(this.full, entries, now);
    this.counted = splitEntrySummaries(entries, now);
    const clocked = new Map<string, number>();
    for (const e of entries) {
      if (!this.full.byId.has(e.task_id)) continue;
      const project = this.above(this.full.byId.get(e.task_id)!, 'project');
      for (const id of [e.task_id, ...(project ? [project.id] : [])]) clocked.set(id, (clocked.get(id) ?? 0) + this.wallMinutes(e));
    }
    this.clocked = clocked;
  }

  /** How long a session ran, up to now while it still does. */
  wallMinutes(e: TimeEntry): number {
    return Math.max(0, (e.ended_at === null ? this.now : Date.parse(e.ended_at)) - Date.parse(e.started_at)) / 60_000;
  }

  /** What a session adds to every total: its time by its focus, shared with timers that ran beside it. */
  countedMinutes(e: TimeEntry): number {
    return this.counted.get(e.id)?.effectiveMinutes ?? 0;
  }

  /** The focus a session was given (null: not reviewed), also while the factor is switched off. */
  recordedFocus(e: { id: string }): number | null {
    return this.focusOf.get(e.id) ?? null;
  }

  static async load(db: PostgresJsDatabase, userId: string): Promise<World> {
    return db.transaction(
      async (tx) => {
        const [n, e, t, b, s, m, h, c, st, bl, f, us] = await Promise.all([
          tx.select().from(nodes).where(eq(nodes.user_id, userId)),
          tx.select().from(edges).where(and(eq(edges.user_id, userId), isNull(edges.deleted_at))),
          tx.select().from(time_entries).where(and(eq(time_entries.user_id, userId), isNull(time_entries.deleted_at))),
          tx.select().from(schedule_blocks).where(and(eq(schedule_blocks.user_id, userId), isNull(schedule_blocks.deleted_at))),
          tx.select().from(sprints).where(and(eq(sprints.user_id, userId), isNull(sprints.deleted_at))),
          tx.select().from(sprint_memberships).where(and(eq(sprint_memberships.user_id, userId), isNull(sprint_memberships.deleted_at))),
          tx.select().from(habits).where(and(eq(habits.user_id, userId), isNull(habits.deleted_at))),
          tx.select().from(habit_completions).where(and(eq(habit_completions.user_id, userId), isNull(habit_completions.deleted_at))),
          tx.select().from(task_steps).where(and(eq(task_steps.user_id, userId), isNull(task_steps.deleted_at))),
          tx.select().from(blocker_rules).where(and(eq(blocker_rules.user_id, userId), isNull(blocker_rules.deleted_at))),
          tx.select().from(external_facts).where(and(eq(external_facts.user_id, userId), isNull(external_facts.deleted_at))),
          tx.select().from(user_settings).where(eq(user_settings.user_id, userId)).limit(1),
        ]);
        const row = us[0];
        const settings: Settings = row
          ? {
              day_reset_hour: row.day_reset_hour,
              timezone: row.timezone,
              // a damaged list reads as the default, as it does in the apps
              reserved_hours: reservedHoursSchema.safeParse(row.reserved_hours).data ?? null,
              weather_location: row.weather_location,
              journal_day_log: row.journal_day_log,
              timezone_follow_device: row.timezone_follow_device,
              focus_factor_enabled: row.focus_factor_enabled,
            }
          : DEFAULT_SETTINGS;
        const entries = t.map(isoRow);
        const counting = settings.focus_factor_enabled ? entries : entries.map(countedInFull);
        return new World(asEpochMillis(Date.now()), settings, n.map(isoRow), e.map(isoRow), counting, b.map(isoRow), s.map(isoRow), m.map(isoRow), h.map(isoRow), c.map(isoRow), st.map(isoRow), bl.map(isoRow), f.map(isoRow), new Map(entries.map((x) => [x.id, x.focus_factor])));
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  // --- finding things ------------------------------------------------------------------

  /**
   * The live item `ref` names: an id, a task's short id, or an exact title.
   * `types` narrows what a title may match and what is accepted at all.
   */
  item(ref: string, types?: readonly NodeType[], what = types?.map(wordFor).join(' or ') ?? 'item'): Node {
    const wrong = (n: Node): never => {
      throw new ToolError(`"${this.title(n)}" is a ${wordFor(n.node_type)}, not ${a(what)}.`);
    };
    const ok = (n: Node): Node => (types && !types.includes(n.node_type) ? wrong(n) : n);
    if (UUID.test(ref)) {
      const n = this.full.byId.get(ref.toLowerCase());
      if (n) return ok(n);
      const gone = this.allNodes.find((x) => x.id === ref.toLowerCase());
      throw new ToolError(gone ? `"${gone.title}" was deleted. Bring it back with restore_item first.` : (this.elsewhere(ref, what) ?? `There is no ${what} with id ${ref}.`));
    }
    const template = TEMPLATE_ID.exec(ref);
    if (template) {
      const n = [...this.full.byId.values()].find((x) => x.node_type === 'template' && x.ref_number === Number(template[1]));
      if (n) return ok(n);
    }
    const short = SHORT_ID.exec(ref);
    if (short) {
      const n = [...this.full.byId.values()].find((x) => (x.node_type === 'task' || x.node_type === 'activity') && x.ref_number === Number(short[2]));
      if (n) return ok(n);
      if (ref.startsWith('#')) throw new ToolError(`There is no task ${ref}.`);
    }
    const wanted = ref.trim().toLowerCase();
    const called = [...this.full.byId.values()].filter((n) => this.title(n).trim().toLowerCase() === wanted);
    const named = called.filter((n) => !types || types.includes(n.node_type));
    // what is on the working lists is what was most likely meant
    const live = named.filter((n) => !this.hidden.has(n.id) && n.completed_at === null);
    const hits = live.length > 0 ? live : named;
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) {
      const list = hits.slice(0, 8).map((n) => `${n.id} (${this.path(n) || wordFor(n.node_type)})`);
      throw new ToolError(`${hits.length} items are called "${ref}". Say which by id: ${list.join('; ')}.`);
    }
    if (called.length > 0) wrong(called[0]!);
    throw new ToolError(this.elsewhere(ref, what) ?? `There is no ${what} called "${ref}". Use search to find it.`);
  }

  /** What `ref` does name when it is nothing in the plan: an id or a title seen on the Agenda, say. */
  private elsewhere(ref: string, what: string): string | null {
    const k = ref.trim().toLowerCase();
    const b = this.blocks.find((x) => x.id === k) ?? this.eventNamed(ref);
    if (b) {
      const task = b.task_id ? this.full.byId.get(b.task_id) : undefined;
      if (task) return `That is a block on the Agenda, for ${this.named(task)}. Give the ${wordFor(task.node_type)} itself.`;
      const kindWord = b.block_kind === 'break' ? 'a break' : b.focus_tasks !== null ? 'a focus session' : 'an event';
      return `"${b.title ?? (b.focus_tasks !== null ? 'Focus time' : 'Break')}" is on the Agenda as ${kindWord} (${this.time(b.starts_at)}, block ${b.id}), not ${a(what)}. update_block changes it, and delete_record takes it off.`;
    }
    const h = this.habits.find((x) => x.id === k || x.title.trim().toLowerCase() === k);
    if (h) return `"${h.title}" is a habit, not ${a(what)}. list_habits shows it.`;
    const s = this.sprints.find((x) => x.id === k || x.title.trim().toLowerCase() === k);
    if (s) return `"${s.title}" is a sprint, not ${a(what)}. list_sprints shows it.`;
    if (this.entries.some((x) => x.id === k)) return `That is a logged session, not ${a(what)}. get_time_log and edit_session work with it.`;
    return null;
  }

  /** The event called `title` on the Agenda: the next one, or else the last. */
  eventNamed(title: string): ScheduleBlock | null {
    const k = title.trim().toLowerCase();
    const all = this.events.filter((b) => b.title!.trim().toLowerCase() === k).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
    return all.find((b) => Date.parse(b.ends_at) > this.now) ?? all.at(-1) ?? null;
  }

  /** What is on the Agenda under a name of its own: not tasks, not breaks, and not focus sessions. */
  get events(): ScheduleBlock[] {
    return this.blocks.filter((b) => b.task_id === null && b.block_kind !== 'break' && b.focus_tasks === null && b.status === 'committed' && !!b.title);
  }

  habit(ref: string): Habit {
    const wanted = ref.trim().toLowerCase();
    const hits = this.habits.filter((h) => h.id === wanted || h.title.trim().toLowerCase() === wanted);
    if (hits.length === 1) return hits[0]!;
    throw new ToolError(hits.length ? `Several habits are called "${ref}". Say which by id: ${hits.map((h) => h.id).join(', ')}.` : `There is no habit "${ref}". list_habits has them all.`);
  }

  block(id: string): ScheduleBlock {
    const b = this.blocks.find((x) => x.id === id.trim().toLowerCase());
    if (!b) throw new ToolError(`There is no block with id ${id}. get_agenda lists them.`);
    return b;
  }

  entry(id: string): TimeEntry {
    const e = this.entries.find((x) => x.id === id.trim().toLowerCase());
    if (!e) throw new ToolError(`There is no session with id ${id}. get_time_log lists them.`);
    return e;
  }

  sprint(ref: string): Sprint {
    const wanted = ref.trim().toLowerCase();
    const hits = this.sprints.filter((s) => s.id === wanted || s.title.trim().toLowerCase() === wanted);
    if (hits.length === 1) return hits[0]!;
    throw new ToolError(hits.length ? `Several sprints are called "${ref}". Say which by id.` : `There is no sprint "${ref}". list_sprints has them all.`);
  }

  // --- about a node --------------------------------------------------------------------

  title(n: Node): string {
    return n.node_type === 'roadmap' ? roadmapDisplayTitle(n) : n.title;
  }

  short(n: Node): string | null {
    return n.node_type === 'template' ? templateRef(n) : taskRef(n);
  }

  above(n: Node, type: NodeType): Node | null {
    return ancestorsOf(this.full, n.id).find((a) => a.node_type === type) ?? null;
  }

  /** "Vision › Roadmap › Project": where a node sits, itself left out. */
  path(n: Node): string {
    return ancestorsOf(this.full, n.id)
      .reverse()
      .map((a) => this.title(a))
      .join(' › ');
  }

  status(n: Node): TaskStatus {
    let s = this.statuses.get(n.id);
    if (s === undefined) this.statuses.set(n.id, (s = taskStatus(n, this.ctx, this.now)));
    return s;
  }

  /** Children in the order they are shown, archived work left out unless asked for. */
  children(id: string | null, all = false): readonly Node[] {
    return (all ? this.full : this.tree).childrenByParent.get(id) ?? [];
  }

  /** Every task under `id`, in order. */
  tasksUnder(id: string, all = false): Node[] {
    const out: Node[] = [];
    const walk = (at: string): void => {
      for (const c of this.children(at, all)) {
        if (c.node_type === 'task') out.push(c);
        else walk(c.id);
      }
    };
    walk(id);
    return out;
  }

  visions(): Node[] {
    return this.children(null).filter((n) => n.node_type === 'vision').sort(compareSiblings);
  }

  get stepsByTask(): StepsByTask {
    return this.steps;
  }

  percent(id: string): number {
    return Math.round(canonicalCompletion(id, this.full, this.stepsByTask).percent);
  }

  /** Why a task is blocked, in words. */
  blockedBy(n: Node): string[] {
    const out: string[] = [];
    for (const e of incomingEdges(this.ctx.edgeIndex, n.id)) {
      const p = this.tree.byId.get(e.predecessor_id);
      if (!p) continue;
      if (e.edge_type === 'FS' && p.completed_at === null) out.push(`waits for ${this.named(p)} to finish`);
      else if (e.edge_type === 'SS' && p.completed_at === null && !this.ctx.hasAnyEntry(p.id)) out.push(`waits for ${this.named(p)} to start`);
      else if (e.lag_minutes > 0 && p.completed_at !== null) out.push(`${e.lag_minutes} min after ${this.named(p)}`);
    }
    for (const m of blockingMilestonesForTask(n, this.tree, this.ctx.edgeIndex)) out.push(`roadmap milestone "${m.name}" is not reached`);
    for (const r of evaluateBlockerRules(n, this.ctx, this.now).blockedBy) out.push(`blocker rule: ${r.label}`);
    return out;
  }

  named(n: Node): string {
    const ref = this.short(n);
    return ref ? `${ref} "${oneLine(n.title, 80)}"` : `"${oneLine(this.title(n), 80)}"`;
  }

  /** What `id` waits on and what waits on it. */
  links(id: string): { depends_on: unknown[]; blocks: unknown[] } {
    const row = (otherId: string, type: string, lag: number, linkId: string) => {
      const o = this.full.byId.get(otherId);
      return o ? { link_id: linkId, id: o.id, ref: this.short(o), title: this.title(o), type: wordFor(o.node_type), link: type, lag_minutes: lag || null, done: o.node_type === 'project' ? isProjectComplete(this.full, o.id) : o.completed_at !== null } : null;
    };
    return {
      depends_on: incomingEdges(this.ctx.edgeIndex, id).map((e) => row(e.predecessor_id, e.edge_type, e.lag_minutes, e.id)).filter(Boolean),
      blocks: outgoingEdges(this.ctx.edgeIndex, id).map((e) => row(e.successor_id, e.edge_type, e.lag_minutes, e.id)).filter(Boolean),
    };
  }

  /** Why an item is on no working list: it is archived, or its project is set aside for now. */
  away(n: Node): { archived: true | null; set_aside: string | null } {
    if (!this.hidden.has(n.id)) return { archived: null, set_aside: null };
    const project = n.node_type === 'project' ? n : this.above(n, 'project');
    const until = projectAsideUntil(project);
    if (isAsideProject(project) && !isArchivedProject(project) && roadmapArchivedAt(this.above(n, 'roadmap')) === null) return { archived: null, set_aside: until ? `with its project, back on ${until}` : 'with its project, until that is brought back' };
    return { archived: true, set_aside: null };
  }

  // --- views: what a tool answers with --------------------------------------------------

  time(at: string | number): string {
    return localTime(at, this.tz);
  }

  dayOf(iso: string): IsoDate {
    return bucketDate(iso, this.settings.day_reset_hour, this.tz);
  }

  task(n: Node): Record<string, unknown> {
    const done = n.completed_at !== null;
    const project = this.above(n, 'project');
    const steps = this.steps.get(n.id) ?? [];
    const status = n.node_type === 'activity' ? (done ? 'done' : 'unassigned') : this.status(n);
    const details = readTaskDetails(n.attributes);
    return {
      id: n.id,
      ref: this.short(n),
      title: n.title,
      status,
      project: project?.title,
      vision: this.above(n, 'vision')?.title,
      habit: n.habit_id ? this.habits.find((h) => h.id === n.habit_id)?.title : null,
      due: n.due_date,
      overdue: !done && n.due_date !== null && n.due_date < this.today ? true : null,
      starts: n.start_date,
      estimate_minutes: n.estimate_minutes,
      logged_minutes: Math.round(this.logged.get(n.id) ?? 0) || null,
      clocked_minutes: clockedHours(this.clocked.get(n.id) ?? 0, this.logged.get(n.id) ?? 0) === null ? null : Math.round(this.clocked.get(n.id) ?? 0),
      steps: steps.length ? `${steps.filter((s) => s.done).length}/${steps.length}` : null,
      pinned: details.pinned || null,
      done_at: done ? this.time(n.completed_at!) : null,
      dropped: n.completion_disposition === 'obsolete' || null,
      blocked_by: status === 'blocked' ? this.blockedBy(n) : null,
      ...this.away(n),
    };
  }

  project(p: Node): Record<string, unknown> {
    const tasks = this.tasksUnder(p.id, true).filter((t) => t.completion_disposition !== 'obsolete');
    const open = tasks.filter((t) => t.completed_at === null);
    const complete = isProjectComplete(this.full, p.id);
    return {
      id: p.id,
      title: p.title,
      path: this.path(p),
      phase: complete ? 'completed' : this.tree.byId.has(p.id) ? projectPhase(p.id, this.ctx, this.now) : 'idle',
      percent_done: this.percent(p.id),
      open_tasks: open.length,
      done_tasks: tasks.length - open.length,
      starts: p.start_date,
      due: p.due_date,
      overdue: !complete && p.due_date !== null && p.due_date < this.today ? true : null,
      budget_hours: p.estimate_minutes === null ? null : hours(p.estimate_minutes),
      logged_hours: hours(this.loggedByProject.get(p.id) ?? 0) || null,
      clocked_hours: clockedHours(this.clocked.get(p.id) ?? 0, this.loggedByProject.get(p.id) ?? 0),
      open_estimate_hours: hours(open.reduce((a, t) => a + (t.estimate_minutes ?? 0), 0)) || null,
      archived: this.hidden.has(p.id) || null,
    };
  }

  blockView(b: ScheduleBlock): Record<string, unknown> {
    const task = b.task_id ? this.full.byId.get(b.task_id) : undefined;
    return {
      id: b.id,
      kind: b.focus_tasks !== null ? 'focus' : b.all_day ? 'all_day' : b.block_kind,
      title: task?.title ?? b.title ?? (b.block_kind === 'break' ? 'Break' : ''),
      task: task ? (this.short(task) ?? task.id) : null,
      project: task ? this.above(task, 'project')?.title : null,
      focus_tasks: b.focus_tasks
        ? b.focus_tasks.flatMap((id) => {
            const t = this.full.byId.get(id);
            return t ? [{ task: this.short(t) ?? t.id, title: t.title, done: t.completed_at !== null || null }] : [];
          })
        : null,
      starts: b.all_day ? null : this.time(b.starts_at),
      ends: b.all_day ? null : this.time(b.ends_at),
      first_day: b.all_day ? bucketDate(b.starts_at, 0, this.tz) : null,
      last_day: b.all_day ? bucketDate(asEpochMillis(Date.parse(b.ends_at) - 1), 0, this.tz) : null,
      minutes: b.all_day ? null : Math.round((Date.parse(b.ends_at) - Date.parse(b.starts_at)) / 60_000),
      done: task && task.completed_at !== null ? true : null,
      locked: b.anchor_type !== 'none' || null,
      blocks_time: b.blocks_others || null,
      note: b.note,
      color: b.color,
      place: b.place?.label ?? null,
      suggested: b.status === 'suggested' || null,
      why_suggested: b.suggestion_reason,
      left_over: this.isLeftOver(b) ? 'its task is done, so this time is free again: take it off with delete_record' : null,
    };
  }

  /** Time still ahead for a task that is done already: nothing takes it off by itself. */
  private isLeftOver(b: ScheduleBlock): boolean {
    const task = b.task_id ? this.full.byId.get(b.task_id) : undefined;
    return b.status === 'committed' && !!task && task.completed_at !== null && Date.parse(b.starts_at) > this.now;
  }

  /** What finishing `taskIds` leaves on the Agenda ahead, or null for nothing. */
  leftOnAgenda(taskIds: readonly string[]): Record<string, unknown>[] | null {
    const left = this.blocks.filter((b) => b.task_id !== null && taskIds.includes(b.task_id) && this.isLeftOver(b));
    return left.length > 0 ? left.map((b) => ({ block: b.id, title: this.full.byId.get(b.task_id!)!.title, starts: this.time(b.starts_at), hint: 'the task is done: delete_record takes this off, if the time is not needed' })) : null;
  }

  entryView(e: TimeEntry): Record<string, unknown> {
    const task = this.full.byId.get(e.task_id);
    const minutes = Math.round(this.wallMinutes(e));
    const counts = Math.round(this.countedMinutes(e));
    return {
      id: e.id,
      task: task ? (this.short(task) ?? task.id) : e.task_id,
      title: task?.title ?? '(deleted task)',
      project: task ? this.above(task, 'project')?.title : null,
      started: this.time(e.started_at),
      ended: e.ended_at === null ? null : this.time(e.ended_at),
      minutes,
      running: e.ended_at === null || null,
      // switched off, it says nothing about the session
      focus: this.settings.focus_factor_enabled ? e.focus_factor : null,
      // what it adds to every total: said here, or the two figures look at odds
      counts_as_minutes: counts === minutes ? null : counts,
      side_by_side: this.counted.get(e.id)?.split ? 'another timer ran at the same time, and the two share it' : null,
      needs_review: this.awaitsReview(e) || null,
      edited: e.edited || null,
    };
  }

  /** Committed, live blocks that touch [from, to), by start. */
  blocksBetween(from: number, to: number, suggested = false): ScheduleBlock[] {
    return this.blocks
      .filter((b) => (suggested ? b.status === 'suggested' && b.superseded_at === null : b.status === 'committed') && Date.parse(b.starts_at) < to && Date.parse(b.ends_at) > from)
      .filter((b) => b.task_id === null || this.full.byId.has(b.task_id))
      .sort((a, b) => Number(b.all_day) - Number(a.all_day) || Date.parse(a.starts_at) - Date.parse(b.starts_at));
  }

  /**
   * What is on `day` as the day's own list has it: the user's day, which starts at
   * their reset hour, with all-day items on their calendar dates.
   */
  blocksOnDay(day: IsoDate): ScheduleBlock[] {
    const from = localInstant(day, 0, this.tz);
    const to = localInstant(addDays(day, 2), 0, this.tz);
    return this.blocksBetween(from, to).filter((b) =>
      b.all_day ? allDayDates(asEpochMillis(Date.parse(b.starts_at)), asEpochMillis(Date.parse(b.ends_at)), this.tz).includes(day) : this.dayOf(b.starts_at) === day,
    );
  }

  /** The date on the calendar now: what "today" is on the Agenda, whose columns run midnight to midnight. */
  get calendarToday(): IsoDate {
    return bucketDate(this.now, 0, this.tz);
  }

  running(): TimeEntry[] {
    return this.entries.filter((e) => e.ended_at === null).sort((a, b) => (a.started_at < b.started_at ? -1 : 1));
  }

  /** Clocked out with no focus given yet, in the two weeks the Review tab looks back. */
  awaitsReview(e: TimeEntry): boolean {
    return e.ended_at !== null && e.focus_factor === null && this.now - Date.parse(e.started_at) < REVIEW_DAYS * 86_400_000 && this.full.byId.has(e.task_id);
  }

  /** The hours the user has not reserved: where work may go. */
  get windows(): NamedWindow[] {
    return windowsFromReserved(this.settings.reserved_hours);
  }

  get streakSettings(): { day_reset_hour: number; timezone: string } {
    return { day_reset_hour: this.settings.day_reset_hour, timezone: this.tz };
  }

  isTimeGoal(h: Habit): boolean {
    return isQuotaHabit(h);
  }
}
