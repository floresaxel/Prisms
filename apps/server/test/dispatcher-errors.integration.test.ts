/**
 * A command that fails in the database (S4-F8): a transient failure must fail the
 * whole upload, so the client keeps the command and sends it again; a poison command
 * is rejected on its own and the batch goes on; the same command twice at once is
 * applied once.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID } from 'node:crypto';

import { loadRootEnv } from '@prisms/db';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { createPgClient } from '../src/pg-client';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

let hlc = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++hlc).toString(16).padStart(12, '0')}-0000-dev`,
  payload,
  schema_version: 1,
});

describe.skipIf(!adminUrl)('a command that fails in the database', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let dispatcher: Dispatcher;
  const upload = async (user: string, commands: ReturnType<typeof cmd>[]) => {
    const res = await dispatcher.handleUpload(user, { device_id: 'dev', commands });
    if (res.kind !== 'ok') throw new Error(res.kind);
    return res.results;
  };
  const vision = async (user: string) => {
    const id = randomUUID();
    await upload(user, [cmd('node.create', { id, node_type: 'vision', title: 'V', sort_order: 'a0' })]);
    return id;
  };
  const titleOf = async (id: string) => (await sql`SELECT title FROM nodes WHERE id = ${id}`)[0]!['title'];

  beforeAll(async () => {
    testDb = await createTestDatabase('errs');
    sql = createPgClient(testDb.url, { max: 6, onnotice: () => undefined });
    dispatcher = createDispatcher(drizzle(sql), createRateLimiter({ limit: 100_000, windowMs: 60_000 }));
    await sql.unsafe(`
      CREATE FUNCTION fail_on_title() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.title = 'deadlock' THEN RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END IF;
        IF NEW.title = 'poison' THEN RAISE EXCEPTION 'bad row' USING ERRCODE = '23514'; END IF;
        RETURN NEW;
      END $$`);
    await sql.unsafe(`CREATE TRIGGER fail_on_title BEFORE UPDATE ON nodes FOR EACH ROW EXECUTE FUNCTION fail_on_title()`);
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it('a transient failure fails the upload and logs nothing; the same command applies when sent again', async () => {
    const user = randomUUID();
    const id = await vision(user);
    const rename = cmd('node.rename', { id, title: 'deadlock' });

    await expect(upload(user, [rename])).rejects.toThrow();
    expect(await sql`SELECT 1 FROM command_log WHERE id = ${rename.id}`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM sync_review_items WHERE user_id = ${user}`).toHaveLength(0);
    expect(await titleOf(id)).toBe('V');

    await sql.unsafe('ALTER TABLE nodes DISABLE TRIGGER fail_on_title');
    const [again] = await upload(user, [rename]);
    await sql.unsafe('ALTER TABLE nodes ENABLE TRIGGER fail_on_title');
    expect(again).toMatchObject({ id: rename.id, result: 'applied' });
    expect(await titleOf(id)).toBe('deadlock');
  });

  it('a poison command is rejected with one review item, and the next one still applies', async () => {
    const user = randomUUID();
    const id = await vision(user);
    const poison = cmd('node.rename', { id, title: 'poison' });
    const next = cmd('node.set_description', { id, description: 'after' });

    const [bad, good] = await upload(user, [poison, next]);
    expect(bad).toMatchObject({ result: 'rejected', reject_code: 'E_INTERNAL' });
    expect(bad!.review_item_ids).toHaveLength(1);
    expect(good).toMatchObject({ result: 'applied' });
    expect(await sql`SELECT 1 FROM sync_review_items WHERE command_id = ${poison.id}`).toHaveLength(1);
    const [row] = await sql`SELECT title, description FROM nodes WHERE id = ${id}`;
    expect(row).toMatchObject({ title: 'V', description: 'after' });
  });

  it('the same upload twice at once: every command takes effect once and neither upload fails', async () => {
    const user = randomUUID();
    const id = await vision(user);
    // applied, rejected in its transaction, rejected before it, and applied again
    const commands = [
      cmd('node.create', { id: randomUUID(), node_type: 'vision', title: 'W', sort_order: 'a1' }),
      cmd('node.rename', { id: randomUUID(), title: 'nobody' }),
      cmd('node.rename', { id: 'not-a-uuid' }),
      cmd('node.rename', { id, title: 'once' }),
    ];
    for (let round = 0; round < 5; round += 1) {
      const batch = commands.map((c) => ({ ...c, id: randomUUID(), payload: c.name === 'node.create' ? { ...(c.payload as object), id: randomUUID() } : c.payload }));
      const [a, b] = await Promise.all([upload(user, batch), upload(user, batch)]);
      for (const [i, c] of batch.entries()) {
        const seen = [a[i]!, b[i]!];
        const first = i === 1 || i === 2 ? 'rejected' : 'applied';
        expect(seen.map((r) => r.result).sort(), c.name).toEqual([first, 'noop'].sort());
        expect(seen.find((r) => r.result === 'noop')).toMatchObject({ original_result: first });
        expect(await sql`SELECT 1 FROM command_log WHERE id = ${c.id}`).toHaveLength(1);
      }
      // a rejection leaves one review item, however often it is sent
      expect(await sql`SELECT 1 FROM sync_review_items WHERE command_id IN (${batch[1]!.id}, ${batch[2]!.id})`).toHaveLength(2);
    }
  });

  it('the same command twice in one upload is a noop the second time, applied or rejected', async () => {
    const user = randomUUID();
    const id = await vision(user);
    const good = cmd('node.rename', { id, title: 'twice' });
    const bad = cmd('node.rename', { id: randomUUID(), title: 'nobody' });
    const results = await upload(user, [good, good, bad, { ...bad, id: bad.id.toUpperCase() as typeof bad.id }]);
    // answers are matched by id, and the last one given for an id stands for both
    expect(results[0]).toEqual({ id: good.id, result: 'noop', original_result: 'applied' });
    expect(results[2]).toMatchObject({ result: 'rejected', reject_code: 'E_NOT_FOUND' });
    expect(results[3]).toMatchObject({ result: 'noop', original_result: 'rejected' });
  });
});
