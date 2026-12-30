/** Automations (add tasks when one is made or finished) and blocker rules (hold tasks back while something is so). */
import {
  automationActionsSchema,
  blockerScopeSchema,
  firstUnsafeMatchesReason,
  NODE_TYPES,
  predicateSchema,
  type JsonValue,
  type NodeType,
} from '@prisms/core';
import { automation_rules, blocker_rules } from '@prisms/db';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { defineTool, type ToolContext } from '../tool';
import { itemRef, ToolError } from '../values';
import { isoRow, wordFor, type World } from '../world';
import type { Command } from '../writer';

const PREDICATE =
  'A condition, or conditions joined with {"all": [...]}, {"any": [...]} or {"not": ...}. A condition is {"fact", "op", "value"}. Facts: node.title, node.description, node.type, node.start_date, node.due_date, node.estimate_minutes, node.completed, node.habit_id, ancestor.type, project.phase (idle, planned, executing, completed), graph.unfinished_predecessors, date.window (today). Ops: eq, ne, gt, gte, lt, lte, matches (a simple regular expression), inside and outside (value {"start", "end"} dates).';
const WEATHER = ' A blocker can also read the forecast: {"fact": "weather.precip_prob", "key": "{today}", "op": "gt", "value": 60} (also high_c, low_c, wind_kph).';

const automations = async (c: ToolContext) => (await c.db.select().from(automation_rules).where(and(eq(automation_rules.user_id, c.userId), isNull(automation_rules.deleted_at)))).map(isoRow);
const blockers = async (c: ToolContext) => (await c.db.select().from(blocker_rules).where(and(eq(blocker_rules.user_id, c.userId), isNull(blocker_rules.deleted_at)))).map(isoRow);

const where = (w: World, id: string): string => {
  const n = w.full.byId.get(id);
  return n ? `${wordFor(n.node_type)} "${w.title(n)}"` : 'something deleted';
};

function automationView(w: World, r: typeof automation_rules.$inferSelect): Record<string, unknown> {
  const actions = automationActionsSchema.safeParse(r.actions).data ?? [];
  return {
    id: r.id,
    when: r.trigger === 'task_completed' ? 'a task is finished' : 'a task is created',
    only_if: r.conditions,
    adds: actions.map((x) => ({
      title: x.template.title,
      description: x.template.description,
      estimate_minutes: x.template.estimate_minutes,
      in: x.template.parent && x.template.parent !== 'same_as_trigger' ? where(w, x.template.parent) : 'the same place',
      due: x.template.due,
      after_the_one_before: x.template.edge_from_slot !== undefined || null,
    })),
    on: r.enabled,
  };
}

function blockerView(w: World, r: typeof blocker_rules.$inferSelect): Record<string, unknown> {
  const scope = blockerScopeSchema.safeParse(r.scope).data;
  return { id: r.id, label: r.label, blocked_while: r.predicate, applies_to: { under: scope?.subtree_of ? where(w, scope.subtree_of) : 'everything', types: (scope?.node_types ?? ['task']).map((t) => wordFor(t)) }, on: r.enabled };
}

export const listRules = defineTool({
  name: 'list_rules',
  title: 'List automations and blocker rules',
  description: 'The automations (what is added when a task is created or finished) and the blocker rules (what holds tasks back, and while what is so).',
  access: 'read',
  input: z.strictObject({}),
  async run(_a, c) {
    const [a, b] = await Promise.all([automations(c), blockers(c)]);
    return { automations: a.map((r) => automationView(c.world, r)), blockers: b.map((r) => blockerView(c.world, r)) };
  },
});

function checkedPredicate(raw: unknown): JsonValue {
  const parsed = predicateSchema.safeParse(raw);
  if (!parsed.success) throw new ToolError(`That is not a condition Prisms can read. ${PREDICATE}`);
  const unsafe = firstUnsafeMatchesReason(parsed.data);
  if (unsafe) throw new ToolError(`The "matches" pattern cannot be used: ${unsafe}.`);
  return parsed.data as JsonValue;
}

export const saveAutomation = defineTool({
  name: 'save_automation',
  title: 'Create or change an automation',
  description: 'An automation adds tasks when a task is created or finished, on every device. Create one, change one by giving `automation`, or turn it on or off with `on`. Remove one with delete_record.',
  access: 'write',
  commands: ['rule.create', 'rule.update', 'rule.toggle'],
  input: z.strictObject({
    automation: z.uuid().optional(),
    when: z.enum(['task_completed', 'task_created']).optional(),
    only_if: z.unknown().optional().describe(`Which tasks set it off. Default: every task. ${PREDICATE}`),
    adds: z
      .array(
        z.strictObject({
          title: z.string().min(1).max(500).describe('May hold {trigger.title} and {trigger.description}.'),
          description: z.string().max(20_000).optional(),
          estimate_minutes: z.number().int().positive().optional(),
          in: itemRef.optional().describe('A project or task group. Default: where the task that set it off is.'),
          due: z.string().optional().describe('From the task that set it off: "trigger.completed_at + P2D" (two days after), or "trigger.created_at + P1W".'),
          after_the_one_before: z.boolean().optional().describe('It waits on the task added just before it.'),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
    on: z.boolean().optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const actions = a.adds?.map((t, slot) => {
      if (t.after_the_one_before && slot === 0) throw new ToolError('The first task added has none before it to wait on.');
      return {
        action: 'spawn_task',
        slot,
        template: {
          title: t.title,
          ...(t.description ? { description: t.description } : {}),
          ...(t.estimate_minutes ? { estimate_minutes: t.estimate_minutes } : {}),
          ...(t.in ? { parent: w.item(t.in, ['project', 'milestone']).id } : {}),
          ...(t.due ? { due: t.due } : {}),
          ...(t.after_the_one_before ? { edge_from_slot: slot - 1 } : {}),
        },
      };
    });
    const conditions = a.only_if === undefined ? undefined : checkedPredicate(a.only_if);
    let id = a.automation;
    if (id === undefined) {
      if (!a.when || !actions) throw new ToolError('A new automation needs `when` and what it `adds`.');
      id = write.newId();
      await write.run({ name: 'rule.create', payload: { id, trigger: a.when, conditions: conditions ?? { all: [] }, actions, ...(a.on !== undefined ? { enabled: a.on } : {}) } });
    } else {
      const patch = { ...(a.when ? { trigger: a.when } : {}), ...(conditions !== undefined ? { conditions } : {}), ...(actions ? { actions } : {}) };
      const commands: Command[] = [];
      if (Object.keys(patch).length > 0) commands.push({ name: 'rule.update', payload: { id, ...patch } });
      if (a.on !== undefined) commands.push({ name: 'rule.toggle', payload: { id, enabled: a.on } });
      if (commands.length === 0) throw new ToolError('Nothing to change.');
      await write.run(...commands);
    }
    return automationView(w, (await automations(c)).find((r) => r.id === id)!);
  },
});

export const saveBlocker = defineTool({
  name: 'save_blocker',
  title: 'Create or change a blocker rule',
  description: 'A blocker rule keeps tasks blocked while something is so ("while rain is likely", "until March"). Create one, change one by giving `blocker`, or turn it on or off with `on`. Remove one with delete_record.',
  access: 'write',
  commands: ['blocker.create', 'blocker.update', 'blocker.toggle'],
  input: z.strictObject({
    blocker: z.uuid().optional(),
    label: z.string().trim().min(1).max(200).optional().describe('Shown on the blocked tasks, for example "Rain forecast".'),
    blocked_while: z.unknown().optional().describe(PREDICATE + WEATHER),
    under: itemRef.nullable().optional().describe('Only what is under this vision, roadmap, project or task group; null: everything.'),
    types: z.array(z.enum(NODE_TYPES)).min(1).optional().describe('Default: tasks.'),
    on: z.boolean().optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const had = a.blocker === undefined ? undefined : (await blockers(c)).find((r) => r.id === a.blocker);
    if (a.blocker !== undefined && !had) throw new ToolError(`There is no blocker rule with id ${a.blocker}. list_rules has them.`);
    const predicate = a.blocked_while === undefined ? undefined : checkedPredicate(a.blocked_while);
    let scope: { subtree_of?: string; node_types?: NodeType[] } | undefined;
    if (a.under !== undefined || a.types !== undefined) {
      scope = { ...(blockerScopeSchema.safeParse(had?.scope).data ?? {}) } as { subtree_of?: string; node_types?: NodeType[] };
      if (a.under === null) delete scope.subtree_of;
      else if (a.under !== undefined) scope.subtree_of = w.item(a.under).id;
      if (a.types !== undefined) scope.node_types = a.types;
    }
    let id = a.blocker;
    if (id === undefined) {
      if (!a.label || predicate === undefined) throw new ToolError('A new blocker rule needs a label and `blocked_while`.');
      id = write.newId();
      await write.run({ name: 'blocker.create', payload: { id, scope: scope ?? {}, predicate, label: a.label, ...(a.on !== undefined ? { enabled: a.on } : {}) } });
    } else {
      const patch = { ...(scope ? { scope } : {}), ...(predicate !== undefined ? { predicate } : {}), ...(a.label ? { label: a.label } : {}) };
      const commands: Command[] = [];
      if (Object.keys(patch).length > 0) commands.push({ name: 'blocker.update', payload: { id, ...patch } });
      if (a.on !== undefined) commands.push({ name: 'blocker.toggle', payload: { id, enabled: a.on } });
      if (commands.length === 0) throw new ToolError('Nothing to change.');
      await write.run(...commands);
    }
    const now = await c.fresh();
    const rule = (await blockers(c)).find((r) => r.id === id)!;
    return { ...blockerView(now, rule), now_blocking: [...now.tree.byId.values()].filter((n) => n.node_type === 'task' && n.completed_at === null && now.blockedBy(n).includes(`blocker rule: ${rule.label}`)).slice(0, 25).map((n) => now.named(n)) };
  },
});

export const ruleTools = [listRules, saveAutomation, saveBlocker];
