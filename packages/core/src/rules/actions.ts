/**
 * Automation actions (§9.3): the `automation_rules.actions` jsonb grammar —
 * spawn_task templates with `{trigger.*}` interpolation, trigger-relative
 * dates, and slot-relative dependency edges.
 *
 * All time math reads the triggering fact's timestamps, never the wall clock
 * (§9.3) — duplicate server backstop runs are mathematically identical.
 */
import { z } from 'zod';

import type { Node } from '../domain/entities';
import { edgeTypeSchema, MAX_DESCRIPTION_LENGTH, MAX_PLAN_MINUTES, MAX_TITLE_LENGTH } from '../domain/entities';
import { uuidSchema, type IsoDate } from '../domain/primitives';
import type { FactContext } from '../status/context';
import { parseIsoDurationMs } from '../time/duration';
import { isoToEpochMillis, type EpochMillis } from '../time/instant';

/**
 * §10.2 (V6): the code-level version of the action-template semantics in this
 * module. Bumped whenever the meaning of `spawn_task` interpolation, date
 * resolution, or edge derivation changes — so spawned-row provenance and drift
 * items can attribute WHICH template generation produced a row (paired with the
 * data-level `automation_rules.rule_version`). Read-only constant, not a payload.
 */
export const TEMPLATE_VERSION = 1;

export const spawnTaskTemplateSchema = z.strictObject({
  /** Supports `{trigger.title}` / `{trigger.description}` / `{trigger.type}` / `{trigger.id}`. */
  title: z.string().min(1).max(MAX_TITLE_LENGTH),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
  estimate_minutes: z.number().int().positive().max(MAX_PLAN_MINUTES).optional(),
  /**
   * 'same_as_trigger' (default) copies the trigger's justification — both
   * parent_id and habit_id (§6.7 I3 holds because the trigger held it). An
   * explicit uuid re-parents under that node.
   */
  parent: z.union([z.literal('same_as_trigger'), uuidSchema]).optional(),
  /** Trigger-relative date, e.g. 'trigger.completed_at + P2D' (§9.3). */
  due: z.string().max(100).optional(),
  /** Dependency from an earlier slot's spawned task to this one. */
  edge_from_slot: z.number().int().nonnegative().optional(),
  edge_type: edgeTypeSchema.optional(),
  lag_minutes: z.number().int().min(-MAX_PLAN_MINUTES).max(MAX_PLAN_MINUTES).optional(),
});
export type SpawnTaskTemplate = z.infer<typeof spawnTaskTemplateSchema>;

export const automationActionSchema = z.strictObject({
  action: z.literal('spawn_task'),
  slot: z.number().int().nonnegative(),
  template: spawnTaskTemplateSchema,
});
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const automationActionsSchema = z
  .array(automationActionSchema)
  .min(1)
  .max(20)
  .superRefine((actions, ctx) => {
    const slots = new Set<number>();
    for (const action of actions) {
      if (slots.has(action.slot)) {
        ctx.addIssue({ code: 'custom', message: `duplicate slot ${action.slot}` });
      }
      slots.add(action.slot);
    }
    for (const action of actions) {
      const from = action.template.edge_from_slot;
      if (from === undefined) continue;
      if (from === action.slot) {
        ctx.addIssue({ code: 'custom', message: `slot ${action.slot} cannot depend on itself` });
      } else if (!slots.has(from)) {
        ctx.addIssue({
          code: 'custom',
          message: `edge_from_slot ${from} does not exist in this action list`,
        });
      }
    }
  });

const INTERPOLATION_REGEX = /\{trigger\.(\w+)\}/g;

/** What a `{trigger.*}` placeholder stands for; an unknown one stays literal. */
function placeholderValue(whole: string, field: string, trigger: Node): string {
  switch (field) {
    case 'title':
      return trigger.title;
    case 'description':
      return trigger.description;
    case 'type':
      return trigger.node_type;
    case 'id':
      return trigger.id;
    default:
      return whole;
  }
}

/**
 * `{trigger.*}` placeholders; unknown ones stay literal (visible, deterministic).
 *
 * At most `maxLength` characters, and never more than one placeholder past it on the
 * way there (V-06): a template naming `{trigger.description}` hundreds of times would
 * otherwise grow a 20 KB text into megabytes, and the task it makes into gigabytes.
 */
export function interpolate(template: string, trigger: Node, maxLength = MAX_DESCRIPTION_LENGTH): string {
  let out = '';
  let from = 0;
  for (const match of template.matchAll(INTERPOLATION_REGEX)) {
    out += template.slice(from, match.index) + placeholderValue(match[0], match[1]!, trigger);
    from = match.index + match[0].length;
    if (out.length >= maxLength) return out.slice(0, maxLength);
  }
  return (out + template.slice(from)).slice(0, maxLength);
}

const DATE_EXPRESSION_REGEX =
  /^trigger\.(completed_at|created_at)(?:\s*([+-])\s*(\S+))?$/;

/**
 * Resolves a §9.3 trigger-relative date expression to the user's civil date
 * (instant + offset, then day-bucketed — a 23:30 completion plus P2D lands on
 * the local date the user expects). Returns null when the expression is
 * malformed or references a timestamp the trigger does not carry (e.g.
 * completed_at on a task_created trigger) — the spawned task simply gets no
 * due date, deterministically.
 */
export function resolveTriggerDate(
  expression: string,
  trigger: Node,
  ctx: FactContext,
): IsoDate | null {
  const match = DATE_EXPRESSION_REGEX.exec(expression.trim());
  if (!match) return null;
  const [, field, sign, duration] = match;
  const base = field === 'completed_at' ? trigger.completed_at : trigger.created_at;
  if (base === null) return null;
  let instant = isoToEpochMillis(base);
  if (duration !== undefined) {
    const ms = parseIsoDurationMs(duration);
    if (ms === null) return null;
    instant = (instant + (sign === '-' ? -ms : ms)) as EpochMillis;
  }
  return ctx.today(instant);
}
