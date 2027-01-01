import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));
function collectTests(relDir: string): string[] {
  const absDir = path.join(root, relDir);
  if (!fs.existsSync(absDir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...collectTests(rel));
    else if (/\.test\.tsx?$/.test(entry.name)) out.push(rel);
  }
  return out;
}
const allTests = collectTests('test').sort();

const isolatedFiles: string[] = [];
const fastFiles: string[] = [];
for (const rel of allTests) {
  const content = fs.readFileSync(path.join(root, rel), 'utf8');
  if (content.includes('vi.mock(') || content.includes('vi.stubGlobal(')) isolatedFiles.push(rel);
  else fastFiles.push(rel);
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
