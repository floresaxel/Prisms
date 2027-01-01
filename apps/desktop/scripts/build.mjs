/**
 * `tauri build`, with the app allowed to talk to its own server and nobody else (V-26).
 *
 *   VITE_API_URL=https://prisms.example.com VITE_POWERSYNC_URL=https://prisms.example.com/powersync \
 *     pnpm --filter @prisms/desktop build
 *
 * The web bundle has these two addresses compiled in, so the content security policy can
 * name them. It used to allow every https: and wss: address there is, which is as good as
 * none against a script that wants to send the local database somewhere. The policy in
 * tauri.conf.json allows no server at all: an app built around this script cannot sync,
 * rather than being able to reach anyone.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAMES = ['VITE_API_URL', 'VITE_POWERSYNC_URL'];

/** The servers the bundle is built for, as CSP sources: each over https and, for the sync stream, wss. */
export function serverSources(env) {
  const out = new Set();
  for (const name of NAMES) {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set. The desktop app is built for one server: say which (apps/desktop/README.md).`);
    const { protocol, origin, hostname } = new URL(value);
    const local = hostname === 'localhost' || hostname === '127.0.0.1';
    if (protocol !== 'https:' && !(protocol === 'http:' && local)) throw new Error(`${name} has to be an https address, got ${value}`);
    out.add(origin);
    out.add(origin.replace(/^http/, 'ws'));
  }
  return [...out];
}

/** The app's policy with those servers let in. */
export function withServers(csp, sources) {
  const next = csp.replace(/connect-src ([^;]*)/, (_, allowed) => `connect-src ${allowed.trim()} ${sources.join(' ')}`);
  if (next === csp) throw new Error('the policy in tauri.conf.json has no connect-src');
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { csp } = JSON.parse(readFileSync(path.join(HERE, '../src-tauri/tauri.conf.json'), 'utf8')).app.security;
  let sources;
  try {
    sources = serverSources(process.env);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
  // in a file: quoting JSON for a shell is different on every system
  const dir = mkdtempSync(path.join(tmpdir(), 'prisms-tauri-'));
  const config = path.join(dir, 'server.json');
  writeFileSync(config, JSON.stringify({ app: { security: { csp: withServers(csp, sources) } } }));
  const args = ['exec', 'tauri', 'build', '--config', config, ...process.argv.slice(2)];
  const quoteWin = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a);
  const { status } = spawnSync('pnpm', process.platform === 'win32' ? args.map(quoteWin) : args, { stdio: 'inherit', shell: process.platform === 'win32' });
  rmSync(dir, { recursive: true, force: true });
  process.exit(status ?? 1);
}
