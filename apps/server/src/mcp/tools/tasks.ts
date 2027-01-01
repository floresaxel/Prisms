/** Tasks: listing, creating, changing and finishing them, the inbox, checklists, links and templates. */
import {
  applyTaskDefaults,
  EDGE_TYPES,
  EMPTY_TASK_DEFAULTS,
  findEdgeBetween,
  initialSortOrder,
  outgoingEdges,
  readOutcomes,
  readTaskDefaults,
  readTaskDetails,
  readTaskTemplate,
  sortOrderBetween,
  taskTemplatesOf,
  VISION_COLORS,
  withTaskDefaults,
  withTaskDetails,
  type Node,
  type TaskDefaults,
  type TaskDetails,
  type TaskStep,
  type VisionColor,
} from '@prisms/core';
import { z } from 'zod';

import { columnChanges, orderAfter, sameBag, setAttributes } from '../actions';
import { defineTool, type ToolContext } from '../tool';
import { DAY, daySchema, ITEM, itemRef, page, parseDay, parseTime, TIME, timeSchema, ToolError } from '../values';
import type { World } from '../world';
import type { Command } from '../writer';

const TASK = `A task: ${ITEM}.`;
const title = z.string().trim().min(1).max(500);
const text = z.string().max(20_000);
const color = z.enum(VISION_COLORS as unknown as [string, ...string[]]);
const day = (w: World, v: string | null | undefined): string | null | undefined => (v == null ? v : parseDay(v, w.today));

/** Run `work` for each of `items`, one failing without stopping the rest. */
async function eachOne<T, R>(items: readonly T[], label: (x: T) => string, work: (x: T, i: number) => Promise<R>): Promise<{ done: R[]; failed: { item: string; why: string }[] | null }> {
  const done: R[] = [];
  const failed: { item: string; why: string }[] = [];
  for (const [i, x] of items.entries()) {
    try {
      done.push(await work(x, i));
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      failed.push({ item: label(x), why: e.message });
    }
  }
  if (done.length === 0 && failed.length > 0) throw new ToolError(failed.map((f) => (failed.length > 1 ? `${f.item}: ${f.why}` : f.why)).join('\n'));
  return { done, failed: orNull(failed) };
}

/** An answer's list that is only worth a line when there is something in it. */
function orNull<T>(list: T[]): T[] | null {
  return list.length > 0 ? list : null;
}

const views = async (c: ToolContext, ids: readonly string[]) => {
  const now = await c.fresh();
  return ids.map((id) => now.full.byId.get(id)).filter((n): n is Node => !!n).map((n) => now.task(n));
};

// --- listing -------------------------------------------------------------------------------

const STATUSES = ['ongoing', 'scheduled', 'prioritized', 'available', 'blocked', 'unassigned', 'done'] as const;

export const listTasks = defineTool({
  name: 'list_tasks',
  title: 'List tasks',
  description:
    'Tasks matching any mix of filters, with their status, project, dates and estimate. Statuses: ongoing (a timer runs), scheduled (on the Agenda ahead), prioritized (in the current sprint), available (can be started), blocked (waits on something), unassigned (an inbox capture with no project yet), done. Default: every open task.',
  access: 'read',
  input: z.strictObject({
    status: z.array(z.enum(STATUSES)).optional(),
    in: itemRef.optional().describe('Only under this vision, roadmap, project or task group.'),
    habit: itemRef.optional().describe('Only sessions of this habit.'),
    sprint: itemRef.optional(),
    due_from: daySchema.optional().describe(DAY),
    due_to: daySchema.optional().describe(DAY),
    overdue: z.boolean().optional(),
    no_due_date: z.boolean().optional(),
    not_on_agenda: z.boolean().optional().describe('Only tasks with no time ahead on the Agenda.'),
    max_minutes: z.number().int().positive().optional().describe('Only tasks estimated at this many minutes or fewer.'),
    no_estimate: z.boolean().optional(),
    pinned: z.boolean().optional(),
    done_since: daySchema.optional().describe('Finished on or after this day (looks at done tasks).'),
    include_archived: z.boolean().default(false),
    sort: z.enum(['due', 'newest', 'plan', 'shortest', 'unblocks_most']).default('due'),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  async run(a, { world: w }) {
    const from = a.due_from ? parseDay(a.due_from, w.today) : null;
    const to = a.due_to ? parseDay(a.due_to, w.today) : null;
    const since = a.done_since ? parseDay(a.done_since, w.today) : null;
    const root = a.in ? w.item(a.in, ['vision', 'roadmap', 'project', 'milestone']) : null;
    const habit = a.habit ? w.habit(a.habit) : null;
    const sprint = a.sprint ? new Set(w.memberships.filter((m) => m.sprint_id === w.sprint(a.sprint!).id).map((m) => m.node_id)) : null;
    const statuses: readonly string[] = a.status ?? (since ? ['done'] : STATUSES.filter((s) => s !== 'done'));
    const inside = root ? new Set(w.tasksUnder(root.id, true).map((t) => t.id)) : null;
    const under = (n: Node, set: ReadonlySet<string>): boolean => {
      for (let at: Node | undefined = n, hops = 0; at && hops < 16; at = at.parent_id ? w.full.byId.get(at.parent_id) : undefined, hops += 1) if (set.has(at.id)) return true;
      return false;
    };
    let hidden = 0;
    let rows = [...w.full.byId.values()].filter((n) => {
      if (n.node_type !== 'task' && n.node_type !== 'activity') return false;
      const status = n.node_type === 'activity' ? (n.completed_at ? 'done' : 'unassigned') : w.status(n);
      if (!statuses.includes(status)) return false;
      if (inside && !inside.has(n.id)) return false;
      if (habit && n.habit_id !== habit.id) return false;
      if (sprint && !under(n, sprint)) return false;
      if ((from || to || a.overdue) && n.due_date === null) return false;
      if (from && n.due_date! < from) return false;
      if (to && n.due_date! > to) return false;
      if (a.overdue && !(n.due_date! < w.today && n.completed_at === null)) return false;
      if (a.no_due_date && n.due_date !== null) return false;
      if (a.not_on_agenda && w.ctx.hasCommittedBlockAtOrAfter(n.id, w.now)) return false;
      if (a.max_minutes !== undefined && (n.estimate_minutes === null || n.estimate_minutes > a.max_minutes)) return false;
      if (a.no_estimate && n.estimate_minutes !== null) return false;
      if (a.pinned !== undefined && readTaskDetails(n.attributes).pinned !== a.pinned) return false;
      if (since && (n.completed_at === null || w.dayOf(n.completed_at) < since)) return false;
      if (!a.include_archived && w.hidden.has(n.id)) {
        hidden += 1;
        return false;
      }
      return true;
    });
    const newest = (x: Node, y: Node): number => (x.created_at < y.created_at ? 1 : x.created_at > y.created_at ? -1 : 0);
    const holds = new Map<string, number>();
    if (a.sort === 'due') rows.sort((x, y) => ((x.due_date ?? '9999') < (y.due_date ?? '9999') ? -1 : (x.due_date ?? '9999') > (y.due_date ?? '9999') ? 1 : newest(x, y)));
    if (a.sort === 'newest') rows.sort(newest);
    if (a.sort === 'shortest') rows.sort((x, y) => (x.estimate_minutes ?? Infinity) - (y.estimate_minutes ?? Infinity) || newest(x, y));
    if (a.sort === 'plan') {
      const place = new Map<string, number>();
      for (const v of w.visions()) for (const t of w.tasksUnder(v.id, true)) place.set(t.id, place.size);
      rows.sort((x, y) => (place.get(x.id) ?? Infinity) - (place.get(y.id) ?? Infinity) || newest(x, y));
    }
    if (a.sort === 'unblocks_most') {
      const count = (id: string): number => {
        const seen = new Set<string>();
        const stack = [id];
        while (stack.length) {
          for (const { successor_id: next } of outgoingEdges(w.ctx.edgeIndex, stack.pop()!)) {
            if (seen.has(next) || w.tree.byId.get(next)?.completed_at !== null) continue;
            seen.add(next);
            stack.push(next);
          }
        }
        return seen.size;
      };
      for (const n of rows) holds.set(n.id, count(n.id));
      rows = rows.filter((n) => holds.get(n.id)! > 0).sort((x, y) => holds.get(y.id)! - holds.get(x.id)! || newest(x, y));
    }
    const { items, ...rest } = page(rows, a.limit, a.offset);
    return { tasks: items.map((n) => ({ ...w.task(n), holds_up: holds.get(n.id) })), ...rest, left_out: hidden > 0 ? `${hidden} more ${hidden === 1 ? 'is' : 'are'} archived or set aside: include_archived shows them` : null };
  },
});

// --- creating ------------------------------------------------------------------------------

/** The defaults a new task under `parentId` starts with: its project's. */
function defaultsFor(w: World, parentId: string): TaskDefaults {
  const parent = w.full.byId.get(parentId);
  const project = parent?.node_type === 'project' ? parent : parent ? w.above(parent, 'project') : null;
  return project ? readTaskDefaults(project.attributes) : EMPTY_TASK_DEFAULTS;
}

const stepsFor = (c: ToolContext, taskId: string, titles: readonly string[]): Command[] => {
  let prev: string | null = null;
  return titles.map((t) => {
    prev = prev === null ? initialSortOrder() : sortOrderBetween(prev, null);
    return { name: 'step.add', payload: { id: c.write.newId(), task_id: taskId, title: t, sort_order: prev } };
  });
};

/** The outcome of the task's project that `key` names. */
function outcomeOf(project: Node | null, key: string | null): string | null {
  if (key === null) return null;
  const all = readOutcomes(project?.attributes);
  const o = all.find((x) => x.id === key || x.name.toLowerCase() === key.trim().toLowerCase());
  if (!o) throw new ToolError(`Its project has no outcome "${key}". It has: ${all.map((x) => x.name).join(', ') || 'none'}.`);
  return o.id;
}

const newTask = z.strictObject({
  title,
  in: itemRef.optional().describe('The project or task group it belongs to.'),
  habit: itemRef.optional().describe('Instead of `in`: a session of this habit or skill, whose clocked time counts as practice.'),
  description: text.optional().describe('Markdown.'),
  estimate_minutes: z.number().int().positive().max(60_000).optional(),
  starts: daySchema.optional().describe(DAY),
  due: daySchema.optional().describe(DAY),
  location: z.string().max(200).optional(),
  steps: z.array(z.string().trim().min(1).max(500)).max(100).optional().describe('Its checklist.'),
  depends_on: z.array(itemRef).optional().describe('Tasks that have to finish first: ids, short ids, or the exact title of an earlier task in this call.'),
  template: itemRef.optional().describe('Make it from this template ("T3"): what is given here wins over what the template says.'),
  outcome: z.string().optional().describe("The id or name of one of its project's outcomes it works toward."),
  pinned: z.boolean().optional(),
});

export const createTasks = defineTool({
  name: 'create_tasks',
  title: 'Create tasks',
  description:
    "Create one or more tasks. Every task belongs to a project or task group (`in`), or is a session of a habit; for a loose thought with no home yet, use capture. What is left out is filled from the project's task defaults. Tasks that build on each other can be linked in the same call through depends_on.",
  access: 'write',
  commands: ['node.create', 'step.add', 'edge.create'],
  input: z.strictObject({ tasks: z.array(newTask).min(1).max(50) }),
  async run({ tasks }, c) {
    const { world: w, write } = c;
    const last = new Map<string, string>();
    const made = new Map<string, string>();
    const { done, failed } = await eachOne(
      tasks,
      (t) => t.title,
      async (t) => {
        if ((t.in === undefined) === (t.habit === undefined)) throw new ToolError('Give either `in` (a project or task group) or `habit`. For something with no home yet, use capture.');
        const id = write.newId();
        const parent = t.in === undefined ? null : w.item(t.in, ['project', 'milestone']);
        const habit = t.habit === undefined ? null : w.habit(t.habit);
        const project = !parent ? null : parent.node_type === 'project' ? parent : w.above(parent, 'project');
        const template = t.template === undefined ? null : readTaskTemplate(w.item(t.template, ['template']));
        const location = t.location ?? template?.location ?? '';
        const filled = applyTaskDefaults(parent ? defaultsFor(w, parent.id) : EMPTY_TASK_DEFAULTS, {
          estimateMinutes: t.estimate_minutes ?? template?.estimateMinutes ?? undefined,
          description: t.description ?? template?.description,
          attributes: location ? { location } : {},
        });
        const details: Partial<TaskDetails> = { ...(t.pinned ? { pinned: true } : {}), ...(t.outcome !== undefined ? { outcomeId: outcomeOf(project, t.outcome) } : {}) };
        const attributes = withTaskDetails(filled.attributes ?? {}, details);
        const key = parent?.id ?? `habit:${habit!.id}`;
        const before = last.get(key);
        const order = before !== undefined ? sortOrderBetween(before, null) : orderAfter(parent ? w.children(parent.id, true) : [...w.full.byId.values()].filter((n) => n.habit_id === habit!.id));
        const starts = day(w, t.starts);
        const due = day(w, t.due);
        const waits = (t.depends_on ?? []).map((ref) => made.get(ref.trim().toLowerCase()) ?? w.item(ref, ['task']).id);
        const steps = t.steps?.length ? t.steps : template?.steps.length ? template.steps : filled.steps;
        await write.run(
          {
            name: 'node.create',
            payload: {
              id,
              node_type: 'task',
              title: t.title,
              sort_order: order,
              ...(parent ? { parent_id: parent.id } : { habit_id: habit!.id }),
              ...(filled.description ? { description: filled.description } : {}),
              ...(filled.estimateMinutes ? { estimate_minutes: filled.estimateMinutes } : {}),
              ...(starts ? { start_date: starts } : {}),
              ...(due ? { due_date: due } : {}),
              ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
              ...(template ? { template_id: template.id } : {}),
            },
          },
          ...stepsFor(c, id, steps),
          ...waits.map((p): Command => ({ name: 'edge.create', payload: { id: write.newId(), predecessor_id: p, successor_id: id } })),
        );
        last.set(key, order);
        made.set(t.title.trim().toLowerCase(), id);
        return id;
      },
    );
    return { created: await views(c, done), not_created: failed };
  },
});

export const capture = defineTool({
  name: 'capture',
  title: 'Capture to the inbox',
  description: 'Put quick thoughts in the inbox (Unassigned) without deciding where they belong. Give them a project later with assign_captures.',
  access: 'write',
  commands: ['node.create'],
  input: z.strictObject({ items: z.array(z.strictObject({ title, due: daySchema.optional().describe(DAY) })).min(1).max(50) }),
  async run({ items }, c) {
    const { world: w, write } = c;
    let order = orderAfter([...w.full.byId.values()].filter((n) => n.node_type === 'activity'));
    const ids: string[] = [];
    const commands = items.map((x): Command => {
      const id = write.newId();
      ids.push(id);
      const due = day(w, x.due);
      const at = order;
      order = sortOrderBetween(order, null);
      return { name: 'node.create', payload: { id, node_type: 'activity', title: x.title, sort_order: at, ...(due ? { due_date: due } : {}) } };
    });
    await write.run(...commands);
    return { captured: await views(c, ids) };
  },
});

export const assignCaptures = defineTool({
  name: 'assign_captures',
  title: 'Give captures a home',
  description: "Turn inbox captures into tasks of a project or task group, or sessions of a habit. They take the project's task defaults for what they do not have.",
  access: 'write',
  commands: ['activity.promote', 'node.set_estimate', 'node.set_description', 'node.set_attributes', 'step.add'],
  input: z.strictObject({ captures: z.array(itemRef).min(1).max(50), to: itemRef.optional().describe('A project or task group.'), habit: itemRef.optional().describe('Or a habit.') }),
  async run(a, c) {
    const { world: w, write } = c;
    if ((a.to === undefined) === (a.habit === undefined)) throw new ToolError('Give either `to` (a project or task group) or `habit`.');
    const parent = a.to === undefined ? null : w.item(a.to, ['project', 'milestone']);
    const habit = a.habit === undefined ? null : w.habit(a.habit);
    const { done, failed } = await eachOne(
      a.captures,
      (x) => x,
      async (ref) => {
        const n = w.item(ref, ['activity'], 'inbox capture');
        const commands: Command[] = [{ name: 'activity.promote', payload: { id: n.id, ...(parent ? { parent_id: parent.id } : { habit_id: habit!.id }) } }];
        if (parent) {
          const filled = applyTaskDefaults(defaultsFor(w, parent.id), { ...(n.estimate_minutes !== null ? { estimateMinutes: n.estimate_minutes } : {}), description: n.description, attributes: n.attributes });
          commands.push(...columnChanges(n, { ...(n.estimate_minutes === null && filled.estimateMinutes ? { estimate: filled.estimateMinutes } : {}), ...(n.description.trim() === '' && filled.description ? { description: filled.description } : {}) }));
          if (filled.attributes && !sameBag(filled.attributes, n.attributes)) commands.push(setAttributes(n.id, filled.attributes));
          if (!w.steps.get(n.id)?.length) commands.push(...stepsFor(c, n.id, filled.steps));
        }
        await write.run(...commands);
        return n.id;
      },
    );
    return { assigned: await views(c, done), not_assigned: failed };
  },
});

// --- changing ------------------------------------------------------------------------------

export const updateTasks = defineTool({
  name: 'update_tasks',
  title: 'Change tasks',
  description: 'Change one or more tasks or captures: only the fields given change, and null clears a date or an estimate. To finish a task use complete_tasks; to put it at a time of day use schedule_blocks.',
  access: 'write',
  idempotent: true,
  commands: ['node.rename', 'node.set_description', 'node.set_dates', 'node.set_estimate', 'node.set_attributes', 'node.move'],
  input: z.strictObject({
    updates: z
      .array(
        z.strictObject({
          task: itemRef.describe(TASK),
          title: title.optional(),
          description: text.optional().describe('Markdown. Replaces what is there.'),
          estimate_minutes: z.number().int().positive().max(60_000).nullable().optional(),
          starts: daySchema.nullable().optional(),
          due: daySchema.nullable().optional(),
          in: itemRef.optional().describe('Move it to this project or task group.'),
          location: z.string().max(200).optional().describe("'' clears it."),
          pinned: z.boolean().optional().describe('Keep it on top of every list.'),
          color: color.nullable().optional().describe('Its color on the Agenda; null follows its vision.'),
          outcome: z.string().nullable().optional().describe("One of its project's outcomes, by id or name."),
        }),
      )
      .min(1)
      .max(50),
  }),
  async run({ updates }, c) {
    const { world: w, write } = c;
    const { done, failed } = await eachOne(
      updates,
      (u) => u.task,
      async (u) => {
        const n = w.item(u.task, ['task', 'activity'], 'task');
        const commands = columnChanges(n, { title: u.title, description: u.description, starts: day(w, u.starts), due: day(w, u.due), estimate: u.estimate_minutes });
        let project = w.above(n, 'project');
        if (u.in !== undefined) {
          if (n.node_type === 'activity') throw new ToolError('An inbox capture gets its project with assign_captures.');
          const to = w.item(u.in, ['project', 'milestone']);
          project = to.node_type === 'project' ? to : w.above(to, 'project');
          if (to.id !== n.parent_id) commands.push({ name: 'node.move', payload: { id: n.id, new_parent_id: to.id, sort_order: orderAfter(w.children(to.id, true)) } });
        }
        const attributes = withTaskDetails(n.attributes, {
          ...(u.location !== undefined ? { location: u.location } : {}),
          ...(u.pinned !== undefined ? { pinned: u.pinned } : {}),
          ...(u.color !== undefined ? { agendaColor: u.color as VisionColor | null } : {}),
          ...(u.outcome !== undefined ? { outcomeId: outcomeOf(project, u.outcome) } : {}),
        });
        if (!sameBag(attributes, n.attributes)) commands.push(setAttributes(n.id, attributes));
        await write.run(...commands);
        return n.id;
      },
    );
    return { tasks: await views(c, done), not_changed: failed };
  },
});

export const completeTasks = defineTool({
  name: 'complete_tasks',
  title: 'Finish or reopen tasks',
  description: 'Mark tasks (or captures) done, stopping any timer on them; `as: "dropped"` closes one that will not be done, so it stops counting. `done: false` reopens them. A task that has to wait for another to finish cannot be completed first.',
  access: 'write',
  idempotent: true,
  commands: ['node.check_off', 'node.uncheck'],
  input: z.strictObject({
    tasks: z.array(itemRef).min(1).max(100).describe(TASK),
    done: z.boolean().default(true),
    as: z.enum(['completed', 'dropped']).default('completed'),
    at: timeSchema.optional().describe(`When it was finished, if not now: ${TIME}.`),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const at = a.at ? parseTime(a.at, w.tz) : w.now;
    if (at > w.now + 60_000) throw new ToolError('A task cannot be finished in the future.');
    const before = new Set([...w.full.byId.values()].filter((n) => n.completed_at !== null).map((n) => n.id));
    const made = new Set(w.allNodes.map((n) => n.id));
    const { done, failed } = await eachOne(
      a.tasks,
      (x) => x,
      async (ref) => {
        const n = w.item(ref, ['task', 'activity'], 'task (a project finishes by itself when its tasks are done)');
        if (!a.done) await write.run({ name: 'node.uncheck', payload: { id: n.id } });
        else if (!before.has(n.id) || (n.completion_disposition === 'obsolete') !== (a.as === 'dropped')) {
          await write.run({ name: 'node.check_off', payload: { id: n.id, completed_at: new Date(at).toISOString(), disposition: a.as === 'dropped' ? 'obsolete' : 'completed' } });
        }
        return n.id;
      },
    );
    const now = await c.fresh();
    const ids = new Set(done);
    const waiting = new Set(done.flatMap((id) => outgoingEdges(w.ctx.edgeIndex, id).map((e) => e.successor_id)));
    return {
      tasks: done.map((id) => now.task(now.item(id))),
      not_changed: failed,
      now_unblocked: a.done ? orNull([...waiting].map((id) => now.tree.byId.get(id)).filter((n): n is Node => !!n && n.node_type === 'task' && !ids.has(n.id) && w.status(w.item(n.id)) === 'blocked' && now.status(n) !== 'blocked').map((n) => now.named(n))) : null,
      left_on_agenda: a.done ? now.leftOnAgenda(done) : null,
      // an automation answers a finished task in the same step
      added_by_automations: orNull([...now.full.byId.values()].filter((n) => !made.has(n.id)).map((n) => now.task(n))),
    };
  },
});

// --- checklists ----------------------------------------------------------------------------

function findStep(steps: readonly TaskStep[], key: string): TaskStep {
  const k = key.trim();
  const hit = steps.find((s) => s.id === k) ?? steps.find((s) => s.title.toLowerCase() === k.toLowerCase()) ?? (/^\d+$/.test(k) ? steps[Number(k) - 1] : undefined);
  if (!hit) throw new ToolError(`The task has no step "${key}". Its steps: ${steps.map((s, i) => `${i + 1}. ${s.title}`).join('; ') || 'none'}.`);
  return hit;
}
const stepRef = z.string().trim().min(1).max(500);

export const editSteps = defineTool({
  name: 'edit_steps',
  title: "Edit a task's checklist",
  description: "Add, tick, untick, rename, remove or reorder the steps of a task's checklist. A step is named by its id, its title, or its number (1 is the first).",
  access: 'write',
  commands: ['step.add', 'step.toggle', 'step.rename', 'step.remove', 'step.reorder'],
  input: z.strictObject({
    task: itemRef.describe(TASK),
    add: z.array(stepRef).max(100).optional(),
    tick: z.array(stepRef).optional(),
    untick: z.array(stepRef).optional(),
    rename: z.array(z.strictObject({ step: stepRef, title: z.string().trim().min(1).max(500) })).optional(),
    remove: z.array(stepRef).optional(),
    order: z.array(stepRef).optional().describe('Steps in their new order, those renamed or added here included; those left out follow in the order they had.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const n = w.item(a.task, ['task'], 'task (a capture gets a checklist once it has a project)');
    const steps = w.steps.get(n.id) ?? [];
    const removed = new Set((a.remove ?? []).map((k) => findStep(steps, k).id));
    const commands: Command[] = [];
    for (const k of a.tick ?? []) commands.push({ name: 'step.toggle', payload: { id: findStep(steps, k).id, done: true } });
    for (const k of a.untick ?? []) commands.push({ name: 'step.toggle', payload: { id: findStep(steps, k).id, done: false } });
    for (const r of a.rename ?? []) commands.push({ name: 'step.rename', payload: { id: findStep(steps, r.step).id, title: r.title } });
    for (const id of removed) commands.push({ name: 'step.remove', payload: { id } });
    type Step = Pick<TaskStep, 'id' | 'title'> & { sort_order: string | null };
    const added = (a.add ?? []).map((t): Step => ({ id: write.newId(), title: t, sort_order: null }));
    let list: Step[] = [...steps.filter((s) => !removed.has(s.id)), ...added];
    if (a.order) {
      // the order may use the names this same call gives
      const renamed = new Map((a.rename ?? []).map((r) => [r.title.toLowerCase(), findStep(steps, r.step)]));
      const named = (k: string): Step => {
        const key = k.trim().toLowerCase();
        const known = steps.some((s) => s.id === k.trim() || s.title.toLowerCase() === key);
        return (known ? undefined : (renamed.get(key) ?? added.find((s) => s.title.toLowerCase() === key))) ?? findStep(steps, k);
      };
      list = [...new Set([...a.order.map(named).filter((s) => !removed.has(s.id)), ...list])];
    }
    let last: string | null = null;
    for (const s of list) {
      if (!a.order && s.sort_order !== null) {
        last = s.sort_order;
        continue;
      }
      try {
        last = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      } catch {
        last = initialSortOrder();
      }
      if (s.sort_order === null) commands.push({ name: 'step.add', payload: { id: s.id, task_id: n.id, title: s.title, sort_order: last } });
      else if (s.sort_order !== last) commands.push({ name: 'step.reorder', payload: { id: s.id, sort_order: last } });
    }
    if (commands.length === 0) throw new ToolError('Nothing to change: give at least one of add, tick, untick, rename, remove or order.');
    await write.run(...commands);
    const now = await c.fresh();
    return { task: now.named(now.item(n.id)), steps: (now.steps.get(n.id) ?? []).map((s) => ({ id: s.id, title: s.title, done: s.done })) };
  },
});

// --- links ---------------------------------------------------------------------------------

export const linkItems = defineTool({
  name: 'link_items',
  title: 'Link what waits on what',
  description: 'Add or remove dependencies between two tasks, or two projects: `first` comes before `then`. FS (the default): `then` waits until `first` is finished. SS: until it has started. FF and SF hold back finishing instead. Links that would make a loop are refused.',
  access: 'write',
  commands: ['edge.create', 'edge.delete'],
  input: z.strictObject({
    add: z.array(z.strictObject({ first: itemRef, then: itemRef, kind: z.enum(EDGE_TYPES).default('FS'), lag_minutes: z.number().int().optional().describe('Time to leave between the two.') })).max(100).optional(),
    remove: z.array(z.strictObject({ first: itemRef, then: itemRef })).max(100).optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const pair = (l: { first: string; then: string }): [Node, Node] => [w.item(l.first), w.item(l.then)];
    const commands: Command[] = [];
    const said: string[] = [];
    for (const l of a.remove ?? []) {
      const [x, y] = pair(l);
      const e = findEdgeBetween(w.ctx.edgeIndex, x.id, y.id);
      if (!e) throw new ToolError(`${w.named(y)} does not wait on ${w.named(x)}.`);
      commands.push({ name: 'edge.delete', payload: { id: e.id } });
      said.push(`${w.named(y)} no longer waits on ${w.named(x)}`);
    }
    for (const l of a.add ?? []) {
      const [x, y] = pair(l);
      if (x.node_type !== y.node_type) throw new ToolError(`${w.named(x)} and ${w.named(y)} are not the same kind of item: link two tasks, or two projects.`);
      const e = findEdgeBetween(w.ctx.edgeIndex, x.id, y.id);
      // a link's kind is not editable: it is made again
      if (e) commands.push({ name: 'edge.delete', payload: { id: e.id } });
      commands.push({ name: 'edge.create', payload: { id: write.newId(), predecessor_id: x.id, successor_id: y.id, edge_type: l.kind, ...(l.lag_minutes !== undefined ? { lag_minutes: l.lag_minutes } : {}) } });
      said.push(`${w.named(y)} waits on ${w.named(x)} (${l.kind})`);
    }
    if (commands.length === 0) throw new ToolError('Give links to add or remove.');
    await write.run(...commands);
    return { links: said };
  },
});

// --- templates -----------------------------------------------------------------------------

export const listTemplates = defineTool({
  name: 'list_templates',
  title: 'List task templates',
  description: 'The task templates: a name, duration, details, location and checklist kept to make the same task again. Use one with create_tasks (`template`).',
  access: 'read',
  input: z.strictObject({}),
  async run(_a, { world: w }) {
    return { templates: taskTemplatesOf(w.full).map((t) => ({ id: t.id, ref: t.ref, title: t.title, description: t.description, estimate_minutes: t.estimateMinutes, location: t.location, steps: t.steps })) };
  },
});

export const saveTemplate = defineTool({
  name: 'save_template',
  title: 'Create or change a task template',
  description: 'Create a task template, change one by giving `template`, or keep an existing task as one with `from_task` (its name, duration, details, location and checklist).',
  access: 'write',
  commands: ['node.create', 'node.rename', 'node.set_description', 'node.set_estimate', 'node.set_attributes'],
  input: z.strictObject({
    template: itemRef.optional(),
    from_task: itemRef.optional(),
    title: title.optional(),
    description: text.optional(),
    estimate_minutes: z.number().int().positive().max(60_000).nullable().optional(),
    location: z.string().max(200).optional(),
    steps: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const view = async (id: string) => {
      const now = await c.fresh();
      const t = readTaskTemplate(now.item(id));
      return { id, ref: t.ref, title: t.title, description: t.description, estimate_minutes: t.estimateMinutes, location: t.location, steps: t.steps };
    };
    const bag = (from: Readonly<Record<string, unknown>>, location: string | undefined, steps: readonly string[] | undefined) =>
      withTaskDefaults(from, { ...(location !== undefined ? { location } : {}), ...(steps !== undefined ? { steps } : {}) });
    if (a.template !== undefined) {
      const n = w.item(a.template, ['template']);
      const next = bag(n.attributes, a.location, a.steps);
      await write.run(...columnChanges(n, { title: a.title, description: a.description, estimate: a.estimate_minutes }), ...(sameBag(next, n.attributes) ? [] : [setAttributes(n.id, next)]));
      return view(n.id);
    }
    const task = a.from_task === undefined ? null : w.item(a.from_task, ['task']);
    const name = a.title ?? task?.title;
    if (!name) throw new ToolError('A new template needs a title, or a task to make it from.');
    const id = write.newId();
    const estimate = a.estimate_minutes === undefined ? (task?.estimate_minutes ?? null) : a.estimate_minutes;
    const description = a.description ?? task?.description ?? '';
    const attributes = bag({}, a.location ?? (task ? readTaskDetails(task.attributes).location : ''), a.steps ?? (task ? (w.steps.get(task.id) ?? []).map((s) => s.title) : []));
    await write.run({
      name: 'node.create',
      payload: {
        id,
        node_type: 'template',
        title: name,
        sort_order: orderAfter([...w.full.byId.values()].filter((n) => n.node_type === 'template')),
        ...(description ? { description } : {}),
        ...(estimate ? { estimate_minutes: estimate } : {}),
        ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
      },
    });
    return view(id);
  },
});

export const taskTools = [listTasks, createTasks, updateTasks, completeTasks, capture, assignCaptures, editSteps, linkItems, listTemplates, saveTemplate];
