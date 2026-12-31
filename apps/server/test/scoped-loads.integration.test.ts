/**
 * The checks of a command read only the part of the account they look at (scoped-tree.ts,
 * automation-scope.ts). This holds those reads against the whole account: the same seeded
 * random commands go through the dispatcher as it runs and through `disableBatchCache`,
 * which loads everything for every command, on two copies of the database. Every answer,
 * every row and every review item must agree.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { loadRootEnv } from '@prisms/db';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type BackstopJob, type Dispatcher } from '../src/dispatcher';
import { createPgClient } from '../src/pg-client';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

/** A small seeded generator (mulberry32): a failure can be run again. */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const hex = (n: number) => Array.from({ length: n }, () => int(16).toString(16)).join('');
  return { next, int, pick: <T>(xs: readonly T[]): T => xs[int(xs.length)]!, uuid: () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}` };
}
type Random = ReturnType<typeof random>;

interface NodeRow {
  id: string;
  node_type: string;
  deleted_at: string | null;
}

const START = Date.parse('2026-06-13T08:00:00.000Z');
const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString();
const PARENTS: Record<string, string[]> = { roadmap: ['vision'], project: ['roadmap'], milestone: ['project'], task: ['project', 'project', 'milestone'] };

/** One random command, mostly at things that exist and mostly legal. */
function randomCommand(r: Random, nodes: readonly NodeRow[], ids: Record<string, string[]>, foreign: readonly string[]): [string, Record<string, unknown>] {
  const live = nodes.filter((n) => n.deleted_at === null);
  const any = () => (r.next() < 0.04 ? r.uuid() : r.next() < 0.05 && foreign.length > 0 ? r.pick(foreign) : nodes.length > 0 ? r.pick(nodes).id : r.uuid());
  const node = (...types: string[]) => {
    const of = live.filter((n) => types.includes(n.node_type));
    return of.length === 0 || r.next() < 0.1 ? any() : r.pick(of).id;
  };
  const known = (kind: string) => (ids[kind]?.length ? r.pick(ids[kind].slice(-30)) : r.uuid());
  const mint = (kind: string) => {
    const id = r.uuid();
    (ids[kind] ??= []).push(id);
    return id;
  };
  const projects = live.filter((n) => n.node_type === 'project').map((n) => n.id);
  const milestones = () => ({
    milestones: [{ id: 'm1', name: 'Gate', blocking: r.next() < 0.7, projectIds: projects.filter(() => r.next() < 0.4), afterIds: projects.filter(() => r.next() < 0.4) }],
  });
  const condition = () =>
    r.pick<unknown>([
      { all: [] },
      { fact: 'node.title', op: 'matches', value: 'lecture' },
      { fact: 'ancestor.type', op: 'eq', value: 'milestone' },
      { fact: 'graph.unfinished_predecessors', op: 'gt', value: 0 },
      { fact: 'project.phase', op: 'eq', value: 'executing' },
    ]);
  const moves: [number, () => [string, Record<string, unknown>]][] = [
    [14, () => {
      const type = r.pick(['vision', 'roadmap', 'project', 'milestone', 'task', 'task', 'task', 'task', 'activity']);
      const parents = PARENTS[type];
      const parent = parents && r.next() < 0.92 ? node(...parents) : r.next() < 0.2 ? any() : null;
      return ['node.create', { id: r.uuid(), node_type: type, title: r.pick(['lecture', 'write', 'call']), sort_order: `a${r.int(9)}`, parent_id: parent, ...(r.next() < 0.08 ? { habit_id: known('habit') } : {}) }];
    }],
    [5, () => ['node.move', { id: node('task', 'project', 'milestone', 'roadmap'), new_parent_id: r.next() < 0.1 ? null : node('project', 'milestone', 'roadmap', 'vision'), sort_order: 'b0' }]],
    [4, () => ['node.retype', { id: any(), node_type: r.pick(['task', 'milestone', 'project', 'vision', 'activity', 'roadmap']) }]],
    [5, () => ['node.soft_delete', { id: r.next() < 0.7 ? node('task') : any() }]],
    [4, () => {
      const deleted = nodes.filter((n) => n.deleted_at !== null);
      return ['node.restore', { id: deleted.length > 0 && r.next() < 0.8 ? r.pick(deleted).id : any() }];
    }],
    [2, () => ['activity.promote', { id: node('activity'), ...(r.next() < 0.8 ? { parent_id: node('project', 'milestone') } : { habit_id: known('habit') }) }]],
    [3, () => ['node.set_attributes', { id: node('roadmap'), attributes: r.next() < 0.5 ? milestones() : {} }]],
    [10, () => ['edge.create', { id: mint('edge'), predecessor_id: node('task'), successor_id: node('task'), edge_type: r.pick(['FS', 'SS', 'FF', 'SF']), lag_minutes: r.next() < 0.5 ? r.int(400) : 0 }]],
    [2, () => ['edge.delete', { id: known('edge') }]],
    [9, () => ['node.check_off', { id: node('task'), completed_at: at(r.int(400)) }]],
    [4, () => ['node.uncheck', { id: node('task') }]],
    // a deleted task too: its roadmap can still block it
    [10, () => ['timer.clock_in', { entry_id: mint('entry'), task_id: r.next() < 0.15 ? any() : node('task'), started_at: at(r.int(400)), ...(r.next() < 0.1 ? { force: true } : {}) }]],
    [9, () => ['timer.clock_out', { entry_id: known('entry'), ended_at: at(500 + r.int(100)) }]],
    [3, () => ['timer.review', { entry_id: known('entry'), focus_factor: 1, completed_session: r.next() < 0.6 }]],
    [3, () => ['habit.create', { id: mint('habit'), vision_id: node('vision'), title: 'H', rrule: 'FREQ=DAILY', streak_mode: 'daily', ...(r.next() < 0.6 ? { quota_node_id: node('project', 'vision'), quota_minutes: 60 } : {}) }]],
    [2, () => ['habit.update', { id: known('habit'), quota_node_id: node('project', 'vision'), quota_minutes: 90 }]],
    [2, () => ['blocker.create', { id: mint('blocker'), scope: {}, predicate: r.next() < 0.6 ? { fact: 'weather.precip_prob', op: 'gt', value: 0.5 } : condition(), label: 'b' }]],
    [3, () => ['blocker.delete', { id: known('blocker') }]],
    [2, () => ['rule.create', { id: mint('rule'), trigger: r.pick(['task_created', 'task_completed']), conditions: condition(), actions: [{ action: 'spawn_task', slot: 0, template: { title: 'follow up', parent: 'same_as_trigger' } }] }]],
    [3, () => ['rule.delete', { id: known('rule') }]],
    [1, () => ['layout.renormalize_order', { parent_id: null, node_ids: live.slice(0, 8).map((n) => n.id).concat(r.next() < 0.5 ? live.slice(0, 1).map((n) => n.id) : [any()]) }]],
  ];
  let k = r.int(moves.reduce((sum, [weight]) => sum + weight, 0));
  for (const [weight, make] of moves) {
    if (k < weight) return make();
    k -= weight;
  }
  throw new Error('unreachable');
}

describe.skipIf(!adminUrl)('scoped reads answer as the whole account does', () => {
  const dbs: TestDatabase[] = [];
  const clients: postgres.Sql[] = [];
  const jobs: BackstopJob[][] = [[], []];
  let dispatchers: Dispatcher[];
  let now = START;

  beforeAll(async () => {
    dbs.push(await createTestDatabase('scoped'), await createTestDatabase('whole'));
    clients.push(...dbs.map((d) => createPgClient(d.url, { max: 4, onnotice: () => undefined })));
    dispatchers = clients.map((client, i) =>
      createDispatcher(drizzle(client), createRateLimiter({ limit: 1_000_000, windowMs: 60_000 }), {
        nowIso: () => new Date(now).toISOString(),
        enqueueBackstop: (job) => void jobs[i]!.push(job),
        disableBatchCache: i === 1,
      }),
    );
  });
  afterAll(async () => {
    for (const client of clients) await client.end();
    for (const db of dbs) await db.drop();
  });

  it.each([11])('random batches, seed %i', async (seed) => {
    const r = random(seed);
    const users = [r.uuid(), r.uuid()];
    const ids: Record<string, string[]>[] = [{}, {}];
    let hlc = 0;
    const seen = new Map<string, number>();
    // counts of generated ids differ by nothing but their value
    const plain = (value: unknown) => JSON.stringify(value, (key, v: unknown) => (key === 'review_item_ids' ? (v as string[]).length : v));
    const nodesOf = async (user: string) => (await clients[0]!`SELECT id, node_type, deleted_at FROM nodes WHERE user_id = ${user} ORDER BY id`) as unknown as NodeRow[];
    const send = async (user: string, commands: [string, Record<string, unknown>][]) => {
      now += 60_000;
      const body = {
        device_id: 'd1',
        commands: commands.map(([name, payload]) => ({ id: r.uuid(), name, hlc: `${(++hlc).toString(16).padStart(12, '0')}-0000-d1`, payload, schema_version: 1 })),
      };
      const [scoped, whole] = await Promise.all([
        dispatchers[0]!.handleUpload(user, structuredClone(body)),
        dispatchers[1]!.handleUpload(user, structuredClone(body)),
      ]);
      if (scoped.kind !== 'ok' || whole.kind !== 'ok') throw new Error('upload not ok');
      scoped.results.forEach((result, i) => {
        const { name, payload } = body.commands[i]!;
        expect(plain(result), `${name} ${JSON.stringify(payload)}`).toBe(plain(whole.results[i]));
        const outcome = `${name} ${result.reject_code ?? result.result}`;
        seen.set(outcome, (seen.get(outcome) ?? 0) + 1);
      });
      expect(jobs[0]).toEqual(jobs[1]);
    };

    // a tree to start from: visions down to tasks, for both users
    for (const user of users) {
      const tree: [string, Record<string, unknown>][] = [];
      const add = (node_type: string, parent_id: string | null) => {
        const id = r.uuid();
        tree.push(['node.create', { id, node_type, title: r.pick(['lecture', 'write']), sort_order: `a${r.int(9)}`, parent_id }]);
        return id;
      };
      for (let v = 0; v < 2; v += 1) {
        const vision = add('vision', null);
        for (let m = 0; m < 2; m += 1) {
          const roadmap = add('roadmap', vision);
          for (let p = 0; p < 2; p += 1) {
            const project = add('project', roadmap);
            const milestone = add('milestone', project);
            for (let t = 0; t < 5; t += 1) add('task', r.next() < 0.3 ? milestone : project);
          }
        }
      }
      await send(user, tree);
    }

    for (let batch = 0; batch < 28; batch += 1) {
      const which = r.next() < 0.85 ? 0 : 1;
      const nodes = await nodesOf(users[which]!);
      const foreign = (await nodesOf(users[1 - which]!)).map((n) => n.id);
      await send(
        users[which]!,
        Array.from({ length: 5 + r.int(20) }, () => randomCommand(r, nodes, ids[which]!, foreign)),
      );
    }

    // the generator did reach the checks this is about
    for (const outcome of ['node.create E_HIERARCHY', 'node.move E_HIERARCHY', 'node.check_off E_COMPLETION_BLOCKED', 'timer.clock_in E_BLOCKED_TASK', 'timer.clock_in applied', 'node.restore applied', 'node.soft_delete applied']) {
      expect(seen.get(outcome) ?? 0, outcome).toBeGreaterThan(0);
    }

    for (const table of ['nodes', 'edges', 'time_entries', 'habits', 'command_field_versions', 'command_log', 'sync_review_items', 'automation_rules', 'blocker_rules']) {
      const dump = async (client: postgres.Sql) =>
        (await client.unsafe(`SELECT * FROM ${table} WHERE user_id = ANY($1::uuid[])`, [users]))
          .map((row) => {
            const kept = { ...row } as Record<string, unknown>;
            // the database's own clock, and what it dates a spawned row from
            delete kept['created_at'];
            delete kept['applied_at'];
            if (kept['source_kind'] === 'automation') delete kept['updated_at'];
            if (table === 'sync_review_items') delete kept['id'];
            return JSON.stringify(kept);
          })
          .sort();
      expect(await dump(clients[0]!), table).toEqual(await dump(clients[1]!));
    }
  });
});
