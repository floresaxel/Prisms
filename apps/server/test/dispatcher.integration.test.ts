/**
 * S11 DoD integration: the §8 dispatcher against a real Postgres (throwaway
 * DB, migrated). Proves the 5-step pipeline end to end — one rejecting test
 * per §6.7 invariant through the real upload, node.move re-parent revalidation,
 * replay → noop with the original result, idempotency, ownership, and the
 * automation.backstop enqueue.
 *
 * Gated on PRISMS_DB_TEST_URL (skips without the compose stack).
 */
import { randomUUID } from 'node:crypto';

import { MAX_OPEN_TIMERS, MAX_VISIONS } from '@prisms/core';
import { loadRootEnv, runMigrations } from '@prisms/db';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDispatcher, type BackstopJob, type Dispatcher } from '../src/dispatcher';
import { createRateLimiter } from '../src/rate-limit';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

const USER = '01900000-0000-7000-8000-0000000000a1';
const OTHER = '01900000-0000-7000-8000-0000000000a2';

let hlc = 0;
const cmd = (name: string, payload: unknown, id = randomUUID()) => ({
  id,
  name,
  hlc: `${(++hlc).toString(16).padStart(12, '0')}-0000-test-device`,
  payload,
  schema_version: 1, // R6: clients emit the §7.11 version (absent = below-floor)
});

describe.skipIf(!adminUrl)('S11 command dispatcher (§8 pipeline, full catalog)', () => {
  const dbName = `prisms_s11_${Date.now().toString(36)}`;
  let url: string;
  let sql: postgres.Sql;
  let dispatcher: Dispatcher;
  let backstops: BackstopJob[];

  const upload = (commands: ReturnType<typeof cmd>[], userId = USER, deviceId = 'dev-1') =>
    dispatcher.handleUpload(userId, { device_id: deviceId, commands });
  const results = async (commands: ReturnType<typeof cmd>[], userId = USER) => {
    const res = await upload(commands, userId);
    if (res.kind !== 'ok') throw new Error(`upload not ok: ${res.kind}`);
    return res.results;
  };

  beforeAll(async () => {
    const admin = postgres(adminUrl!, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`CREATE DATABASE ${dbName}`);
    await admin.end();
    url = new URL(`/${dbName}`, adminUrl!).toString();
    await runMigrations(url);
    sql = postgres(url, { max: 4, onnotice: () => undefined });
    const db = drizzle(sql);
    backstops = [];
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 10_000, windowMs: 60_000 }), {
      enqueueBackstop: (job) => {
        backstops.push(job);
      },
    });
  });

  afterAll(async () => {
    await sql?.end();
    const admin = postgres(adminUrl!, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  beforeEach(() => {
    backstops.length = 0;
  });

  /**
   * Builds the canonical vision→roadmap→project→milestone→task tree under a
   * FRESH user (each test gets its own, so per-user state like the I2 vision
   * cap doesn't bleed across tests).
   */
  async function seedTree() {
    const user = randomUUID();
    const ids = {
      user,
      vision: randomUUID(),
      roadmap: randomUUID(),
      project: randomUUID(),
      milestone: randomUUID(),
      task: randomUUID(),
    };
    const res = await results(
      [
        cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'V', sort_order: 'a0' }),
        cmd('node.create', { id: ids.roadmap, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: ids.vision }),
        cmd('node.create', { id: ids.project, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: ids.roadmap }),
        cmd('node.create', { id: ids.milestone, node_type: 'milestone', title: 'M', sort_order: 'a0', parent_id: ids.project }),
        cmd('node.create', { id: ids.task, node_type: 'task', title: 'T', sort_order: 'a0', parent_id: ids.milestone, estimate_minutes: 60 }),
      ],
      user,
    );
    expect(res.every((r) => r.result === 'applied')).toBe(true);
    return ids;
  }

  it('applies a full node.create chain and persists the rows', async () => {
    const ids = await seedTree();
    const rows = await sql`SELECT node_type FROM nodes WHERE user_id = ${ids.user} AND id = ${ids.task}`;
    expect(rows[0]!['node_type']).toBe('task');
    // node.create of a task enqueues a task_created backstop
    expect(backstops).toContainEqual({ userId: ids.user, trigger: 'task_created', nodeId: ids.task });
  });

  it('numbers tasks and templates, and gives a template’s tasks its number', async () => {
    const ids = await seedTree(); // its one task is #1
    const template = randomUUID();
    const [made, plain, unknown] = [randomUUID(), randomUUID(), randomUUID()];
    const res = await results(
      [
        cmd('node.create', { id: template, node_type: 'template', title: 'Weekly report', sort_order: 'a0', attributes: { task_defaults: { steps: ['Draft'] } } }),
        cmd('node.create', { id: made, node_type: 'task', title: 'Weekly report', sort_order: 'a1', parent_id: ids.project, template_id: template }),
        cmd('node.create', { id: plain, node_type: 'task', title: 'Other', sort_order: 'a2', parent_id: ids.project }),
        cmd('node.create', { id: unknown, node_type: 'task', title: 'Lost', sort_order: 'a3', parent_id: ids.project, template_id: randomUUID() }),
      ],
      ids.user,
    );
    expect(res.map((r) => r.result)).toEqual(['applied', 'applied', 'applied', 'applied']);
    const rows = await sql<{ id: string; ref_number: number; template_id: string | null; template_number: number | null }[]>`
      SELECT id, ref_number, template_id, template_number FROM nodes WHERE user_id = ${ids.user} AND node_type IN ('task', 'template')`;
    const of = (id: string) => rows.find((r) => r.id === id);
    expect(of(ids.task)).toMatchObject({ ref_number: 1, template_number: null });
    expect(of(template)).toMatchObject({ ref_number: 1 });
    expect(of(made)).toMatchObject({ ref_number: 2, template_id: template, template_number: 1 });
    expect(of(plain)).toMatchObject({ ref_number: 3, template_number: null });
    expect(of(unknown)).toMatchObject({ ref_number: 4, template_id: null, template_number: null });
    // the numbers are the database's: a client cannot name one, nor make a task a template
    const refused = await results(
      [
        cmd('node.create', { id: randomUUID(), node_type: 'task', title: 'x', sort_order: 'a4', parent_id: ids.project, ref_number: 99 }),
        cmd('node.retype', { id: plain, node_type: 'template' }),
      ],
      ids.user,
    );
    expect(refused.map((r) => r.result)).toEqual(['rejected', 'rejected']);
  });

  it('I1 hierarchy: a task created under a vision is rejected E_HIERARCHY', async () => {
    const ids = await seedTree();
    const [r] = await results(
      [cmd('node.create', { id: randomUUID(), node_type: 'task', title: 'bad', sort_order: 'a0', parent_id: ids.vision })],
      ids.user,
    );
    expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_HIERARCHY' });
  });

  it('I2 max visions: one past MAX_VISIONS is rejected E_MAX_VISIONS', async () => {
    const u = randomUUID();
    const atLimit = Array.from({ length: MAX_VISIONS }, (_, i) =>
      cmd('node.create', { id: randomUUID(), node_type: 'vision', title: `v${i}`, sort_order: `a${i}` }),
    );
    expect((await results(atLimit, u)).every((r) => r.result === 'applied')).toBe(true);
    const [overflow] = await results(
      [cmd('node.create', { id: randomUUID(), node_type: 'vision', title: 'one too many', sort_order: 'b0' })],
      u,
    );
    expect(overflow).toMatchObject({ result: 'rejected', reject_code: 'E_MAX_VISIONS' });
  });

  it('the Personal vision cannot be deleted, retyped, unmarked or made twice', async () => {
    const u = randomUUID();
    await sql`SELECT create_personal_vision(${u})`;
    const read = async () => (await sql`SELECT id, title, attributes, deleted_at FROM nodes WHERE user_id = ${u} AND attributes @> '{"personal": true}'`)[0]!;
    const id = (await read())['id'] as string;

    const refused = await results(
      [cmd('node.soft_delete', { id }), cmd('node.retype', { id, node_type: 'activity' })],
      u,
    );
    expect(refused.map((r) => r.result === 'rejected' && r.reject_code)).toEqual(['E_PERSONAL_VISION', 'E_PERSONAL_VISION']);

    // renaming and describing it is fine; a bag without the mark does not unmark it
    const edits = await results(
      [cmd('node.rename', { id, title: 'Me' }), cmd('node.set_attributes', { id, attributes: { horizon: { unit: 'years', amount: 1 } } })],
      u,
    );
    expect(edits.every((r) => r.result === 'applied')).toBe(true);
    expect(await read()).toMatchObject({ id, title: 'Me', deleted_at: null, attributes: { personal: true, horizon: { unit: 'years', amount: 1 } } });

    // a client cannot mark a vision of its own: it is an ordinary one, and deletes like one
    const own = randomUUID();
    const made = await results(
      [
        cmd('node.create', { id: own, node_type: 'vision', title: 'Mine', sort_order: 'a0', attributes: { personal: true, color: 'red' } }),
        cmd('node.set_attributes', { id: own, attributes: { personal: true, color: 'blue' } }),
      ],
      u,
    );
    expect(made.every((r) => r.result === 'applied')).toBe(true);
    expect((await sql`SELECT attributes FROM nodes WHERE id = ${own}`)[0]!['attributes']).toEqual({ color: 'blue' });
    const [gone] = await results([cmd('node.soft_delete', { id: own })], u);
    expect(gone).toMatchObject({ result: 'applied' });
  });

  it('I4 DAG: type mismatch and cycle edges are rejected', async () => {
    const ids = await seedTree();
    const t2 = randomUUID();
    await results([cmd('node.create', { id: t2, node_type: 'task', title: 'T2', sort_order: 'a1', parent_id: ids.project })], ids.user);

    const [mismatch] = await results(
      [cmd('edge.create', { id: randomUUID(), predecessor_id: ids.task, successor_id: ids.project })],
      ids.user,
    );
    expect(mismatch).toMatchObject({ result: 'rejected', reject_code: 'E_EDGE_TYPE_MISMATCH' });

    await results([cmd('edge.create', { id: randomUUID(), predecessor_id: ids.task, successor_id: t2 })], ids.user);
    const [cycle] = await results([cmd('edge.create', { id: randomUUID(), predecessor_id: t2, successor_id: ids.task })], ids.user);
    expect(cycle).toMatchObject({ result: 'rejected', reject_code: 'E_CYCLE' });
  });

  it('I5 one timer: a second clock-in while one runs is rejected; clock-out then allows it', async () => {
    const ids = await seedTree();
    const e1 = randomUUID();
    const [in1] = await results([cmd('timer.clock_in', { entry_id: e1, task_id: ids.task, started_at: '2026-06-13T10:00:00.000Z' })], ids.user);
    expect(in1!.result).toBe('applied');
    const [in2] = await results([cmd('timer.clock_in', { entry_id: randomUUID(), task_id: ids.task, started_at: '2026-06-13T10:05:00.000Z' })], ids.user);
    expect(in2).toMatchObject({ result: 'rejected', reject_code: 'E_TIMER_ALREADY_RUNNING' });
    await results([cmd('timer.clock_out', { entry_id: e1, ended_at: '2026-06-13T11:00:00.000Z' })], ids.user);
    const [in3] = await results([cmd('timer.clock_in', { entry_id: randomUUID(), task_id: ids.task, started_at: '2026-06-13T12:00:00.000Z' })], ids.user);
    expect(in3!.result).toBe('applied');
  });

  it('clock-out is idempotent: stopping an already-stopped timer is applied and keeps the first end', async () => {
    const ids = await seedTree();
    const e1 = randomUUID();
    await results([cmd('timer.clock_in', { entry_id: e1, task_id: ids.task, started_at: '2026-06-13T10:00:00.000Z' })], ids.user);
    const [first] = await results([cmd('timer.clock_out', { entry_id: e1, ended_at: '2026-06-13T11:00:00.000Z' })], ids.user);
    expect(first!.result).toBe('applied');
    const againId = randomUUID();
    const [again] = await results([cmd('timer.clock_out', { entry_id: e1, ended_at: '2026-06-13T12:30:00.000Z' }, againId)], ids.user);
    expect(again!.result).toBe('applied');
    const rows = await sql`SELECT ended_at, last_modified_by_command_id FROM time_entries WHERE id = ${e1}`;
    expect(new Date(rows[0]!['ended_at'] as string).toISOString()).toBe('2026-06-13T11:00:00.000Z');
    // stamped by the repeat, so that device's overlay can tell the row caught up
    expect(rows[0]!['last_modified_by_command_id']).toBe(againId);
  });

  it('I8 check-off stops the task’s open timers (any device) at the completion instant; other tasks keep running', async () => {
    const ids = await seedTree();
    const other = randomUUID();
    await results([cmd('node.create', { id: other, node_type: 'task', title: 'T2', sort_order: 'a1', parent_id: ids.milestone })], ids.user);
    // the task's timer runs on ANOTHER device (e.g. offline, never told it was done)
    const elsewhere = randomUUID();
    const started = await upload([cmd('timer.clock_in', { entry_id: elsewhere, task_id: ids.task, started_at: '2026-06-13T10:00:00.000Z' })], ids.user, 'dev-2');
    expect(started.kind).toBe('ok');
    const otherEntry = randomUUID();
    await results([cmd('timer.clock_in', { entry_id: otherEntry, task_id: other, started_at: '2026-06-13T10:10:00.000Z' })], ids.user);

    const [done] = await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T11:00:00.000Z' })], ids.user);
    expect(done!.result).toBe('applied');
    const ends = Object.fromEntries(
      (await sql`SELECT id, ended_at FROM time_entries WHERE id IN (${elsewhere}, ${otherEntry})`).map((r) => [
        r['id'] as string,
        r['ended_at'] === null ? null : new Date(r['ended_at'] as string).toISOString(),
      ]),
    );
    expect(ends).toEqual({ [elsewhere]: '2026-06-13T11:00:00.000Z', [otherEntry]: null });

    // a completion stamped before a timer's start (a skewed clock) still ends it after its start (I6)
    const t3 = randomUUID();
    const late = randomUUID();
    await results([cmd('node.create', { id: t3, node_type: 'task', title: 'T3', sort_order: 'a2', parent_id: ids.milestone })], ids.user);
    await results([cmd('timer.clock_in', { entry_id: late, task_id: t3, started_at: '2026-06-13T12:00:00.000Z' })], ids.user);
    await results([cmd('node.check_off', { id: t3, completed_at: '2026-06-13T11:30:00.000Z' })], ids.user);
    const [row] = await sql`SELECT ended_at FROM time_entries WHERE id = ${late}`;
    expect(new Date(row!['ended_at'] as string).toISOString()).toBe('2026-06-13T12:00:01.000Z');
  });

  it('focus factor: every value from ×0 to ×1 is stored (0.1 steps included); out of range is refused', async () => {
    const ids = await seedTree();
    const e1 = randomUUID();
    await results([cmd('timer.clock_in', { entry_id: e1, task_id: ids.task, started_at: '2026-06-13T10:00:00.000Z' })], ids.user);
    await results([cmd('timer.clock_out', { entry_id: e1, ended_at: '2026-06-13T11:00:00.000Z' })], ids.user);
    const stored = async () => (await sql`SELECT focus_factor FROM time_entries WHERE id = ${e1}`)[0]!['focus_factor'] as number;
    for (const f of [0, 0.1, 0.2, 0.3, 1]) {
      const [r] = await results([cmd('timer.review', { entry_id: e1, focus_factor: f, completed_session: false })], ids.user);
      expect(r!.result).toBe('applied');
      expect(await stored()).toBeCloseTo(f);
    }
    for (const bad of [-0.1, 1.1]) {
      const [r] = await results([cmd('timer.review', { entry_id: e1, focus_factor: bad, completed_session: false })], ids.user);
      expect(r!.result).toBe('rejected'); // refused by the payload schema, before the database
    }
    expect(await stored()).toBeCloseTo(1);
    // and the database itself refuses what is out of range, whatever writes it
    await expect(sql`UPDATE time_entries SET focus_factor = 1.1 WHERE id = ${e1}`).rejects.toThrow(/entries_focus_factor_check/);
  });
  it('I5 split focus: other tasks run alongside, up to MAX_OPEN_TIMERS; one more is E_TIMER_LIMIT', async () => {
    const ids = await seedTree();
    const tasks = [ids.task];
    for (let i = 1; i <= MAX_OPEN_TIMERS; i += 1) {
      const t = randomUUID();
      await results([cmd('node.create', { id: t, node_type: 'task', title: `T${i}`, sort_order: `b${i}`, parent_id: ids.project })], ids.user);
      tasks.push(t);
    }
    const ins = await results(
      tasks.slice(0, MAX_OPEN_TIMERS).map((t, i) => cmd('timer.clock_in', { entry_id: randomUUID(), task_id: t, started_at: `2026-06-13T10:0${i}:00.000Z` })),
      ids.user,
    );
    expect(ins.every((r) => r.result === 'applied')).toBe(true);
    const [over] = await results([cmd('timer.clock_in', { entry_id: randomUUID(), task_id: tasks[MAX_OPEN_TIMERS]!, started_at: '2026-06-13T10:30:00.000Z' })], ids.user);
    expect(over).toMatchObject({ result: 'rejected', reject_code: 'E_TIMER_LIMIT' });
  });

  it('I6 interval: a block ending before it starts is rejected', async () => {
    const ids = await seedTree();
    const [r] = await results(
      [cmd('block.create', { id: randomUUID(), task_id: ids.task, starts_at: '2026-06-13T11:00:00.000Z', ends_at: '2026-06-13T10:00:00.000Z' })],
      ids.user,
    );
    expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_INVALID_INTERVAL' });
  });

  it('I7 anchored immutable: moving an anchored block is rejected', async () => {
    const ids = await seedTree();
    const block = randomUUID();
    await results([cmd('block.create', { id: block, task_id: ids.task, starts_at: '2026-06-13T10:00:00.000Z', ends_at: '2026-06-13T11:00:00.000Z', anchor_type: 'both' })], ids.user);
    const [r] = await results([cmd('block.move', { id: block, starts_at: '2026-06-13T12:00:00.000Z', ends_at: '2026-06-13T13:00:00.000Z' })], ids.user);
    expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_ANCHORED_IMMUTABLE' });
  });

  it('I8 done immutable: scheduling a done task is rejected', async () => {
    const ids = await seedTree();
    await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    const [r] = await results(
      [cmd('block.create', { id: randomUUID(), task_id: ids.task, starts_at: '2026-06-13T10:00:00.000Z', ends_at: '2026-06-13T11:00:00.000Z' })],
      ids.user,
    );
    expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_DONE_IMMUTABLE' });
  });

  it('node.move re-parent revalidates I1/I3 (DoD)', async () => {
    const ids = await seedTree();
    // I1: moving the task under the vision is rejected
    const [bad] = await results([cmd('node.move', { id: ids.task, new_parent_id: ids.vision, sort_order: 'a0' })], ids.user);
    expect(bad).toMatchObject({ result: 'rejected', reject_code: 'E_HIERARCHY' });
    // a valid re-parent (milestone → project) applies
    const [ok] = await results([cmd('node.move', { id: ids.task, new_parent_id: ids.project, sort_order: 'a5' })], ids.user);
    expect(ok!.result).toBe('applied');
    const [row] = await sql`SELECT parent_id FROM nodes WHERE id = ${ids.task}`;
    expect(row!['parent_id']).toBe(ids.project);
  });

  it('node.check_off enqueues a task_completed backstop', async () => {
    const ids = await seedTree();
    await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    expect(backstops).toContainEqual({ userId: ids.user, trigger: 'task_completed', nodeId: ids.task });
  });

  it('runs automation in-txn: a triggering command spawns the follow-up in its own transaction with §7.8 provenance', async () => {
    const ids = await seedTree();
    const ruleId = randomUUID();
    await results(
      [
        cmd('rule.create', {
          id: ruleId,
          trigger: 'task_completed',
          conditions: { all: [] },
          actions: [{ action: 'spawn_task', slot: 0, template: { title: 'Follow-up', parent: 'same_as_trigger' } }],
        }),
      ],
      ids.user,
    );
    const checkOff = cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' });
    const [done] = await results([checkOff], ids.user);
    expect(done!.result).toBe('applied');
    // the follow-up exists immediately — created by the check_off's OWN txn, with no backstop run.
    const spawned = await sql`
      SELECT title, parent_id, source_kind, source_id, hlc, schema_version, created_by_command_id, source_detail
      FROM nodes WHERE user_id = ${ids.user} AND title = 'Follow-up'`;
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!['parent_id']).toBe(ids.milestone); // same_as_trigger → the trigger task's parent
    // §7.8 server-assigned provenance: source_id is the producing rule, hlc/schema_version are server values.
    expect(spawned[0]).toMatchObject({
      source_kind: 'automation',
      source_id: ruleId,
      created_by_command_id: done!.id,
      hlc: checkOff.hlc,
      schema_version: 1,
    });
    // §10.2 (S3-F4): in-txn spawn provenance names the rule + template versions.
    expect(spawned[0]!['source_detail']).toMatchObject({ trigger_command_id: done!.id, trigger_node_id: ids.task, action_slot: 0, rule_version: 1, template_version: 1 });
  });

  it('applies a multi-wave automation cascade (depth>1) inside the single command txn (§10.1 fixpoint)', async () => {
    const ids = await seedTree();
    await results(
      [
        cmd('rule.create', {
          id: randomUUID(),
          trigger: 'task_completed',
          conditions: { all: [] },
          actions: [{ action: 'spawn_task', slot: 0, template: { title: 'Alpha', parent: 'same_as_trigger' } }],
        }),
        cmd('rule.create', {
          id: randomUUID(),
          trigger: 'task_created',
          conditions: { all: [{ fact: 'node.title', op: 'matches', value: 'alpha' }] },
          actions: [{ action: 'spawn_task', slot: 0, template: { title: 'Beta', parent: 'same_as_trigger' } }],
        }),
      ],
      ids.user,
    );
    const [done] = await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    expect(done!.result).toBe('applied');
    // both waves (Alpha → its task_created fires the second rule → Beta) committed by the ONE command.
    const rows = await sql`SELECT title, created_by_command_id, source_kind FROM nodes WHERE user_id = ${ids.user} AND title IN ('Alpha','Beta')`;
    expect(rows.map((r) => r['title']).sort()).toEqual(['Alpha', 'Beta']);
    expect(rows.every((r) => r['created_by_command_id'] === done!.id && r['source_kind'] === 'automation')).toBe(true);
  });

  it('stamps §7.8 provenance on a spawned edge (edge_from_slot) inside the command txn', async () => {
    const ids = await seedTree();
    const ruleId = randomUUID();
    await results(
      [
        cmd('rule.create', {
          id: ruleId,
          trigger: 'task_completed',
          conditions: { all: [] },
          actions: [
            { action: 'spawn_task', slot: 0, template: { title: 'Pred', parent: 'same_as_trigger' } },
            { action: 'spawn_task', slot: 1, template: { title: 'Succ', parent: 'same_as_trigger', edge_from_slot: 0 } },
          ],
        }),
      ],
      ids.user,
    );
    const [done] = await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    expect(done!.result).toBe('applied');
    expect(await sql`SELECT id FROM nodes WHERE user_id = ${ids.user} AND title IN ('Pred','Succ')`).toHaveLength(2);
    const edge = await sql`SELECT source_kind, source_id, created_by_command_id, source_detail FROM edges WHERE user_id = ${ids.user}`;
    expect(edge).toHaveLength(1);
    expect(edge[0]).toMatchObject({ source_kind: 'automation', source_id: ruleId, created_by_command_id: done!.id });
    expect(edge[0]!['source_detail']).toMatchObject({ trigger_node_id: ids.task });
  });

  it('drops an automation spawn that would violate I1 hierarchy, without poisoning the command (§6.7)', async () => {
    const ids = await seedTree();
    // a task cannot live under a vision (I1); this rule literal-parents there.
    await results(
      [
        cmd('rule.create', {
          id: randomUUID(),
          trigger: 'task_completed',
          conditions: { all: [] },
          actions: [{ action: 'spawn_task', slot: 0, template: { title: 'Illegal', parent: ids.vision } }],
        }),
      ],
      ids.user,
    );
    const [done] = await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    expect(done!.result).toBe('applied'); // the bad rule does NOT roll back the user's command
    expect(await sql`SELECT id FROM nodes WHERE user_id = ${ids.user} AND title = 'Illegal'`).toHaveLength(0); // type-illegal spawn dropped, not committed
  });

  it('drops an edge whose endpoint spawn was rejected, without an FK abort of the command (§6.7 + §10.1)', async () => {
    const ids = await seedTree();
    await results(
      [
        cmd('rule.create', {
          id: randomUUID(),
          trigger: 'task_completed',
          conditions: { all: [] },
          actions: [
            { action: 'spawn_task', slot: 0, template: { title: 'BadParent', parent: ids.vision } }, // I1-illegal → dropped
            { action: 'spawn_task', slot: 1, template: { title: 'GoodChild', parent: 'same_as_trigger', edge_from_slot: 0 } },
          ],
        }),
      ],
      ids.user,
    );
    const [done] = await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    expect(done!.result).toBe('applied'); // the bad spawn + its dangling edge do not roll back the command
    expect(await sql`SELECT id FROM nodes WHERE user_id = ${ids.user} AND title = 'BadParent'`).toHaveLength(0); // I1-illegal spawn dropped
    expect(await sql`SELECT id FROM nodes WHERE user_id = ${ids.user} AND title = 'GoodChild'`).toHaveLength(1); // the valid spawn is kept
    const edgeCount = await sql`SELECT count(*)::int AS n FROM edges WHERE user_id = ${ids.user}`;
    expect(edgeCount[0]!['n']).toBe(0); // the edge dangling off the dropped node was dropped, not FK-inserted
  });

  it('raises a sync_warning review item when an automation cascade hits the depth limit (§7.13)', async () => {
    const ids = await seedTree();
    // chain: <trigger> completed → D1 (task_created) → D2 → … past MAX_DEPTH (5).
    const rules = [
      cmd('rule.create', {
        id: randomUUID(),
        trigger: 'task_completed',
        conditions: { all: [] },
        actions: [{ action: 'spawn_task', slot: 0, template: { title: 'D1', parent: 'same_as_trigger' } }],
      }),
    ];
    for (let i = 1; i <= 5; i += 1) {
      rules.push(
        cmd('rule.create', {
          id: randomUUID(),
          trigger: 'task_created',
          conditions: { all: [{ fact: 'node.title', op: 'matches', value: `d${i}` }] },
          actions: [{ action: 'spawn_task', slot: 0, template: { title: `D${i + 1}`, parent: 'same_as_trigger' } }],
        }),
      );
    }
    await results(rules, ids.user);
    const [done] = await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    expect(done!.result).toBe('applied'); // the command still applies despite the truncated cascade
    const items = await sql`
      SELECT severity, detail FROM sync_review_items
      WHERE user_id = ${ids.user} AND command_id = ${done!.id} AND item_type = 'sync_warning'`;
    expect(items).toHaveLength(1);
    expect(items[0]!['severity']).toBe('warning');
    expect((items[0]!['detail'] as { reason: string }).reason).toBe('max_depth');
  });

  it('node.check_off records the disposition: default completed, explicit obsolete; uncheck clears (Phase 2)', async () => {
    const ids = await seedTree();
    // default: a check-off with no disposition records 'completed'
    await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' })], ids.user);
    expect((await sql`SELECT completion_disposition FROM nodes WHERE id = ${ids.task}`)[0]!['completion_disposition']).toBe('completed');
    // uncheck clears completed_at AND the disposition
    await results([cmd('node.uncheck', { id: ids.task })], ids.user);
    const cleared = (await sql`SELECT completed_at, completion_disposition FROM nodes WHERE id = ${ids.task}`)[0]!;
    expect(cleared['completed_at']).toBeNull();
    expect(cleared['completion_disposition']).toBeNull();
    // explicit obsolete persists
    await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T10:00:00.000Z', disposition: 'obsolete' })], ids.user);
    expect((await sql`SELECT completion_disposition FROM nodes WHERE id = ${ids.task}`)[0]!['completion_disposition']).toBe('obsolete');
  });

  it('node.check_off records the completing block; explicit persists, no-block ⇒ unscheduled, uncheck clears (Phase 3)', async () => {
    const ids = await seedTree();
    const block = await seedBlock(ids);
    // explicit block persists
    await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T11:00:00.000Z', completed_in_block_id: block })], ids.user);
    expect((await sql`SELECT completed_in_block_id FROM nodes WHERE id = ${ids.task}`)[0]!['completed_in_block_id']).toBe(block);
    // uncheck clears it
    await results([cmd('node.uncheck', { id: ids.task })], ids.user);
    expect((await sql`SELECT completed_in_block_id FROM nodes WHERE id = ${ids.task}`)[0]!['completed_in_block_id']).toBeNull();
    // a check-off with no block ⇒ completed unscheduled (null)
    await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T12:00:00.000Z' })], ids.user);
    expect((await sql`SELECT completed_in_block_id FROM nodes WHERE id = ${ids.task}`)[0]!['completed_in_block_id']).toBeNull();
  });

  it('node.check_off rejects a completing block owned by another user (Phase 3)', async () => {
    const ids = await seedTree();
    const other = await seedTree();
    const otherBlock = await seedBlock(other); // a block owned by a different user
    const [r] = await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T11:00:00.000Z', completed_in_block_id: otherBlock })], ids.user);
    expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' });
  });

  it('replay returns noop with the original result (DoD)', async () => {
    const ids = await seedTree();
    const checkOff = cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T09:00:00.000Z' });
    const [first] = await results([checkOff], ids.user);
    expect(first!.result).toBe('applied');
    const [replay] = await results([checkOff], ids.user);
    expect(replay).toEqual({ id: checkOff.id, result: 'noop', original_result: 'applied' });
    // a rejected command also replays as noop(rejected)
    const bad = cmd('node.create', { id: randomUUID(), node_type: 'task', title: 'x', sort_order: 'a0', parent_id: ids.vision });
    const [r1] = await results([bad], ids.user);
    expect(r1!.result).toBe('rejected');
    const [r2] = await results([bad], ids.user);
    expect(r2).toEqual({ id: bad.id, result: 'noop', original_result: 'rejected' });
    // command_log holds exactly one row for the id
    const logs = await sql`SELECT count(*)::int AS n FROM command_log WHERE id = ${checkOff.id}`;
    expect(logs[0]!['n']).toBe(1);
  });

  it('rejects unknown verbs and malformed payloads; strips client-supplied trust fields (§7.2c)', async () => {
    const [unknown] = await results([cmd('node.update', { id: randomUUID() })]);
    expect(unknown).toMatchObject({ result: 'rejected', reject_code: 'E_UNKNOWN_COMMAND' });
    // a non-trust extra field is still rejected — no generic full-row write.
    const [parse] = await results([cmd('node.rename', { id: randomUUID(), title: 'x', estimate_minutes: 5 })]);
    expect(parse).toMatchObject({ result: 'rejected', reject_code: 'E_PARSE' });
    // a forged trust field (user_id) is STRIPPED, not E_PARSE'd; the command then
    // fails only because the target row is absent.
    const [stripped] = await results([cmd('node.rename', { id: randomUUID(), title: 'x', user_id: OTHER })]);
    expect(stripped).toMatchObject({ result: 'rejected', reject_code: 'E_NOT_FOUND' });
  });

  it('enforces ownership: another user cannot touch these rows or command ids', async () => {
    const ids = await seedTree();
    const attacker = randomUUID();
    // attacker renames the owner's node ⇒ E_OWNERSHIP
    const [foreign] = await results([cmd('node.rename', { id: ids.task, title: 'hijack' })], attacker);
    expect(foreign).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' });
    // reusing a command id under a different user ⇒ E_OWNERSHIP
    const shared = cmd('settings.update', { day_reset_hour: 5 });
    await results([shared], ids.user);
    const [reused] = await results([shared], attacker);
    expect(reused).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' });
  });

  it('review.resolve / review.dismiss close a synced review item; ownership + replay hold (§7.13, M10)', async () => {
    const ids = await seedTree();
    // a rejected command creates a durable command_rejection item (the outcome
    // carries its id via the frozen response contract).
    const mkItem = async () => {
      const [rej] = await results([cmd('node.rename', { id: randomUUID(), title: 'ghost' })], ids.user);
      expect(rej).toMatchObject({ result: 'rejected', reject_code: 'E_NOT_FOUND' });
      return rej!.review_item_ids![0]!;
    };
    const a = await mkItem();
    const b = await mkItem();

    // resolve A → status 'resolved' + resolved_at stamped
    const resolveA = cmd('review.resolve', { id: a });
    const [ra] = await results([resolveA], ids.user);
    expect(ra!.result).toBe('applied');
    const [rowA] = await sql`SELECT status, resolved_at FROM sync_review_items WHERE id = ${a}`;
    expect(rowA!['status']).toBe('resolved');
    expect(rowA!['resolved_at']).not.toBeNull();

    // dismiss B → status 'dismissed'
    const [rb] = await results([cmd('review.dismiss', { id: b })], ids.user);
    expect(rb!.result).toBe('applied');
    const [rowB] = await sql`SELECT status FROM sync_review_items WHERE id = ${b}`;
    expect(rowB!['status']).toBe('dismissed');

    // another user cannot close my item (ownership checked first)
    const [foreign] = await results([cmd('review.resolve', { id: a })], randomUUID());
    expect(foreign).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' });

    // replay of the resolve is a converged no-op (idempotency by command id)
    const [replay] = await results([resolveA], ids.user);
    expect(replay).toEqual({ id: resolveA.id, result: 'noop', original_result: 'applied' });
  });

  it('timer.review can complete the task and enqueue a backstop', async () => {
    const ids = await seedTree();
    const entry = randomUUID();
    await results(
      [
        cmd('timer.clock_in', { entry_id: entry, task_id: ids.task, started_at: '2026-06-13T14:00:00.000Z' }),
        cmd('timer.clock_out', { entry_id: entry, ended_at: '2026-06-13T15:00:00.000Z' }),
      ],
      ids.user,
    );
    backstops.length = 0;
    const [review] = await results([cmd('timer.review', { entry_id: entry, focus_factor: 0.9, completed_session: true })], ids.user);
    expect(review!.result).toBe('applied');
    const [task] = await sql`SELECT completed_at FROM nodes WHERE id = ${ids.task}`;
    expect(task!['completed_at']).not.toBeNull();
    expect(backstops).toContainEqual({ userId: ids.user, trigger: 'task_completed', nodeId: ids.task });
  });

  it('soft_delete cascades the subtree (I10)', async () => {
    const ids = await seedTree();
    await results([cmd('node.soft_delete', { id: ids.project })], ids.user);
    const live = await sql`
      SELECT count(*)::int AS n FROM nodes
      WHERE user_id = ${ids.user} AND id IN (${ids.project}, ${ids.milestone}, ${ids.task}) AND deleted_at IS NULL`;
    expect(live[0]!['n']).toBe(0); // project + milestone + task all marked
    const visionStill = await sql`SELECT deleted_at FROM nodes WHERE id = ${ids.vision}`;
    expect(visionStill[0]!['deleted_at']).toBeNull(); // ancestor untouched
  });

  it('node.restore undoes one soft_delete cascade — nodes and their steps — and needs a live parent', async () => {
    const ids = await seedTree();
    const step = randomUUID();
    await results([cmd('step.add', { id: step, task_id: ids.task, title: 'a step', sort_order: 'a0' })], ids.user);
    await results([cmd('node.soft_delete', { id: ids.project })], ids.user);

    // the task alone can't come back while its project is deleted
    const [early] = await results([cmd('node.restore', { id: ids.task })], ids.user);
    expect(early).toMatchObject({ result: 'rejected', reject_code: 'E_HIERARCHY' });

    const [back] = await results([cmd('node.restore', { id: ids.project })], ids.user);
    expect(back!.result).toBe('applied');
    const live = await sql`
      SELECT count(*)::int AS n FROM nodes
      WHERE user_id = ${ids.user} AND id IN (${ids.project}, ${ids.milestone}, ${ids.task}) AND deleted_at IS NULL`;
    expect(live[0]!['n']).toBe(3);
    const [s] = await sql`SELECT deleted_at FROM task_steps WHERE id = ${step}`;
    expect(s!['deleted_at']).toBeNull();

    // restoring a live node is a no-op, not an error
    const [again] = await results([cmd('node.restore', { id: ids.project })], ids.user);
    expect(again!.result).toBe('applied');
  });

  async function seedBlock(ids: Awaited<ReturnType<typeof seedTree>>) {
    const block = randomUUID();
    await results(
      [cmd('block.create', { id: block, task_id: ids.task, starts_at: '2026-06-13T10:00:00.000Z', ends_at: '2026-06-13T11:00:00.000Z' })],
      ids.user,
    );
    return block;
  }

  it('tags: place on a block, answer yes then no (LWW), then clear → pending', async () => {
    const ids = await seedTree();
    const block = await seedBlock(ids);
    const tag = randomUUID();
    const placement = randomUUID();
    const answer = randomUUID();
    const res = await results(
      [
        cmd('tag.create', { id: tag, label: 'on time?' }),
        cmd('tag.place', { id: placement, block_id: block, tag_id: tag }),
        cmd('tag.answer', { id: answer, placement_id: placement, value: 'yes', answered_at: '2026-06-13T11:05:00.000Z' }),
      ],
      ids.user,
    );
    expect(res.every((r) => r.result === 'applied')).toBe(true);
    const live = () => sql`SELECT value FROM tag_answers WHERE placement_id = ${placement} AND deleted_at IS NULL`;
    let rows = await live();
    expect(rows).toEqual([{ value: 'yes' }]);
    // re-answer with the same row id; the higher-HLC value wins (§7.3 LWW)
    await results([cmd('tag.answer', { id: answer, placement_id: placement, value: 'no', answered_at: '2026-06-13T12:00:00.000Z' })], ids.user);
    rows = await live();
    expect(rows).toEqual([{ value: 'no' }]);
    // clear back to pending (no live row remains)
    await results([cmd('tag.clear_answer', { id: answer })], ids.user);
    expect(await live()).toHaveLength(0);
  });

  it('tags: placing/answering on a DONE task succeeds (event completed, tag still confirmable)', async () => {
    const ids = await seedTree();
    const block = await seedBlock(ids);
    await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T11:00:00.000Z' })], ids.user);
    const placement = randomUUID();
    const tag = randomUUID();
    const out = await results(
      [
        cmd('tag.create', { id: tag, label: 'on time?' }),
        cmd('tag.place', { id: placement, block_id: block, tag_id: tag }),
        cmd('tag.answer', { id: randomUUID(), placement_id: placement, value: 'yes', answered_at: '2026-06-13T12:00:00.000Z' }),
      ],
      ids.user,
    );
    expect(out.every((r) => r.result === 'applied')).toBe(true);
  });

  it('tags: a duplicate (block, tag) placement converges to one live row', async () => {
    const ids = await seedTree();
    const block = await seedBlock(ids);
    const tag = randomUUID();
    await results([cmd('tag.create', { id: tag, label: 'on time?' })], ids.user);
    await results([cmd('tag.place', { id: randomUUID(), block_id: block, tag_id: tag })], ids.user);
    const [dup] = await results([cmd('tag.place', { id: randomUUID(), block_id: block, tag_id: tag })], ids.user);
    expect(dup!.result).toBe('applied'); // converged no-op
    const rows = await sql`SELECT count(*)::int AS n FROM tag_placements WHERE block_id = ${block} AND tag_id = ${tag} AND deleted_at IS NULL`;
    expect(rows[0]!['n']).toBe(1);
  });

  it('tags: another user cannot place a tag on these rows (E_OWNERSHIP)', async () => {
    const ids = await seedTree();
    const block = await seedBlock(ids);
    const attacker = randomUUID();
    const tag = randomUUID();
    await results([cmd('tag.create', { id: tag, label: 'sneaky' })], attacker); // attacker's own tag
    const [r] = await results([cmd('tag.place', { id: randomUUID(), block_id: block, tag_id: tag })], attacker);
    expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' }); // the block isn't theirs
  });

  it('a re-created row id converges idempotently (§9.4), keeping one row', async () => {
    const ids = await seedTree();
    // a fresh command id re-creating the same row id is a converged no-op
    // (different content is ignored — the existing row wins), so two devices
    // running the same UUIDv5 automation agree.
    const dupe = cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'again', sort_order: 'a9' });
    const [r] = await results([dupe], ids.user);
    expect(r!.result).toBe('applied');
    const rows = await sql`SELECT title FROM nodes WHERE id = ${ids.vision}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!['title']).toBe('V'); // original content preserved
  });

  it('command_log.effects records writes + automation spawns w/ triggering_command_id (§7.2f, S4-F3)', async () => {
    const ids = await seedTree();
    // an automation that spawns a follow-up when a "lecture" task is completed.
    await results(
      [cmd('rule.create', {
        id: randomUUID(),
        trigger: 'task_completed',
        conditions: { all: [{ fact: 'node.title', op: 'matches', value: 'lecture' }] },
        actions: [{ action: 'spawn_task', slot: 0, template: { title: 'Pre-brief: {trigger.title}', parent: 'same_as_trigger' } }],
      })],
      ids.user,
    );
    const rename = cmd('node.rename', { id: ids.task, title: 'Lecture' });
    await results([rename], ids.user);
    const checkoff = cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T14:00:00.000Z' });
    await results([checkoff], ids.user);

    type Eff = { table: string; row_id: string; op: string; fields?: string[]; triggering_command_id?: string };

    // rename → a nodes update naming the `title` field.
    const [renameLog] = await sql`SELECT effects FROM command_log WHERE id = ${rename.id}`;
    const renameEff = renameLog!['effects'] as Eff[];
    expect(renameEff).toContainEqual(expect.objectContaining({ table: 'nodes', row_id: ids.task, op: 'update', fields: ['title'] }));

    // check_off → the completion update (names completed_at) + the spawned node,
    // attributed to the check_off command via triggering_command_id.
    const [coLog] = await sql`SELECT effects FROM command_log WHERE id = ${checkoff.id}`;
    const eff = coLog!['effects'] as Eff[];
    const completion = eff.find((e) => e.table === 'nodes' && e.row_id === ids.task && e.op === 'update');
    expect(completion?.fields).toContain('completed_at');
    const spawn = eff.find((e) => e.op === 'insert' && e.triggering_command_id === checkoff.id);
    expect(spawn).toBeTruthy();
    expect(spawn!.table).toBe('nodes');
  });

  describe('plan.* — the Agenda’s saved plans (0033)', () => {
    const planOf = (id: string, task: string, over: object = {}) => ({
      id,
      letter: 'B',
      name: 'Low energy',
      dates: ['2027-01-13', '2027-01-14'],
      slots: [{ task_id: task, block_id: null, starts_at: '2027-01-14T09:00:00.000Z', minutes: 90 }],
      sort_order: 'a1',
      ...over,
    });

    it('saves, changes and deletes a plan, and never touches the calendar', async () => {
      const ids = await seedTree();
      const id = randomUUID();
      const [made] = await results([cmd('plan.create', planOf(id, ids.task))], ids.user);
      expect(made!.result).toBe('applied');
      const [row] = await sql`SELECT letter, name, dates, active_on, slots, source_kind FROM agenda_plans WHERE id = ${id}`;
      expect(row).toMatchObject({ letter: 'B', name: 'Low energy', dates: ['2027-01-13', '2027-01-14'], active_on: [], source_kind: 'user' });
      expect(row!['slots']).toEqual([{ task_id: ids.task, block_id: null, starts_at: '2027-01-14T09:00:00.000Z', minutes: 90 }]);

      const put = [{ task_id: ids.task, block_id: null, starts_at: '2027-01-14T09:00:00.000Z', minutes: 90, put_at: null }];
      await results([cmd('plan.update', { id, name: 'Rainy day', active_on: ['2027-01-14'], slots: put })], ids.user);
      const [after] = await sql`SELECT name, dates, active_on, slots FROM agenda_plans WHERE id = ${id}`;
      expect(after).toMatchObject({ name: 'Rainy day', dates: ['2027-01-13', '2027-01-14'], active_on: ['2027-01-14'], slots: put });

      await results([cmd('plan.delete', { id })], ids.user);
      const [gone] = await sql`SELECT deleted_at FROM agenda_plans WHERE id = ${id}`;
      expect(gone!['deleted_at']).not.toBeNull();
      expect(await sql`SELECT 1 FROM schedule_blocks WHERE user_id = ${ids.user}`).toHaveLength(0);
    });

    it('an older change that arrives late does not undo a newer one (LWW per field)', async () => {
      const ids = await seedTree();
      const id = randomUUID();
      await results([cmd('plan.create', planOf(id, ids.task))], ids.user);
      const older = cmd('plan.update', { id, name: 'Older' });
      const newer = cmd('plan.update', { id, name: 'Newer' });
      await results([newer], ids.user);
      await results([older], ids.user);
      const [row] = await sql`SELECT name FROM agenda_plans WHERE id = ${id}`;
      expect(row!['name']).toBe('Newer');
    });

    it('rejects touching another user’s plan (E_OWNERSHIP), and a replayed create is a noop', async () => {
      const ids = await seedTree();
      const id = randomUUID();
      const create = cmd('plan.create', planOf(id, ids.task));
      await results([create], ids.user);
      expect((await results([create], ids.user))[0]!.result).toBe('noop');
      for (const c of [cmd('plan.update', { id, name: 'hijack' }), cmd('plan.delete', { id })]) {
        expect((await results([c], OTHER))[0]).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' });
      }
    });
  });

  describe('board.update, criterion.* — Projects › Decisions (0034)', () => {
    const seedBoard = async () => {
      const ids = await seedTree();
      const [board, own, auto] = [randomUUID(), randomUUID(), randomUUID()];
      const made = await results(
        [
          cmd('board.create', { id: board, title: 'Priorities' }),
          cmd('criterion.create', { id: own, board_id: board, label: 'Impact', weight: 3 }),
          cmd('criterion.create', { id: auto, board_id: board, label: 'Deadline', weight: 2, source: 'deadline' }),
        ],
        ids.user,
      );
      expect(made.every((r) => r.result === 'applied')).toBe(true);
      return { ...ids, board, own, auto };
    };

    it('stores the plan whole, replaces it, and leaves the title alone', async () => {
      const ids = await seedBoard();
      const [fresh] = await sql`SELECT title, plan FROM decision_boards WHERE id = ${ids.board}`;
      expect(fresh).toMatchObject({ title: 'Priorities', plan: {} });
      const used = { at: '2026-12-28T09:00:00.000Z', ids: [ids.project] };
      await results([cmd('board.update', { id: ids.board, plan: { hours: 12, used } })], ids.user);
      await results([cmd('board.update', { id: ids.board, plan: { by: 'date' } })], ids.user);
      const [row] = await sql`SELECT title, plan FROM decision_boards WHERE id = ${ids.board}`;
      expect(row).toMatchObject({ title: 'Priorities', plan: { by: 'date' } });
      expect(row!['plan']).not.toHaveProperty('hours');
      const sources = await sql`SELECT source FROM decision_criteria WHERE board_id = ${ids.board} ORDER BY weight DESC`;
      expect(sources.map((r) => r['source'])).toEqual([null, 'deadline']);
    });

    it('an older plan that arrives late does not undo a newer one', async () => {
      const ids = await seedBoard();
      const older = cmd('board.update', { id: ids.board, plan: { hours: 5 } });
      const newer = cmd('board.update', { id: ids.board, plan: { hours: 15 } });
      await results([newer], ids.user);
      await results([older], ids.user);
      const [row] = await sql`SELECT plan FROM decision_boards WHERE id = ${ids.board}`;
      expect(row!['plan']).toEqual({ hours: 15 });
    });

    it('takes a criterion off with its scores, and refuses a score that comes for it later', async () => {
      const ids = await seedBoard();
      const score = randomUUID();
      await results([cmd('score.set', { id: score, criterion_id: ids.own, project_id: ids.project, score: 7 })], ids.user);
      await results([cmd('criterion.rename', { id: ids.own, label: 'Value' })], ids.user);
      await results([cmd('criterion.delete', { id: ids.own })], ids.user);
      const [criterion] = await sql`SELECT label, deleted_at FROM decision_criteria WHERE id = ${ids.own}`;
      expect(criterion!['label']).toBe('Value');
      expect(criterion!['deleted_at']).not.toBeNull();
      expect((await sql`SELECT deleted_at FROM decision_scores WHERE id = ${score}`)[0]!['deleted_at']).not.toBeNull();
      const [late] = await results([cmd('score.set', { id: randomUUID(), criterion_id: ids.own, project_id: ids.project, score: 3 })], ids.user);
      expect(late).toMatchObject({ result: 'rejected', reject_code: 'E_NOT_FOUND' });
    });

    it('rejects touching another user’s board or criterion (E_OWNERSHIP)', async () => {
      const ids = await seedBoard();
      for (const c of [cmd('board.update', { id: ids.board, title: 'mine' }), cmd('criterion.rename', { id: ids.own, label: 'mine' }), cmd('criterion.delete', { id: ids.own })]) {
        expect((await results([c], OTHER))[0]).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' });
      }
    });
  });

  describe('step.* — task checklist (W3/D4)', () => {
    it('add → toggle → rename → reorder persist through the real pipeline', async () => {
      const ids = await seedTree();
      const s1 = randomUUID();
      const s2 = randomUUID();
      const added = await results(
        [
          cmd('step.add', { id: s1, task_id: ids.task, title: 'Prep', sort_order: 'a0' }),
          cmd('step.add', { id: s2, task_id: ids.task, title: 'Ship', sort_order: 'a1' }),
        ],
        ids.user,
      );
      expect(added.every((r) => r.result === 'applied')).toBe(true);
      const rows = await sql`SELECT title, done FROM task_steps WHERE task_id = ${ids.task} AND deleted_at IS NULL ORDER BY sort_order`;
      expect(rows.map((r) => r['title'])).toEqual(['Prep', 'Ship']);
      expect(rows.every((r) => r['done'] === false)).toBe(true);

      await results(
        [
          cmd('step.toggle', { id: s1, done: true }),
          cmd('step.rename', { id: s2, title: 'Publish' }),
          cmd('step.reorder', { id: s2, sort_order: 'a0V' }),
        ],
        ids.user,
      );
      const [r1] = await sql`SELECT done FROM task_steps WHERE id = ${s1}`;
      expect(r1!['done']).toBe(true);
      const [r2] = await sql`SELECT title, sort_order FROM task_steps WHERE id = ${s2}`;
      expect(r2).toMatchObject({ title: 'Publish', sort_order: 'a0V' });
    });

    it('rejects a step whose parent is not a task (E_HIERARCHY, I1)', async () => {
      const ids = await seedTree();
      const [r] = await results([cmd('step.add', { id: randomUUID(), task_id: ids.project, title: 'x', sort_order: 'a0' })], ids.user);
      expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_HIERARCHY' });
    });

    it('freezes the checklist once the parent task is done (E_DONE_IMMUTABLE, I8 spirit)', async () => {
      const ids = await seedTree();
      const s = randomUUID();
      await results([cmd('step.add', { id: s, task_id: ids.task, title: 'a', sort_order: 'a0' })], ids.user);
      await results([cmd('node.check_off', { id: ids.task, completed_at: '2026-06-13T10:00:00.000Z' })], ids.user);
      const [add] = await results([cmd('step.add', { id: randomUUID(), task_id: ids.task, title: 'b', sort_order: 'a1' })], ids.user);
      expect(add).toMatchObject({ result: 'rejected', reject_code: 'E_DONE_IMMUTABLE' });
      const [toggle] = await results([cmd('step.toggle', { id: s, done: true })], ids.user);
      expect(toggle).toMatchObject({ result: 'rejected', reject_code: 'E_DONE_IMMUTABLE' });
    });

    it('rejects touching another user’s step (E_OWNERSHIP)', async () => {
      const ids = await seedTree();
      const s = randomUUID();
      await results([cmd('step.add', { id: s, task_id: ids.task, title: 'mine', sort_order: 'a0' })], ids.user);
      const [r] = await results([cmd('step.rename', { id: s, title: 'hijack' })], OTHER);
      expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_OWNERSHIP' });
    });

    it('deleting the parent task soft-deletes its steps (D4 cascade)', async () => {
      const ids = await seedTree();
      const s = randomUUID();
      await results([cmd('step.add', { id: s, task_id: ids.task, title: 'child', sort_order: 'a0' })], ids.user);
      await results([cmd('node.soft_delete', { id: ids.task })], ids.user);
      const [row] = await sql`SELECT deleted_at FROM task_steps WHERE id = ${s}`;
      expect(row!['deleted_at']).not.toBeNull();
    });

    it('step.add is idempotent: replaying the command is a noop, a same-id convergence stays applied (§9.4)', async () => {
      const ids = await seedTree();
      const s = randomUUID();
      // same COMMAND id replayed (offline retry) → command-log idempotency → noop
      const add = cmd('step.add', { id: s, task_id: ids.task, title: 'once', sort_order: 'a0' });
      const [first] = await results([add], ids.user);
      const [replay] = await results([add], ids.user);
      expect(first!.result).toBe('applied');
      expect(replay!.result).toBe('noop');
      // a DIFFERENT command minting the SAME step row id → convergeOrOwn no-op (applied), no overwrite
      const [again] = await results([cmd('step.add', { id: s, task_id: ids.task, title: 'again', sort_order: 'a1' })], ids.user);
      expect(again!.result).toBe('applied');
      const rows = await sql`SELECT count(*)::int AS n FROM task_steps WHERE id = ${s}`;
      expect(rows[0]!['n']).toBe(1);
      const [row] = await sql`SELECT title FROM task_steps WHERE id = ${s}`;
      expect(row!['title']).toBe('once'); // the converged no-op did not overwrite
    });
  });
});
