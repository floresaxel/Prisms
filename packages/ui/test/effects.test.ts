/**
 * M8 — the optimistic overlay effect builder for the full §8.1 catalog
 * (1.3 §7.2). Proves, without a browser:
 *  - each command maps to the minimal row effect(s) it makes locally;
 *  - the loose PowerSync representation is preserved (JSON columns are TEXT,
 *    booleans are 0/1) so the merged read feeds the row mappers cleanly;
 *  - inserts seed a complete-enough row; updates are minimal-field; soft-deletes
 *    drop the row from the merged read;
 *  - every CommandName is handled (runtime coverage + compile-time exhaustive).
 */
import { describe, expect, it } from 'vitest';

import { COMMAND_SCHEMAS, mergeTable, type CommandName, type OverlayEffect } from '@prisms/core';

import { buildAcceptSuggestionEffects, buildOptimisticEffects, type AcceptSuggestionBlock, type EffectSpec } from '../src/powersync/effects';
import { toAutomationRule, toNode, toAgendaPlan, toTaskStep, toTimeEntry } from '../src/powersync/rows';

const ctx = { userId: 'u1', deviceId: 'dev-1', now: '2026-06-28T00:00:00.000Z' };

/** Stamp specs into full OverlayEffects so they can feed mergeTable. */
const stamp = (specs: EffectSpec[]): OverlayEffect[] =>
  specs.map((s, seq) => ({ command_id: 'cmd-1', hlc: '000000000001-0000-dev-1', table: s.table, row_id: s.row_id, op: s.op, fields: s.fields, seq }));

describe('buildOptimisticEffects — inserts seed a complete row', () => {
  it('node.create → one insert with all named columns, JSON attributes as TEXT', () => {
    const [eff, ...rest] = buildOptimisticEffects('node.create', { id: 'n1', node_type: 'task', title: 'T', sort_order: 'a0', parent_id: 'p1', attributes: { x: 1 } }, ctx);
    expect(rest).toHaveLength(0);
    expect(eff).toMatchObject({ table: 'nodes', row_id: 'n1', op: 'insert' });
    expect(eff!.fields).toMatchObject({ id: 'n1', user_id: 'u1', parent_id: 'p1', node_type: 'task', title: 'T', description: '', sort_order: 'a0', estimate_minutes: null, habit_id: null });
    expect(eff!.fields['attributes']).toBe('{"x":1}'); // JSON text, not an object
    expect(eff!.fields['created_at']).toBe(ctx.now);
  });

  it('timer.clock_in → insert with device_id from ctx and planned as integer', () => {
    const [eff] = buildOptimisticEffects('timer.clock_in', { entry_id: 'e1', task_id: 't1', started_at: '2026-06-28T10:00:00.000Z' }, ctx);
    expect(eff).toMatchObject({ table: 'time_entries', row_id: 'e1', op: 'insert' });
    expect(eff!.fields).toMatchObject({ task_id: 't1', started_at: '2026-06-28T10:00:00.000Z', planned: 1, device_id: 'dev-1' });
  });

  it('inserts predict source_kind="user" for overlay display (§7.8) — so a just-created row is not "origin unknown"', () => {
    const [node] = buildOptimisticEffects('node.create', { id: 'n1', node_type: 'task', title: 'T', sort_order: 'a0' }, ctx);
    expect(node!.fields['source_kind']).toBe('user');
    const [block] = buildOptimisticEffects('block.create', { id: 'b1', task_id: 't1', starts_at: '2026-06-28T10:00:00.000Z', ends_at: '2026-06-28T11:00:00.000Z' }, ctx);
    expect(block!.fields['source_kind']).toBe('user');
  });
});

describe('buildOptimisticEffects — updates are minimal-field (§2.8)', () => {
  it('node.rename → exactly {title}, no system columns', () => {
    const effs = buildOptimisticEffects('node.rename', { id: 'n1', title: 'New' }, ctx);
    expect(effs).toEqual([{ table: 'nodes', row_id: 'n1', op: 'update', fields: { title: 'New' } }]);
  });

  it('node.move → renames new_parent_id to the parent_id column + sort_order', () => {
    const [eff] = buildOptimisticEffects('node.move', { id: 'n1', new_parent_id: 'p2', sort_order: 'a1' }, ctx);
    expect(eff!.fields).toEqual({ parent_id: 'p2', sort_order: 'a1' });
  });

  it('node.check_off → completed_at + default disposition; carries an explicit null block id', () => {
    const [eff] = buildOptimisticEffects('node.check_off', { id: 'n1', completed_at: '2026-06-28T11:00:00.000Z', completed_in_block_id: null }, ctx);
    expect(eff!.fields).toEqual({ completed_at: '2026-06-28T11:00:00.000Z', completion_disposition: 'completed', completed_in_block_id: null });
  });

  it('settings.update → keyed on the user id (the server settings PK)', () => {
    const effs = buildOptimisticEffects('settings.update', { day_reset_hour: 5 }, ctx);
    expect(effs).toEqual([{ table: 'user_settings', row_id: 'u1', op: 'update', fields: { day_reset_hour: 5 } }]);
  });
});

describe('buildOptimisticEffects — soft-deletes drop the row', () => {
  it('node.soft_delete → op delete (the row vanishes from the merged read)', () => {
    expect(buildOptimisticEffects('node.soft_delete', { id: 'n1' }, ctx)).toEqual([{ table: 'nodes', row_id: 'n1', op: 'delete', fields: {} }]);
  });
  it('edge.delete / tag.unplace → op delete', () => {
    expect(buildOptimisticEffects('edge.delete', { id: 'e1' }, ctx)[0]!.op).toBe('delete');
    expect(buildOptimisticEffects('tag.unplace', { id: 'tp1' }, ctx)[0]!.op).toBe('delete');
  });
});

describe('buildOptimisticEffects — special cases', () => {
  it('layout.renormalize_order → one sort_order update per node, in canonical order', () => {
    const effs = buildOptimisticEffects('layout.renormalize_order', { node_ids: ['a', 'b', 'c'] }, ctx);
    expect(effs).toHaveLength(3);
    expect(effs.map((e) => e.row_id)).toEqual(['a', 'b', 'c']);
    for (const e of effs) {
      expect(e).toMatchObject({ table: 'nodes', op: 'update' });
      expect(typeof e.fields['sort_order']).toBe('string');
    }
    // distinct, ascending fractional keys (deterministic renormalization)
    const orders = effs.map((e) => e.fields['sort_order'] as string);
    expect(new Set(orders).size).toBe(3);
    expect([...orders].sort()).toEqual(orders);
  });

  it('layout.set_position / set_collapsed → no payload row id, so no overlay here (live writer supplies it)', () => {
    expect(buildOptimisticEffects('layout.set_position', { diagram_id: 'd', node_id: 'n', x: 1, y: 2 }, ctx)).toEqual([]);
    expect(buildOptimisticEffects('layout.set_collapsed', { diagram_id: 'd', node_id: 'n', collapsed: true }, ctx)).toEqual([]);
  });

  it('score.set → an upsert insert (create-or-patch by the carried row id)', () => {
    const [eff] = buildOptimisticEffects('score.set', { id: 's1', criterion_id: 'c1', project_id: 'pr1', score: 3 }, ctx);
    expect(eff).toMatchObject({ table: 'decision_scores', row_id: 's1', op: 'insert' });
    expect(eff!.fields).toMatchObject({ id: 's1', criterion_id: 'c1', project_id: 'pr1', score: 3 });
  });

  it('board.update writes only what it names, the plan as JSON text; a criterion carries its source', () => {
    const [plan] = buildOptimisticEffects('board.update', { id: 'b1', plan: { hours: 12 } }, ctx);
    expect(plan).toMatchObject({ table: 'decision_boards', row_id: 'b1', op: 'update' });
    expect(plan!.fields).toMatchObject({ plan: '{"hours":12}' });
    expect(plan!.fields).not.toHaveProperty('title');
    const [own] = buildOptimisticEffects('criterion.create', { id: 'c1', board_id: 'b1', label: 'Impact', weight: 3 }, ctx);
    expect(own!.fields).toMatchObject({ source: null });
    const [auto] = buildOptimisticEffects('criterion.create', { id: 'c2', board_id: 'b1', label: 'Deadline', weight: 2, source: 'deadline' }, ctx);
    expect(auto!.fields).toMatchObject({ source: 'deadline' });
    expect(buildOptimisticEffects('criterion.delete', { id: 'c1' }, ctx)).toMatchObject([{ table: 'decision_criteria', row_id: 'c1', op: 'delete' }]);
  });

  it('review.resolve / review.dismiss → flip status so the closed item leaves the open inbox (§7.13)', () => {
    expect(buildOptimisticEffects('review.resolve', { id: 'ri1' }, ctx)).toEqual([
      { table: 'sync_review_items', row_id: 'ri1', op: 'update', fields: { status: 'resolved' } },
    ]);
    expect(buildOptimisticEffects('review.dismiss', { id: 'ri1' }, ctx)).toEqual([
      { table: 'sync_review_items', row_id: 'ri1', op: 'update', fields: { status: 'dismissed' } },
    ]);
    // merged over an open replica item, the status flips → the inbox predicate drops it.
    const replica = [{ id: 'ri1', user_id: 'u1', item_type: 'command_rejection', status: 'open' }];
    const merged = mergeTable(replica, stamp(buildOptimisticEffects('review.resolve', { id: 'ri1' }, ctx)));
    expect(merged[0]).toMatchObject({ id: 'ri1', status: 'resolved' });
  });

  it('block.accept_suggestion (base) → promote + clear ALL suggestion metadata (mirrors §7.5)', () => {
    const effs = buildOptimisticEffects('block.accept_suggestion', { id: 'b1' }, ctx);
    expect(effs).toEqual([
      { table: 'schedule_blocks', row_id: 'b1', op: 'update', fields: { status: 'committed', suggestion_reason: null, suggestion_batch_id: null, replaces_block_id: null, superseded_at: null } },
    ]);
  });

  it('plan.* — the lists travel as JSON text and read back as a plan (0033)', () => {
    const slots = [{ task_id: '01900000-0000-7000-8000-000000000001', block_id: null, starts_at: '2027-01-14T09:00:00.000Z', minutes: 90 }];
    const add = buildOptimisticEffects('plan.create', { id: 'p1', letter: 'B', name: 'Low energy', dates: ['2027-01-14'], slots, sort_order: 'a1' }, ctx);
    expect(add[0]).toMatchObject({ table: 'agenda_plans', row_id: 'p1', op: 'insert', fields: { dates: '["2027-01-14"]', active_on: '[]' } });
    expect(buildOptimisticEffects('plan.update', { id: 'p1', active_on: ['2027-01-14'] }, ctx)).toEqual([{ table: 'agenda_plans', row_id: 'p1', op: 'update', fields: { active_on: '["2027-01-14"]' } }]);
    expect(buildOptimisticEffects('plan.delete', { id: 'p1' }, ctx)).toEqual([{ table: 'agenda_plans', row_id: 'p1', op: 'delete', fields: {} }]);
    const merged = mergeTable([], stamp(add));
    expect(toAgendaPlan(merged[0]!)).toEqual({ id: 'p1', letter: 'B', name: 'Low energy', dates: ['2027-01-14'], activeOn: [], slots, sortOrder: 'a1' });
    // a damaged list reads as none, not as a crash
    expect(toAgendaPlan({ ...merged[0]!, slots: '{oops' }).slots).toEqual([]);
  });

  it('step.* — checklist: add seeds done=0, toggle→done=1, rename minimal, remove→delete; round-trips to toTaskStep (W3/D4)', () => {
    const [add] = buildOptimisticEffects('step.add', { id: 'st1', task_id: 't1', title: 'Prep', sort_order: 'a0' }, ctx);
    expect(add).toMatchObject({ table: 'task_steps', row_id: 'st1', op: 'insert' });
    expect(add!.fields).toMatchObject({ id: 'st1', task_id: 't1', title: 'Prep', done: 0, sort_order: 'a0' }); // boolean stored as 0/1
    expect(buildOptimisticEffects('step.toggle', { id: 'st1', done: true }, ctx)).toEqual([{ table: 'task_steps', row_id: 'st1', op: 'update', fields: { done: 1 } }]);
    expect(buildOptimisticEffects('step.rename', { id: 'st1', title: 'Ship' }, ctx)).toEqual([{ table: 'task_steps', row_id: 'st1', op: 'update', fields: { title: 'Ship' } }]);
    expect(buildOptimisticEffects('step.reorder', { id: 'st1', sort_order: 'a0V' }, ctx)).toEqual([{ table: 'task_steps', row_id: 'st1', op: 'update', fields: { sort_order: 'a0V' } }]);
    expect(buildOptimisticEffects('step.remove', { id: 'st1' }, ctx)).toEqual([{ table: 'task_steps', row_id: 'st1', op: 'delete', fields: {} }]);
    // an overlay-only add survives merge → toTaskStep (integer 0 → boolean false)
    const merged = mergeTable([], stamp(buildOptimisticEffects('step.add', { id: 'st2', task_id: 't1', title: 'X', sort_order: 'a1' }, ctx)));
    expect(toTaskStep(merged[0]!)).toMatchObject({ id: 'st2', task_id: 't1', title: 'X', done: false, sort_order: 'a1' });
  });
});

describe('buildAcceptSuggestionEffects — mirrors the server §7.5 transaction', () => {
  const block = (over: Partial<AcceptSuggestionBlock> & { id: string }): AcceptSuggestionBlock => ({
    task_id: 'task-1', status: 'suggested', starts_at: '2026-07-01T14:00:00.000Z', ends_at: '2026-07-01T15:00:00.000Z',
    replaces_block_id: null, superseded_at: null, deleted_at: null, ...over,
  });

  it('promotes the accepted suggestion, clearing suggestion metadata', () => {
    const effs = buildAcceptSuggestionEffects([block({ id: 'b1' })], 'b1', ctx.now);
    expect(effs).toEqual([
      { table: 'schedule_blocks', row_id: 'b1', op: 'update', fields: { status: 'committed', suggestion_reason: null, suggestion_batch_id: null, replaces_block_id: null, superseded_at: null } },
    ]);
  });

  it('soft-deletes the flexible block it replaces (DoD: the replaced block resolves)', () => {
    const effs = buildAcceptSuggestionEffects([block({ id: 'b1', replaces_block_id: 'old' })], 'b1', ctx.now);
    expect(effs).toContainEqual({ table: 'schedule_blocks', row_id: 'old', op: 'delete', fields: {} });
  });

  it('supersedes overlapping LIVE sibling suggestions for the same task', () => {
    const blocks = [
      block({ id: 'b1' }), // 14:00–15:00
      block({ id: 'b2', starts_at: '2026-07-01T14:30:00.000Z', ends_at: '2026-07-01T15:30:00.000Z' }), // overlaps → superseded
      block({ id: 'b3', starts_at: '2026-07-01T16:00:00.000Z', ends_at: '2026-07-01T17:00:00.000Z' }), // no overlap → untouched
      block({ id: 'b4', task_id: 'other', starts_at: '2026-07-01T14:30:00.000Z', ends_at: '2026-07-01T15:30:00.000Z' }), // other task → untouched
      block({ id: 'b5', starts_at: '2026-07-01T14:30:00.000Z', ends_at: '2026-07-01T15:30:00.000Z', superseded_at: '2026-06-01T00:00:00Z' }), // already superseded → untouched
    ];
    const effs = buildAcceptSuggestionEffects(blocks, 'b1', ctx.now);
    // the promote (b1) clears superseded_at to null; only a sibling supersede stamps a timestamp.
    const superseded = effs.filter((e) => typeof e.fields['superseded_at'] === 'string').map((e) => e.row_id);
    expect(superseded).toEqual(['b2']);
    expect(effs.find((e) => e.row_id === 'b2')!.fields['superseded_at']).toBe(ctx.now);
  });

  it('unknown id → still emits the promote (server is authoritative)', () => {
    expect(buildAcceptSuggestionEffects([], 'missing', ctx.now)).toHaveLength(1);
  });
});

describe('representation round-trips through the row mappers (rows.ts)', () => {
  it('rule.create JSON columns survive merge → toAutomationRule (TEXT, not dropped)', () => {
    const specs = buildOptimisticEffects(
      'rule.create',
      { id: 'r1', trigger: 'task_completed', conditions: { all: [] }, actions: [{ action: 'spawn_task', slot: 0, template: { title: 'X', parent: 'same_as_trigger' } }], enabled: true },
      ctx,
    );
    const merged = mergeTable([], stamp(specs));
    expect(merged).toHaveLength(1);
    const rule = toAutomationRule(merged[0]!);
    expect(rule.conditions).toEqual({ all: [] });
    expect(rule.actions).toEqual([{ action: 'spawn_task', slot: 0, template: { title: 'X', parent: 'same_as_trigger' } }]);
    expect(rule.enabled).toBe(true); // integer 1 widened back to boolean
  });

  it('node.create insert merges into an empty replica → a renderable node', () => {
    const specs = buildOptimisticEffects('node.create', { id: 'n1', node_type: 'task', title: 'Fresh', sort_order: 'a0', parent_id: 'p1' }, ctx);
    const node = toNode(mergeTable([], stamp(specs))[0]!);
    expect(node).toMatchObject({ id: 'n1', user_id: 'u1', node_type: 'task', title: 'Fresh', sort_order: 'a0', parent_id: 'p1', attributes: {} });
  });

  it('node.rename update patches an existing replica row without clobber', () => {
    const replica = [{ id: 'n1', user_id: 'u1', title: 'Old', description: 'keep', sort_order: 'a0' }];
    const specs = buildOptimisticEffects('node.rename', { id: 'n1', title: 'New' }, ctx);
    const merged = mergeTable(replica, stamp(specs));
    expect(merged[0]).toMatchObject({ title: 'New', description: 'keep', sort_order: 'a0' });
  });

  it('timer.review completed_session widens to a boolean for toTimeEntry', () => {
    const specs = buildOptimisticEffects('timer.review', { entry_id: 'e1', focus_factor: 0.8, completed_session: true }, ctx);
    const replica = [{ id: 'e1', user_id: 'u1', task_id: 't1', started_at: '2026-06-28T10:00:00.000Z', ended_at: '2026-06-28T11:00:00.000Z' }];
    const entry = toTimeEntry(mergeTable(replica, stamp(specs))[0]!);
    expect(entry.completed_session).toBe(true);
    expect(entry.focus_factor).toBe(0.8);
  });

  it('timer.adjust moves a closed entry\'s end, keeping the rest of the row', () => {
    const specs = buildOptimisticEffects('timer.adjust', { entry_id: 'e1', ended_at: '2026-06-28T12:30:00.000Z' }, ctx);
    const replica = [{ id: 'e1', user_id: 'u1', task_id: 't1', started_at: '2026-06-28T10:00:00.000Z', ended_at: '2026-06-29T10:00:00.000Z', focus_factor: 0.9 }];
    const entry = toTimeEntry(mergeTable(replica, stamp(specs))[0]!);
    expect(entry.ended_at).toBe('2026-06-28T12:30:00.000Z');
    expect(entry.started_at).toBe('2026-06-28T10:00:00.000Z');
    expect(entry.focus_factor).toBe(0.9);
  });

  it('timer.adjust with only a start leaves the end alone (task time log)', () => {
    const specs = buildOptimisticEffects('timer.adjust', { entry_id: 'e1', started_at: '2026-06-28T09:15:00.000Z' }, ctx);
    const replica = [{ id: 'e1', user_id: 'u1', task_id: 't1', started_at: '2026-06-28T10:00:00.000Z', ended_at: '2026-06-28T11:00:00.000Z' }];
    const entry = toTimeEntry(mergeTable(replica, stamp(specs))[0]!);
    expect(entry.started_at).toBe('2026-06-28T09:15:00.000Z');
    expect(entry.ended_at).toBe('2026-06-28T11:00:00.000Z');
  });

  it('timer.delete takes the session off the merged rows at once', () => {
    const specs = buildOptimisticEffects('timer.delete', { entry_id: 'e1' }, ctx);
    const replica = [
      { id: 'e1', user_id: 'u1', task_id: 't1', started_at: '2026-06-28T10:00:00.000Z', ended_at: '2026-06-28T11:00:00.000Z' },
      { id: 'e2', user_id: 'u1', task_id: 't1', started_at: '2026-06-28T12:00:00.000Z', ended_at: '2026-06-28T13:00:00.000Z' },
    ];
    expect(mergeTable(replica, stamp(specs)).map((r) => r['id'])).toEqual(['e2']);
  });
});

describe('full catalog coverage', () => {
  // a permissive payload carrying every id-ish field any verb reads.
  const anyPayload = {
    id: 'x', entry_id: 'x', node_ids: ['a', 'b'], node_id: 'n', diagram_id: 'd', placement_id: 'pl',
    title: 't', label: 'l', sort_order: 'a0', node_type: 'task', trigger: 'task_completed',
  };

  // M15 RETIRE-GATE: this is the coverage proof that let `crud-to-command.ts` be
  // deleted — `buildOptimisticEffects` (the executeCommand writer) handles EVERY
  // CommandName, so the named command envelope is the ONLY client write path and
  // no verb is left on the old CRUD-patch translator. Compile-time exhaustive
  // (the switch has no fall-through) AND runtime (no throw for any catalog verb).
  it('every CommandName has an executeCommand writer (no throw) — the only trusted write path', () => {
    const names = Object.keys(COMMAND_SCHEMAS) as CommandName[];
    expect(names.length).toBeGreaterThan(50);
    for (const name of names) {
      const effs = buildOptimisticEffects(name, anyPayload, ctx);
      expect(Array.isArray(effs), `${name} returns EffectSpec[]`).toBe(true);
      for (const e of effs) {
        expect(['insert', 'update', 'delete']).toContain(e.op);
        expect(typeof e.table).toBe('string');
        expect(e.row_id.length).toBeGreaterThan(0);
      }
    }
  });

  it('no command optimistically writes computed_aggregates — no local aggregate upload (§7.4/D.2, M10)', () => {
    // The dashboard/decision parity DoD: aggregates are server-owned. Since the
    // only trusted upload is the command envelope built from overlay effects, if
    // no effect ever targets computed_aggregates, no dashboard path can push a
    // local aggregate cache upstream (the server static test guards the mirror side).
    const names = Object.keys(COMMAND_SCHEMAS) as CommandName[];
    for (const name of names) {
      for (const e of buildOptimisticEffects(name, anyPayload, ctx)) {
        expect(e.table, `${name} must not target computed_aggregates`).not.toBe('computed_aggregates');
      }
    }
  });
});
