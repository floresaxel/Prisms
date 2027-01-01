import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { neon } from '@neondatabase/serverless';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run waitlist migrations.');
  }

  const sql = neon(databaseUrl);
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    const raw = await readFile(path.join(migrationsDir, file), 'utf8');

    // Split on semicolons that terminate SQL statements (no dollar-quoted blocks in migrations).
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

    console.log(`Applied ${statements.length} statements from ${file}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
