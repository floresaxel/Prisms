/**
 * A throwaway database for one integration file: a copy of the migrated one that
 * test/global-setup.ts made for this run.
 */
import { randomBytes } from 'node:crypto';

import postgres from 'postgres';
import { inject } from 'vitest';

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

export async function createTestDatabase(label: string): Promise<TestDatabase> {
  const adminUrl = process.env.PRISMS_DB_TEST_URL!;
  const name = `prisms_${label}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
  const asAdmin = async (...statements: string[]): Promise<void> => {
    const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
    try {
      for (const statement of statements) await admin.unsafe(statement);
    } finally {
      await admin.end();
    }
  };
  await asAdmin(
    `CREATE DATABASE ${name} TEMPLATE ${inject('dbTemplate')}`,
    // a database made to be thrown away need not survive a crash (a copy does not take the setting along)
    `ALTER DATABASE ${name} SET synchronous_commit TO off`,
  );
  return {
    url: new URL(`/${name}`, adminUrl).toString(),
    drop: () => asAdmin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
  };
}
