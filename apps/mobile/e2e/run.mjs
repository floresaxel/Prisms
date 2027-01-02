#!/usr/bin/env node
/**
 * The app from its first launch to signing out, on a real Android, against the
 * real server: everything it does is checked at the other end.
 *
 *   node apps/mobile/e2e/run.mjs                  every step
 *   node apps/mobile/e2e/run.mjs offline moved    these (with what they need)
 *
 * Needs the stack running (API on :3001, the phone gateway on :8787), the app
 * installed, and one emulator or phone connected. It clears the app's data, so on
 * your own phone it would sign you out.
 *
 * PRISMS_E2E_DEVICE    which device, when there are several
 * PRISMS_E2E_PICTURES  a folder for a picture of the screen after every step
 */
import { spawn } from 'node:child_process';
import console from 'node:console';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { lanAddresses } from '../../../scripts/phone-gateway.mjs';
import { back, fill, find, gone, launch, network, open, picture, press, screen, scrollTo, see, sh, stop, tap, troubles, type, wipe } from './device.mjs';
import { codeNow, Web } from './web.mjs';

const same = (what, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
const byTitle = (rows, title) => rows.find((r) => r.title === title && !r.deleted_at);
/** The app's own words for how the sync stands, from the account button. */
const syncSays = async (words, ms = 45_000) => {
  for (const end = Date.now() + ms; ; await sleep(400)) {
    const n = find('#account');
    if (n?.says.includes(words)) return;
    if (Date.now() > end) throw new Error(`the account button never said "${words}", but "${n?.says}"`);
  }
};
/** Wait for the app to be on screen, signed in. */
const ready = () => see('#tab-today', 40_000);
/** Put away whatever sheet is still open. */
const clear = async () => {
  for (let i = 0; i < 5 && screen().some((n) => n.id.endsWith('-backdrop')); i++) await back();
};
const openTask = async (title) => {
  await clear();
  await tap('#tab-tasks');
  await tap('#page-projects');
  await scrollTo(`=${title}`);
  await tap(`=${title}`);
  await see('#task-sheet');
};

/** The code on the computer's own screen (localhost:8787/phone), where its owner looks to compare. */
const codeHere = async () => {
  const page = await (await globalThis.fetch('http://127.0.0.1:8787/phone')).text();
  const code = /<b>([0-9A-Z]{4}(?:-[0-9A-Z]{4}){2})<\/b>/.exec(page)?.[1];
  if (!code) throw new Error('localhost:8787/phone shows no code to compare: is this computer on a network?');
  return code;
};

const web = await Web.withNewAccount();
const plan = await web.plan('Sail around the island', 'Dinghy course');
const zone = sh('getprop persist.sys.timezone') || 'UTC';
/** A day lasts until 4 in the morning, as it does for a new account. */
const day = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(Date.now() + (n * 24 - 4) * 3_600_000);

const steps = {
  async signIn() {
    wipe();
    launch();
    // nothing typed: the computer hears the app's call by itself, or, on a network that carries none, is asked for
    await see('#server-address', 40_000);
    await see('#confirm-yes', 8_000).catch(() => tap('#find-server', 20_000));
    // and nothing is typed before its owner has compared the codes
    await see(await codeHere(), 40_000);
    if (find('#auth-email')) throw new Error('it asked for the password before the computer was confirmed');
    await tap('#confirm-yes');
    await see('#auth-email', 20_000);
    await fill('#auth-email', web.email);
    await fill('#auth-password', web.password);
    await tap('#auth-submit');
    await ready();
    await syncSays('In sync');
  },

  async fromTheWeb() {
    await web.task(plan.project, 'Book the first lesson', { due_date: day(0), estimate_minutes: 20 });
    await tap('#tab-tasks');
    await tap('#page-projects');
    await see('=Book the first lesson', 20_000);
    await tap('#tab-plan');
    await see('Sail around the island');
  },

  async capture() {
    await tap('#tab-today');
    await tap('#add');
    await see('#capture-text');
    await sleep(500);
    type('Buy a life vest tomorrow 45m #dinghy');
    await sleep(700);
    await tap('#capture-add');
    const task = await web.has('the captured task', (t) => byTitle(t.nodes, 'Buy a life vest'));
    same('due', task.due_date, day(1));
    same('length', task.estimate_minutes, 45);
    same('project', task.parent_id, plan.project);
  },

  async finish() {
    await openTask('Book the first lesson');
    await tap('#task-done');
    const done = await web.has('the finished task', (t) => byTitle(t.nodes, 'Book the first lesson')?.completed_at);
    if (Math.abs(Date.parse(done) - Date.now()) > 90_000) throw new Error(`finished at ${done}, which is not now`);
  },

  async timer() {
    await openTask('Buy a life vest');
    await tap('#task-start');
    const task = await web.has('the task', (t) => byTitle(t.nodes, 'Buy a life vest'));
    const entryOf = (t) => t.time_entries.find((e) => e.task_id === task.id);
    await web.has('the running timer', (t) => entryOf(t) && entryOf(t).ended_at === null);
    // it runs on with the app gone
    stop();
    await sleep(1500);
    launch();
    // (each look takes long while a clock runs, so what was seen is pressed right away)
    await press(await see('#pill-stop', 40_000));
    await sleep(700);
    await press(await see('#review-save'));
    await gone('#review-sheet');
    const entry = await web.has('the reviewed session', (t) => entryOf(t)?.ended_at && entryOf(t).focus_factor !== null && entryOf(t));
    same('focus', Number(entry.focus_factor), 1);
  },

  async agenda() {
    await openTask('Buy a life vest');
    await scrollTo('#task-planned');
    await tap('#task-planned');
    await see('#schedule-sheet');
    await tap('#schedule-place');
    const task = await web.has('the task', (t) => byTitle(t.nodes, 'Buy a life vest'));
    const block = await web.has('the hour on the agenda', (t) => t.schedule_blocks.find((b) => b.task_id === task.id && !b.deleted_at));
    same('its length', (Date.parse(block.ends_at) - Date.parse(block.starts_at)) / 60_000, 45);
  },

  /** One session for two tasks: planned here, kept there, one of them finished from it, and taken off and put back whole. */
  async focus() {
    const outline = await web.task(plan.project, 'Plan the first trip', { estimate_minutes: 45 });
    const chart = await web.task(plan.project, 'Read the chart', { estimate_minutes: 30 });
    await tap('#tab-today');
    await tap('#page-agenda');
    await tap('#agenda-focus');
    await see('#focus-sheet');
    for (const id of [outline, chart]) {
      await scrollTo(`#focus-pick-${id}`);
      await tap(`#focus-pick-${id}`);
    }
    await see('2 of 5');
    await tap('#focus-fit');
    await tap('#focus-place');
    const live = (t) => t.schedule_blocks.find((b) => b.focus_tasks && !b.deleted_at);
    const block = await web.has('the session', live);
    same('its tasks', block.focus_tasks, [outline, chart]);
    same('its length', (Date.parse(block.ends_at) - Date.parse(block.starts_at)) / 60_000, 75);
    await clear();
    await openTask('Read the chart');
    await scrollTo('#task-planned');
    await see('Focus time');
    // its time is the session's: that opens, with its tasks
    await tap('#task-planned');
    await see('#block-sheet');
    await tap(`#check-${chart}`);
    await web.has('the finished task', (t) => t.nodes.find((n) => n.id === chart)?.completed_at);
    await tap(`#focus-remove-${chart}`);
    await web.has('the session without it', (t) => live(t)?.focus_tasks.length === 1);
    await tap('#block-more');
    await tap('=Delete it');
    await web.has('the session gone', (t) => !live(t));
    await tap('=Undo');
    same('its tasks, put back', (await web.has('the session again', live)).focus_tasks, [outline]);
  },

  async habit() {
    await tap('#tab-habits');
    await tap('#habit-new');
    await see('#new-habit');
    await fill('#habit-title', 'Practise knots');
    await tap('#habit-create');
    const habit = await web.has('the habit', (t) => byTitle(t.habits, 'Practise knots'));
    await clear();
    await tap(`#habit-check-${habit.id}`);
    const check = await web.has('its check-off', (t) => t.habit_completions.find((c) => c.habit_id === habit.id && !c.deleted_at));
    same('the day', check.occurrence_date, day(0));
  },

  async journal() {
    await tap('#tab-journal');
    await fill('#note-text', 'The wind was kind today.');
    await back();
    await web.has('the note', (t) => t.journal_entries.find((e) => e.entry_date === day(0) && e.content.includes('The wind was kind today.')));

    // the week has a note of its own, and under it what was finished in it
    await tap('#note-scale-week');
    await see('#period-log');
    await fill('#note-text', 'A good week on the water.');
    await back();
    const week = await web.has("the week's note", (t) => t.period_notes.find((n) => n.period === 'week' && n.content.includes('A good week on the water.')));
    same('its Monday', new Date(`${week.starts_on}T00:00:00Z`).getUTCDay(), 1);
    if (!(week.starts_on <= day(0))) throw new Error(`the week starts after today: ${week.starts_on}`);
    // the quarter before opens as a page, and Back leads here again
    await tap('#note-scale-quarter');
    await tap('#note-prev');
    await see('#day-page');
    await back();
    // and the week stands in the list of days
    await tap('#page-days');
    await see(`#journal-week-${week.starts_on}`);
    await tap(`#journal-week-${week.starts_on}`);
    await see('A good week on the water.');
    await back();
  },

  async offline() {
    await tap('#tab-today');
    await network(false);
    try {
      await tap('#add');
      await sleep(500);
      type('Ask about the tides #dinghy');
      await sleep(700);
      await tap('#capture-add');
      await clear();
      // meanwhile, at the computer
      const lost = await web.task(plan.project, 'Rent a wetsuit');
      await web.change(['node.rename', { id: lost, title: 'Buy a wetsuit' }]);
      // the phone dies and starts again, still without a network
      stop();
      launch();
      await ready();
      await tap('#tab-tasks');
      await tap('#page-projects');
      await see('=Ask about the tides');
      await syncSays("can't be reached", 40_000);
      if (byTitle((await web.all()).nodes, 'Ask about the tides')) throw new Error('it was not offline at all');
    } finally {
      await network(true);
    }
    const task = await web.has('what was added offline', (t) => byTitle(t.nodes, 'Ask about the tides'), 60_000);
    same('project', task.parent_id, plan.project);
    await see('=Buy a wetsuit', 30_000);
    await syncSays('In sync');
  },

  /** Its sign-in ends at the computer: the next change finds out, is kept, and goes out after the password. */
  async expired() {
    await web.endOtherSessions();
    await tap('#tab-today');
    await tap('#add');
    await see('#capture-text');
    await sleep(500);
    type('Wax the hull #dinghy');
    await sleep(700);
    await tap('#capture-add');
    await clear();
    await syncSays('Sign in again', 20_000);
    if (byTitle((await web.all()).nodes, 'Wax the hull')) throw new Error('it was still signed in');
    await tap('#account');
    await tap('#sync-signin');
    await fill('#auth-password', web.password);
    await tap('#auth-submit');
    await web.has('the change it kept', (t) => byTitle(t.nodes, 'Wax the hull'));
    await syncSays('In sync');
  },

  /** The computer gets another address, and later another one: the phone follows without asking for the password. */
  async moved() {
    const [lan] = lanAddresses();
    if (!lan) throw new Error('this computer is on no network, so it has no second address to try');
    const elsewhere = spawn(process.execPath, [resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/phone-gateway.mjs')], { env: { ...process.env, PRISMS_PHONE_PORT: '8790' }, stdio: 'ignore' });
    try {
      await sleep(1200);
      open(`prisms://connect?server=${lan}:8790`);
      await tap('#confirm-yes');
      await sleep(2500);
      await syncSays('In sync');
      await web.task(plan.project, 'Learn the harbour rules');
      await tap('#tab-tasks');
      await see('=Learn the harbour rules', 25_000);
    } finally {
      elsewhere.kill();
    }
    // that address is dead now; the same computer still answers at its usual port
    await web.task(plan.project, 'Pack dry socks');
    // it calls out and comes back by itself. On a network that carries no call it takes a press:
    // the app does not knock at every door unasked
    await see('=Pack dry socks', 60_000).catch(async () => {
      await tap('#account');
      await tap('#sync-retry');
      await clear();
      await see('=Pack dry socks', 75_000);
    });
    await syncSays('In sync');
    if (find('#signin-again') || find('Sign in again')) throw new Error('it asked for the password again');
  },

  async signOut() {
    await tap('#account');
    await tap('#sign-out');
    await tap('#confirm-yes');
    await see('#auth-email', 20_000);
    launch();
    await see('#auth-email');
    if (find('Dinghy course')) throw new Error('the account is still on the phone');
  },

  /** The account asks for a code after the password from now on. */
  async twoStep() {
    const key = await web.turnOnTwoStep();
    await fill('#auth-email', web.email);
    await fill('#auth-password', web.password);
    await tap('#auth-submit');
    await see('#auth-code', 20_000);
    await fill('#auth-code', '000000');
    await tap('#auth-submit');
    await see('That code is not right', 15_000);
    await fill('#auth-code', codeNow(key));
    await tap('#auth-submit');
    await ready();
    await syncSays('In sync');
  },
};

/** What a step needs to have happened before it. */
const NEEDS = { finish: ['fromTheWeb'], journal: ['fromTheWeb', 'finish'], timer: ['capture'], agenda: ['capture'], twoStep: ['signOut'] };
const SAYS = {
  signIn: 'finds the computer, shows its code, and signs in',
  fromTheWeb: 'shows what was made on the web',
  capture: 'understands a typed task and sends it',
  finish: 'finishes a task',
  timer: 'keeps a timer through a restart, and reviews it',
  agenda: 'gives a task an hour',
  focus: 'gives several tasks one session, and works through it',
  habit: 'makes a habit and checks it off',
  journal: 'writes in the journal',
  offline: 'works offline, through a restart, and catches up both ways',
  expired: 'says when the sign-in has ended, and loses nothing',
  moved: 'follows the computer to a new address, still signed in',
  signOut: 'signs out and leaves nothing behind',
  twoStep: 'asks for the code when the account wants one',
};

const asked = process.argv.slice(2);
const unknown = asked.filter((s) => !(s in steps));
if (unknown.length > 0) throw new Error(`no such step: ${unknown.join(', ')}. There are: ${Object.keys(steps).join(' ')}`);
const wanted = new Set(asked.length === 0 ? Object.keys(steps) : ['signIn', ...asked.flatMap((s) => [...(NEEDS[s] ?? []), s])]);

troubles();
let failed = 0;
for (const [i, name] of Object.keys(steps).entries()) {
  if (!wanted.has(name)) continue;
  const from = Date.now();
  try {
    if (name !== 'signIn') await clear();
    await steps[name]();
    const bad = troubles().filter((l) => /AndroidRuntime|FATAL/.test(l));
    if (bad.length > 0) throw new Error(`the app crashed: ${bad.slice(0, 3).join(' | ')}`);
    console.log(`✓ ${SAYS[name]} (${((Date.now() - from) / 1000).toFixed(0)}s)`);
  } catch (e) {
    failed++;
    console.log(`✗ ${SAYS[name]}: ${e.message}`);
    const on = screen()
      .filter((n) => n.pkg === 'com.prisms.app' && (n.text || n.says))
      .map((n) => n.text || n.says);
    console.log(`  on the screen: ${[...new Set(on)].slice(0, 25).join(' | ')}`);
    for (const line of troubles().slice(-6)) console.log(`  ${line.slice(0, 200)}`);
    if (name === 'signIn') process.exit(1);
  }
  picture(`${String(i + 1).padStart(2, '0')}-${name}`);
}
console.log(failed === 0 ? 'All of it works.' : `${failed} did not work.`);
process.exit(failed === 0 ? 0 : 1);
