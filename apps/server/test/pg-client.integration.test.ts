/**
 * The preparing client (pg-client.ts): the same answers as postgres.js on its own, with
 * the queries prepared once, and long lists left out of the prepared ones.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID } from 'node:crypto';

import { loadRootEnv, nodes } from '@prisms/db';
import { and, asc, eq, inArray, sql as raw } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPgClient, MAX_PREPARED_PARAMS } from '../src/pg-client';
import { errorCode } from '../src/pg-error';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

describe.skipIf(!adminUrl)('the preparing Postgres client', () => {
  let testDb: TestDatabase | undefined;
  let plain: postgres.Sql;
  let preparing: postgres.Sql;
  const user = randomUUID();
  const vision = randomUUID();
  const tasks = Array.from({ length: 50 }, () => randomUUID());
  const prepared = async () => (await preparing.unsafe('SELECT statement FROM pg_prepared_statements')).map((r) => String(r['statement']));

  beforeAll(async () => {
    testDb = await createTestDatabase('pgc');
    plain = postgres(testDb.url, { max: 1, onnotice: () => undefined });
    preparing = createPgClient(testDb.url, { max: 1, onnotice: () => undefined });
    await plain`INSERT INTO nodes (id, user_id, node_type, title, sort_order, attributes, due_date, updated_at)
      VALUES (${vision}, ${user}, 'vision', 'V', 'a0', ${'{"color":"teal","n":[1,2]}'}::jsonb, '2026-06-13', '2026-06-13T10:00:00.123456Z')`;
    for (const [i, id] of tasks.entries()) await plain`INSERT INTO nodes (id, user_id, node_type, title, sort_order, updated_at) VALUES (${id}, ${user}, 'activity', ${'t' + i}, ${'a' + i}, now())`;
  });
  afterAll(async () => {
    await plain?.end();
    await preparing?.end();
    await testDb?.drop();
  });

  it('prepares a repeated query once', async () => {
    const db = drizzle(preparing);
    const read = () => db.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.user_id, user), eq(nodes.node_type, 'vision')));
    const before = (await prepared()).length;
    expect(await read()).toEqual([{ id: vision }]);
    const after = (await prepared()).length;
    expect(after).toBe(before + 1);
    expect(await read()).toEqual([{ id: vision }]);
    expect((await prepared()).length).toBe(after);
  });

  it('leaves a long list unprepared', async () => {
    const db = drizzle(preparing);
    const ids = tasks.slice(0, MAX_PREPARED_PARAMS + 8);
    const before = (await prepared()).length;
    expect(await db.select({ id: nodes.id }).from(nodes).where(inArray(nodes.id, ids))).toHaveLength(ids.length);
    expect((await prepared()).length).toBe(before);
  });

  it('answers as the plain client does: every type, null, arrays, a savepoint that fails, a snapshot read in parallel', async () => {
    const run = async (client: postgres.Sql) => {
      const db = drizzle(client);
      const out: unknown[] = [];
      for (let i = 0; i < 3; i += 1) {
        out.push(await db.select().from(nodes).where(eq(nodes.id, vision)));
        out.push(await db.select({ t: nodes.title }).from(nodes).where(raw`${nodes.id} = ANY(${raw.param(tasks.slice(0, 3))}::uuid[])`).orderBy(asc(nodes.title)));
        out.push(
          [...(await db.execute(raw`SELECT ${'x'}::text AS s, ${null}::text AS n, ${raw.param(['a', 'b,"c'])}::text[] AS arr, ${'{"k":[1,null]}'}::jsonb AS j, ${'2026-06-13T10:00:00Z'}::timestamptz AS at, ${3.5}::real AS r, ${true}::boolean AS b`))],
        );
        out.push(
          await db.transaction(
            async (tx) => {
              const [a, b] = await Promise.all([tx.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, vision)), tx.select({ t: nodes.title }).from(nodes).where(eq(nodes.id, tasks[0]!))]);
              const failed = await tx
                .transaction(async (sp) => {
                  await sp.update(nodes).set({ title: 'gone' }).where(eq(nodes.id, vision));
                  await sp.insert(nodes).values({ id: vision, user_id: user, node_type: 'vision', title: 'dup', sort_order: 'a0', updated_at: '2026-06-13T10:00:00Z' });
                })
                .then(() => 'no error', errorCode);
              const kept = await tx.select({ t: nodes.title }).from(nodes).where(eq(nodes.id, vision));
              return { a, b, failed, kept };
            },
            { isolationLevel: 'repeatable read' },
          ),
        );
      }
      return out;
    };
    const [expected, got] = [await run(plain), await run(preparing)];
    expect(got).toEqual(expected);
    expect((got[3] as { failed: string; kept: unknown }).failed).toBe('23505');
    expect((got[3] as { kept: unknown }).kept).toEqual([{ t: 'V' }]);
  });

  it('rolls a failed transaction back and goes on', async () => {
    const db = drizzle(preparing);
    await expect(
      db.transaction(async (tx) => {
        await tx.update(nodes).set({ title: 'lost' }).where(eq(nodes.id, vision));
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(await db.select({ t: nodes.title }).from(nodes).where(eq(nodes.id, vision))).toEqual([{ t: 'V' }]);
  });
});
