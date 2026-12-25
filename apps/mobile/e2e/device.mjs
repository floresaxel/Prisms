/**
 * Uses the app on an emulator or a phone over adb the way a person does: look
 * for something on the screen, press it, read what it says.
 *
 * What to look for:  `#tab-tasks` a testID · `=Buy milk` a whole text ·
 *                    `milk` part of a text or of what a screen reader says
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

const PKG = 'com.prisms.app';
const { env } = process;
const SDK = env.ANDROID_HOME ?? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Android', 'Sdk') : join(homedir(), 'Android', 'Sdk'));
const ADB = join(SDK, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const PICTURES = env.PRISMS_E2E_PICTURES;

/** The device to use: PRISMS_E2E_DEVICE, or the only one connected. */
const SERIAL = (() => {
  if (env.PRISMS_E2E_DEVICE) return env.PRISMS_E2E_DEVICE;
  const on = [...execFileSync(ADB, ['devices']).toString().matchAll(/^(\S+)\tdevice\s*$/gm)].map((m) => m[1]);
  if (on.length !== 1) throw new Error(on.length === 0 ? 'No device or emulator is connected.' : `Say which device to use in PRISMS_E2E_DEVICE: ${on.join(', ')}`);
  return on[0];
})();

const adb = (...args) => execFileSync(ADB, ['-s', SERIAL, ...args], { maxBuffer: 64 << 20 });
export const sh = (command) => adb('shell', command).toString().trim();

const unescape = (t) =>
  t
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');

/**
 * Everything on the screen right now, front to back as Android lists it. Android
 * only looks at a screen on which nothing changed for a second, and gives up after
 * ten: with a clock running that takes a few tries, or none of them works.
 */
export function screen() {
  for (let i = 0; i < 4; i++) {
    const { stdout } = spawnSync(ADB, ['-s', SERIAL, 'exec-out', 'rm -f /sdcard/w.xml; uiautomator dump --compressed /sdcard/w.xml >/dev/null 2>&1; cat /sdcard/w.xml'], { maxBuffer: 64 << 20 });
    const nodes = [...stdout.toString().matchAll(/<node ([^>]*?)\/?>/g)].map(([, attrs]) => {
      const a = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], unescape(m[2])]));
      const [x1, y1, x2, y2] = (a.bounds?.match(/-?\d+/g) ?? [0, 0, 0, 0]).map(Number);
      return { id: a['resource-id'] ?? '', text: a.text ?? '', says: a['content-desc'] ?? '', pkg: a.package, x1, y1, x2, y2 };
    });
    if (nodes.length > 0) return nodes;
  }
  return [];
}

export function find(what, nodes = screen()) {
  const v = what.slice(1);
  const is =
    what[0] === '#'
      ? (n) => (v.endsWith('*') ? n.id.startsWith(v.slice(0, -1)) : n.id === v)
      : what[0] === '='
        ? (n) => n.text === v || n.says === v
        : (n) => n.text.toLowerCase().includes(what.toLowerCase()) || n.says.toLowerCase().includes(what.toLowerCase());
  return nodes.find((n) => n.x2 > n.x1 && n.y2 > n.y1 && is(n)) ?? null;
}

/** Wait until it is there. */
export async function see(what, ms = 12_000) {
  return look(ms, (nodes) => find(what, nodes), `never saw ${what}`);
}

/** Look until `ok` finds what it wants. A look that did not work out says nothing, so it does not count. */
async function look(ms, ok, otherwise) {
  const end = Date.now() + ms;
  for (let blind = 0; blind < 4; await sleep(150)) {
    const nodes = screen();
    if (nodes.length === 0) {
      blind++;
      continue;
    }
    const found = ok(nodes);
    if (found) return found;
    if (Date.now() > end) throw new Error(otherwise);
  }
  throw new Error(`${otherwise}: Android could not look at the screen`);
}

/** Wait until it is not. */
export async function gone(what, ms = 12_000) {
  await look(ms, (nodes) => !find(what, nodes), `still there: ${what}`);
}

const middle = (n) => `${Math.round((n.x1 + n.x2) / 2)} ${Math.round((n.y1 + n.y2) / 2)}`;

export async function tap(what, ms) {
  let n = find(what);
  if (!n) {
    // it has only just come: something still sliding in is pressed where it ends up
    n = await see(what, ms);
    n = find(what) ?? n;
  }
  return press(n);
}

/** Press what was just seen, without looking again. */
export async function press(n) {
  sh(`input tap ${middle(n)}`);
  await sleep(250);
  return n;
}

export async function hold(what) {
  const at = middle(await see(what));
  sh(`input swipe ${at} ${at} 650`);
  await sleep(250);
}

export function type(text) {
  const quoted = text.replace(/([\\'"`$&|;<>()*?!~#{}[\]])/g, '\\$1').replace(/ /g, '%s');
  sh(`input text ${quoted}`);
}

export async function fill(what, text) {
  await tap(what);
  await sleep(350);
  type(text);
  await sleep(250);
}

/** Move down the page until it is on the screen. */
export async function scrollTo(what, pages = 8) {
  const [w, h] = sh('wm size').match(/(\d+)x(\d+)\s*$/).slice(1).map(Number);
  for (let i = 0; i < pages; i++) {
    const n = find(what);
    if (n && n.y2 < h * 0.9) return n;
    sh(`input swipe ${w / 2} ${Math.round(h * 0.68)} ${w / 2} ${Math.round(h * 0.42)} 250`);
    await sleep(450);
  }
  throw new Error(`not on this page: ${what}`);
}

export async function back() {
  sh('input keyevent 4');
  await sleep(450);
}

export const launch = () => sh(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`);
export const stop = () => sh(`am force-stop ${PKG}`);
export const open = (link) => sh(`am start -a android.intent.action.VIEW -d '${link}' ${PKG} >/dev/null 2>&1`);

/** As just installed: signed out, nothing stored. */
export function wipe() {
  sh(`pm clear ${PKG}`);
  // asked for on a real phone the first time it is useful; here it would cover the test
  sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS 2>/dev/null || true`);
}

export async function network(on) {
  sh(`cmd connectivity airplane-mode ${on ? 'disable' : 'enable'}`);
  await sleep(on ? 2500 : 800);
}

/** Errors the app (or Android on its behalf) logged since the last call. */
export function troubles() {
  const lines = adb('logcat', '-d', '-v', 'brief', 'AndroidRuntime:E', 'ReactNativeJS:E', '*:S').toString().split('\n').map((l) => l.trim());
  adb('logcat', '-c');
  const pid = (l) => /\(\s*(\d+)\)/.exec(l)?.[1];
  const ours = new Set(lines.filter((l) => l.includes(`Process: ${PKG}`)).map(pid));
  // other programs crash too, this test's own screen reader among them
  return lines.filter((l) => l !== '' && !l.startsWith('---------') && (!l.includes('AndroidRuntime') || ours.has(pid(l))));
}

export function picture(name) {
  if (!PICTURES) return null;
  mkdirSync(PICTURES, { recursive: true });
  const file = join(PICTURES, `${name}.png`);
  writeFileSync(file, adb('exec-out', 'screencap', '-p'));
  return file;
}
