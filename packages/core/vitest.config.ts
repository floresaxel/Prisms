import { defineConfig } from 'vitest/config';

const runPerf = process.env.PRISMS_RUN_PERF === '1' || process.argv.some((a) => a.includes('perf'));

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'threads',
    isolate: false,
    passWithNoTests: false,
    exclude: runPerf
      ? ['node_modules/**', 'dist/**']
      : ['node_modules/**', 'dist/**', 'test/load.perf.test.ts'],
    // The architecture-lint regression test boots the ESLint engine, which is
    // slower than ordinary unit tests.
    testTimeout: 30_000,
    coverage: {
      enabled: process.env.CI_CORE_COVERAGE === '1',
      provider: 'v8',
      include: ['src/**/*.ts'],
      // ELK view-model builder shells out to elkjs in callers; index is a barrel.
      exclude: ['src/index.ts'],
      // §16 test floor: core is the highest-coverage package.
      thresholds: { lines: 90, functions: 90, statements: 90 },
      reporter: ['text-summary'],
    },
  },
});
