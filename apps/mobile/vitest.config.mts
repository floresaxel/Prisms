import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));
const testDir = path.join(root, 'test');
const allTests = fs
  .readdirSync(testDir)
  .filter((f) => /\.test\.tsx?$/.test(f))
  .sort();

const isolatedFiles: string[] = [];
const fastFiles: string[] = [];
for (const f of allTests) {
  const content = fs.readFileSync(path.join(testDir, f), 'utf8');
  if (content.includes('vi.mock(') || content.includes('vi.stubGlobal(')) isolatedFiles.push(`test/${f}`);
  else fastFiles.push(`test/${f}`);
}

export default defineConfig({
  test: {
    passWithNoTests: false,
    projects: [
      {
        test: {
          name: 'mobile-fast',
          environment: 'node',
          pool: 'threads',
          isolate: false,
          include: fastFiles,
        },
      },
      ...(isolatedFiles.length > 0
        ? [
            {
              test: {
                name: 'mobile-isolated',
                environment: 'node',
                pool: 'threads',
                isolate: true,
                include: isolatedFiles,
              },
            },
          ]
        : []),
    ],
  },
});
