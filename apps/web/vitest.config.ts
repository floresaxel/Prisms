import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

/** Files that mutate module-level state in ways incompatible with shared module cache. */
const MUST_ISOLATE = new Set<string>([]);

function collectTests(relDir: string): string[] {
  const absDir = path.join(root, relDir);
  if (!fs.existsSync(absDir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...collectTests(rel));
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

const nodeFast: string[] = [];
const jsdomFast: string[] = [];
const isolated: string[] = [];

for (const rel of [...collectTests('test'), ...collectTests('src')].sort()) {
  const content = fs.readFileSync(path.join(root, rel), 'utf8');
  const isJsdom = content.includes('@vitest-environment jsdom');
  const hasMock = content.includes('vi.mock(') || (!isJsdom && content.includes('vi.stubGlobal(')) || MUST_ISOLATE.has(rel);
  if (hasMock) isolated.push(rel);
  else if (isJsdom) jsdomFast.push(rel);
  else nodeFast.push(rel);
}

export default defineConfig({
  test: {
    // web has real unit tests (test/*.test.ts) — a glob/tsconfig regression that
    // discovers zero files must fail the gate, not silently pass (audit S1-F2).
    passWithNoTests: false,
    // Playwright owns e2e/*.spec.ts; keep them out of vitest.
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
    projects: [
      {
        test: {
          name: 'web-node',
          environment: 'node',
          pool: 'threads',
          isolate: false,
          include: nodeFast,
        },
      },
      {
        test: {
          name: 'web-jsdom',
          environment: 'jsdom',
          pool: 'threads',
          isolate: false,
          setupFiles: ['./test/util/shared-cleanup.ts'],
          include: jsdomFast,
        },
      },
      {
        test: {
          name: 'web-isolated',
          environment: 'node',
          pool: 'threads',
          isolate: true,
          include: isolated,
        },
      },
    ],
  },
});
