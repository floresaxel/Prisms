import { defineConfig } from 'vitest/config';

const dbIntegrationFiles = [
  'test/integration.test.ts',
  'test/m3-migration.test.ts',
  'test/task-refs-migration.test.ts',
];

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'threads',
    isolate: false,
    passWithNoTests: false,
    exclude: process.env.PRISMS_DB_TEST_URL
      ? ['node_modules/**', 'dist/**']
      : ['node_modules/**', 'dist/**', ...dbIntegrationFiles],
    // The integration suite migrates and seeds a throwaway database.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
