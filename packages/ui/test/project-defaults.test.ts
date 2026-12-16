/**
 * Project task defaults + estimated duration: the attribute helpers, and the
 * command layer filling a new task's blanks from its project.
 */
import { describe, expect, it } from 'vitest';

import { buildTreeIndex, defaultCommandMeta, type OverlayEffect } from '@prisms/core';

import { createCommands, type CommandContext } from '../src/powersync/commands';
import { readTaskTemplate, taskTemplatesOf } from '../src/task-templates';
import type { OverlayStore, PendingCommand } from '../src/powersync/overlay-store';
import {
  applyTaskDefaults,
  durationEndDate,
  EMPTY_TASK_DEFAULTS,
  formatDuration,
  hasTaskDefaults,
  readDurationEstimate,
  readTaskDefaults,
  withDurationEstimate,
  withTaskDefaults,
} from '../src/project-defaults';

const ROADMAP = '11111111-1111-7111-8111-111111111111';
const PROJECT = '22222222-2222-7222-8222-222222222222';
const MILESTONE = '33333333-3333-7333-8333-333333333333';
const PLAIN = '44444444-4444-7444-8444-444444444444';
const CAPTURE = '55555555-5555-7555-8555-555555555555';
const TASK = '66666666-6666-7666-8666-666666666666';

describe('task defaults — attributes', () => {
  it('reads nothing set as all "per task"', () => {
    expect(readTaskDefaults(undefined)).toEqual(EMPTY_TASK_DEFAULTS);
    expect(readTaskDefaults({ task_defaults: 'junk' })).toEqual(EMPTY_TASK_DEFAULTS);
    expect(hasTaskDefaults(EMPTY_TASK_DEFAULTS)).toBe(false);
  });

  it('patches fields in, keeps other keys, and drops the key once every field is blank', () => {
    const a = withTaskDefaults({ tags: ['x'] }, { estimateMinutes: 45, location: '  Studio  ', steps: [' Draft ', '', 'Review'] });
    expect(a).toEqual({ tags: ['x'], task_defaults: { estimate_minutes: 45, location: 'Studio', steps: ['Draft', 'Review'] } });
    expect(readTaskDefaults(a)).toEqual({ estimateMinutes: 45, description: '', location: 'Studio', steps: ['Draft', 'Review'] });
    const b = withTaskDefaults(a, { description: 'Notes\n' });
    expect(readTaskDefaults(b).description).toBe('Notes');
    const cleared = withTaskDefaults(b, { estimateMinutes: null, location: '', steps: [], description: '   ' });
    expect(cleared).toEqual({ tags: ['x'] });
  });

  it('ignores malformed stored values', () => {
    const d = readTaskDefaults({ task_defaults: { estimate_minutes: -5, location: 3, steps: ['ok', 7, '  '] } });
    expect(d).toEqual({ estimateMinutes: null, description: '', location: '', steps: ['ok'] });
  });

  it('fills only what the task was not given', () => {
    const defaults = { estimateMinutes: 60, description: 'Template', location: 'Office', steps: ['A'] };
    expect(applyTaskDefaults(defaults, {})).toEqual({
      estimateMinutes: 60,
      description: 'Template',
      attributes: { location: 'Office' },
      steps: ['A'],
    });
    expect(applyTaskDefaults(defaults, { estimateMinutes: 15, description: 'Mine', attributes: { location: 'Home', outcome_id: 'o' } })).toEqual({
      estimateMinutes: 15,
      description: 'Mine',
      attributes: { location: 'Home', outcome_id: 'o' },
      steps: ['A'],
    });
    expect(applyTaskDefaults(EMPTY_TASK_DEFAULTS, {})).toEqual({ steps: [] });
  });
});

describe('estimated duration', () => {
  it('reads, writes and clears', () => {
    const a = withDurationEstimate({ size: 'm' }, { amount: 6, unit: 'weeks' });
    expect(readDurationEstimate(a)).toEqual({ amount: 6, unit: 'weeks' });
    expect(formatDuration(readDurationEstimate(a))).toBe('6 weeks');
    expect(formatDuration({ amount: 1, unit: 'months' })).toBe('1 month');
    expect(withDurationEstimate(a, null)).toEqual({ size: 'm' });
    expect(readDurationEstimate({ duration_estimate: { amount: 0, unit: 'weeks' } })).toBeNull();
    expect(readDurationEstimate({ duration_estimate: { amount: 2, unit: 'fortnights' } })).toBeNull();
  });

  it('counts the start day as day one', () => {
    expect(durationEndDate('2026-12-14', { amount: 1, unit: 'days' })).toBe('2026-12-14');
    expect(durationEndDate('2026-12-14', { amount: 5, unit: 'days' })).toBe('2026-12-18');
    expect(durationEndDate('2026-12-14', { amount: 2, unit: 'weeks' })).toBe('2026-12-27');
    expect(durationEndDate('2026-03-15', { amount: 1, unit: 'months' })).toBe('2026-04-14');
    expect(durationEndDate('2026-11-01', { amount: 3, unit: 'months' })).toBe('2027-01-31');
    expect(durationEndDate('2027-01-31', { amount: 1, unit: 'months' })).toBe('2027-02-28');
    expect(durationEndDate('nope', { amount: 1, unit: 'days' })).toBeNull();
  });
});

// --- the command layer -------------------------------------------------------

const node = (id: string, parent: string | null, type: string, attributes: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id,
  user_id: 'u1',
  parent_id: parent,
  node_type: type,
  title: type,
  sort_order: 'a0',
  description: '',
  estimate_minutes: null,
  attributes: JSON.stringify(attributes),
  deleted_at: null,
  ...extra,
});

function storeWith(nodes: Record<string, unknown>[], steps: Record<string, unknown>[] = []) {
  const commands: PendingCommand[] = [];
  const effects: OverlayEffect[] = [];
  const store: OverlayStore = {
    async enqueue(command, cmdEffects, dependsOn = []) {
      const meta = defaultCommandMeta([...dependsOn]);
      commands.push({ ...command, command_version: meta.command_version, schema_version: meta.schema_version, client_version: null, depends_on: [...dependsOn] });
      effects.push(...cmdEffects);
    },
    async pendingCommands() {
      return commands;
    },
    async effectsFor(table) {
      return effects.filter((e) => e.table === table);
    },
    async replicaRows(table) {
      return table === 'nodes' ? nodes : table === 'task_steps' ? steps : [];
    },
    async markApplied() {},
    async reconcileConfirmed() {
      return { cleared: [] };
    },
    async rollbackRejected() {},
    async reviewItems() {
      return [];
    },
  };
  return { store, commands };
}

const ctx: CommandContext = { userId: 'u1', deviceId: 'dev-1', now: () => '2026-12-11T00:00:00.000Z' };
const deps = () => {
  let n = 0;
  return { mintId: () => `cmd-${++n}`, nextHlc: () => `hlc-${n}`, now: () => '2026-12-11T00:00:00.000Z' };
};

const DEFAULTS = { task_defaults: { estimate_minutes: 90, description: 'Checklist below', location: 'Studio', steps: ['Draft', 'Review'] } };
const tree = () => [
  node(ROADMAP, null, 'roadmap'),
  node(PROJECT, ROADMAP, 'project', DEFAULTS),
  node(MILESTONE, PROJECT, 'milestone'),
  node(PLAIN, ROADMAP, 'project'),
  node(CAPTURE, null, 'activity'),
];

describe('createTask takes its project’s defaults', () => {
  it('a task in a project with defaults starts with them, steps in order', async () => {
    const { store, commands } = storeWith(tree());
    const id = await createCommands(store, ctx, deps()).createTask({ id: TASK, parentId: PROJECT, title: 'T', sortOrder: 'a0' });
    expect(id).toBe(TASK);
    expect(commands.map((c) => c.name)).toEqual(['node.create', 'step.add', 'step.add']);
    expect(commands[0]!.payload).toMatchObject({ estimate_minutes: 90, description: 'Checklist below', attributes: { location: 'Studio' } });
    const steps = commands.slice(1).map((c) => c.payload as { task_id: string; title: string; sort_order: string });
    expect(steps.map((s) => [s.task_id, s.title])).toEqual([
      [TASK, 'Draft'],
      [TASK, 'Review'],
    ]);
    expect(steps[0]!.sort_order < steps[1]!.sort_order).toBe(true);
  });

  it('a task under a milestone gets its project’s defaults; what the creator gave wins', async () => {
    const { store, commands } = storeWith(tree());
    await createCommands(store, ctx, deps()).createTask({
      parentId: MILESTONE,
      title: 'T',
      sortOrder: 'a0',
      estimateMinutes: 20,
      attributes: { outcome_id: 'o1' },
    });
    expect(commands[0]!.payload).toMatchObject({
      estimate_minutes: 20,
      description: 'Checklist below',
      attributes: { outcome_id: 'o1', location: 'Studio' },
    });
  });

  it('a project with every field "per task" adds nothing', async () => {
    const { store, commands } = storeWith(tree());
    await createCommands(store, ctx, deps()).createTask({ parentId: PLAIN, title: 'T', sortOrder: 'a0' });
    expect(commands.map((c) => c.name)).toEqual(['node.create']);
    expect(Object.keys(commands[0]!.payload as object)).not.toEqual(expect.arrayContaining(['estimate_minutes', 'description', 'attributes']));
  });

  it('projectDefaults: false creates the task exactly as given', async () => {
    const { store, commands } = storeWith(tree());
    await createCommands(store, ctx, deps()).createTask({ parentId: PROJECT, title: 'Copy', sortOrder: 'a0', projectDefaults: false });
    expect(commands.map((c) => c.name)).toEqual(['node.create']);
    expect(commands[0]!.payload).not.toHaveProperty('estimate_minutes');
  });

  it('an Inbox capture assigned to the project fills its blanks', async () => {
    const { store, commands } = storeWith(tree());
    await createCommands(store, ctx, deps()).promoteActivity(CAPTURE, { parentId: PROJECT });
    expect(commands.map((c) => c.name)).toEqual([
      'activity.promote',
      'node.set_estimate',
      'node.set_description',
      'node.set_attributes',
      'step.add',
      'step.add',
    ]);
    expect(commands[3]!.payload).toEqual({ id: CAPTURE, attributes: { location: 'Studio' } });
  });

  it('a capture with its own details keeps them', async () => {
    const nodes = tree().map((n) => (n.id === CAPTURE ? { ...n, description: 'My notes', estimate_minutes: 10 } : n));
    const { store, commands } = storeWith(nodes);
    await createCommands(store, ctx, deps()).promoteActivity(CAPTURE, { parentId: PROJECT });
    expect(commands.map((c) => c.name)).toEqual(['activity.promote', 'node.set_attributes', 'step.add', 'step.add']);
  });
});

describe('task templates', () => {
  const TEMPLATE = '77777777-7777-7777-8777-777777777777';
  const template = (attributes: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    node(TEMPLATE, null, 'template', attributes, { title: 'Weekly report', sort_order: 'a5', ref_number: 3, ...extra });
  const step = (id: string, title: string, sort_order: string, extra: Record<string, unknown> = {}) => ({ id, task_id: TASK, title, done: 1, sort_order, ...extra });

  it('saving a task keeps its name, duration, details, location and steps, and nothing else', async () => {
    const task = node(TASK, PROJECT, 'task', { location: 'Desk', color: 'teal' }, { title: 'Report', description: 'Numbers first', estimate_minutes: 45, due_date: '2026-12-20', ref_number: 12 });
    const { store, commands } = storeWith([...tree(), template(), task], [step('s2', 'Send', 'a2'), step('s1', 'Draft', 'a1'), step('s0', 'Gone', 'a0', { deleted_at: 'x' }), step('sx', 'Not its', 'a0', { task_id: PLAIN })]);
    const id = await createCommands(store, ctx, deps()).saveTaskAsTemplate(TASK);
    expect(commands.map((c) => c.name)).toEqual(['node.create']);
    const payload = commands[0]!.payload as Record<string, unknown>;
    expect(payload).toEqual({
      id,
      node_type: 'template',
      title: 'Report',
      sort_order: payload['sort_order'],
      estimate_minutes: 45,
      description: 'Numbers first',
      attributes: { task_defaults: { location: 'Desk', steps: ['Draft', 'Send'] } },
    });
    expect((payload['sort_order'] as string) > 'a5').toBe(true); // after the ones already there
  });

  it('a task from a template takes what it holds, goes last, and says where it is from', async () => {
    const last = node(TASK, PLAIN, 'task', {}, { sort_order: 'a7' });
    const { store, commands } = storeWith([...tree(), last, template({ task_defaults: { location: 'Desk', steps: ['Draft', 'Send'] } }, { estimate_minutes: 30, description: 'How' })]);
    await createCommands(store, ctx, deps()).addFromTemplate(TEMPLATE, PLAIN);
    expect(commands.map((c) => c.name)).toEqual(['node.create', 'step.add', 'step.add']);
    expect(commands[0]!.payload).toMatchObject({
      node_type: 'task',
      parent_id: PLAIN,
      title: 'Weekly report',
      estimate_minutes: 30,
      description: 'How',
      attributes: { location: 'Desk' },
      template_id: TEMPLATE,
    });
    expect((commands[0]!.payload as { sort_order: string }).sort_order > 'a7').toBe(true);
    expect(commands.slice(1).map((c) => (c.payload as { title: string }).title)).toEqual(['Draft', 'Send']);
  });

  it('what the template leaves blank, the project’s defaults fill', async () => {
    const { store, commands } = storeWith([...tree(), template({ task_defaults: { location: 'Desk' } })]);
    await createCommands(store, ctx, deps()).addFromTemplate(TEMPLATE, PROJECT);
    expect(commands[0]!.payload).toMatchObject({ estimate_minutes: 90, description: 'Checklist below', attributes: { location: 'Desk' } });
    expect(commands.slice(1).map((c) => (c.payload as { title: string }).title)).toEqual(['Draft', 'Review']);
  });

  it('two quick edits build on each other', async () => {
    const { store, commands } = storeWith([...tree(), template({ task_defaults: { steps: ['Draft'] } })]);
    const c = createCommands(store, ctx, deps());
    await Promise.all([
      c.patchTemplate(TEMPLATE, (cur) => ({ steps: [...cur.steps, 'Send'] })),
      c.patchTemplate(TEMPLATE, (cur) => ({ steps: [...cur.steps, 'File'] })),
      c.patchTemplate(TEMPLATE, () => ({ location: 'Desk' })),
    ]);
    expect(commands.at(-1)!.payload).toEqual({ id: TEMPLATE, attributes: { task_defaults: { location: 'Desk', steps: ['Draft', 'Send', 'File'] } } });
  });

  it('a template that is gone makes nothing', async () => {
    const { store, commands } = storeWith([...tree(), template({}, { deleted_at: '2026-12-01T00:00:00.000Z' })]);
    await expect(createCommands(store, ctx, deps()).addFromTemplate(TEMPLATE, PROJECT)).rejects.toThrow(/no longer/);
    expect(commands).toEqual([]);
  });

  it('lists live templates in the order they were made, with their number', () => {
    const rows = [template({}, { id: 'b', sort_order: 'a2', ref_number: null }), template({}, { id: 'a', sort_order: 'a1' }), node(TASK, PROJECT, 'task')];
    const list = taskTemplatesOf(buildTreeIndex(rows as never));
    expect(list.map((x) => [x.id, x.ref])).toEqual([['a', 'T3'], ['b', null]]);
    expect(readTaskTemplate(rows[0] as never)).toMatchObject({ estimateMinutes: null, location: '', steps: [] });
  });
});
