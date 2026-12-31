/**
 * Regression tests for the S1 lint gates (BUILD_PLAN.md S1 DoD):
 *
 * 1. §16 purity — a deliberate `Date.now` (and friends) inside packages/core/src
 *    MUST fail lint.
 * 2. §5 boundaries — forbidden cross-package imports MUST fail lint, allowed
 *    ones must pass.
 *
 * The tests run the real ESLint engine with the repo's eslint.config.mjs
 * against virtual files, so the configuration itself is what is under test.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
);

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: repoRoot });
});

async function lintErrors(code: string, repoRelativeFilePath: string) {
  const results = await eslint.lintText(code, {
    filePath: path.join(repoRoot, repoRelativeFilePath),
  });
  const result = results[0];
  if (!result) throw new Error('ESLint returned no result');
  return result.messages.filter((m) => m.severity === 2);
}

function ruleIds(messages: { ruleId: string | null }[]): (string | null)[] {
  return messages.map((m) => m.ruleId);
}

describe('core purity bans (§16) inside packages/core/src', () => {
  let probeErrors: { line: number; ruleId: string | null }[] = [];

  beforeAll(async () => {
    const code = [
      'import { readFileSync } from "node:fs";', // line 1
      'export const t = Date.now();', // line 2
      'export const r = Math.random();', // line 3
      'export const d = new Date();', // line 4
      'export const p = fetch("https://example.com");', // line 5
      'setTimeout(() => undefined, 1000);', // line 6
      'export const v = localStorage.getItem("k");', // line 7
      'export const f = readFileSync;', // line 8
    ].join('\n') + '\n';
    probeErrors = (await lintErrors(code, 'packages/core/src/__purity_probe__.ts')).map((m) => ({
      line: m.line,
      ruleId: m.ruleId,
    }));
  });

  const lineRules = (line: number) => probeErrors.filter((m) => m.line === line).map((m) => m.ruleId);

  it('rejects Date.now', () => {
    expect(lineRules(2)).toContain('no-restricted-properties');
  });

  it('rejects Math.random', () => {
    expect(lineRules(3)).toContain('no-restricted-properties');
  });

  it('rejects zero-argument new Date()', () => {
    expect(lineRules(4)).toContain('no-restricted-syntax');
  });

  it('rejects fetch', () => {
    expect(lineRules(5)).toContain('no-restricted-globals');
  });

  it('rejects timers', () => {
    expect(lineRules(6)).toContain('no-restricted-globals');
  });

  it('rejects storage', () => {
    expect(lineRules(7)).toContain('no-restricted-globals');
  });

  it('rejects node: platform imports', () => {
    expect(lineRules(1)).toContain('no-restricted-syntax');
  });

  it('accepts pure code', async () => {
    const errors = await lintErrors(
      'export const add = (a: number, b: number): number => a + b;\n',
      'packages/core/src/__purity_probe__.ts',
    );
    expect(errors).toEqual([]);
  });

  it('does not apply the purity bans outside core/src', async () => {
    const errors = await lintErrors(
      'export const t = Date.now();\n',
      'apps/server/src/__purity_probe__.ts',
    );
    expect(ruleIds(errors)).not.toContain('no-restricted-properties');
  });
});

describe('package boundaries (§5)', () => {
  it('core may not import db', async () => {
    const errors = await lintErrors(
      'import "../../db/src/index";\n',
      'packages/core/src/__boundary_probe__.ts',
    );
    expect(ruleIds(errors)).toContain('boundaries/dependencies');
  });

  it('core may not import ui', async () => {
    const errors = await lintErrors(
      'import "../../ui/src/index";\n',
      'packages/core/src/__boundary_probe__.ts',
    );
    expect(ruleIds(errors)).toContain('boundaries/dependencies');
  });

  it('apps may not import server', async () => {
    const errors = await lintErrors(
      'import "../../server/src/index";\n',
      'apps/web/src/__boundary_probe__.ts',
    );
    expect(ruleIds(errors)).toContain('boundaries/dependencies');
  });

  it('db may import core', async () => {
    const errors = await lintErrors(
      'import "../../core/src/index";\n',
      'packages/db/src/__boundary_probe__.ts',
    );
    expect(ruleIds(errors)).not.toContain('boundaries/dependencies');
  });

  it('server may import db', async () => {
    const errors = await lintErrors(
      'import "../../../packages/db/src/index";\n',
      'apps/server/src/__boundary_probe__.ts',
    );
    expect(ruleIds(errors)).not.toContain('boundaries/dependencies');
  });

  it('ui may import core', async () => {
    const errors = await lintErrors(
      'import "../../core/src/index";\n',
      'packages/ui/src/__boundary_probe__.ts',
    );
    expect(ruleIds(errors)).not.toContain('boundaries/dependencies');
  });
});
