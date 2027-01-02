/**
 * M8 — the optimistic command writers, cut over to the two-layer overlay (1.3
 * §7.2). Each `createCommands` method now builds a named §8.1 command and enqueues
 * it (client_commands) with its optimistic effect(s) (overlay_effects) via
 * `executeCommand` — no direct replica writes. Method signatures are unchanged,
 * so the screens are untouched; this asserts the new storage path per verb.
 */
import { describe, expect, it } from 'vitest';

import { defaultCommandMeta, type OverlayEffect } from '@prisms/core';

import { createCommands, type CommandContext } from '../src/powersync/commands';
import type { OverlayStore, PendingCommand } from '../src/powersync/overlay-store';
import { toUserSettings } from '../src/powersync/rows';

// real UUIDs — the catalog validates `uuidSchema`, so payload ids must be valid.
const NODE = '11111111-1111-7111-8111-111111111111';
const PARENT = '22222222-2222-7222-8222-222222222222';
const TASK = '33333333-3333-7333-8333-333333333333';
const ENTRY = '44444444-4444-7444-8444-444444444444';
const LAYOUT = '55555555-5555-7555-8555-555555555555';
const SCORE = '66666666-6666-7666-8666-666666666666';
const CRITERION = '77777777-7777-7777-8777-777777777777';
const PROJECT = '88888888-8888-7888-8888-888888888888';
const DIAGRAM = '99999999-9999-7999-8999-999999999999';
const BLOCK = 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
const REPLACED = 'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb';
const SIBLING = 'cccccccc-cccc-7ccc-8ccc-cccccccccccc';

function captureStore() {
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
    async replicaRows() {
      return [];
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
  return { store, commands, effects };
}

const ctx: CommandContext = { userId: 'u1', deviceId: 'dev-1', now: () => '2026-06-28T00:00:00.000Z' };
const deps = () => {
  let n = 0;
  return { mintId: () => `cmd-${++n}`, nextHlc: () => `hlc-${n}`, now: () => '2026-06-28T00:00:00.000Z' };
};

describe('createCommands — updates enqueue a minimal-field overlay', () => {
  it('rename → node.rename command + an update effect; no trust fields leak', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).rename(NODE, 'New');
    expect(commands[0]).toMatchObject({ id: 'cmd-1', name: 'node.rename', hlc: 'hlc-1', payload: { id: NODE, title: 'New' }, status: 'pending' });
    expect(Object.keys(commands[0]!.payload as object)).toEqual(['id', 'title']);
    expect(effects).toEqual([{ command_id: 'cmd-1', hlc: 'hlc-1', table: 'nodes', row_id: NODE, op: 'update', fields: { title: 'New' }, seq: 0 }]);
  });

  it('checkOff → node.check_off with completed_at + default disposition', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).checkOff(NODE);
    expect(commands[0]!.name).toBe('node.check_off');
    expect(effects[0]).toMatchObject({ table: 'nodes', row_id: NODE, op: 'update', fields: { completed_at: '2026-06-28T00:00:00.000Z', completion_disposition: 'completed' } });
  });

  it('checkOff stops the timers running on that task (a done task is never clocked in), and only those', async () => {
    const { store, commands } = captureStore();
    store.replicaRows = async (table) =>
      table === 'time_entries'
        ? [
            { id: ENTRY, task_id: NODE, started_at: '2026-06-27T23:00:00.000Z', ended_at: null, deleted_at: null },
            { id: SCORE, task_id: NODE, started_at: '2026-06-27T20:00:00.000Z', ended_at: '2026-06-27T21:00:00.000Z', deleted_at: null },
            { id: BLOCK, task_id: TASK, started_at: '2026-06-27T23:30:00.000Z', ended_at: null, deleted_at: null },
          ]
        : [];
    await createCommands(store, ctx, deps()).checkOff(NODE);
    expect(commands.map((c) => c.name)).toEqual(['node.check_off', 'timer.clock_out']);
    expect(commands[1]).toMatchObject({ payload: { entry_id: ENTRY, ended_at: '2026-06-28T00:00:00.000Z' } });
  });

  it('softDelete → node.soft_delete with an op-delete effect', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).softDelete(NODE);
    expect(commands[0]!.name).toBe('node.soft_delete');
    expect(effects[0]).toEqual({ command_id: 'cmd-1', hlc: 'hlc-1', table: 'nodes', row_id: NODE, op: 'delete', fields: {}, seq: 0 });
  });

  it('restore → node.restore with an update clearing deleted_at', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).restore(NODE);
    expect(commands[0]!.name).toBe('node.restore');
    expect(effects[0]).toMatchObject({ table: 'nodes', row_id: NODE, op: 'update', fields: { deleted_at: null } });
  });
});

describe('createCommands — creates mint a row id and seed an insert', () => {
  it('createTask → node.create; returns the row id carried in the payload + effect', async () => {
    const { store, commands, effects } = captureStore();
    const id = await createCommands(store, ctx, deps()).createTask({ parentId: PARENT, title: 'T', sortOrder: 'a0', estimateMinutes: 30 });
    expect(typeof id).toBe('string');
    expect(commands[0]).toMatchObject({ name: 'node.create', payload: { id, parent_id: PARENT, node_type: 'task', title: 'T', sort_order: 'a0', estimate_minutes: 30 } });
    expect(effects[0]).toMatchObject({ table: 'nodes', row_id: id, op: 'insert' });
    expect(effects[0]!.fields).toMatchObject({ id, user_id: 'u1', title: 'T', node_type: 'task' });
  });

  it('clockIn → timer.clock_in; effect carries planned=1 and the device id', async () => {
    const { store, commands, effects } = captureStore();
    const entryId = await createCommands(store, ctx, deps()).clockIn(TASK);
    expect(commands[0]).toMatchObject({ name: 'timer.clock_in', payload: { entry_id: entryId, task_id: TASK, started_at: '2026-06-28T00:00:00.000Z' } });
    expect(effects[0]).toMatchObject({ table: 'time_entries', row_id: entryId, op: 'insert', fields: { planned: 1, device_id: 'dev-1' } });
  });

  it('clockOut floors the end at start + 1 s when the clock moved back while the timer ran', async () => {
    const { store, commands } = captureStore();
    store.replicaRows = async (table) => (table === 'time_entries' ? [{ id: ENTRY, started_at: '2026-06-28T05:00:00.000Z', ended_at: null }] : []);
    // ctx.now() is 2026-06-28T00:00Z — five hours BEFORE the start (clock set back).
    await createCommands(store, ctx, deps()).clockOut(ENTRY);
    expect(commands[0]).toMatchObject({ name: 'timer.clock_out', payload: { entry_id: ENTRY, ended_at: '2026-06-28T05:00:01.000Z' } });
  });

  it('clockOut keeps a normal end untouched', async () => {
    const { store, commands } = captureStore();
    store.replicaRows = async (table) => (table === 'time_entries' ? [{ id: ENTRY, started_at: '2026-06-27T23:00:00.000Z', ended_at: null }] : []);
    await createCommands(store, ctx, deps()).clockOut(ENTRY);
    expect(commands[0]).toMatchObject({ payload: { ended_at: '2026-06-28T00:00:00.000Z' } });
  });

  it('logBreak → break.log; the overlay inserts a unified break timeblock on schedule_blocks (the day log + agenda read it, the note is untouched)', async () => {
    const { store, commands, effects } = captureStore();
    const id = await createCommands(store, ctx, deps()).logBreak({ startedAt: '2026-06-28T10:26:00.000Z', endedAt: '2026-06-28T10:40:00.000Z', plannedMinutes: 10 });
    expect(commands[0]).toMatchObject({ name: 'break.log', payload: { id, started_at: '2026-06-28T10:26:00.000Z', ended_at: '2026-06-28T10:40:00.000Z', planned_minutes: 10 } });
    expect(effects).toEqual([
      expect.objectContaining({
        table: 'schedule_blocks',
        row_id: id,
        op: 'insert',
        fields: expect.objectContaining({
          task_id: null,
          block_kind: 'break',
          title: 'Break',
          starts_at: '2026-06-28T10:26:00.000Z',
          ends_at: '2026-06-28T10:40:00.000Z',
          planned_minutes: 10,
          blocks_others: 0,
        }),
      }),
    ]);
    expect(effects.some((e) => e.table === 'journal_entries')).toBe(false);
  });

  it('createBlock supports non-task blocked-off timeblocks and updateBlock toggles blocking/notes/kind', async () => {
    const { store, commands, effects } = captureStore();
    const api = createCommands(store, ctx, deps());
    const id = await api.createBlock({
      taskId: null,
      blockKind: 'timeblock',
      title: 'Dentist appointment',
      note: 'Downtown clinic',
      blocksOthers: true,
      startsAt: '2026-06-28T14:00:00.000Z',
      endsAt: '2026-06-28T15:00:00.000Z',
    });
    expect(commands[0]).toMatchObject({
      name: 'block.create',
      payload: {
        id,
        task_id: null,
        block_kind: 'timeblock',
        title: 'Dentist appointment',
        note: 'Downtown clinic',
        blocks_others: true,
      },
    });
    expect(effects[0]).toMatchObject({
      table: 'schedule_blocks',
      row_id: id,
      op: 'insert',
      fields: expect.objectContaining({
        task_id: null,
        block_kind: 'timeblock',
        title: 'Dentist appointment',
        note: 'Downtown clinic',
        blocks_others: 1,
      }),
    });

    await api.updateBlock({ id, blocksOthers: false, note: 'Rescheduled' });
    expect(commands[1]).toMatchObject({
      name: 'block.update',
      payload: { id, blocks_others: false, note: 'Rescheduled' },
    });
    expect(effects[1]).toMatchObject({
      table: 'schedule_blocks',
      row_id: id,
      op: 'update',
      fields: { blocks_others: 0, note: 'Rescheduled' },
    });
  });
  it('createBlock / updateBlock carry an event\'s colour; null takes it off, and an edit without one leaves it alone', async () => {
    const { store, commands, effects } = captureStore();
    const api = createCommands(store, ctx, deps());
    const id = await api.createBlock({ taskId: null, title: 'Trip', startsAt: '2026-06-28T04:00:00.000Z', endsAt: '2026-06-30T04:00:00.000Z', allDay: true, color: 'teal' });
    expect(commands[0]).toMatchObject({ name: 'block.create', payload: { id, color: 'teal' } });
    expect(effects[0]).toMatchObject({ op: 'insert', fields: expect.objectContaining({ color: 'teal' }) });
    await api.updateBlock({ id, color: null });
    expect(commands[1]!.payload).toEqual({ id, color: null });
    expect(effects[1]).toMatchObject({ op: 'update', fields: { color: null } });
    await api.updateBlock({ id, note: 'x' });
    expect(commands[2]!.payload).not.toHaveProperty('color');
  });
  it('createBlock / updateBlock carry a focus session\'s tasks (JSON in the overlay); a task\'s own block drops them', async () => {
    const { store, commands, effects } = captureStore();
    const api = createCommands(store, ctx, deps());
    const span = { startsAt: '2026-06-28T14:00:00.000Z', endsAt: '2026-06-28T16:00:00.000Z' };
    const id = await api.createBlock({ taskId: null, blockKind: 'timeblock', title: 'Focus time', ...span, focusTasks: [TASK] });
    expect(commands[0]).toMatchObject({ name: 'block.create', payload: { id, title: 'Focus time', focus_tasks: [TASK] } });
    expect(effects[0]).toMatchObject({ op: 'insert', fields: expect.objectContaining({ focus_tasks: JSON.stringify([TASK]) }) });
    await api.updateBlock({ id, focusTasks: [] });
    expect(commands[1]!.payload).toEqual({ id, focus_tasks: [] });
    expect(effects[1]).toMatchObject({ op: 'update', fields: { focus_tasks: '[]' } });
    await api.updateBlock({ id, note: 'x' });
    expect(commands[2]!.payload).not.toHaveProperty('focus_tasks');
    expect(effects[2]!.fields).not.toHaveProperty('focus_tasks');
    await api.updateBlock({ id, blockKind: 'task', taskId: TASK });
    expect(effects[3]).toMatchObject({ fields: { block_kind: 'task', task_id: TASK, focus_tasks: null } });
    // an ordinary timeblock says nothing of one
    await api.createBlock({ taskId: null, title: 'Lunch', ...span });
    expect(commands[4]!.payload).not.toHaveProperty('focus_tasks');
  });
  it('createBlock / moveBlock carry all_day to the server and the overlay (0/1); a plain move leaves it alone', async () => {
    const { store, commands, effects } = captureStore();
    const api = createCommands(store, ctx, deps());
    const id = await api.createBlock({ taskId: TASK, startsAt: '2026-06-28T04:00:00.000Z', endsAt: '2026-06-29T04:00:00.000Z', allDay: true });
    expect(commands[0]).toMatchObject({ name: 'block.create', payload: { id, all_day: true } });
    expect(effects[0]).toMatchObject({ table: 'schedule_blocks', op: 'insert', fields: expect.objectContaining({ all_day: 1 }) });

    await api.moveBlock(id, '2026-06-28T13:00:00.000Z', '2026-06-28T14:00:00.000Z', false);
    expect(commands[1]).toMatchObject({ name: 'block.move', payload: { id, all_day: false } });
    expect(effects[1]).toMatchObject({ op: 'update', fields: { starts_at: '2026-06-28T13:00:00.000Z', ends_at: '2026-06-28T14:00:00.000Z', all_day: 0 } });

    await api.moveBlock(id, '2026-06-28T15:00:00.000Z', '2026-06-28T16:00:00.000Z');
    expect(commands[2]!.payload).not.toHaveProperty('all_day');
    expect(effects[2]).toMatchObject({ fields: { starts_at: '2026-06-28T15:00:00.000Z', ends_at: '2026-06-28T16:00:00.000Z' } });
    expect(effects[2]!.fields).not.toHaveProperty('all_day');
  });
  it('updateSettings carries "Use this device’s timezone" to the server and the overlay (0/1)', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).updateSettings({ timezone_follow_device: false });
    expect(commands[0]).toMatchObject({ name: 'settings.update', payload: { timezone_follow_device: false } });
    expect(effects).toEqual([expect.objectContaining({ table: 'user_settings', row_id: ctx.userId, fields: { timezone_follow_device: 0 } })]);
    // read back: only an explicit 0 is off — a row synced before the column existed is ON
    expect(toUserSettings({ timezone_follow_device: 0 }).timezone_follow_device).toBe(false);
    expect(toUserSettings({ timezone_follow_device: 1 }).timezone_follow_device).toBe(true);
    expect(toUserSettings({}).timezone_follow_device).toBe(true);
  });
  it('updateSettings carries the focus factor switch to the server and the overlay (0/1)', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).updateSettings({ focus_factor_enabled: false });
    expect(commands[0]).toMatchObject({ name: 'settings.update', payload: { focus_factor_enabled: false } });
    expect(effects).toEqual([expect.objectContaining({ table: 'user_settings', row_id: ctx.userId, fields: { focus_factor_enabled: 0 } })]);
    // read back: only an explicit 0 is off
    expect(toUserSettings({ focus_factor_enabled: 0 }).focus_factor_enabled).toBe(false);
    expect(toUserSettings({ focus_factor_enabled: 1 }).focus_factor_enabled).toBe(true);
    expect(toUserSettings({}).focus_factor_enabled).toBe(true);
  });
  it('updateSettings carries reserved hours to the server and the overlay (JSON); null goes back to the default', async () => {
    const { store, commands, effects } = captureStore();
    const api = createCommands(store, ctx, deps());
    const hours = [{ start: 1320, end: 420 }, { start: 720, end: 780 }];
    await api.updateSettings({ reserved_hours: hours });
    expect(commands[0]).toMatchObject({ name: 'settings.update', payload: { reserved_hours: hours } });
    expect(effects[0]).toMatchObject({ table: 'user_settings', row_id: ctx.userId, fields: { reserved_hours: JSON.stringify(hours) } });
    await api.updateSettings({ reserved_hours: null });
    expect(commands[1]).toMatchObject({ name: 'settings.update', payload: { reserved_hours: null } });
    // read back: the synced JSON, and null for absent or anything that is not a valid list
    expect(toUserSettings({ reserved_hours: JSON.stringify(hours) }).reserved_hours).toEqual(hours);
    expect(toUserSettings({}).reserved_hours).toBeNull();
    expect(toUserSettings({ reserved_hours: '[{"start":5,"end":5}]' }).reserved_hours).toBeNull();
  });
  it('changeTimezone → timezone.change; the overlay records the change AND moves the account zone', async () => {
    const { store, commands, effects } = captureStore();
    const id = await createCommands(store, ctx, deps()).changeTimezone({ from: 'America/New_York', to: 'Asia/Tokyo', cause: 'device', at: '2026-06-28T10:00:00.000Z' });
    expect(commands[0]).toMatchObject({
      name: 'timezone.change',
      payload: { id, changed_at: '2026-06-28T10:00:00.000Z', from_timezone: 'America/New_York', to_timezone: 'Asia/Tokyo', cause: 'device' },
    });
    expect(effects).toEqual([
      expect.objectContaining({ table: 'timezone_changes', row_id: id, op: 'insert', fields: expect.objectContaining({ to_timezone: 'Asia/Tokyo', cause: 'device' }) }),
      expect.objectContaining({ table: 'user_settings', row_id: ctx.userId, fields: { timezone: 'Asia/Tokyo' } }),
    ]);
  });  it('createRule → JSON columns land as TEXT in the effect; enabled as 0/1', async () => {
    const { store, effects } = captureStore();
    await createCommands(store, ctx, deps()).createRule({
      trigger: 'task_completed',
      conditions: { all: [] },
      actions: [{ action: 'spawn_task', slot: 0, template: { title: 'X', parent: 'same_as_trigger' } }],
    });
    expect(effects[0]).toMatchObject({ table: 'automation_rules', op: 'insert' });
    expect(effects[0]!.fields['conditions']).toBe('{"all":[]}');
    expect(effects[0]!.fields['enabled']).toBe(1);
  });
});

describe('createCommands — special cases', () => {
  it('review completing a session emits TWO effects: the entry + the node completion', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).review({ entryId: ENTRY, focusFactor: 0.9, completedSession: true, taskId: TASK });
    expect(commands[0]!.name).toBe('timer.review');
    expect(effects).toHaveLength(2);
    expect(effects[0]).toMatchObject({ table: 'time_entries', row_id: ENTRY, op: 'update', fields: { focus_factor: 0.9, completed_session: 1 } });
    expect(effects[1]).toMatchObject({ table: 'nodes', row_id: TASK, op: 'update', fields: { completed_at: '2026-06-28T00:00:00.000Z', completion_disposition: 'completed' } });
  });

  it('review WITHOUT completion emits only the entry effect', async () => {
    const { store, effects } = captureStore();
    await createCommands(store, ctx, deps()).review({ entryId: ENTRY, focusFactor: 0.5, completedSession: false });
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ table: 'time_entries', row_id: ENTRY });
  });

  it('setLayoutPosition: an existing layout updates optimistically; a first placement has no overlay', async () => {
    const a = captureStore();
    await createCommands(a.store, ctx, deps()).setLayoutPosition({ existingId: LAYOUT, diagramId: DIAGRAM, nodeId: NODE, x: 1, y: 2, groupId: null });
    expect(a.commands[0]!.name).toBe('layout.set_position');
    expect(a.effects).toEqual([{ command_id: 'cmd-1', hlc: 'hlc-1', table: 'diagram_layouts', row_id: LAYOUT, op: 'update', fields: { x: 1, y: 2, group_id: null }, seq: 0 }]);

    const b = captureStore();
    await createCommands(b.store, ctx, deps()).setLayoutPosition({ diagramId: DIAGRAM, nodeId: NODE, x: 5, y: 6 });
    expect(b.commands[0]!.name).toBe('layout.set_position'); // command still uploads
    expect(b.effects).toHaveLength(0); // server mints the row id → it syncs back, no overlay
  });

  it('a habit carries its first day only when it was given one; null puts it back to the day it was made', async () => {
    const a = captureStore();
    const id = await createCommands(a.store, ctx, deps()).createHabit({ visionId: NODE, title: 'Stretch', rrule: 'FREQ=DAILY', streakMode: 'daily', startsOn: '2026-06-01' });
    expect(a.commands[0]).toMatchObject({ name: 'habit.create', payload: { id, starts_on: '2026-06-01' } });
    expect(a.effects[0]).toMatchObject({ table: 'habits', op: 'insert', fields: { starts_on: '2026-06-01' } });

    const b = captureStore();
    await createCommands(b.store, ctx, deps()).createHabit({ visionId: NODE, title: 'Stretch', rrule: 'FREQ=DAILY', streakMode: 'daily', startsOn: null });
    expect(b.commands[0]!.payload).not.toHaveProperty('starts_on'); // an older server knows no such field
    expect(b.effects[0]).toMatchObject({ fields: { starts_on: null } });

    const c = captureStore();
    await createCommands(c.store, ctx, deps()).updateHabit(TASK, { startsOn: null });
    expect(c.commands[0]).toMatchObject({ name: 'habit.update', payload: { id: TASK, starts_on: null } });
    expect(c.effects[0]).toMatchObject({ table: 'habits', row_id: TASK, op: 'update', fields: { starts_on: null } });
  });

  it('clockIn with force → timer.clock_in carries force:true (§8 blocked-task override)', async () => {
    const { store, commands } = captureStore();
    await createCommands(store, ctx, deps()).clockIn(TASK, { force: true });
    expect(commands[0]).toMatchObject({ name: 'timer.clock_in', payload: { task_id: TASK, force: true } });
  });

  it('clockIn without force → no force key (default guarded clock-in)', async () => {
    const { store, commands } = captureStore();
    await createCommands(store, ctx, deps()).clockIn(TASK);
    expect(Object.keys(commands[0]!.payload as object)).not.toContain('force');
  });

  it('acceptSuggestion mirrors §7.5: promote + soft-delete the replaced block + supersede overlapping siblings', async () => {
    const blocks: Record<string, unknown>[] = [
      { id: BLOCK, task_id: TASK, status: 'suggested', starts_at: '2026-07-01T14:00:00.000Z', ends_at: '2026-07-01T15:00:00.000Z', replaces_block_id: REPLACED, superseded_at: null, deleted_at: null },
      { id: SIBLING, task_id: TASK, status: 'suggested', starts_at: '2026-07-01T14:30:00.000Z', ends_at: '2026-07-01T15:30:00.000Z', replaces_block_id: null, superseded_at: null, deleted_at: null },
      { id: REPLACED, task_id: TASK, status: 'committed', starts_at: '2026-07-01T09:00:00.000Z', ends_at: '2026-07-01T10:00:00.000Z', replaces_block_id: null, superseded_at: null, deleted_at: null },
    ];
    const { store, commands, effects } = captureStore();
    store.replicaRows = async (table) => (table === 'schedule_blocks' ? blocks : []);
    await createCommands(store, ctx, deps()).acceptSuggestion(BLOCK);

    expect(commands[0]).toMatchObject({ name: 'block.accept_suggestion', payload: { id: BLOCK } });
    const byRow = new Map(effects.map((e) => [e.row_id, e]));
    expect(byRow.get(BLOCK)).toMatchObject({ op: 'update', fields: { status: 'committed', suggestion_reason: null } });
    expect(byRow.get(REPLACED)).toMatchObject({ op: 'delete' });
    expect(byRow.get(SIBLING)).toMatchObject({ op: 'update', fields: { superseded_at: '2026-06-28T00:00:00.000Z' } });
  });

  it('setScore upserts by the carried row id (existing or freshly minted)', async () => {
    const { store, commands, effects } = captureStore();
    await createCommands(store, ctx, deps()).setScore({ existingId: SCORE, criterionId: CRITERION, projectId: PROJECT, score: 4 });
    expect(commands[0]).toMatchObject({ name: 'score.set', payload: { id: SCORE, criterion_id: CRITERION, project_id: PROJECT, score: 4 } });
    expect(effects[0]).toMatchObject({ table: 'decision_scores', row_id: SCORE, op: 'insert' });
  });

  it('createTask forwards attributes when provided and omits empty attributes', async () => {
    const a = captureStore();
    await createCommands(a.store, ctx, deps()).createTask({
      id: TASK,
      parentId: PARENT,
      title: 'Linked task',
      sortOrder: '00000001',
      attributes: { outcome_id: 'out-1' },
    });
    expect(a.commands[0]).toMatchObject({
      name: 'node.create',
      payload: { id: TASK, parent_id: PARENT, node_type: 'task', title: 'Linked task', attributes: { outcome_id: 'out-1' } },
    });
    expect(a.effects[0]).toMatchObject({
      table: 'nodes',
      row_id: TASK,
      op: 'insert',
      fields: expect.objectContaining({ attributes: JSON.stringify({ outcome_id: 'out-1' }) }),
    });

    const b = captureStore();
    await createCommands(b.store, ctx, deps()).createTask({
      id: NODE,
      parentId: PARENT,
      title: 'Plain task',
      sortOrder: '00000002',
      attributes: {},
    });
    expect(Object.keys(b.commands[0]!.payload as object)).not.toContain('attributes');
  });

  it('createRoadmap & createMilestone preserve descriptions and attributes, and copyRoadmapExtras copies steps and positions', async () => {
    const { store, commands, effects } = captureStore();
    store.replicaRows = async (table) => {
      if (table === 'task_steps') {
        return [
          { id: 'dddddddd-dddd-7ddd-8ddd-dddddddddddd', user_id: 'u1', task_id: TASK, title: 'Step 1', done: 1, sort_order: 'a0', deleted_at: null },
        ];
      }
      if (table === 'diagram_layouts') {
        return [
          { id: LAYOUT, user_id: 'u1', diagram_id: DIAGRAM, node_id: PROJECT, x: 120, y: 80, group_id: null, collapsed: 0, deleted_at: null },
        ];
      }
      return [];
    };

    const cmds = createCommands(store, ctx, deps());
    const rmId = await cmds.createRoadmap({
      visionId: PARENT,
      title: 'Alt plan',
      sortOrder: 'a1',
      description: 'Desc',
      attributes: { or_group_id: 'g1', alternate_of_id: DIAGRAM },
    });
    const msId = await cmds.createMilestone({ projectId: PROJECT, title: 'M1', sortOrder: 'a0', description: 'Check' });
    const newTaskId = 'eeeeeeee-eeee-7eee-8eee-eeeeeeeeeeee';
    const newProjId = 'ffffffff-ffff-7fff-8fff-ffffffffffff';
    await cmds.createTask({ id: newTaskId, parentId: msId, title: 'T1', sortOrder: 'a0', description: 'Notes', startDate: '2026-07-01', dueDate: '2026-07-05' });
    await cmds.copyRoadmapExtras(DIAGRAM, rmId, new Map([[TASK, newTaskId], [PROJECT, newProjId]]));

    expect(commands[0]).toMatchObject({
      name: 'node.create',
      payload: { id: rmId, node_type: 'roadmap', description: 'Desc', attributes: { or_group_id: 'g1', alternate_of_id: DIAGRAM } },
    });
    expect(commands[1]).toMatchObject({
      name: 'node.create',
      payload: { id: msId, parent_id: PROJECT, node_type: 'milestone', description: 'Check' },
    });
    expect(commands[2]).toMatchObject({
      name: 'node.create',
      payload: { id: newTaskId, parent_id: msId, node_type: 'task', start_date: '2026-07-01', due_date: '2026-07-05' },
    });
    expect(commands[3]).toMatchObject({
      name: 'step.add',
      payload: { task_id: newTaskId, title: 'Step 1', sort_order: 'a0' },
    });
    expect(commands[4]).toMatchObject({
      name: 'layout.set_position',
      payload: { diagram_id: rmId, node_id: newProjId, x: 120, y: 80 },
    });
    expect(effects.some((e) => e.table === 'nodes' && e.row_id === rmId)).toBe(true);
  });

  it('adjustEntry captures originals optimistically and restoreEntry restores original timestamps', async () => {
    const { store, commands, effects } = captureStore();
    store.replicaRows = async (table) =>
      table === 'time_entries'
        ? [
            {
              id: ENTRY,
              user_id: 'u1',
              task_id: TASK,
              started_at: '2026-06-27T09:00:00.000Z',
              ended_at: '2026-06-27T11:00:00.000Z',
              original_started_at: null,
              original_ended_at: null,
              edited: 0,
              deleted_at: null,
            },
          ]
        : [];
    const cmds = createCommands(store, ctx, deps());

    // First manual edit captures original_ended_at
    await cmds.adjustEntry(ENTRY, { endedAt: '2026-06-27T10:30:00.000Z' });
    expect(commands[0]).toMatchObject({
      name: 'timer.adjust',
      payload: { entry_id: ENTRY, ended_at: '2026-06-27T10:30:00.000Z' },
    });
    expect(effects).toContainEqual(
      expect.objectContaining({
        table: 'time_entries',
        row_id: ENTRY,
        op: 'update',
        fields: { original_ended_at: '2026-06-27T11:00:00.000Z', edited: 1 },
      }),
    );

    // Restore sends restore: true and puts back the original timestamps
    await cmds.restoreEntry(ENTRY);
    expect(commands[1]).toMatchObject({
      name: 'timer.adjust',
      payload: { entry_id: ENTRY, restore: true },
    });
    expect(effects[effects.length - 1]).toMatchObject({
      table: 'time_entries',
      row_id: ENTRY,
      op: 'update',
      fields: {
        started_at: '2026-06-27T09:00:00.000Z',
        ended_at: '2026-06-27T11:00:00.000Z',
        original_started_at: null,
        original_ended_at: null,
        edited: 0,
      },
    });
  });
});

describe('createCommands — temporary roadmaps (graph/archive.ts)', () => {
  // ctx.now() is 2026-06-28T00:00Z: still June 27 in New York (the default zone, day resets at 4),
  // already June 28 in UTC with a midnight reset.
  const UTC = { id: 'u1', day_reset_hour: 0, timezone: 'UTC' };
  const roadmapRow = (id: string, attributes: Record<string, unknown>) => ({
    id,
    user_id: 'u1',
    parent_id: PARENT,
    node_type: 'roadmap',
    title: 'Trip',
    sort_order: 'a0',
    attributes: JSON.stringify(attributes),
    deleted_at: null,
  });
  const visionRow = (attributes: Record<string, unknown> = {}) => ({
    id: PARENT, user_id: 'u1', parent_id: null, node_type: 'vision', title: 'Life', sort_order: 'a0', attributes: JSON.stringify(attributes), deleted_at: null,
  });
  const attributesWritten = (commands: PendingCommand[], id: string) =>
    commands.filter((c) => c.name === 'node.set_attributes' && (c.payload as { id: string }).id === id).map((c) => (c.payload as { attributes: unknown }).attributes);

  it('restoring one whose time ran out brings it back for another week', async () => {
    const { store, commands } = captureStore();
    store.replicaRows = async (table) =>
      table === 'nodes' ? [roadmapRow(NODE, { expires_on: '2026-06-20', archived_at: '2026-06-21T08:00:00.000Z' })] : table === 'user_settings' ? [UTC] : [];
    await createCommands(store, ctx, deps()).restoreRoadmap(NODE);
    expect(attributesWritten(commands, NODE)).toEqual([{ expires_on: '2026-07-05' }]);
  });

  it('restoring one archived before its date keeps the date', async () => {
    const { store, commands } = captureStore();
    store.replicaRows = async (table) =>
      table === 'nodes' ? [roadmapRow(NODE, { expires_on: '2026-07-01', archived_at: '2026-06-21T08:00:00.000Z' })] : table === 'user_settings' ? [UTC] : [];
    await createCommands(store, ctx, deps()).restoreRoadmap(NODE);
    expect(attributesWritten(commands, NODE)).toEqual([{ expires_on: '2026-07-01' }]);
  });

  it('the sweep archives only the roadmaps whose last day is over, in the user’s own day, and stops their timers', async () => {
    const { store, commands } = captureStore();
    const nodes = [
      roadmapRow(NODE, { expires_on: '2026-06-26' }), // over everywhere
      roadmapRow(SIBLING, { expires_on: '2026-06-27' }), // over in UTC, its last day in New York
      roadmapRow(REPLACED, {}), // permanent
      { id: PROJECT, user_id: 'u1', parent_id: NODE, node_type: 'project', title: 'P', sort_order: 'a0', attributes: '{}', deleted_at: null },
      { id: TASK, user_id: 'u1', parent_id: PROJECT, node_type: 'task', title: 'T', sort_order: 'a0', attributes: '{}', deleted_at: null },
    ];
    const entries = [{ id: ENTRY, task_id: TASK, started_at: '2026-06-27T23:00:00.000Z', ended_at: null, deleted_at: null }];
    store.replicaRows = async (table) => (table === 'nodes' ? nodes : table === 'time_entries' ? entries : []);
    expect(await createCommands(store, ctx, deps()).expireRoadmaps()).toEqual([NODE]);
    expect(attributesWritten(commands, NODE)).toEqual([{ expires_on: '2026-06-26', archived_at: '2026-06-28T00:00:00.000Z' }]);
    expect(commands.find((c) => c.name === 'timer.clock_out')).toMatchObject({ payload: { entry_id: ENTRY, ended_at: '2026-06-28T00:00:00.000Z' } });
    expect(attributesWritten(commands, SIBLING)).toEqual([]);

    const utc = captureStore();
    utc.store.replicaRows = async (table) => (table === 'nodes' ? nodes : table === 'user_settings' ? [UTC] : []);
    expect(await createCommands(utc.store, ctx, deps()).expireRoadmaps()).toEqual([NODE, SIBLING]);
  });

  it('sets a project aside until a day, stopping its timers, and brings it back with the rest of its attributes', async () => {
    const { store, commands } = captureStore();
    const project = (attributes: object) => ({ id: PROJECT, user_id: 'u1', parent_id: NODE, node_type: 'project', title: 'P', sort_order: 'a0', attributes: JSON.stringify(attributes), deleted_at: null });
    const task = { id: TASK, user_id: 'u1', parent_id: PROJECT, node_type: 'task', title: 'T', sort_order: 'a0', attributes: '{}', deleted_at: null };
    let rows = [project({ size: 'S' }), task];
    const entries = [{ id: ENTRY, task_id: TASK, started_at: '2026-06-27T23:00:00.000Z', ended_at: null, deleted_at: null }];
    store.replicaRows = async (table) => (table === 'nodes' ? rows : table === 'time_entries' ? entries : table === 'user_settings' ? [UTC] : []);
    const c = createCommands(store, ctx, deps());
    await c.setProjectAside(PROJECT, '2026-07-15');
    const aside = { size: 'S', aside_at: '2026-06-28T00:00:00.000Z', aside_until: '2026-07-15' };
    expect(attributesWritten(commands, PROJECT)).toEqual([aside]);
    expect(commands.find((x) => x.name === 'timer.clock_out')).toMatchObject({ payload: { entry_id: ENTRY } });

    // the sweep leaves it until its day, then brings it back
    const later = captureStore();
    rows = [project(aside), task];
    later.store.replicaRows = store.replicaRows;
    expect(await createCommands(later.store, ctx, deps()).returnProjects()).toEqual([]);
    rows = [project({ ...aside, aside_until: '2026-06-28' }), task];
    expect(await createCommands(later.store, ctx, deps()).returnProjects()).toEqual([PROJECT]);
    expect(attributesWritten(later.commands, PROJECT)).toEqual([{ size: 'S' }]);
  });

  it('starts a board with its criteria, and stores only what a plan was given', async () => {
    const { store, commands } = captureStore();
    const c = createCommands(store, ctx, deps());
    const id = await c.startBoard('Priorities');
    expect(commands.map((x) => x.name)).toEqual(['board.create', 'criterion.create', 'criterion.create', 'criterion.create', 'criterion.create']);
    expect(commands.slice(1).map((x) => (x.payload as { board_id: string }).board_id)).toEqual([id, id, id, id]);
    expect(commands.slice(1).map((x) => (x.payload as { source?: string }).source)).toEqual([undefined, 'deadline', 'unblocks', 'quick']);
    await c.setBoardPlan(id, { hours: 12, until: null, by: 'score', pins: [], before: [], hushed: [], used: null, log: [] });
    expect(commands.at(-1)).toMatchObject({ name: 'board.update', payload: { id, plan: { hours: 12 } } });
  });

  it('switching to an expired one renews it as it brings it back', async () => {
    const { store, commands } = captureStore();
    store.replicaRows = async (table) =>
      table === 'nodes'
        ? [visionRow(), roadmapRow(NODE, { expires_on: '2026-06-20', archived_at: '2026-06-21T08:00:00.000Z' })]
        : table === 'user_settings'
          ? [UTC]
          : [];
    await createCommands(store, ctx, deps()).switchRoadmap(NODE);
    expect(attributesWritten(commands, PARENT)).toEqual([{ current_roadmap_id: NODE }]);
    expect(attributesWritten(commands, NODE)).toEqual([{ expires_on: '2026-07-05' }]);
  });

  it('setRoadmapExpiry makes a roadmap temporary, and permanent again, keeping the rest of its bag', async () => {
    const { store, commands } = captureStore();
    store.replicaRows = async (table) => (table === 'nodes' ? [roadmapRow(NODE, { outcomes: ['x'] })] : []);
    const c = createCommands(store, ctx, deps());
    await c.setRoadmapExpiry(NODE, '2026-07-04');
    expect(attributesWritten(commands, NODE)).toEqual([{ outcomes: ['x'], expires_on: '2026-07-04' }]);
    await c.setRoadmapExpiry(NODE, null);
    expect(attributesWritten(commands, NODE).at(-1)).toEqual({ outcomes: ['x'] });
  });
});