/**
 * My Day e2e: the lists, the hours, one question at a time, the running task at the top,
 * and the capture bar, against the live stack (see playwright.config.ts). The rules under
 * them are unit-tested (test/myday-page.test.ts, test/myday-ui.test.ts); this proves the
 * wiring: what is pressed is written, synced, and still there after a reload.
 *
 * The browser and the account are in a timezone where it is mid-morning, so there is a day
 * left to plan whenever this runs.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { registerFast } from './util/auth';
import { dayIn, morningZone, openOnAllAvailable, pickList } from './util/myday';
import { goto } from './util/nav';
import { settled } from './util/tasks';

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';
const ZONE = morningZone();
test.use({ timezoneId: ZONE, viewport: { width: 1360, height: 860 } });

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});
type Cmd = ReturnType<typeof cmd>;

/** `min` from now, on the five minutes. */
const inMin = (min: number): string => new Date(Math.round((Date.now() + min * 60_000) / 300_000) * 300_000).toISOString();
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();

async function register(page: Page, tag: string): Promise<void> {
  await registerFast(page, 'myday', { name: 'My Day User', email: `e2e-myday-${tag}-${Date.now()}@prisms.test`, password: 'e2e-password-123' });
}

/** A project under a vision (red) with these tasks: name → [title, minutes, due in days, more]. */
async function seed<T extends string>(page: Page, tasks: Record<T, [title: string, minutes?: number | null, due?: number | null, more?: object]>, more: (id: Record<T, string> & { project: string; vision: string }) => Cmd[] = () => []) {
  const names = Object.keys(tasks) as T[];
  const ids = Object.fromEntries([...names, 'project', 'vision', 'roadmap'].map((n) => [n, randomUUID()])) as Record<T, string> & { project: string; vision: string; roadmap: string };
  const res = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('settings.update', { timezone: ZONE, reserved_hours: [{ start: 20 * 60, end: 8 * 60 }] }),
        cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'Work', sort_order: 'a0', attributes: { color: 'red' } }),
        cmd('node.create', { id: ids.roadmap, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.vision }),
        cmd('node.create', { id: ids.project, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.roadmap }),
        ...names.map((n, i) => {
          const [title, minutes = null, due = null, extra] = tasks[n];
          return cmd('node.create', { id: ids[n], node_type: 'task', title, sort_order: `a${String.fromCharCode(98 + i)}`, parent_id: ids.project, ...(minutes ? { estimate_minutes: minutes } : {}), ...(due !== null ? { due_date: dayIn(ZONE, due) } : {}), ...extra });
        }),
        ...more(ids),
      ],
    },
  });
  expect(res.ok()).toBeTruthy();
  await expect(page.getByTestId('now-clock')).toContainText(/10|9|11/, { timeout: 30_000 });
  return ids;
}
const row = (page: Page, id: string) => page.getByTestId(`myday-row-${id}`);
const titles = (page: Page) => page.getByTestId('worklist').locator('li:not(.px-row-ghost) [data-testid^="title-"]');
const synced = (page: Page) => expect(page.getByTestId('sync-state')).toHaveText('synced', { timeout: 30_000 });

test('Today: by the hour, then late, due and picked; the rest is behind the tabs, and the list is remembered', async ({ page }) => {
  await register(page, 'today');
  const ids = await seed(
    page,
    { later: ['Write the talk', 30, 6], planned: ['Chase the invoice', 20, 4], late: ['Call the plumber', 10, -2], due: ['Order samples', 15, 0], loose: ['Pick a colour', 25], next: ['Publish it', 40, 3], done: ['Finished already', 30, 0] },
    (id) => [
      cmd('block.create', { id: randomUUID(), task_id: id.planned, starts_at: inMin(60), ends_at: inMin(80) }),
      cmd('edge.create', { id: randomUUID(), predecessor_id: id.late, successor_id: id.next, edge_type: 'FS', lag_minutes: 0 }),
      cmd('node.check_off', { id: id.done, completed_at: ago(20) }),
    ],
  );
  await expect(row(page, ids.planned)).toBeVisible({ timeout: 30_000 });
  // today's own, then what would still fit, the soonest due first
  await expect(titles(page)).toHaveText(['Chase the invoice', 'Call the plumber', 'Order samples', 'Write the talk', 'Pick a colour']);
  await expect(page.getByTestId('day-tab-today')).toHaveText('Today 3');
  await expect(page.getByTestId(`day-when-${ids.late}`)).toHaveText('2 days late');

  // Today on a row picks it for the day; its due date stays
  await row(page, ids.later).hover();
  await page.getByTestId(`day-today-${ids.later}`).click();
  await expect(page.getByTestId('day-tab-today')).toHaveText('Today 4');
  await synced(page);
  await page.reload();
  await expect(page.getByTestId('day-tab-today')).toHaveText('Today 4', { timeout: 30_000 });
  await expect(page.getByTestId(`day-when-${ids.later}`)).not.toHaveText('');

  // Tomorrow takes it off again, and it is not offered straight back
  await row(page, ids.later).hover();
  await page.getByTestId(`day-tomorrow-${ids.later}`).click();
  await expect(row(page, ids.later)).toHaveCount(0);
  await page.getByTestId('day-undo').click();
  await expect(page.getByTestId('day-tab-today')).toHaveText('Today 4');

  // the rarer lists
  await pickList(page, 'bottlenecks');
  await expect(titles(page)).toHaveText(['Call the plumber']);
  await expect(page.getByTestId(`day-tag-${ids.late}`)).toHaveText('holds up 1 task');
  await pickList(page, 'blocked');
  await expect(page.getByTestId(`day-tag-${ids.next}`)).toHaveText('waits on Call the plumber');
  await expect(page.getByTestId(`check-${ids.next}`)).toBeDisabled();
  await page.reload();
  await expect(titles(page)).toHaveText(['Publish it'], { timeout: 30_000 }); // the list picked last

  // what is done today, to look at and to bring back
  await pickList(page, 'done');
  await expect(titles(page)).toHaveText(['Finished already']);
  await page.getByTestId(`reopen-${ids.done}`).click();
  await expect(titles(page)).toHaveCount(0);
  await page.getByTestId('day-tab-today').click();
  await expect(row(page, ids.done)).toBeVisible();
});

test('Started lists tasks with time logged or a step done, last clocked into first', async ({ page }) => {
  await register(page, 'started');
  const [e1, e2, s1, s2] = Array.from({ length: 4 }, () => randomUUID());
  await seed(page, { untouched: ['Untouched'], early: ['Clocked earlier'], late: ['Clocked later'], steps: ['Steps only'], stepOpen: ['Step not done'] }, (id) => [
    cmd('timer.clock_in', { entry_id: e1, task_id: id.early, started_at: ago(180) }),
    cmd('timer.clock_out', { entry_id: e1, ended_at: ago(150) }),
    cmd('timer.clock_in', { entry_id: e2, task_id: id.late, started_at: ago(60) }),
    cmd('timer.clock_out', { entry_id: e2, ended_at: ago(30) }),
    cmd('step.add', { id: s1, task_id: id.steps, title: 'Did this', sort_order: 'a0' }),
    cmd('step.toggle', { id: s1, done: true }),
    cmd('step.add', { id: s2, task_id: id.stepOpen, title: 'Not yet', sort_order: 'a0' }),
  ]);
  await pickList(page, 'started');
  await expect(titles(page)).toHaveText(['Clocked later', 'Clocked earlier', 'Steps only'], { timeout: 30_000 });
});

test('the hours: a task is dragged onto them, moved, and taken off; what fits is listed; the stop can change', async ({ page }) => {
  await register(page, 'hours');
  const event = randomUUID();
  const ids = await seed(page, { a: ['Order samples', 15, 0], b: ['Write the chapter', 90, 0], c: ['Read a paper', 45] }, () => [cmd('block.create', { id: event, block_kind: 'timeblock', title: 'Call with Lena', starts_at: inMin(60), ends_at: inMin(90) })]);
  await expect(page.getByTestId(`hour-${event}`)).toBeVisible({ timeout: 30_000 });
  const hours = (await page.getByTestId('day-hours').boundingBox())!;
  const spare = page.getByTestId('day-spare');
  await expect(spare).toContainText('to spare until');
  await settled(page);

  // ── from its row onto the hours ──
  const title = (await page.getByTestId(`title-${ids.a}`).boundingBox())!;
  await page.mouse.move(title.x + 20, title.y + 8);
  await page.mouse.down();
  await page.mouse.move(hours.x + 140, hours.y + hours.height * 0.7, { steps: 12 });
  await expect(page.locator('.px-dy-slot')).toContainText('Order samples');
  await page.mouse.up();
  const when = page.getByTestId(`day-when-${ids.a}`);
  await expect(when).toHaveText(/^\d{1,2}:\d[05]/);
  await expect(page.getByTestId(`task-open-${ids.a}`)).toHaveCount(0); // letting go is not a press
  const first = await when.textContent();
  await synced(page);

  // it is on the Agenda like any other block, and its block and row light up together
  const block = page.locator(`.px-dy-hb[data-day-task="${ids.a}"]`);
  await row(page, ids.a).hover();
  await expect(block).toHaveAttribute('data-lit', '');

  // ── to another time, then off the hours: any time today ──
  let at = (await block.boundingBox())!;
  await page.mouse.move(at.x + 60, at.y + 6);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y - 90, { steps: 10 });
  await page.mouse.up();
  await expect(when).not.toHaveText(first!);
  await settled(page);
  at = (await block.boundingBox())!;
  await page.mouse.move(at.x + 60, at.y + 6);
  await page.mouse.down();
  await page.mouse.move(900, 600, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByTestId('day-toast')).toContainText('can happen any time today');
  await expect(block).toHaveCount(0);
  await expect(row(page, ids.a)).toBeVisible();
  await page.getByTestId('day-undo').click();
  await expect(block).toHaveCount(1);

  // ── a free stretch, pressed, lists what fits in it ──
  await page.locator('[data-testid^="day-gap-"]').first().click();
  await expect(page.getByTestId('day-have')).toContainText('Fits in');
  await expect(row(page, ids.b)).toHaveCount(0); // an hour and a half does not
  await page.getByTestId('day-have').click();
  await page.getByTestId('day-tab-today').click();

  // ── stopping in half an hour is too soon: one press makes it fit better, and the hour is kept ──
  await page.getByTestId('day-stop').click();
  await page.locator('.px-dy-times button:not(:disabled)').nth(1).click();
  await expect(spare).toContainText('too much until');
  await page.reload();
  await expect(spare).toContainText('too much until', { timeout: 30_000 });
  await page.getByTestId('day-push-out').click();
  await expect(row(page, ids.b)).toHaveCount(0);
});

test('focus time: its tasks are today’s, worked through from the hours, and leave it for tomorrow or an hour of their own', async ({ page }) => {
  await register(page, 'focus');
  const block = randomUUID();
  const ids = await seed(
    page,
    { outline: ['Write the outline', 30], figures: ['Fix the figures', 45], refs: ['Check the references', 15], other: ['Something else', 600] },
    (id) => [cmd('block.create', { id: block, block_kind: 'timeblock', title: 'Focus time', focus_tasks: [id.refs, id.outline, id.figures], starts_at: inMin(60), ends_at: inMin(180) })],
  );
  const hour = page.getByTestId(`hour-${block}`);
  await expect(hour).toContainText('3 tasks', { timeout: 30_000 });

  // in the day as they were pooled, at the session's hour; its time is work to do, counted once
  await expect(page.getByTestId('day-tab-today')).toHaveText('Today 3');
  await expect(titles(page)).toHaveText(['Check the references', 'Write the outline', 'Fix the figures']);
  await expect(page.getByTestId('day-next')).toContainText('Check the references');
  await expect(page.getByTestId('day-spare').locator('b')).toHaveAttribute('title', /^2h to do/);

  // Tomorrow takes one out; Undo puts it back where it was
  await row(page, ids.outline).hover();
  await page.getByTestId(`day-tomorrow-${ids.outline}`).click();
  await expect(hour).toContainText('2 tasks');
  await expect(row(page, ids.outline)).toHaveCount(0);
  await page.getByTestId('day-undo').click();
  await expect(hour).toContainText('3 tasks');
  await expect(titles(page)).toHaveText(['Check the references', 'Write the outline', 'Fix the figures']);

  // pressed on the hours, it opens; what is checked there is done
  await hour.click();
  const pop = page.getByTestId('day-session');
  await expect(pop).toBeVisible();
  await pop.getByTestId(`focus-check-${ids.refs}`).click();
  await expect(hour).toContainText('1 of 3 done');
  await expect(row(page, ids.refs)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);

  // dragged to another hour, a task gets a block of its own and leaves the session
  const box = (await page.getByTestId('day-hours').boundingBox())!;
  // (hover waits for it to stand still: the rows are still closing up over the one just checked)
  await page.getByTestId(`title-${ids.figures}`).hover();
  const from = (await page.getByTestId(`title-${ids.figures}`).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.7, { steps: 8 });
  await page.mouse.up();
  await expect(hour).toContainText('1 of 2 done');
  await expect(page.locator(`.px-dy-hb--task[data-day-task="${ids.figures}"]`)).toHaveCount(1);

  // the last one done, its time is free again; and all of it is still so after a reload
  await page.getByTestId(`check-${ids.outline}`).click();
  await expect(hour).toHaveCount(0);
  await synced(page);
  await page.reload();
  await expect(titles(page)).toHaveText(['Fix the figures'], { timeout: 30_000 });
  await expect(hour).toHaveCount(0);
});

test('to decide: a suggested time is kept, a late task moved, a capture given a project, one at a time', async ({ page }) => {
  await register(page, 'ask');
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const ids = await seed(page, { sugg: ['Finish problem set', 40, 5], late: ['Cancel the contract', 15, -4] }, () => [cmd('node.create', { id: randomUUID(), node_type: 'activity', title: 'Ask Noor', sort_order: 'a0', due_date: dayIn(ZONE) })]);
    await expect(row(page, ids.late)).toBeVisible({ timeout: 30_000 });
    const userId = await page.evaluate(() => (JSON.parse(localStorage.getItem('prisms.user')!) as { id: string }).id);
    // only the scheduler suggests: its row is written straight into the database, as in m9
    const suggested = randomUUID();
    await sql`INSERT INTO schedule_blocks (id, user_id, task_id, starts_at, ends_at, anchor_type, status, suggestion_reason, source_kind, updated_at)
      VALUES (${suggested}, ${userId}, ${ids.sugg}, ${inMin(120)}, ${inMin(160)}, 'none', 'suggested', 'nightly_optimization', 'scheduler', now())`;
    const ask = page.getByTestId('day-ask');
    await expect(ask).toContainText('Finish problem set', { timeout: 30_000 });
    await expect(ask).toContainText('1 of 3');
    await expect(page.getByTestId(`hour-${suggested}`)).toHaveClass(/px-dy-hb--suggested/);
    await page.getByTestId('day-ask-keep').click();
    await expect(page.getByTestId(`hour-${suggested}`)).toHaveClass(/px-dy-hb--task/);
    await expect(row(page, ids.sugg)).toBeVisible();

    await expect(ask).toContainText('4 days late');
    await page.getByTestId('day-ask-next').click(); // leave it for now
    await expect(ask).toContainText('no project yet');
    await page.getByTestId('day-ask-project').click();
    await page.getByTestId(`day-ask-project-opt-${ids.project}`).click();
    await expect(ask).toHaveAttribute('data-kind', 'late');
    await page.getByTestId('day-ask-tomorrow').click();
    await expect(ask).toHaveCount(0);
    await expect(row(page, ids.late)).toHaveCount(0);
    await synced(page);
    await expect.poll(async () => (await sql`SELECT due_date::text AS d FROM nodes WHERE id = ${ids.late}`)[0]!['d']).toBe(dayIn(ZONE, 1));
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('capture: due today, with its duration; Add and start needs a project; one without waits for one', async ({ page }) => {
  await register(page, 'capture');
  const ids = await seed(page, { other: ['Something else', 20] });
  const input = page.getByTestId('myday-capture-title');
  await input.fill('Return the ladder');
  await expect(page.getByTestId('myday-capture-start')).toBeDisabled();
  await page.getByTestId('myday-capture-add').click();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  const loose = page.getByTestId('worklist').locator('li', { hasText: 'Return the ladder' });
  await expect(loose).toContainText('No project');
  const looseId = (await loose.getAttribute('data-day-task'))!;
  await expect(page.getByTestId(`clock-in-${looseId}`)).toBeDisabled();

  // the same capture waits on Tasks, under Unassigned
  await goto(page, 'byproject');
  await expect(page.getByTestId('inbox')).toContainText('Return the ladder');
  await goto(page, 'myday');

  // into a project, with a duration
  await input.fill('Order the tiles 25m');
  await expect(page.getByTestId('myday-capture-takes')).toHaveText('Takes 25m');
  await page.getByTestId('myday-capture-project').click();
  await page.getByTestId(`myday-capture-project-opt-${ids.project}`).click();
  await expect(input).toBeFocused(); // so Enter adds
  await page.keyboard.press('Enter');
  const tiles = page.getByTestId('worklist').locator('li', { hasText: 'Order the tiles' });
  await expect(tiles).toContainText('Launch');
  await expect(tiles.locator('.px-dy-left')).toHaveText('25m');

  // the project stays picked: the next one can be started at once
  await input.fill('Call the bank');
  await page.getByTestId('myday-capture-start').click();
  await expect(page.getByTestId('run-banner')).toContainText('Call the bank');

  // checking off the one with no project asks what to do with it, as on Tasks
  await page.getByTestId(`check-${looseId}`).click();
  await page.getByTestId('inbox-complete-unfocused').click();
  await expect(row(page, looseId)).toHaveCount(0);
  await pickList(page, 'done');
  await expect(page.getByTestId(`myday-done-${looseId}`)).toContainText('Return the ladder');
});

test('a task opens under its own line: note, steps, date, time and duration', async ({ page }) => {
  await register(page, 'open');
  const step = randomUUID();
  const ids = await seed(page, { a: ['Fix the redirect', 60, 0], b: ['Another one', 30, 0] }, (id) => [cmd('step.add', { id: step, task_id: id.a, title: 'Reproduce it', sort_order: 'a0' })]);
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`title-${ids.a}`).click();
  const open = page.getByTestId(`task-open-${ids.a}`);
  await expect(open.getByText('Reproduce it')).toBeVisible();
  await settled(page);
  await page.getByTestId(`day-note-${ids.a}`).fill('Only on iOS 17');
  await page.getByTestId(`step-add-${ids.a}`).fill('Test on two phones');
  await page.getByTestId(`step-add-${ids.a}`).press('Enter');
  await expect(open.getByText('Test on two phones')).toBeVisible();
  await page.getByTestId(`day-takes-${ids.a}`).click();
  await page.getByTestId('task-duration-pop').getByRole('button', { name: '45m', exact: true }).click();
  await expect(page.getByTestId(`day-takes-${ids.a}`)).toHaveText('Takes 45m');
  await page.getByTestId(`day-time-${ids.a}`).click();
  await page.locator('.px-dy-times button:not(:disabled)').nth(4).click();
  await expect(page.getByTestId(`day-when-${ids.a}`)).toHaveText(/^\d{1,2}:\d\d/);
  await expect(page.locator(`.px-dy-hb[data-day-task="${ids.a}"]`)).toContainText('45m');

  // one at a time, and Escape shuts it
  await page.getByTestId(`title-${ids.b}`).click();
  await expect(open).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(`task-open-${ids.b}`)).toHaveCount(0);
  await synced(page);
  await page.reload();
  await page.getByTestId(`title-${ids.a}`).click({ timeout: 30_000 });
  await expect(page.getByTestId(`day-note-${ids.a}`)).toHaveValue('Only on iOS 17');

  // the rest is in its details card
  await page.getByTestId(`open-details-${ids.a}`).click();
  await expect(page.getByTestId('td-title')).toHaveValue('Fix the redirect');
});

test('an opened task folds from its empty space, not from its buttons, their edges or its fields', async ({ page }) => {
  await register(page, 'fold');
  const ids = await seed(page, { a: ['Fix the redirect', 60, 0], b: ['Another one', 30, 0] });
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  const open = page.getByTestId(`task-open-${ids.a}`);
  const box = async (testId: string) => (await page.getByTestId(testId).boundingBox())!;
  const openIt = async () => {
    await page.getByTestId(`title-${ids.a}`).click();
    await expect(open).toBeVisible();
    await settled(page);
  };
  const folded = () => expect(open).toHaveCount(0);

  await openIt();
  const takes = await box(`day-takes-${ids.a}`);
  // just past a button, and between two of them
  await page.mouse.click(takes.x + takes.width + 5, takes.y + takes.height / 2);
  await page.mouse.click(takes.x - 2, takes.y + takes.height / 2);
  // a menu that is open is all a press closes
  await page.getByTestId(`day-takes-${ids.a}`).click();
  await expect(page.getByTestId('task-duration-pop')).toBeVisible();
  await page.mouse.click(takes.x + takes.width + 120, takes.y + takes.height / 2);
  await expect(page.getByTestId('task-duration-pop')).toHaveCount(0);
  // a field is written in
  await page.getByTestId(`day-note-${ids.a}`).click();
  await page.keyboard.type('Only on iOS 17');
  await expect(open).toBeVisible();

  // the room between the buttons; what was being written is kept
  await page.mouse.click(takes.x + takes.width + 120, takes.y + takes.height / 2);
  await folded();
  await openIt();
  await expect(page.getByTestId(`day-note-${ids.a}`)).toHaveValue('Only on iOS 17');
  // beside the words of the note, and of the step to add: the field is no wider than they are
  for (const field of [`day-note-${ids.a}`, `step-add-${ids.a}`]) {
    const f = await box(field);
    await page.mouse.click(f.x + f.width + 60, f.y + f.height / 2);
    await folded();
    await openIt();
  }
  // the step's words still take the press
  const step = await box(`step-add-${ids.a}`);
  await page.mouse.click(step.x + 60, step.y + step.height / 2);
  await expect(page.getByTestId(`step-add-${ids.a}`)).toBeFocused();
  await expect(open).toBeVisible();
  if (process.env['SHOT_DIR']) await page.screenshot({ path: `${process.env['SHOT_DIR']}/myday-fold.png` });
});

test('now: the running task, its next step, Break and Done, and what is next', async ({ page }) => {
  await register(page, 'now');
  const [s1, s2] = [randomUUID(), randomUUID()];
  const ids = await seed(page, { a: ['Draft the email', 45, 0], b: ['Order samples', 15, 0] }, (id) => [
    cmd('step.add', { id: s1, task_id: id.a, title: 'Open with the link', sort_order: 'a0' }),
    cmd('step.add', { id: s2, task_id: id.a, title: 'Say what changes', sort_order: 'a1' }),
  ]);
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-idle')).toHaveText('Nothing running');
  await page.getByTestId(`clock-in-${ids.a}`).click();
  const now = page.getByTestId('run-banner');
  await expect(now).toContainText('Draft the email');
  await expect(now).toContainText('45m left of 45m');
  await expect(row(page, ids.a)).toHaveCount(0); // it has its own place
  await expect(page.getByTestId('running-timer')).toHaveCount(0); // and the top bar does not repeat it
  await expect(page.getByTestId('day-next')).toContainText('Order samples');
  await page.getByTestId(`run-step-${s1}`).click();
  await expect(page.getByTestId(`run-step-${s2}`)).toBeVisible();

  // its title opens its details
  await page.getByTestId(`run-open-${ids.a}`).click();
  await expect(page.getByTestId('td-title')).toHaveValue('Draft the email');
  await page.getByTestId('td-done').click();

  // on another screen the top bar has the timer
  await goto(page, 'tasks');
  await expect(page.getByTestId('running-timer')).toContainText('Draft the email');
  await goto(page, 'myday');
  await expect(page.getByTestId('running-timer')).toHaveCount(0);

  await page.getByTestId('run-break').click();
  await expect(page.getByTestId('myday-break')).toContainText('Then back to Draft the email');
  await expect(page.getByTestId(`clock-in-${ids.b}`)).toBeDisabled();
  await page.getByTestId('myday-break-resume').click();
  await expect(now).toContainText('Draft the email');

  // Done finishes the task and its session: nothing is left for the Review tab
  await page.getByTestId(`run-done-${ids.a}`).click();
  await expect(page.getByTestId('day-idle')).toBeVisible();
  await page.getByTestId('day-undo').click();
  await expect(now).toContainText('Draft the email'); // pressed by mistake: running again
  await page.getByTestId(`run-done-${ids.a}`).click();
  await expect(now).toHaveCount(0);
  await goto(page, 'review');
  await expect(page.getByTestId('review-empty')).toBeVisible({ timeout: 30_000 });
});

test('split focus: run two timers together, keep the ticked ones, clock out of one, then switch', async ({ page }) => {
  await register(page, 'split');
  const ids = await seed(page, { a: ['Alpha Task', 30, 0], b: ['Beta Task', 30, 0], c: ['Gamma Task', 30, 0] });
  await expect(row(page, ids.c)).toBeVisible({ timeout: 30_000 });
  const banners = page.getByTestId('run-banner');

  // the first timer asks nothing; the second offers to switch or split
  await page.getByTestId(`clock-in-${ids.a}`).click();
  await expect(banners).toHaveCount(1);
  await page.getByTestId(`clock-in-${ids.b}`).click();
  await expect(page.getByTestId(`clockin-keep-${ids.a}`)).toBeChecked(); // ticked = stays clocked in
  await page.getByTestId('clockin-split').click();
  await expect(banners).toHaveCount(2);
  await expect(banners.first()).toContainText('Beta Task'); // the one started last is in front
  await expect(banners.first()).toContainText('logging 1/2');

  // untick Alpha: the split keeps Beta only, and Alpha gets its review
  await page.getByTestId(`clock-in-${ids.c}`).click();
  await expect(page.getByTestId('clockin-split')).toHaveText('Split 3 ways');
  await page.getByTestId(`clockin-keep-${ids.a}`).uncheck();
  await expect(page.getByTestId('clockin-split')).toHaveText('Split 2 ways');
  await page.getByTestId('clockin-split').click();
  await page.getByTestId('review-save').click();
  await expect(banners).toHaveCount(2);
  await expect(banners.filter({ hasText: 'Alpha Task' })).toHaveCount(0);

  // each has its own Stop, with its own review
  await page.getByTestId(`run-clock-out-${ids.b}`).click();
  await page.getByTestId('review-save').click();
  await expect(banners).toHaveCount(1);
  await expect(banners).toContainText('Gamma Task');

  // nothing ticked: only the switch is left; it stops Gamma and starts Alpha
  await page.getByTestId(`clock-in-${ids.a}`).click();
  await page.getByTestId(`clockin-keep-${ids.c}`).uncheck();
  await expect(page.getByTestId('clockin-split')).toBeDisabled();
  await page.getByTestId('clockin-switch').click();
  await expect(page.getByTestId('review-cancel')).toHaveCount(0); // already stopped: nothing to cancel
  await page.getByTestId('review-save').click();
  await expect(banners).toHaveCount(1);
  await expect(banners).toContainText('Alpha Task');
});

test('the top bar’s timer menu lists every running timer, on top of the page, and opens a task', async ({ page }) => {
  await register(page, 'menu');
  const ids = await seed(page, { a: ['Alpha Task', 30, 0], b: ['Beta Task', 30, 0] });
  await expect(row(page, ids.b)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`clock-in-${ids.a}`).click();
  await expect(page.getByTestId('run-banner')).toHaveCount(1);
  await page.getByTestId(`clock-in-${ids.b}`).click();
  await page.getByTestId('clockin-split').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(2);

  await goto(page, 'tasks');
  await expect(page.getByTestId('activity-title')).toBeVisible(); // the screen is in (it loads lazily)
  await expect(page.getByTestId('timer-more')).toHaveText('+1');
  await expect(page.getByTestId('timer-menu-toggle')).toContainText('Alpha Task'); // the longest-running one leads
  await page.getByTestId('timer-menu-toggle').click();
  const menu = page.getByTestId('timer-menu');
  await expect(menu.getByRole('menuitem')).toHaveCount(2);
  await expect(page.getByTestId(`timer-menu-open-${ids.a}`)).toHaveAttribute('title', 'Alpha Task');
  // Tasks pins its own header there, which once covered it (toBeVisible alone can't tell)
  await expect
    .poll(() =>
      menu.evaluate((m) => {
        const r = m.getBoundingClientRect();
        return [0.25, 0.75].every((f) => m.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * f)));
      }),
    )
    .toBe(true);
  await page.getByTestId(`timer-menu-open-${ids.a}`).click();
  await expect(page.getByTestId('td-title')).toHaveValue('Alpha Task');
  await expect(menu).toHaveCount(0);
});

test('the keyboard: arrows pick, letters act, and a field keeps its letters', async ({ page }) => {
  await register(page, 'keys');
  const ids = await seed(page, { a: ['Alpha Task', 30, -1], b: ['Beta Task', 20, 0] });
  await expect(row(page, ids.b)).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('ArrowDown');
  await expect(row(page, ids.a)).toHaveClass(/px-dy-row--picked/);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('d');
  await expect(row(page, ids.b)).toHaveCount(0);
  await page.keyboard.press('n');
  await page.keyboard.type('dusting'); // the d is a letter here
  await expect(page.getByTestId('myday-capture-title')).toHaveValue('dusting');
  await expect(row(page, ids.a)).toBeVisible();
  await page.getByTestId('myday-capture-title').fill('');
  await page.keyboard.press('Escape');
  await page.getByTestId('day-keys').click();
  await page.getByTestId('day-key-down').click();
  await expect(row(page, ids.a)).toHaveClass(/px-dy-row--picked/);
});

test('a block wears its vision’s colour; the running one is blue', async ({ page }) => {
  await register(page, 'colour');
  const block = randomUUID();
  const ids = await seed(page, { a: ['Write the note', 30, 0], b: ['Order mulch', 30, 0] }, (id) => [cmd('block.create', { id: block, task_id: id.a, starts_at: inMin(60), ends_at: inMin(90) })]);
  await expect(page.getByTestId(`hour-${block}`)).toBeVisible({ timeout: 30_000 });
  expect(await page.getByTestId(`hour-${block}`).evaluate((el) => getComputedStyle(el).boxShadow)).toContain('rgb(220, 38, 38)');
  await page.getByTestId(`clock-in-${ids.b}`).click();
  await expect(page.locator('.px-dy-hb--run')).toHaveCSS('background-color', 'rgb(47, 107, 255)');
});

test('narrow, the hours go under the tasks and nothing runs off the side', async ({ page }) => {
  await openOnAllAvailable(page);
  await register(page, 'narrow');
  const ids = await seed(page, { a: ['A task with quite a long title that has to be cut short', 30, -3] });
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  for (const width of [1100, 860, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => page.locator('.px-dy').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const list = (await page.getByTestId('worklist').boundingBox())!;
    const hours = (await page.getByTestId('day-hours').boundingBox())!;
    if (width === 1100) expect(hours.x + hours.width).toBeLessThan(list.x);
    else await expect.poll(async () => (await page.getByTestId('day-hours').boundingBox())!.y).toBeGreaterThan(list.y);
  }
});
