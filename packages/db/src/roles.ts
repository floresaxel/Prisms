/**
 * V-22: who may do what in the database.
 *
 * Everything ran as the one superuser the Postgres image makes, so a hole in the API, or
 * in the sync service, was a hole in all of it: the schema, the other databases, and the
 * tables that hold passwords and sessions. There are three roles now:
 *
 *   - the superuser (POSTGRES_USER) migrates, backs up and restores, and is used by
 *     nothing that answers the network;
 *   - `prisms_app`, the API and its jobs: reads and writes rows, changes no table, and
 *     owns only the job queue's own schema (pg-boss keeps that up to date itself);
 *   - `powersync_repl`, the sync service: replicates, and reads the tables that are
 *     published to it. Not `user`, `session`, `account` or `verification`, nor anything
 *     else that never leaves the server.
 *
 * Applied after the migrations, every time (cli/db-migrate.ts): a table a migration adds is
 * then granted with it, and a deployment from before this gets its roles on upgrade.
 */
import postgres from 'postgres';

/** The database PowerSync keeps its buckets in (infra/postgres/init/01-powersync-storage.sh). */
const STORAGE_DATABASE = 'powersync_storage';
const JOBS_SCHEMA = 'pgboss';

export interface RoleOptions {
  /** Password for the API's role. */
  appPassword: string;
  /** Password for the sync service's role. */
  replicationPassword: string;
  /** Roles belong to the whole server, not one database, so tests use names of their own. */
  names?: { app: string; replication: string };
  /** Whether to hand the sync service its storage database too. Default true. */
  storage?: boolean;
}

export const ROLE_NAMES = { app: 'prisms_app', replication: 'powersync_repl' } as const;

type Sql = postgres.Sql | postgres.TransactionSql;

/** Runs `statement` with its `%I`/`%L` filled in by Postgres itself: DDL takes no parameters. */
async function ddl(sql: Sql, statement: string, ...args: string[]): Promise<void> {
  const [row] = await sql.unsafe<{ text: string }[]>(`SELECT format(${['$1', ...args.map((_, i) => `$${i + 2}`)].map((p) => `${p}::text`).join(', ')}) AS text`, [statement, ...args]);
  await sql.unsafe(row!.text);
}

/** Make `role` the owner of `schema` and of everything in it. (`REASSIGN OWNED` cannot take from the bootstrap superuser.) */
async function handOver(sql: Sql, schema: string, role: string): Promise<void> {
  await ddl(sql, 'ALTER SCHEMA %I OWNER TO %I', schema, role);
  const relations = await sql<{ name: string }[]>`
    SELECT c.relname AS name FROM pg_class c
    WHERE c.relnamespace = ${schema}::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      -- a sequence that belongs to a column goes with its table, and may not be moved alone
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND c.relkind = 'S' AND d.deptype IN ('a', 'i'))
      -- leave extension-owned objects alone (e.g. if an extension was installed in public)
      AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_class'::regclass AND e.objid = c.oid AND e.deptype = 'e')`;
  for (const { name } of relations) await ddl(sql, 'ALTER TABLE %I.%I OWNER TO %I', schema, name, role);
  const types = await sql<{ name: string }[]>`
    SELECT typname AS name FROM pg_type t
    WHERE t.typnamespace = ${schema}::regnamespace AND t.typtype IN ('e', 'd')
      AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_type'::regclass AND e.objid = t.oid AND e.deptype = 'e')`;
  for (const { name } of types) await ddl(sql, 'ALTER TYPE %I.%I OWNER TO %I', schema, name, role);
  const routines = await sql<{ name: string; args: string }[]>`
    SELECT proname AS name, pg_get_function_identity_arguments(oid) AS args FROM pg_proc p
    WHERE p.pronamespace = ${schema}::regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_proc'::regclass AND e.objid = p.oid AND e.deptype = 'e')`;
  // the argument list is Postgres's own text for it, not a name to quote
  for (const { name, args } of routines) await ddl(sql, `ALTER ROUTINE %I.%I(${args.replaceAll('%', '%%')}) OWNER TO %I`, schema, name, role);
}

export async function applyRoles(databaseUrl: string, options: RoleOptions): Promise<void> {
  const { app, replication } = options.names ?? ROLE_NAMES;
  const connect = (url: string) => postgres(url, { max: 1, onnotice: () => undefined });
  const sql = connect(databaseUrl);
  try {
    await sql.begin(async (tx) => {
      const [{ database }] = (await tx`SELECT current_database() AS database`) as unknown as [{ database: string }];
      for (const [role, password, extra] of [
        [app, options.appPassword, 'NOREPLICATION'],
        [replication, options.replicationPassword, 'REPLICATION'],
      ] as const) {
        const [found] = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${role}`;
        if (!found) await ddl(tx, 'CREATE ROLE %I', role);
        await ddl(tx, `ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS ${extra} PASSWORD %L`, role, password);
        await ddl(tx, 'GRANT CONNECT ON DATABASE %I TO %I', database, role);
        await ddl(tx, 'GRANT USAGE ON SCHEMA public TO %I', role);
      }
      await tx`REVOKE CREATE ON SCHEMA public FROM PUBLIC`;

      // the API: rows, not tables
      await ddl(tx, 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', app);
      await ddl(tx, 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', app);
      await ddl(tx, 'CREATE SCHEMA IF NOT EXISTS %I', JOBS_SCHEMA);
      await handOver(tx, JOBS_SCHEMA, app);

      // the sync service: what is published to it, and no more than that
      await ddl(tx, 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', replication);
      const published = await tx<{ name: string }[]>`SELECT tablename AS name FROM pg_publication_tables WHERE pubname = 'powersync' AND schemaname = 'public'`;
      for (const { name } of published) await ddl(tx, 'GRANT SELECT ON public.%I TO %I', name, replication);
    });

    if (options.storage === false) return;
    const [storage] = await sql`SELECT 1 FROM pg_database WHERE datname = ${STORAGE_DATABASE}`;
    if (!storage) return; // a database without a sync service
    await ddl(sql, 'ALTER DATABASE %I OWNER TO %I', STORAGE_DATABASE, replication);
    const url = new URL(databaseUrl);
    url.pathname = `/${STORAGE_DATABASE}`;
    const inStorage = connect(url.toString());
    try {
      await inStorage.begin(async (tx) => {
        const schemas = await tx<{ name: string }[]>`SELECT nspname AS name FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'`;
        for (const { name } of schemas) await handOver(tx, name, replication);
        await ddl(tx, 'GRANT ALL ON SCHEMA public TO %I', replication);
      });
    } finally {
      await inStorage.end();
    }
  } finally {
    await sql.end();
  }
}
