#!/usr/bin/env node
/**
 * What an image scan of a pull request says about that pull request. Trivy writes the reports
 * (.github/workflows/security.yml), already narrowed to high and critical ones with a fix.
 *
 *   node scripts/audit-images.mjs --count <found.json>          "count=<n>", for the workflow
 *   node scripts/audit-images.mjs <found.json> [<before.json>]  fails on what is only in the first
 *
 * `before` is the same scan of the image as main builds it. With none (main's image does not
 * build, or was not needed), everything found counts as brought in.
 */
import console from 'node:console';
import { existsSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Every hole, secret and misconfiguration in a Trivy report, one line each. */
export function findingsOf(report) {
  return (report.Results ?? []).flatMap((r) => [
    ...(r.Vulnerabilities ?? []).map((v) => ({ id: v.VulnerabilityID, where: v.PkgName, severity: v.Severity, text: `${v.InstalledVersion}, fixed in ${v.FixedVersion}: ${v.Title ?? ''}` })),
    ...(r.Secrets ?? []).map((s) => ({ id: s.RuleID, where: r.Target, severity: s.Severity, text: `a secret: ${s.Title ?? ''}` })),
    ...(r.Misconfigurations ?? []).filter((m) => m.Status !== 'PASS').map((m) => ({ id: m.ID, where: r.Target, severity: m.Severity, text: m.Title ?? '' })),
  ]);
}

/** Of what was found, what was not there before: a hole is the same one in the same place. */
export const broughtIn = (found, before) => {
  const known = new Set(before.map((f) => `${f.id} ${f.where}`));
  return found.filter((f) => !known.has(`${f.id} ${f.where}`));
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (file) => findingsOf(JSON.parse(readFileSync(file, 'utf8')));
  const say = (f) => `  ${f.severity.padEnd(8)} ${f.where} ${f.text}\n           ${f.id}`;
  const [first, second] = process.argv.slice(2);
  if (first === '--count') {
    console.log(`count=${read(second).length}`);
  } else {
    const found = read(first);
    const fresh = broughtIn(found, second && existsSync(second) ? read(second) : []);
    const old = found.filter((f) => !fresh.includes(f));
    if (old.length > 0) console.log(`${old.length} that were there before this change (they fail on main, not here):\n${old.map(say).join('\n')}\n`);
    console.log(fresh.length === 0 ? 'This change brings none into the image.' : `${fresh.length} that this change brings into the image:\n${fresh.map(say).join('\n')}`);
    process.exit(fresh.length === 0 ? 0 : 1);
  }
}
