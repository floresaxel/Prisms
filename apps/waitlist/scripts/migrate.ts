import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { neon } from '@neondatabase/serverless';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPath = path.resolve(__dirname, '../migrations/0001_waitlist_init.sql');

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run waitlist migrations.');
  }

  const sql = neon(databaseUrl);
  const raw = await readFile(migrationPath, 'utf8');

  // Split on semicolons that terminate SQL statements (no dollar-quoted blocks in 0001).
  const statements = raw
    .split(/;\s*(?:\r?\n|$)/)
    .map((chunk) =>
      chunk
        .split(/\r?\n/)
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((chunk) => chunk.length > 0);

  for (const statement of statements) {
    await sql.query(statement);
  }

  console.log(`Applied ${statements.length} statements from 0001_waitlist_init.sql`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
