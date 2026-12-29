/**
 * One migrated database for the whole run. Every integration file starts from a copy of
 * it (support/test-db.ts) instead of running all the migrations again.
 *
 * Without PRISMS_DB_TEST_URL there is nothing to do: the integration files skip themselves.
 */
import { loadRootEnv, runMigrations } from '@prisms/db';
import postgres from 'postgres';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The migrated database to copy. Nothing may stay connected to it: Postgres refuses to copy a database in use. */
    dbTemplate: string;
  }
}

export default async function setup(project: TestProject): Promise<(() => Promise<void>) | undefined> {
  loadRootEnv();
  const adminUrl = process.env.PRISMS_DB_TEST_URL;
  if (!adminUrl) return undefined;

  const name = `prisms_tpl_${Date.now().toString(36)}_${process.pid}`;
  const asAdmin = async (...statements: string[]): Promise<void> => {
    const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
    try {
      for (const statement of statements) await admin.unsafe(statement);
    } finally {
      await admin.end();
    }
  };
  const drop = () => asAdmin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);

  try {
    await asAdmin(`CREATE DATABASE ${name}`, `ALTER DATABASE ${name} SET synchronous_commit TO off`);
    await runMigrations(new URL(`/${name}`, adminUrl).toString());
  } catch (error) {
    await drop();
    throw error;
  }
  project.provide('dbTemplate', name);
  return drop;
}
