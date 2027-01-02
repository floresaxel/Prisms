/**
 * No command reaches another account: every one there is, and every one that is added.
 *
 * Two accounts hold one of everything. For each command there is an example that works on
 * the caller's own rows (that is checked first, so an example that stopped working is not
 * mistaken for a safe command). Then each id in it is swapped for the other account's, one
 * by one and all together, and the other account has to be the same afterwards, to the
 * byte, and nowhere to be found in the caller's rows.
 *
 * Adding a command? Give it an example in EXAMPLES: TypeScript asks for it. That is all.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID } from 'node:crypto';

import { COMMAND_NAMES, type CommandName } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { sql as q } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher } from '../src/dispatcher';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

/** One row of everything, by what it is. */
const ROLES = [
  'vision', 'roadmap', 'project', 'project2', 'task', 'task2', 'task3', 'doneTask', 'goneTask', 'activity', 'edge',
  'block', 'taskBlock', 'suggested', 'suggested2', 'entry', 'openEntry', 'break', 'zone', 'habit', 'completion',
  'sprint', 'membership', 'board', 'criterion', 'score', 'tag', 'placement', 'answer', 'journal', 'periodNote', 'step', 'plan',
  'rule', 'blocker', 'group', 'review',
] as const;
type Ids = Record<(typeof ROLES)[number], string>;
type Payload = Record<string, unknown>;

const T = (hour: number, minute = 0) => `2026-06-10T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
const ON_TITLE = { fact: 'node.title', op: 'eq', value: 'never' };
const spawn = (parent: string) => [{ action: 'spawn_task', slot: 0, template: { title: 'Follow up', parent } }];

/** `i` are the caller's rows, `fresh` an id nobody has. */
const EXAMPLES: Record<CommandName, (i: Ids, fresh: string) => Payload> = {
  'node.create': (i, id) => ({ id, node_type: 'task', title: 'x', sort_order: 'a9', parent_id: i.project }),
  'node.rename': (i) => ({ id: i.task, title: 'x' }),
  'node.set_description': (i) => ({ id: i.task, description: 'x' }),
  'node.set_attributes': (i) => ({ id: i.task, attributes: { waits_for: i.task2 } }),
  'node.move': (i) => ({ id: i.task, new_parent_id: i.project2, sort_order: 'a5' }),
  'node.retype': (i) => ({ id: i.task3, node_type: 'milestone' }),
  'node.set_dates': (i) => ({ id: i.task, due_date: '2026-07-01' }),
  'node.set_estimate': (i) => ({ id: i.task, estimate_minutes: 25 }),
  'node.reorder': (i) => ({ id: i.task, sort_order: 'a7' }),
  'node.check_off': (i) => ({ id: i.task, completed_at: T(9), completed_in_block_id: i.taskBlock }),
  'node.uncheck': (i) => ({ id: i.doneTask }),
  'node.soft_delete': (i) => ({ id: i.project }),
  'node.restore': (i) => ({ id: i.goneTask }),
  'activity.promote': (i) => ({ id: i.activity, parent_id: i.project }),
  'edge.create': (i, id) => ({ id, predecessor_id: i.task2, successor_id: i.task3 }),
  'edge.delete': (i) => ({ id: i.edge }),
  'block.create': (i, id) => ({ id, task_id: i.task, starts_at: T(20), ends_at: T(21) }),
  'block.move': (i) => ({ id: i.block, starts_at: T(20), ends_at: T(21) }),
  'block.update': (i) => ({ id: i.block, block_kind: 'task', task_id: i.task2, title: null }),
  'block.set_anchor': (i) => ({ id: i.block, anchor_type: 'both' }),
  'block.delete': (i) => ({ id: i.block }),
  'block.accept_suggestion': (i) => ({ id: i.suggested }),
  'block.reject_suggestion': (i) => ({ id: i.suggested2 }),
  'timer.clock_in': (i, id) => ({ entry_id: id, task_id: i.task3, started_at: T(22) }),
  'timer.clock_out': (i) => ({ entry_id: i.openEntry, ended_at: T(12) }),
  'timer.review': (i) => ({ entry_id: i.entry, focus_factor: 1, completed_session: true }),
  'timer.adjust': (i) => ({ entry_id: i.entry, ended_at: T(8, 45) }),
  'timer.delete': (i) => ({ entry_id: i.entry }),
  'break.log': (_i, id) => ({ id, started_at: T(13), ended_at: T(13, 10), planned_minutes: 10 }),
  'timezone.change': (_i, id) => ({ id, changed_at: T(14), from_timezone: 'America/New_York', to_timezone: 'Europe/Lisbon', cause: 'manual' }),
  'habit.create': (i, id) => ({ id, vision_id: i.vision, title: 'x', rrule: 'FREQ=DAILY', streak_mode: 'daily', quota_node_id: i.project, quota_minutes: 60 }),
  'habit.update': (i) => ({ id: i.habit, quota_node_id: i.project2, quota_minutes: 30 }),
  'habit.delete': (i) => ({ id: i.habit }),
  'habit.check_off': (i, id) => ({ id, habit_id: i.habit, occurrence_date: '2026-06-11', completed_at: T(9) }),
  'habit.uncheck': (i) => ({ id: i.completion }),
  'sprint.create': (_i, id) => ({ id, title: 'x', starts_on: '2026-08-01', ends_on: '2026-08-14' }),
  'sprint.add_node': (i, id) => ({ id, sprint_id: i.sprint, node_id: i.task2 }),
  'sprint.remove_node': (i) => ({ id: i.membership }),
  'sprint.delete': (i) => ({ id: i.sprint }),
  'board.create': (_i, id) => ({ id, title: 'x' }),
  'board.update': (i) => ({ id: i.board, title: 'x' }),
  'criterion.create': (i, id) => ({ id, board_id: i.board, label: 'x', weight: 1 }),
  'criterion.rename': (i) => ({ id: i.criterion, label: 'x' }),
  'criterion.delete': (i) => ({ id: i.criterion }),
  'criterion.set_weight': (i) => ({ id: i.criterion, weight: 3 }),
  'score.set': (i, id) => ({ id, criterion_id: i.criterion, project_id: i.project2, score: 4 }),
  'tag.create': (i, id) => ({ id, label: 'x', habit_id: i.habit }),
  'tag.rename': (i) => ({ id: i.tag, label: 'x' }),
  'tag.delete': (i) => ({ id: i.tag }),
  'tag.place': (i, id) => ({ id, block_id: i.block, tag_id: i.tag }),
  'tag.unplace': (i) => ({ id: i.placement }),
  'tag.answer': (i, id) => ({ id, placement_id: i.placement, value: 'yes', answered_at: T(10) }),
  'tag.clear_answer': (i) => ({ id: i.answer }),
  'journal.write': (_i, id) => ({ id, entry_date: '2026-06-20', content: 'x' }),
  'journal.append': (_i, id) => ({ id, entry_date: '2026-06-21', text: 'x' }),
  'journal.delete': (i) => ({ id: i.journal }),
  'journal.set_locked': (i) => ({ id: i.journal, locked: true }),
  'journal.set_title': (i) => ({ id: i.journal, title: 'x' }),
  'journal.set_tags': (i) => ({ id: i.journal, tags: ['x'] }),
  'period_note.write': (_i, id) => ({ id, period: 'month', starts_on: '2026-07-01', content: 'x' }),
  'period_note.update': (i) => ({ id: i.periodNote, title: 'x', tags: ['x'], locked: true }),
  'period_note.delete': (i) => ({ id: i.periodNote }),
  'step.add': (i, id) => ({ id, task_id: i.task, title: 'x', sort_order: 'a5' }),
  'step.rename': (i) => ({ id: i.step, title: 'x' }),
  'step.toggle': (i) => ({ id: i.step, done: true }),
  'step.reorder': (i) => ({ id: i.step, sort_order: 'a8' }),
  'step.remove': (i) => ({ id: i.step }),
  'plan.create': (i, id) => ({ id, letter: 'Q', name: 'x', dates: ['2026-06-12'], slots: [{ task_id: i.task, block_id: i.taskBlock, starts_at: T(9), minutes: 60 }], sort_order: 'a5' }),
  'plan.update': (i) => ({ id: i.plan, name: 'x' }),
  'plan.delete': (i) => ({ id: i.plan }),
  'rule.create': (i, id) => ({ id, trigger: 'task_completed', conditions: { fact: 'node.title', op: 'eq', value: 'Second' }, actions: spawn(i.project) }),
  'rule.update': (i) => ({ id: i.rule, actions: spawn(i.project2) }),
  'rule.toggle': (i) => ({ id: i.rule, enabled: false }),
  'rule.delete': (i) => ({ id: i.rule }),
  'blocker.create': (i, id) => ({ id, scope: { subtree_of: i.project }, predicate: ON_TITLE, label: 'x' }),
  'blocker.update': (i) => ({ id: i.blocker, scope: { subtree_of: i.project2 } }),
  'blocker.toggle': (i) => ({ id: i.blocker, enabled: false }),
  'blocker.delete': (i) => ({ id: i.blocker }),
  'layout.set_position': (i) => ({ diagram_id: i.vision, node_id: i.project2, x: 1, y: 2, group_id: i.group }),
  'layout.set_collapsed': (i) => ({ diagram_id: i.vision, node_id: i.project2, collapsed: true }),
  'layout.renormalize_order': (i) => ({ parent_id: i.project, node_ids: [i.task, i.task2] }),
  'group.create': (i, id) => ({ id, diagram_id: i.vision, label: 'x' }),
  'group.update': (i) => ({ id: i.group, label: 'x' }),
  'group.delete': (i) => ({ id: i.group }),
  'review.resolve': (i) => ({ id: i.review }),
  'review.dismiss': (i) => ({ id: i.review }),
  'settings.update': () => ({ day_reset_hour: 5 }),
};

/**
 * Links that may name a row that is not there, and say nothing about whether it is: read
 * by the caller's own app only, which finds nothing under an id that is not theirs.
 */
const HARMLESS: Partial<Record<CommandName, string[]>> = {
  // free-form JSON: whatever the client puts there
  'node.set_attributes': ['attributes.waits_for'],
  // a rule may outlive the project it names. Firing one that names no project of the caller's
  // makes nothing there (the test sets it off), and a scope is looked for in their own tree only
  'rule.create': ['actions.0.template.parent'],
  'rule.update': ['actions.0.template.parent'],
  'blocker.create': ['scope.subtree_of'],
  'blocker.update': ['scope.subtree_of'],
  // plan slots are a drawing: using a plan moves blocks with commands of their own
  'plan.create': ['slots.0.task_id', 'slots.0.block_id'],
};

/** What was asked for is written down for the caller, refused or not, in these. */
const NOTES: Record<string, string> = { command_log: 'false', sync_review_items: "r.item_type <> 'command_rejection'" };

const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
/** Every id in a payload, by its path. */
function idsIn(value: unknown, path: string[] = []): string[][] {
  if (isId(value)) return [path];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([k, v]) => idsIn(v, [...path, k]));
}
const at = (value: unknown, path: string[]): unknown => path.reduce<unknown>((v, k) => (v as Payload)[k], value);
function put(value: Payload, path: string[], id: string): Payload {
  const copy = structuredClone(value);
  (at(copy, path.slice(0, -1)) as Payload)[path.at(-1)!] = id;
  return copy;
}

class Undo extends Error {}

describe.skipIf(!adminUrl)('no command reaches another account', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase;
  let tables: string[];
  const [me, them] = [randomUUID(), randomUUID()];
  const [mine, theirs] = [me, them].map(() => Object.fromEntries(ROLES.map((r) => [r, randomUUID()])) as Ids) as [Ids, Ids];
  let seq = 0;

  const run = async (on: PostgresJsDatabase, userId: string, ...commands: [CommandName, Payload][]) => {
    const dispatcher = createDispatcher(on, createRateLimiter({ limit: 1_000_000, windowMs: 1_000 }));
    const res = await dispatcher.handleUpload(userId, {
      device_id: 'test',
      commands: commands.map(([name, payload]) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-test`, payload, schema_version: 1 })),
    });
    if (res.kind !== 'ok') throw new Error(JSON.stringify(res));
    return res.results;
  };

  async function fill(userId: string, i: Ids): Promise<void> {
    const node = (id: string, node_type: string, title: string, parent_id?: string): [CommandName, Payload] => ['node.create', { id, node_type, title, sort_order: 'a1', ...(parent_id && { parent_id }) }];
    const results = await run(
      db,
      userId,
      node(i.vision, 'vision', 'V'),
      node(i.roadmap, 'roadmap', 'R', i.vision),
      node(i.project, 'project', 'P', i.roadmap),
      node(i.project2, 'project', 'P2', i.roadmap),
      node(i.task, 'task', 'First', i.project),
      node(i.task2, 'task', 'Second', i.project),
      node(i.task3, 'task', 'Third', i.project),
      node(i.doneTask, 'task', 'Done', i.project),
      node(i.goneTask, 'task', 'Gone', i.project),
      node(i.activity, 'activity', 'Loose thought'),
      ['node.check_off', { id: i.doneTask, completed_at: T(7) }],
      ['node.soft_delete', { id: i.goneTask }],
      ['edge.create', { id: i.edge, predecessor_id: i.doneTask, successor_id: i.task }],
      ['block.create', { id: i.block, starts_at: T(15), ends_at: T(16), title: 'Reserved' }],
      ['block.create', { id: i.taskBlock, task_id: i.task, starts_at: T(17), ends_at: T(18) }],
      ['block.create', { id: i.suggested, task_id: i.task2, starts_at: T(18), ends_at: T(19) }],
      ['block.create', { id: i.suggested2, task_id: i.task3, starts_at: T(19), ends_at: T(20) }],
      ['timer.clock_in', { entry_id: i.entry, task_id: i.task, started_at: T(8) }],
      ['timer.clock_out', { entry_id: i.entry, ended_at: T(8, 30) }],
      ['timer.clock_in', { entry_id: i.openEntry, task_id: i.task2, started_at: T(11) }],
      ['break.log', { id: i.break, started_at: T(10), ended_at: T(10, 10), planned_minutes: 10 }],
      ['timezone.change', { id: i.zone, changed_at: T(1), from_timezone: 'America/New_York', to_timezone: 'America/New_York', cause: 'manual' }],
      ['habit.create', { id: i.habit, vision_id: i.vision, title: 'H', rrule: 'FREQ=DAILY', streak_mode: 'daily' }],
      ['habit.check_off', { id: i.completion, habit_id: i.habit, occurrence_date: '2026-06-10', completed_at: T(9) }],
      ['sprint.create', { id: i.sprint, title: 'S', starts_on: '2026-06-08', ends_on: '2026-06-21' }],
      ['sprint.add_node', { id: i.membership, sprint_id: i.sprint, node_id: i.task }],
      ['board.create', { id: i.board, title: 'B' }],
      ['criterion.create', { id: i.criterion, board_id: i.board, label: 'C', weight: 2 }],
      ['score.set', { id: i.score, criterion_id: i.criterion, project_id: i.project, score: 5 }],
      ['tag.create', { id: i.tag, label: 'on time?' }],
      ['tag.place', { id: i.placement, block_id: i.taskBlock, tag_id: i.tag }],
      ['tag.answer', { id: i.answer, placement_id: i.placement, value: 'no', answered_at: T(18) }],
      ['journal.write', { id: i.journal, entry_date: '2026-06-10', content: 'private' }],
      ['period_note.write', { id: i.periodNote, period: 'week', starts_on: '2026-06-08', content: 'private week' }],
      ['step.add', { id: i.step, task_id: i.task, title: 'S', sort_order: 'a1' }],
      ['plan.create', { id: i.plan, letter: 'B', name: 'Plan', dates: ['2026-06-10'], slots: [], sort_order: 'a1' }],
      ['rule.create', { id: i.rule, trigger: 'task_completed', conditions: ON_TITLE, actions: spawn(i.project) }],
      ['blocker.create', { id: i.blocker, scope: { node_types: ['task'] }, predicate: ON_TITLE, label: 'B' }],
      ['group.create', { id: i.group, diagram_id: i.vision, label: 'G' }],
      ['layout.set_position', { diagram_id: i.vision, node_id: i.project, x: 0, y: 0, group_id: i.group }],
      ['settings.update', { day_reset_hour: 4 }],
    );
    expect(results.map((r, n) => `#${n} ${r.result} ${r.reject_reason ?? ''}`).filter((r) => !r.includes(' applied'))).toEqual([]);
    // made by the server's jobs, not by a command
    await sql`UPDATE schedule_blocks SET status = 'suggested' WHERE id IN (${i.suggested}, ${i.suggested2})`;
    await sql`INSERT INTO sync_review_items (id, user_id, item_type, severity, title, detail, status, source_kind, created_at, updated_at) VALUES (${i.review}, ${userId}, 'sync_warning', 'warning', 'R', '{}', 'open', 'server_job', now(), now())`;
  }

  /** What the other account holds, and where any of its ids turn up in mine. */
  const all = (of: (table: string) => string) => tables.map(of).join(' UNION ALL ');
  const picture = async (on: PostgresJsDatabase): Promise<string> =>
    JSON.stringify(await on.execute(q.raw(all((t) => `SELECT '${t}' AS t, count(*) AS n, md5(string_agg(md5(r::text), '' ORDER BY md5(r::text))) AS h FROM "${t}" r WHERE user_id = '${them}'`))));
  const attached = async (on: PostgresJsDatabase, newRow: boolean): Promise<string[]> => {
    const any = Object.values(theirs).map((id) => `'%${id}%'`).join(', ');
    // A new row may bear the id of a row in some OTHER table: that points at nothing. (In the
    // same table it is refused.) Its own id does not count, then, nor where it is named as the origin of something.
    const row = newRow ? `(to_jsonb(r) - 'id' - 'row_id' - 'source_id' - 'source_detail')::text` : `to_jsonb(r)::text`;
    const rows = (await on.execute(q.raw(tables.map((t) => `SELECT '${t}' AS t, ${row} AS r FROM "${t}" r WHERE user_id = '${me}' AND ${NOTES[t] ?? 'true'} AND ${row} LIKE ANY (ARRAY[${any}])`).join(' UNION ALL ')))) as unknown as { t: string; r: string }[];
    return rows.map((r) => `${r.t}: ${r.r.slice(0, 400)}`);
  };
  /** Does it, looks, and leaves nothing behind. */
  const tryOut = async <R>(work: (tx: PostgresJsDatabase) => Promise<R>): Promise<R> => {
    let out: R;
    await db
      .transaction(async (tx) => {
        out = await work(tx as unknown as PostgresJsDatabase);
        throw new Undo();
      })
      .catch((e: unknown) => {
        if (!(e instanceof Undo)) throw e;
      });
    return out!;
  };

  beforeAll(async () => {
    testDb = await createTestDatabase('ownership');
    sql = postgres(testDb.url, { max: 4, onnotice: () => undefined });
    db = drizzle(sql);
    await fill(me, mine);
    await fill(them, theirs);
    tables = (await sql<{ t: string }[]>`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'user_id' AND data_type = 'uuid'`).map((r) => r.t).sort();
    expect(tables.length).toBeGreaterThan(28);
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it('both hold one of everything, so there is something to reach for', async () => {
    const text = JSON.stringify(await db.execute(q.raw(all((t) => `SELECT r::text AS r FROM "${t}" r WHERE user_id = '${them}' AND '${t}' <> 'command_log'`))));
    expect(ROLES.filter((r) => !text.includes(theirs[r]))).toEqual([]);
  });

  it.each(COMMAND_NAMES)('%s', async (name) => {
    const fresh = randomUUID();
    const good = EXAMPLES[name](mine, fresh);
    const own = await tryOut((tx) => run(tx, me, [name, good]));
    expect(`${own[0]!.result} ${own[0]!.reject_reason ?? ''}`.trim(), `the example for ${name} has to work on the caller's own rows`).toBe('applied');

    const counterpart = new Map(ROLES.map((r) => [mine[r], theirs[r]]));
    const attempts: { what: string; payload: Payload; newRow?: boolean }[] = [];
    const paths = idsIn(good);
    let every = good;
    for (const path of paths) {
      const id = at(good, path) as string;
      const swapped = counterpart.get(id);
      if (swapped !== undefined) {
        attempts.push({ what: path.join('.'), payload: put(good, path, swapped) });
        every = put(every, path, swapped);
      } else {
        // a new row's id: that of any row they have
        for (const role of ROLES) attempts.push({ what: `${path.join('.')} = their ${role}`, payload: put(good, path, theirs[role]), newRow: true });
      }
    }
    if (paths.length > 1) attempts.push({ what: 'every id', payload: every });

    const before = await picture(db);
    for (const { what, payload, newRow = false } of attempts) {
      const after = await tryOut(async (tx) => {
        // and whatever it left lying in wait goes off: a rule fires when a task is finished
        const results = await run(tx, me, [name, payload], ['node.check_off', { id: mine.task2, completed_at: T(23) }]);
        return { result: results[0]!, finished: results[1]!, picture: await picture(tx), attached: await attached(tx, newRow) };
      });
      expect(after.picture, `${name} with ${what} changed the other account (${after.result.result} ${after.result.reject_code ?? ''})`).toBe(before);
      if (after.finished.result === 'rejected') expect(['E_DONE_IMMUTABLE', 'E_NOT_FOUND', 'E_COMPLETION_BLOCKED'], `finishing a task after ${name} with ${what}: ${after.finished.reject_reason}`).toContain(after.finished.reject_code);
      const harmless = HARMLESS[name]?.some((p) => what === p || what === 'every id');
      if (!harmless) expect(after.attached, `${name} with ${what} (${after.result.result} ${after.result.reject_code ?? ''})`).toEqual([]);
      // nor does it say that the row exists somewhere: only that the id cannot be used
      expect(`${after.result.reject_code} ${after.result.reject_reason ?? ''}`).not.toMatch(/another (user|account)|not yours|OWNERSHIP/i);
    }
  });
});
