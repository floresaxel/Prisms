#!/usr/bin/env node
/**
 * The iPhone app in the simulator, on a Mac:
 *
 *   bash apps/mobile/scripts/ios-build.sh simulator
 *   node apps/mobile/e2e/ios.mjs [Prisms.app]
 *
 * Nothing here taps. It watches the app from the other end: a gateway of its own
 * with a small stand-in for the platform behind it sees what the app asks for, and
 * the app's own file of preferences says what it made of the answers. That covers
 * what differs on an iPhone and can't be seen in a unit test: that the JavaScript
 * runs at all, that the computer is found (Bonjour) and its key read from the connection
 * itself, that iOS lets the app talk to the computer it is paired with, whose certificate
 * is its own, and that its database opens and starts to sync.
 *
 * Pairing takes a person who compares two codes, so that is where the first launch
 * ends. For the rest the simulator is told the answer, as an app from before kept it.
 *
 * PRISMS_E2E_PICTURES   a folder for a picture of the screen after every step
 * PRISMS_E2E_SIMULATOR  the name of the simulator to use (default: a recent iPhone)
 */
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { createGateway, isPrivatePeer } from '../../../scripts/phone-gateway.mjs';
import { advertise } from '../../../scripts/phone-mdns.mjs';

const APP = 'com.prisms.app';
const PORT = 8787;
const USER = { id: '0197f0a0-0000-7000-8000-00000000e2e0', email: 'phone@prisms.test', name: 'Phone' };

const here = dirname(fileURLToPath(import.meta.url));
const built = resolve(process.argv[2] ?? join(here, '../.ios-build/Prisms.app'));
if (!existsSync(built)) throw new Error(`there is no app at ${built}: build it first (scripts/ios-build.sh simulator)`);

// ── the simulator ────────────────────────────────────────────────────────────

const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function pickSimulator() {
  const { devices } = JSON.parse(simctl('list', 'devices', 'available', '-j'));
  const version = (runtime) => /iOS-(\d+)-(\d+)/.exec(runtime)?.slice(1).map(Number) ?? null;
  const phones = Object.entries(devices)
    .filter(([runtime]) => version(runtime))
    .flatMap(([runtime, list]) => list.filter((d) => d.name.startsWith('iPhone')).map((d) => ({ ...d, version: version(runtime) })))
    .sort((a, b) => b.version[0] - a.version[0] || b.version[1] - a.version[1]);
  const wanted = process.env.PRISMS_E2E_SIMULATOR;
  const one = wanted ? phones.find((d) => d.name === wanted) : (phones.find((d) => d.state === 'Booted') ?? phones[0]);
  if (!one) throw new Error(`no simulator ${wanted ?? 'of an iPhone'}. There are: ${phones.map((d) => d.name).join(', ')}`);
  return one;
}

const sim = pickSimulator();
console.log(`${sim.name}, iOS ${sim.version.join('.')}`);
if (sim.state !== 'Booted') simctl('boot', sim.udid);
simctl('bootstatus', sim.udid);

const on = (command, ...args) => simctl(command, sim.udid, ...args);
const stop = () => {
  try {
    on('terminate', APP);
  } catch {
    /* it was not running */
  }
};
const start = () => Number(/:\s*(\d+)/.exec(on('launch', APP))?.[1]);
/** Whether the process `launch` made is still the one running. */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pictures = process.env.PRISMS_E2E_PICTURES;
const picture = (name) => {
  if (!pictures) return;
  try {
    mkdirSync(pictures, { recursive: true });
    on('io', 'screenshot', join(pictures, `${name}.png`));
  } catch (e) {
    console.log(`  (no picture: ${e.message.split('\n')[0]})`);
  }
};
const prefsFile = () => join(on('get_app_container', APP, 'data').trim(), 'Documents', 'prisms-prefs.json');
const prefs = () => {
  try {
    return JSON.parse(readFileSync(prefsFile(), 'utf8'));
  } catch {
    return {};
  }
};

// ── the computer ─────────────────────────────────────────────────────────────

const asked = [];
let signedIn = false;
const json = (res, body, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const listen = (server, port, host) => new Promise((done, failed) => server.once('error', failed).listen(port, host, () => done(server.address().port)));

const api = http.createServer((req, res) => {
  req.resume();
  const path = req.url.split('?')[0];
  if (path === '/api/auth/get-session') json(res, signedIn ? { user: USER } : null);
  else if (path === '/api/powersync/token') json(res, { token: ['{"alg":"none"}', `{"sub":"${USER.id}","exp":4102444800}`, 'x'].map((p) => Buffer.from(p).toString('base64url')).join('.') });
  else json(res, {}, 404);
});
// it opens the stream and has nothing to say: whether the app comes for it is all there is to see
const sync = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-type': 'application/x-ndjson' });
  res.flushHeaders();
});
sync.on('upgrade', (_req, socket) => {
  socket.on('error', () => undefined);
  socket.destroy();
});

const own = mkdtempSync(join(tmpdir(), 'prisms-ios-'));
const gateway = createGateway({
  port: PORT,
  apiUrl: `http://127.0.0.1:${await listen(api, 0, '127.0.0.1')}`,
  syncUrl: `http://127.0.0.1:${await listen(sync, 0, '127.0.0.1')}`,
  identityPath: join(own, 'identity.pem'),
  apkPath: join(own, 'none.apk'),
  name: 'Simulated computer',
});
for (const event of ['request', 'upgrade']) gateway.prependListener(event, (req) => asked.push(req.url));
await listen(gateway, PORT, '0.0.0.0');
const bonjour = advertise({ name: 'Simulated computer', host: `prisms-e2e-${process.pid}`, port: PORT, isPrivate: isPrivatePeer });

// ── what has to happen ───────────────────────────────────────────────────────

let pid = 0;
/** Wait for something to become true, for as long as the app lives. */
async function until(what, test, ms) {
  for (const end = Date.now() + ms; ; await sleep(400)) {
    const got = test();
    if (got) return got;
    if (!alive(pid)) throw new Error(`the app is gone. It was to ${what}`);
    if (Date.now() > end) throw new Error(`the app did not ${what} within ${ms / 1000} s. It asked for: ${[...new Set(asked.map((u) => u.split('?')[0]))].join(', ') || 'nothing'}`);
  }
}
const askedFor = (path) => asked.some((u) => u.startsWith(path));

const steps = {
  async 'starts, and finds the computer by itself'() {
    stop();
    try {
      on('uninstall', APP);
    } catch {
      /* it was not there */
    }
    on('install', built);
    pid = start();
    await until('look for the computer', () => askedFor('/phone/hello'), 120_000);
  },

  async 'does not take it for the user’s own by itself'() {
    await sleep(4000);
    if (!alive(pid)) throw new Error('the app is gone');
    if (askedFor('/api/')) throw new Error('it went on to the server without having been told that it may');
  },

  async 'opens on an account without waiting for the server, and starts to sync'() {
    stop();
    await sleep(1000);
    signedIn = true;
    const paired = { 'prisms.server': `https://127.0.0.1:${PORT}`, 'prisms.server.who': JSON.stringify({ name: 'Simulated computer', id: gateway.computerId }) };
    writeFileSync(prefsFile(), JSON.stringify({ ...prefs(), ...paired, 'prisms.user': JSON.stringify(USER) }));
    asked.length = 0;
    pid = start();
    await until('ask who is signed in', () => askedFor('/api/auth/get-session'), 60_000);
    await until('ask for its key to the sync', () => askedFor('/api/powersync/token'), 30_000);
    await until('open the sync stream', () => askedFor('/powersync/'), 30_000);
  },

  async 'stays up'() {
    await sleep(8000);
    if (!alive(pid)) throw new Error('the app is gone');
    const problems = prefs()['prisms.phone.problems'];
    if (problems && problems !== '[]') throw new Error(`it noted a problem: ${problems.slice(0, 1500)}`);
  },
};

let failed = 0;
for (const [i, [says, step]] of Object.entries(steps).entries()) {
  const from = Date.now();
  try {
    await step();
    // what was drawn a moment ago is still on its way in
    await sleep(1500);
    console.log(`✓ ${says} (${((Date.now() - from) / 1000).toFixed(0)}s)`);
  } catch (e) {
    failed++;
    console.log(`✗ ${says}: ${e.message}`);
  }
  picture(`${i + 1}-${says.split(',')[0].replace(/\W+/g, '-')}`);
  if (failed > 0) break;
}
stop();
bonjour.close();
for (const s of [gateway, api, sync]) {
  s.closeAllConnections();
  s.close();
}
rmSync(own, { recursive: true, force: true });
console.log(failed === 0 ? 'All of it works.' : 'It stopped there.');
process.exit(failed === 0 ? 0 : 1);
