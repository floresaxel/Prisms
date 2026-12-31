import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootEnv = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const hasDb = Boolean(process.env.PRISMS_DB_TEST_URL);
const runPerf = process.env.PRISMS_RUN_PERF === '1' || process.argv.some((a) => a.includes('perf'));

export default defineConfig({
  test: {
    passWithNoTests: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    projects: [
      {
        test: {
          name: 'server-unit',
          environment: 'node',
          pool: 'threads',
          isolate: false,
          include: ['test/**/*.test.ts'],
          exclude: ['test/**/*.integration.test.ts', 'node_modules/**', 'dist/**'],
        },
      },
      ...(hasDb
        ? [
            {
              test: {
                name: 'server-integration',
                environment: 'node',
                pool: 'threads',
                isolate: true,
                testTimeout: 60_000,
                hookTimeout: 60_000,
                // The integration suite copies one migrated throwaway database per file and
                // talks to the compose PowerSync instance.
                globalSetup: './test/global-setup.ts',
                include: ['test/**/*.integration.test.ts'],
                exclude: runPerf
                  ? ['node_modules/**', 'dist/**']
                  : ['node_modules/**', 'dist/**', 'test/perf.write-path.integration.test.ts'],
              },
            },
          ]
        : []),
    ],
  },
});
