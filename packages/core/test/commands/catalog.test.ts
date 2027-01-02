/**
 * S11 core DoD: the §8.1 catalog schemas are strict (a full-row write is
 * impossible by construction), and one rejecting case per §6.7 invariant via
 * the pure check* functions the client and server both run.
 */
import { describe, expect, it } from 'vitest';

import {
  COMMAND_NAMES,
  COMMAND_SCHEMAS,
  buildFactContext,
  checkActivityPromote,
  checkBlockCreate,
  checkBlockMove,
  checkBlockUpdate,
  checkClockIn,
  checkClockOut,
  checkCompletion,
  checkEdgeCreate,
  checkHabitVision,
  checkNodeCreate,
  checkNodeMove,
  checkNodeRetype,
  checkRule,
  checkStepParent,
  isCommandName,
  isoToEpochMillis,
  MAX_OPEN_TIMERS,
  MAX_VISIONS,
  softDeleteClosure,
} from '../../src/index';
import { buildEdgeIndex } from '../../src/graph/dag';
import { buildTreeIndex } from '../../src/graph/tree';
import { idOf, makeEdge, makeEntry, makeNode } from '../helpers/fixtures';

describe('catalog completeness + strictness (DoD schema test)', () => {
  it('registers all 50 §8.1 verbs (incl. layout.renormalize_order) + 7 tag + 2 review + 6 journal + 5 step verbs + timer.adjust + node.restore + break.log + timezone.change + habit.uncheck + 3 plan verbs + 3 period note verbs + board.update + criterion.rename/delete and resolves names', () => {
    expect(COMMAND_NAMES.length).toBe(87);
    const week = { id: idOf(1), period: 'week', starts_on: '2026-12-28', content: 'x' };
    expect(COMMAND_SCHEMAS['period_note.write'].safeParse(week).success).toBe(true);
    expect(COMMAND_SCHEMAS['period_note.write'].safeParse({ ...week, starts_on: '2026-12-29' }).success).toBe(false); // a Tuesday starts no week
    expect(COMMAND_SCHEMAS['period_note.write'].safeParse({ ...week, period: 'quarter', starts_on: '2026-12-01' }).success).toBe(false);
    expect(COMMAND_SCHEMAS['period_note.update'].safeParse({ id: idOf(1) }).success).toBe(false); // nothing to change
    expect(COMMAND_SCHEMAS['board.update'].safeParse({ id: idOf(1) }).success).toBe(false); // nothing to change
    expect(COMMAND_SCHEMAS['board.update'].safeParse({ id: idOf(1), plan: { hours: 12, by: 'date' } }).success).toBe(true);
    expect(COMMAND_SCHEMAS['board.update'].safeParse({ id: idOf(1), plan: { hours: 0 } }).success).toBe(false);
    expect(COMMAND_SCHEMAS['board.update'].safeParse({ id: idOf(1), plan: { colour: 'red' } }).success).toBe(false); // only what a plan holds
    expect(COMMAND_SCHEMAS['criterion.create'].safeParse({ id: idOf(1), board_id: idOf(2), label: 'Deadline', weight: 2, source: 'deadline' }).success).toBe(true);
    expect(COMMAND_SCHEMAS['criterion.create'].safeParse({ id: idOf(1), board_id: idOf(2), label: 'Luck', weight: 2, source: 'luck' }).success).toBe(false);
    expect(isCommandName('plan.create')).toBe(true); // Agenda › Plans: another arrangement of a week or a day
    expect(COMMAND_SCHEMAS['plan.update'].safeParse({ id: idOf(1) }).success).toBe(false); // nothing to change
    expect(COMMAND_SCHEMAS['plan.update'].safeParse({ id: idOf(1), active_on: [] }).success).toBe(true);
    expect(COMMAND_SCHEMAS['plan.create'].safeParse({ id: idOf(1), letter: 'B', name: 'Low energy', dates: ['2027-01-13'], slots: [{ task_id: idOf(2), block_id: null, starts_at: '2027-01-13T09:00:00.000Z', minutes: 60 }], sort_order: 'a0' }).success).toBe(true);
    expect(COMMAND_SCHEMAS['plan.create'].safeParse({ id: idOf(1), letter: 'bb', name: 'x', dates: [], slots: [], sort_order: 'a0' }).success).toBe(false);
    expect(isCommandName('habit.uncheck')).toBe(true); // Habits: take a check-off back, or fix a past day
    expect(COMMAND_SCHEMAS['habit.uncheck'].safeParse({ id: idOf(1) }).success).toBe(true);
    expect(COMMAND_SCHEMAS['habit.uncheck'].safeParse({ id: idOf(1), habit_id: idOf(2) }).success).toBe(false);
    expect(isCommandName('timer.delete')).toBe(true); // task details › time log: take a session off
    expect(isCommandName('block.update')).toBe(true);
    expect(isCommandName('timezone.change')).toBe(true); // the account's zone moves; the day log records it
    expect(isCommandName('break.log')).toBe(true); // a finished break, shown in the journal's day log
    expect(isCommandName('journal.append')).toBe(true); // a break's log line, appended server-side
    expect(isCommandName('node.restore')).toBe(true); // Tasks › Recently deleted
    expect(isCommandName('timer.adjust')).toBe(true); // long-session review: fix a closed session's end
    expect(isCommandName('node.create')).toBe(true);
    expect(isCommandName('node.set_attributes')).toBe(true); // vision colour + horizon, after creation
    expect(isCommandName('layout.renormalize_order')).toBe(true); // §7.10a, M1
    expect(isCommandName('review.resolve')).toBe(true); // §7.13 inbox close, M10
    expect(isCommandName('review.dismiss')).toBe(true);
    expect(isCommandName('journal.write')).toBe(true); // day note, J1
    expect(isCommandName('journal.delete')).toBe(true);
    expect(isCommandName('journal.set_locked')).toBe(true); // per-day read-only, synced (0013)
    expect(isCommandName('journal.set_title')).toBe(true); // editable heading (0014)
    expect(isCommandName('journal.set_tags')).toBe(true); // note tags (0016)
    expect(isCommandName('step.add')).toBe(true); // task checklist, W3/D4
    expect(isCommandName('step.toggle')).toBe(true);
    expect(isCommandName('step.remove')).toBe(true);
    expect(isCommandName('node.update')).toBe(false); // no generic update endpoint
  });

  it('I-step: a checklist step requires a live, not-done task parent (W3/D4)', () => {
    const { task, project, milestone } = world();
    // a live task parent is fine
    expect(checkStepParent(task, task.id).ok).toBe(true);
    // a non-task parent (milestone/project) is rejected (I1 typing)
    for (const notTask of [project, milestone]) {
      const r = checkStepParent(notTask, notTask.id);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('E_HIERARCHY');
    }
    // a done parent freezes its checklist (I8 spirit)
    const done = { ...task, completed_at: '2026-06-12T00:00:00.000Z' };
    const rDone = checkStepParent(done, done.id);
    expect(rDone.ok).toBe(false);
    if (!rDone.ok) expect(rDone.error.code).toBe('E_DONE_IMMUTABLE');
    // a missing/deleted parent is E_NOT_FOUND
    expect(checkStepParent(undefined, task.id).ok).toBe(false);
    expect(checkStepParent({ ...task, deleted_at: '2026-06-12T00:00:00.000Z' }, task.id).ok).toBe(false);
  });

  it('rejects any field the verb does not name — no full-row write', () => {
    // node.rename names only {id, title}; smuggling other columns is rejected
    const id = idOf(1);
    expect(COMMAND_SCHEMAS['node.rename'].safeParse({ id, title: 'ok' }).success).toBe(true);
    for (const sneaky of [
      { id, title: 'x', user_id: idOf(9) },
      { id, title: 'x', completed_at: '2026-06-13T00:00:00.000Z' },
      { id, title: 'x', node_type: 'vision' },
      { id, title: 'x', deleted_at: null },
    ]) {
      expect(COMMAND_SCHEMAS['node.rename'].safeParse(sneaky).success).toBe(false);
    }
    // node.create cannot set the completion FACT or audit columns
    const base = { id, node_type: 'task', title: 't', sort_order: 'a0', parent_id: idOf(2) };
    expect(COMMAND_SCHEMAS['node.create'].safeParse({ ...base, completed_at: '2026-06-13T00:00:00.000Z' }).success).toBe(false);
    expect(COMMAND_SCHEMAS['node.create'].safeParse({ ...base, user_id: idOf(9) }).success).toBe(false);
  });

  it('node.check_off disposition is optional and enum-bounded (Phase 2, §16 back-compat)', () => {
    const id = idOf(1);
    const completed_at = '2026-06-13T00:00:00.000Z';
    // legacy payload (no disposition) still parses
    expect(COMMAND_SCHEMAS['node.check_off'].safeParse({ id, completed_at }).success).toBe(true);
    // explicit dispositions parse
    expect(COMMAND_SCHEMAS['node.check_off'].safeParse({ id, completed_at, disposition: 'completed' }).success).toBe(true);
    expect(COMMAND_SCHEMAS['node.check_off'].safeParse({ id, completed_at, disposition: 'obsolete' }).success).toBe(true);
    // a bogus disposition is rejected
    expect(COMMAND_SCHEMAS['node.check_off'].safeParse({ id, completed_at, disposition: 'maybe' }).success).toBe(false);
    // Phase 3: completed_in_block_id is optional + nullable
    expect(COMMAND_SCHEMAS['node.check_off'].safeParse({ id, completed_at, completed_in_block_id: idOf(2) }).success).toBe(true);
    expect(COMMAND_SCHEMAS['node.check_off'].safeParse({ id, completed_at, completed_in_block_id: null }).success).toBe(true);
    expect(COMMAND_SCHEMAS['node.check_off'].safeParse({ id, completed_at, completed_in_block_id: 'not-a-uuid' }).success).toBe(false);
  });

  it('every schema is a strict object (rejects an extra unknown key)', () => {
    for (const name of COMMAND_NAMES) {
      const schema = COMMAND_SCHEMAS[name];
      // a payload that is only an unknown key must never parse
      expect(schema.safeParse({ __sneaky__: true }).success, `${name} accepted junk`).toBe(false);
    }
  });
});

// vision → roadmap → project → milestone → task world
function world() {
  const vision = makeNode({ id: idOf(1), node_type: 'vision' });
  const roadmap = makeNode({ id: idOf(2), node_type: 'roadmap', parent_id: vision.id });
  const project = makeNode({ id: idOf(3), node_type: 'project', parent_id: roadmap.id });
  const milestone = makeNode({ id: idOf(4), node_type: 'milestone', parent_id: project.id });
  const task = makeNode({ id: idOf(5), node_type: 'task', parent_id: milestone.id });
  const nodes = [vision, roadmap, project, milestone, task];
  return { vision, roadmap, project, milestone, task, tree: buildTreeIndex(nodes), nodes };
}

describe('invariant rejections — one per §6.7 invariant', () => {
  it('I1 hierarchy typing: a task cannot be a child of a vision', () => {
    const { vision, tree } = world();
    const r = checkNodeCreate(tree, { node_type: 'task', parent_id: vision.id });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_HIERARCHY');
    // a parentless roadmap is also rejected
    expect(checkNodeCreate(tree, { node_type: 'roadmap', parent_id: null }).ok).toBe(false);
  });

  it('I2 max visions: one past MAX_VISIONS is rejected', () => {
    const visions = Array.from({ length: MAX_VISIONS }, (_, i) => makeNode({ id: idOf(10 + i), node_type: 'vision' }));
    const r = checkNodeCreate(buildTreeIndex(visions), { node_type: 'vision', parent_id: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_MAX_VISIONS');
  });

  it('I3 justification: a task with neither an ancestor project nor a habit_id', () => {
    const { tree } = world();
    const orphan = checkNodeCreate(tree, { node_type: 'task', parent_id: null, habit_id: null });
    expect(orphan.ok).toBe(false);
    if (!orphan.ok) expect(orphan.error.code).toBe('E_JUSTIFICATION');
    // …and both at once is also rejected (xor)
    const { project } = world();
    const both = checkNodeCreate(tree, { node_type: 'task', parent_id: project.id, habit_id: idOf(99) });
    expect(both.ok).toBe(false);
  });

  it('I4 DAG + same-type: type mismatch and cycle are rejected', () => {
    const { task, project, tree } = world();
    const noEdges = buildEdgeIndex([]);
    const mismatch = checkEdgeCreate(tree, noEdges, { predecessor_id: task.id, successor_id: project.id });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe('E_EDGE_TYPE_MISMATCH');

    // two sibling tasks with an edge a→b; adding b→a would cycle
    const a = makeNode({ id: idOf(20), node_type: 'task', parent_id: project.id });
    const b = makeNode({ id: idOf(21), node_type: 'task', parent_id: project.id });
    const tree2 = buildTreeIndex([project, a, b]);
    const edges = buildEdgeIndex([makeEdge({ id: idOf(30), predecessor_id: a.id, successor_id: b.id })]);
    const cycle = checkEdgeCreate(tree2, edges, { predecessor_id: b.id, successor_id: a.id });
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) expect(cycle.error.code).toBe('E_CYCLE');
  });

  it('I5 split focus: a second timer on the SAME task is rejected', () => {
    const { task } = world();
    const r = checkClockIn(task, task.id, [task.id]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_TIMER_ALREADY_RUNNING');
  });

  it('I5 split focus: other tasks may run alongside, up to MAX_OPEN_TIMERS', () => {
    const { task } = world();
    const others = [idOf(81), idOf(82), idOf(83), idOf(84), idOf(85)];
    expect(checkClockIn(task, task.id, []).ok).toBe(true);
    expect(checkClockIn(task, task.id, others.slice(0, MAX_OPEN_TIMERS - 1)).ok).toBe(true);
    const full = checkClockIn(task, task.id, others.slice(0, MAX_OPEN_TIMERS));
    expect(full.ok).toBe(false);
    if (!full.ok) expect(full.error.code).toBe('E_TIMER_LIMIT');
  });

  it('I6 interval: a block (and an entry) that ends before it starts', () => {
    const { task } = world();
    const block = checkBlockCreate(task, task.id, {
      starts_at: '2026-06-13T11:00:00.000Z',
      ends_at: '2026-06-13T10:00:00.000Z',
    });
    expect(block.ok).toBe(false);
    if (!block.ok) expect(block.error.code).toBe('E_INVALID_INTERVAL');
    const entry = checkClockOut(
      { started_at: '2026-06-13T11:00:00.000Z', ended_at: null },
      idOf(40),
      { ended_at: '2026-06-13T10:00:00.000Z' },
    );
    expect(entry.ok).toBe(false);
  });

  it('I7 anchored immutable: moving an anchored block is rejected', () => {
    const { task } = world();
    const r = checkBlockMove({ anchor_type: 'both', task_id: task.id }, idOf(50), task, {
      starts_at: '2026-06-13T10:00:00.000Z',
      ends_at: '2026-06-13T11:00:00.000Z',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_ANCHORED_IMMUTABLE');
  });

  it('I8 done immutable: scheduling or clocking into a done task is rejected', () => {
    const done = makeNode({ id: idOf(5), node_type: 'task', completed_at: '2026-06-12T00:00:00.000Z' });
    const block = checkBlockCreate(done, done.id, {
      starts_at: '2026-06-13T10:00:00.000Z',
      ends_at: '2026-06-13T11:00:00.000Z',
    });
    expect(block.ok).toBe(false);
    if (!block.ok) expect(block.error.code).toBe('E_DONE_IMMUTABLE');
    expect(checkClockIn(done, done.id, []).ok).toBe(false);
  });

  it('I10 cascade: soft-delete closure returns the root plus its live subtree', () => {
    const { project, tree } = world();
    const closure = softDeleteClosure(tree, project.id);
    // project + milestone + task
    expect(closure).toContain(project.id);
    expect(closure).toHaveLength(3);
  });
});

describe('node.move revalidates I1/I3 (DoD)', () => {
  it('rejects moving a task under a vision (I1) and accepts a valid re-parent', () => {
    const { task, vision, project, tree } = world();
    const toVision = checkNodeMove(tree, { id: task.id, new_parent_id: vision.id });
    expect(toVision.ok).toBe(false);
    if (!toVision.ok) expect(toVision.error.code).toBe('E_HIERARCHY');
    expect(checkNodeMove(tree, { id: task.id, new_parent_id: project.id }).ok).toBe(true);
  });

  it('rejects re-parenting that strips a task of justification (I3)', () => {
    // a habit-linked task moved under a project would then have BOTH (I3 xor)
    const project = makeNode({ id: idOf(3), node_type: 'project' });
    const habitTask = makeNode({ id: idOf(6), node_type: 'task', parent_id: null, habit_id: idOf(80) });
    const tree = buildTreeIndex([project, habitTask]);
    const r = checkNodeMove(tree, { id: habitTask.id, new_parent_id: project.id });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_JUSTIFICATION');
  });
});

describe('other command-time checks', () => {
  it('node.retype revalidates I1 against parent and children', () => {
    const { project, tree } = world();
    // demoting the project to a milestone fails the OWN-parent typing (a
    // milestone cannot sit under a roadmap) — E_HIERARCHY.
    const r = checkNodeRetype(tree, { id: project.id, node_type: 'milestone' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_HIERARCHY');
  });

  it('node.retype rejects orphaning a child type with E_INVALID_RETYPE_CHILDREN (§8)', () => {
    // milestone under a project, with a task child. Retyping milestone→task
    // passes own-parent typing (task under project is fine) but would orphan the
    // task child (a task cannot parent a task) → the orphan branch fires.
    const project = makeNode({ id: idOf(1), node_type: 'project' });
    const milestone = makeNode({ id: idOf(2), node_type: 'milestone', parent_id: project.id });
    const task = makeNode({ id: idOf(3), node_type: 'task', parent_id: milestone.id });
    const tree = buildTreeIndex([project, milestone, task]);
    const r = checkNodeRetype(tree, { id: milestone.id, node_type: 'task' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_INVALID_RETYPE_CHILDREN');
  });

  it('activity.promote requires a valid justification', () => {
    const activity = makeNode({ id: idOf(7), node_type: 'activity' });
    const tree = buildTreeIndex([activity]);
    // promote with neither parent nor habit ⇒ unjustified task
    const r = checkActivityPromote(tree, { id: activity.id });
    expect(r.ok).toBe(false);
  });

  it('habit must reference a vision', () => {
    const { roadmap, tree } = world();
    const r = checkHabitVision(tree, roadmap.id);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_HIERARCHY');
  });

  it('rule.create rejects a self-triggering rule (E_RULE_SELF_TRIGGER)', () => {
    const r = checkRule(
      {
        trigger: 'task_created',
        conditions: { all: [{ fact: 'node.title', op: 'matches', value: '^todo' }] },
        actions: [{ action: 'spawn_task', slot: 0, template: { title: 'todo follow-up' } }],
      },
      [],
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('E_RULE_SELF_TRIGGER');
  });
});

describe('checkCompletion — §7.6 completion gates', () => {
  const proj = makeNode({ id: idOf(1), node_type: 'project' });
  const pred = makeNode({ id: idOf(2), node_type: 'task', parent_id: proj.id });
  const succ = makeNode({ id: idOf(3), node_type: 'task', parent_id: proj.id });
  const NOW = isoToEpochMillis('2026-06-13T12:00:00.000Z');
  const edge = (type: 'FS' | 'FF' | 'SF' | 'SS', lag = 0) =>
    makeEdge({ id: idOf(10), predecessor_id: pred.id, successor_id: succ.id, edge_type: type, lag_minutes: lag });
  const ctx = (nodes: ReturnType<typeof makeNode>[], edges: ReturnType<typeof makeEdge>[], entries: ReturnType<typeof makeEntry>[] = []) =>
    buildFactContext({ nodes, edges, time_entries: entries });

  it('FS/FF block completion until the predecessor is completed', () => {
    for (const type of ['FS', 'FF'] as const) {
      const r = checkCompletion(succ, ctx([proj, pred, succ], [edge(type)]), NOW);
      expect(r.ok, type).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('E_COMPLETION_BLOCKED');
    }
  });

  it('FS completes once the predecessor is done (and respects lag)', () => {
    const done = { ...pred, completed_at: '2026-06-13T11:00:00.000Z' };
    expect(checkCompletion(succ, ctx([proj, done, succ], [edge('FS')]), NOW).ok).toBe(true);
    // a 120-min lag from 11:00 is satisfied at 12:00? 11:00+120 = 13:00 > 12:00 → still blocked
    expect(checkCompletion(succ, ctx([proj, done, succ], [edge('FS', 120)]), NOW).ok).toBe(false);
  });

  it('SF blocks until the predecessor has started; a time entry satisfies it', () => {
    expect(checkCompletion(succ, ctx([proj, pred, succ], [edge('SF')]), NOW).ok).toBe(false);
    const started = makeEntry({ id: idOf(20), task_id: pred.id, started_at: '2026-06-13T08:00:00.000Z' });
    expect(checkCompletion(succ, ctx([proj, pred, succ], [edge('SF')], [started]), NOW).ok).toBe(true);
  });

  it('SF lag: a started predecessor still blocks completion until start + lag (§7.6, S3-F5)', () => {
    // started 11:00 + 120-min lag = 13:00 > NOW(12:00) ⇒ still blocked
    const recent = makeEntry({ id: idOf(21), task_id: pred.id, started_at: '2026-06-13T11:00:00.000Z' });
    expect(checkCompletion(succ, ctx([proj, pred, succ], [edge('SF', 120)], [recent]), NOW).ok).toBe(false);
    // started 08:00 + 120-min lag = 10:00 < NOW ⇒ released
    const early = makeEntry({ id: idOf(22), task_id: pred.id, started_at: '2026-06-13T08:00:00.000Z' });
    expect(checkCompletion(succ, ctx([proj, pred, succ], [edge('SF', 120)], [early]), NOW).ok).toBe(true);
  });

  it('SS does not gate completion, and a task with no predecessors completes freely', () => {
    expect(checkCompletion(succ, ctx([proj, pred, succ], [edge('SS')]), NOW).ok).toBe(true);
    expect(checkCompletion(succ, ctx([proj, succ], []), NOW).ok).toBe(true);
  });
});

describe('non-task timeblocks & block.update invariants', () => {
  it('block.create accepts non-task blocked-off timeblocks and rejects missing title or mismatched task_id', () => {
    const okNonTask = COMMAND_SCHEMAS['block.create'].safeParse({
      id: idOf(90),
      task_id: null,
      block_kind: 'timeblock',
      title: 'Dentist appointment',
      note: 'Downtown',
      blocks_others: true,
      starts_at: '2026-06-13T10:00:00.000Z',
      ends_at: '2026-06-13T11:00:00.000Z',
    });
    expect(okNonTask.success).toBe(true);

    const blankTitle = COMMAND_SCHEMAS['block.create'].safeParse({
      id: idOf(91),
      task_id: null,
      block_kind: 'timeblock',
      title: '   ',
      starts_at: '2026-06-13T10:00:00.000Z',
      ends_at: '2026-06-13T11:00:00.000Z',
    });
    expect(blankTitle.success).toBe(false);

    const badCombo = COMMAND_SCHEMAS['block.create'].safeParse({
      id: idOf(92),
      task_id: idOf(1),
      block_kind: 'timeblock',
      title: 'Nope',
      starts_at: '2026-06-13T10:00:00.000Z',
      ends_at: '2026-06-13T11:00:00.000Z',
    });
    expect(badCombo.success).toBe(false);
  });

  it('checkBlockCreate allows non-task timeblocks without a task node and still enforces I6', () => {
    expect(
      checkBlockCreate(undefined, null, {
        block_kind: 'timeblock',
        starts_at: '2026-06-13T10:00:00.000Z',
        ends_at: '2026-06-13T11:00:00.000Z',
      }).ok,
    ).toBe(true);
    const bad = checkBlockCreate(undefined, null, {
      block_kind: 'timeblock',
      starts_at: '2026-06-13T11:00:00.000Z',
      ends_at: '2026-06-13T10:00:00.000Z',
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('E_INVALID_INTERVAL');
  });

  it('checkBlockUpdate enforces I7 on anchored time changes and I8 when linking a done task', () => {
    const base = {
      anchor_type: 'both',
      task_id: null,
      block_kind: 'timeblock' as const,
      title: 'Commute',
      starts_at: '2026-06-13T08:00:00.000Z',
      ends_at: '2026-06-13T09:00:00.000Z',
    };
    const anchoredMove = checkBlockUpdate(base, idOf(50), undefined, {
      starts_at: '2026-06-13T09:00:00.000Z',
      ends_at: '2026-06-13T10:00:00.000Z',
    });
    expect(anchoredMove.ok).toBe(false);
    if (!anchoredMove.ok) expect(anchoredMove.error.code).toBe('E_ANCHORED_IMMUTABLE');

    // Toggling blocks_others or title without moving times is allowed even when anchored
    expect(checkBlockUpdate(base, idOf(50), undefined, { title: 'Morning commute' }).ok).toBe(true);

    // Linking to a done task violates I8
    const doneTask = makeNode({ id: idOf(8), node_type: 'task', completed_at: '2026-06-13T07:00:00.000Z' });
    const linkDone = checkBlockUpdate(base, idOf(50), doneTask, {
      block_kind: 'task',
      task_id: doneTask.id,
    });
    expect(linkDone.ok).toBe(false);
    if (!linkDone.ok) expect(linkDone.error.code).toBe('E_DONE_IMMUTABLE');
  });
});
