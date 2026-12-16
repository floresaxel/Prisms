/**
 * Migration 0030 (task IDs and templates): what is already in an account is
 * numbered oldest first, and from then on the database numbers every task, inbox
 * capture and template itself, whoever inserts it.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const adminUrl = process.env.PRISMS_DB_TEST_URL;
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const journal = JSON.parse(readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };
const TAG = '0030_task_refs_templates';

async function apply(sql: postgres.Sql, tag: string): Promise<void> {
  for (const stmt of readFileSync(path.join(dir, `${tag}.sql`), 'utf8').split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
    await sql.unsafe(stmt);
  }
}

describe.skipIf(!adminUrl)('0030 — task numbers on a populated database', () => {
  const dbName = `prisms_0030_${Date.now().toString(36)}`;
  let sql: postgres.Sql;
  const A = randomUUID();
  const B = randomUUID();
  const old = { first: randomUUID(), deleted: randomUUID(), capture: randomUUID(), other: randomUUID(), vision: randomUUID() };

  interface Added { ref_number: number | null; template_id: string | null; template_number: number | null }
  const add = async (user: string, type: string, extra: { id?: string; ref?: number; template?: string; templateNumber?: number } = {}): Promise<Added & { id: string }> => {
    const id = extra.id ?? randomUUID();
    const [row] = await sql<Added[]>`
      INSERT INTO nodes (id, user_id, node_type, title, sort_order, updated_at, ref_number, template_id, template_number)
      VALUES (${id}, ${user}, ${type}, 't', 'a0', now(), ${extra.ref ?? null}, ${extra.template ?? null}, ${extra.templateNumber ?? null})
      RETURNING ref_number, template_id, template_number`;
    return { id, ...row! };
  };

  beforeAll(async () => {
    const admin = postgres(adminUrl!, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`CREATE DATABASE ${dbName}`);
    await admin.end();
    sql = postgres(new URL(`/${dbName}`, adminUrl!).toString(), { max: 4, onnotice: () => undefined });
    const tags = journal.entries.map((e) => e.tag);
    expect(tags).toContain(TAG);
    for (const tag of tags.slice(0, tags.indexOf(TAG))) await apply(sql, tag);
    const seed = (id: string, user: string, type: string, at: string, deleted = false) => sql`
      INSERT INTO nodes (id, user_id, node_type, title, sort_order, created_at, updated_at, deleted_at)
      VALUES (${id}, ${user}, ${type}, 't', 'a0', ${at}, ${at}, ${deleted ? at : null})`;
    await seed(old.capture, A, 'activity', '2026-03-01T00:00:00Z');
    await seed(old.first, A, 'task', '2026-01-01T00:00:00Z');
    await seed(old.deleted, A, 'task', '2026-02-01T00:00:00Z', true);
    await seed(old.vision, A, 'vision', '2026-01-01T00:00:00Z');
    await seed(old.other, B, 'task', '2026-04-01T00:00:00Z');
    await apply(sql, TAG);
  });

  afterAll(async () => {
    await sql?.end();
    const admin = postgres(adminUrl!, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  const refOf = async (id: string) => (await sql<{ ref_number: number | null }[]>`SELECT ref_number FROM nodes WHERE id = ${id}`)[0]!.ref_number;

  it('numbers what is there, oldest first per account, deleted tasks too', async () => {
    expect(await Promise.all([old.first, old.deleted, old.capture, old.other, old.vision].map(refOf))).toEqual([1, 2, 3, 1, null]);
  });

  it('a capture keeps its number when it becomes a task', async () => {
    await sql`UPDATE nodes SET node_type = 'task' WHERE id = ${old.capture}`;
    expect(await refOf(old.capture)).toBe(3);
  });

  it('new tasks count on; templates count on their own; a task keeps its template’s number', async () => {
    expect((await add(A, 'task')).ref_number).toBe(4);
    const t1 = await add(A, 'template');
    const t2 = await add(A, 'template');
    expect([t1.ref_number, t2.ref_number]).toEqual([1, 2]);
    expect(await add(A, 'task', { template: t2.id })).toMatchObject({ ref_number: 5, template_id: t2.id, template_number: 2 });
    // a deleted template still names its tasks
    await sql`UPDATE nodes SET deleted_at = now() WHERE id = ${t2.id}`;
    expect(await add(A, 'activity', { template: t2.id })).toMatchObject({ ref_number: 6, template_number: 2 });
    // …and is never numbered again
    expect((await add(A, 'template')).ref_number).toBe(3);
  });

  it('a template that does not exist, or is someone else’s, makes an ordinary task', async () => {
    const theirs = await add(B, 'template');
    for (const template of [randomUUID(), theirs.id, old.first]) expect(await add(A, 'task', { template })).toMatchObject({ template_id: null, template_number: null });
  });

  it('an imported number is kept when free, replaced when taken, and counted from', async () => {
    const user = randomUUID();
    expect((await add(user, 'task', { ref: 40, template: randomUUID(), templateNumber: 7 }))).toMatchObject({ ref_number: 40, template_number: 7 });
    expect((await add(user, 'task')).ref_number).toBe(41);
    expect((await add(user, 'task', { ref: 40 })).ref_number).toBe(42);
    expect((await add(user, 'task', { ref: 2_000_000_000 })).ref_number).toBe(43);
  });

  it('a replayed create burns no number, and a milestone made a task gets one', async () => {
    const user = randomUUID();
    const task = await add(user, 'task');
    await sql`INSERT INTO nodes (id, user_id, node_type, title, sort_order, updated_at) VALUES (${task.id}, ${user}, 'task', 't', 'a0', now()) ON CONFLICT DO NOTHING`;
    expect((await add(user, 'task')).ref_number).toBe(2);
    const vision = await add(user, 'vision');
    expect(vision.ref_number).toBeNull();
    await sql`UPDATE nodes SET node_type = 'task' WHERE id = ${vision.id}`;
    expect(await refOf(vision.id)).toBe(3);
  });

  it('many at once from several connections never share a number', async () => {
    const user = randomUUID();
    const refs = (await Promise.all(Array.from({ length: 40 }, () => add(user, 'task')))).map((r) => r.ref_number);
    expect([...refs].sort((a, b) => a! - b!)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });

  it('a template has no parent', async () => {
    await expect(
      sql`INSERT INTO nodes (id, user_id, parent_id, node_type, title, sort_order, updated_at) VALUES (${randomUUID()}, ${A}, ${old.vision}, 'template', 't', 'a0', now())`,
    ).rejects.toThrow(/E_HIERARCHY/);
  });
});
