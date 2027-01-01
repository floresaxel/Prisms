#!/usr/bin/env node
/**
 * Known holes in the packages we depend on, sorted by whether they reach anyone.
 *
 *   node scripts/audit-deps.mjs                      everything (main, and weekly)
 *   node scripts/audit-deps.mjs --new-since <commit>  only what came in since (pull requests)
 *
 * Fails on a high or critical one in what is deployed: the server, the web app (and the
 * desktop app, which is the same bundle) and the packages both are made of. The rest is
 * listed and does not fail: the phone's build tools (Expo and Metro, which run on the
 * developer's machine and are not in the app) hold dozens at any time that only the next
 * Expo release can fix, and a gate that is always red is one nobody looks at.
 *
 * One that cannot be fixed yet can be accepted below, with the reason and a day by which
 * somebody has to look again.
 */
import { Buffer } from 'node:buffer';
import { execFileSync, spawnSync } from 'node:child_process';
import console from 'node:console';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** `{ id: 'GHSA-…', why: '…', until: '2027-03-01' }` */
export const ACCEPTED = [];

const DEPLOYED = /^(apps__(server|web|desktop|waitlist)|packages__\w+)$/;
const SERIOUS = new Set(['high', 'critical']);

/** What of a `pnpm audit --json` report stops a release, what was accepted, and what is only worth knowing. */
export function sortAdvisories(report, { accepted = ACCEPTED, today = new Date().toISOString().slice(0, 10) } = {}) {
  const out = { failing: [], accepted: [], elsewhere: [] };
  for (const a of Object.values(report.advisories ?? {})) {
    if (!SERIOUS.has(a.severity)) continue;
    const paths = a.findings.flatMap((f) => f.paths);
    const reaches = paths.filter((p) => DEPLOYED.test(p.split('>')[0]));
    const id = a.github_advisory_id ?? /GHSA-[\w-]+/.exec(a.url ?? '')?.[0] ?? String(a.id);
    const line = { id, severity: a.severity, name: a.module_name, title: a.title, fixed: a.patched_versions, path: reaches[0] ?? paths[0] };
    const ok = accepted.find((x) => x.id === id);
    if (reaches.length === 0) out.elsewhere.push(line);
    else if (ok && today <= ok.until) out.accepted.push({ ...line, why: ok.why, until: ok.until });
    else out.failing.push(line);
  }
  return out;
}

/** Of what fails, what did not fail before: a hole is the same one in the same package. */
export const newSince = (failing, before) => {
  const known = new Set(before.map((a) => `${a.id} ${a.name}`));
  return failing.filter((a) => !known.has(`${a.id} ${a.name}`));
};

/** `pnpm audit` of the workspace in `dir`. Its exit code only says that there is something; no report at all is a failure of its own. */
function audit(dir) {
  const { stdout, stderr } = spawnSync('pnpm audit --prod --json', { cwd: dir, shell: true, maxBuffer: 256 << 20 });
  try {
    const report = JSON.parse(Buffer.from(stdout).toString('utf8'));
    if (report?.metadata) return report;
  } catch {
    /* said below */
  }
  console.error(`pnpm audit gave no report, so nothing was checked:\n${Buffer.from(stderr).toString().slice(0, 1000)}`);
  process.exit(2);
}

/** The files an audit reads, as they were in `commit`, in a folder of their own. */
function workspaceAt(commit) {
  const dir = mkdtempSync(path.join(tmpdir(), 'prisms-audit-'));
  const git = (...args) => execFileSync('git', args, { maxBuffer: 256 << 20 });
  const files = git('ls-tree', '-r', '--name-only', commit).toString().split('\n');
  for (const file of files.filter((f) => /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|(apps|packages)\/[^/]+\/package\.json)$/.test(f))) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), git('show', `${commit}:${file}`));
  }
  return dir;
}

const say = (a) => `  ${a.severity.padEnd(8)} ${a.name} (fixed in ${a.fixed}): ${a.title}\n           ${a.id}, by way of ${a.path}`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const since = process.argv.indexOf('--new-since');
  const { failing: all, accepted, elsewhere } = sortAdvisories(audit(process.cwd()));
  let failing = all;
  if (since > 0 && all.length > 0) {
    const dir = workspaceAt(process.argv[since + 1]);
    failing = newSince(all, sortAdvisories(audit(dir)).failing);
    rmSync(dir, { recursive: true, force: true });
    const old = all.filter((a) => !failing.includes(a));
    if (old.length > 0) console.log(`${old.length} in what is deployed that were there before this change (they fail on main, not here):\n${old.map(say).join('\n')}\n`);
  }
  if (elsewhere.length > 0) console.log(`${elsewhere.length} serious ones in the phone's build tools (not in the app): ${[...new Set(elsewhere.map((a) => a.name))].sort().join(', ')}\n`);
  for (const a of accepted) console.log(`Accepted until ${a.until} (${a.why}):\n${say(a)}`);
  if (failing.length === 0) console.log(since > 0 ? 'This change brings none into what is deployed.' : 'None in what is deployed.');
  else console.log(`${failing.length} in what is deployed:\n${failing.map(say).join('\n')}`);
  process.exit(failing.length === 0 ? 0 : 1);
}
