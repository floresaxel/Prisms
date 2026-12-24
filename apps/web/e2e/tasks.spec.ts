/**
 * Tasks view DoD e2e (Playwright, web redesign W4/D6):
 *   - capture an activity → promote it into a project → it leaves the Inbox group
 *     and appears under that project's group (the tree-mirroring "By project" view);
 *   - a checklist step created on ANOTHER device syncs down and renders; a step
 *     added + toggled through the UI survives a reload (W3 task_steps round-trip).
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: Page, tag: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Tasks User');
  await page.getByTestId('email').fill(`e2e-tasks-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

/**
 * In an open task card, get the Details box on screen: it is either already there or
 * offered as a "+ Details" chip. Waits for whichever shows up — reading the box's count
 * the instant the card appears raced its first render in CI (count 0, then a 60 s wait
 * for a chip that never came because the box was there by then).
 */
async function showDetailsField(page: Page): Promise<void> {
  const details = page.getByTestId('td-details');
  const add = page.getByTestId('td-add-details');
  await expect(details.or(add).first()).toBeVisible();
  if (!(await details.isVisible())) await add.click();
}

test('an Inbox capture completes from the Inbox — as an unfocused task, or added to a project first', async ({ page }) => {
  await register(page, 'complete');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), q: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
        // a second project: completing Launch's only task auto-completes it, which takes it out of the pickers
        cmd('node.create', { id: ids.q, node_type: 'project', title: 'Offsite', sort_order: 'a1', parent_id: ids.r }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  for (const t of ['Water the plants', 'Draft the launch email', 'Book the venue']) {
    await page.getByTestId('activity-title').fill(t);
    await page.getByTestId('activity-add').click();
    await expect(page.getByTestId('inbox')).toContainText(t);
  }
  const rowId = async (title: string) =>
    ((await page.getByTestId('inbox').locator('li', { hasText: title }).getByRole('button', { name: 'Complete this capture' }).getAttribute('data-testid')) ?? '').replace('inbox-check-', '');

  // ── complete as an unfocused task: no project needed ──
  const plants = await rowId('Water the plants');
  await page.getByTestId(`inbox-check-${plants}`).click();
  await expect(page.getByTestId('inbox-complete-dialog')).toBeVisible();
  await page.getByTestId('inbox-complete-unfocused').click();
  await expect(page.getByTestId('inbox-complete-dialog')).toHaveCount(0);
  await expect(page.getByTestId('inbox')).not.toContainText('Water the plants');

  // ── add to a project and complete ──
  const email = await rowId('Draft the launch email');
  await page.getByTestId(`inbox-check-${email}`).click();
  // the picker starts empty, so the one button reads "Complete as unfocused task"…
  const target = page.getByTestId('inbox-complete-target');
  await expect(target).toBeEnabled({ timeout: 30_000 });
  await expect(target).toContainText('Assign project');
  await expect(page.getByTestId('inbox-complete-unfocused')).toBeVisible();
  await expect(page.getByTestId('inbox-complete-promote')).toHaveCount(0);
  await target.click();
  // the list is as wide as its field, the projects are rows in it, and "New project" stays at its foot
  const list = page.locator('.px-ppick-pop--rows');
  await expect(list.getByRole('option')).toHaveText(['Launch', 'Offsite']);
  await expect(list.getByTestId('inbox-complete-target-new-open')).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => Math.round((await list.boundingBox())!.width)).toBe(Math.round((await target.boundingBox())!.width));
  await page.getByTestId(`inbox-complete-target-opt-${ids.p}`).click();
  await expect(target).toHaveAttribute('data-value', ids.p);
  // …and becomes the blue "Assign & complete" once a project is picked
  await expect(page.getByTestId('inbox-complete-unfocused')).toHaveCount(0);
  await expect(page.getByTestId('inbox-complete-promote')).toHaveText('Assign & complete');
  // Escape on the open picker closes only the picker, not the dialog
  await target.click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inbox-complete-dialog')).toBeVisible();
  await page.getByTestId('inbox-complete-promote').click();
  await expect(page.getByTestId('inbox')).not.toContainText('Draft the launch email');

  // ── a project already picked in the row: the check assigns it and completes, no dialog ──
  const venue = await rowId('Book the venue');
  await page.getByTestId(`promote-target-${venue}`).click();
  await page.getByTestId(`promote-target-${venue}-opt-${ids.q}`).click();
  await expect(page.getByTestId(`promote-target-${venue}`)).toHaveAttribute('data-value', ids.q);
  await page.getByTestId(`inbox-check-${venue}`).click();
  await expect(page.getByTestId('inbox')).not.toContainText('Book the venue');
  await expect(page.getByTestId('inbox-complete-dialog')).toHaveCount(0);

  // ── all are done today; only the one without a project is marked unfocused ──
  await page.getByTestId('tasks-tab-bystatus').click();
  await expect(page.getByTestId(`done-${plants}`)).toContainText('unfocused');
  await expect(page.getByTestId(`done-${email}`)).toBeVisible();
  await expect(page.getByTestId(`done-${email}`).getByTestId('unfocused-tag')).toHaveCount(0);
  await expect(page.getByTestId(`done-${venue}`)).toBeVisible();
  await expect(page.getByTestId(`done-${venue}`).getByTestId('unfocused-tag')).toHaveCount(0);

  // …and the server kept every completion (survives a reload)
  await page.reload();
  await page.getByTestId('tasks-tab-bystatus').click();
  await expect(page.getByTestId(`done-${plants}`)).toContainText('unfocused', { timeout: 30_000 });
  await expect(page.getByTestId(`done-${email}`)).toBeVisible();
  await expect(page.getByTestId(`done-${venue}`)).toBeVisible();
  await expect(page.getByTestId('status-inbox')).not.toContainText('Water the plants');
});

test('the capture bar counts down to the title limit and greys out Capture past it', async ({ page }) => {
  await register(page, 'title-limit');
  await goto(page, 'tasks');
  const input = page.getByTestId('activity-title');
  const ring = page.getByTestId('activity-title-limit');
  const add = page.getByTestId('activity-add');

  await input.fill('x'.repeat(300));
  await expect(ring).toHaveCount(0); // quiet until 80% of the 500
  await input.fill('x'.repeat(420));
  await expect(ring).toHaveAttribute('data-state', 'ok');
  await input.fill('x'.repeat(490));
  await expect(ring).toHaveAttribute('data-state', 'warn');
  await expect(ring).toContainText('10');
  await expect(add).toBeEnabled();

  await input.fill('x'.repeat(503));
  await expect(ring).toHaveAttribute('data-state', 'over');
  await expect(ring).toContainText('-3');
  await expect(add).toBeDisabled();
  await input.press('Enter'); // Enter is refused too: the title stays put
  await expect(input).toHaveValue('x'.repeat(503));

  await input.fill('x'.repeat(500));
  await expect(add).toBeEnabled();
});

test('the capture bars list projects last clocked into first, on Tasks and My Day', async ({ page }) => {
  await register(page, 'recentprojects');
  const ids = { v: randomUUID(), r: randomUUID(), a: randomUUID(), b: randomUUID(), c: randomUUID(), tb: randomUUID(), tc: randomUUID() };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const [e1, e2] = [randomUUID(), randomUUID()];
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.a, node_type: 'project', title: 'Alpha', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.b, node_type: 'project', title: 'Bravo', sort_order: 'a1', parent_id: ids.r }),
        cmd('node.create', { id: ids.c, node_type: 'project', title: 'Charlie', sort_order: 'a2', parent_id: ids.r }),
        cmd('node.create', { id: ids.tb, node_type: 'task', title: 'Bravo work', sort_order: 'a0', parent_id: ids.b }),
        cmd('node.create', { id: ids.tc, node_type: 'task', title: 'Charlie work', sort_order: 'a0', parent_id: ids.c }),
        // Bravo two hours ago, Charlie an hour ago: Charlie is the last clocked into
        cmd('timer.clock_in', { entry_id: e1, task_id: ids.tb, started_at: ago(120) }),
        cmd('timer.clock_out', { entry_id: e1, ended_at: ago(90) }),
        cmd('timer.clock_in', { entry_id: e2, task_id: ids.tc, started_at: ago(60) }),
        cmd('timer.clock_out', { entry_id: e2, ended_at: ago(30) }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  const order = ['Charlie', 'Bravo', 'Alpha'];
  for (const [screen, testId] of [['tasks', 'capture-project'], ['myday', 'myday-capture-project']] as const) {
    await goto(page, screen);
    await page.getByTestId(testId).click();
    const opts = page.locator(`[data-testid^="${testId}-opt-"]:not([data-testid$="-opt-none"])`);
    await expect(opts).toHaveText(order, { timeout: 30_000 });
    await page.keyboard.press('Escape');
  }
});

test('the capture bar can preselect a project; it sticks until you leave Tasks', async ({ page }) => {
  await register(page, 'preselect');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const pick = page.getByTestId('capture-project');
  // the capture picker is a bubble picker: open it and click a choice
  const choose = async (id: string) => {
    await pick.click();
    await page.getByTestId(`capture-project-opt-${id === '' ? 'none' : id}`).click();
  };
  await expect(pick).toHaveAttribute('data-value', ''); // Inbox by default
  await expect(pick).toContainText('Unassigned — assign later');
  await pick.click();
  await expect(page.getByTestId(`capture-project-opt-${ids.p}`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`capture-project-opt-${ids.p}`).click();
  await expect(pick).toContainText('Launch');

  // two captures in a row: both go into the project, and the choice is still there
  for (const t of ['Book the venue', 'Order the banners']) {
    await page.getByTestId('activity-title').fill(t);
    await page.getByTestId('activity-add').click();
    await expect(page.getByTestId(`project-group-${ids.p}`)).toContainText(t);
  }
  await expect(pick).toHaveAttribute('data-value', ids.p);
  await expect(page.getByTestId('inbox')).not.toContainText('Book the venue');

  // other Tasks tabs keep it
  await page.getByTestId('tasks-tab-bystatus').click();
  await expect(pick).toHaveAttribute('data-value', ids.p);

  // back to Inbox: captures wait there again
  await choose('');
  await page.getByTestId('activity-title').fill('Stray thought');
  await page.getByTestId('activity-add').click();
  await expect(page.getByTestId('status-inbox')).toContainText('Stray thought');

  // leave Tasks and return: reset to Inbox
  await choose(ids.p);
  await goto(page, 'myday');
  await goto(page, 'tasks');
  await expect(page.getByTestId('capture-project')).toHaveAttribute('data-value', '');
});

test('every project picker can mint a project on the spot, and selects it', async ({ page }) => {
  await register(page, 'newproject');
  const ids = { v: randomUUID(), r: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const pick = page.getByTestId('capture-project');

  // the capture bar: "+ New project" is offered even with no project yet; the new
  // one becomes the capture target (one roadmap → no roadmap choice is asked)
  await expect(pick).toBeEnabled({ timeout: 30_000 });
  await pick.click();
  await expect(page.getByTestId('capture-project-new-open')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('capture-project-new-open').click();
  await expect(page.getByTestId('capture-project-new-create')).toBeDisabled();
  await page.getByTestId('capture-project-new-name').fill('Brand refresh');
  await page.getByTestId('capture-project-new-name').press('Enter');
  await expect(pick).toContainText('Brand refresh');

  // an Inbox row and the complete dialog offer it too, and can add another
  await pick.click();
  await page.getByTestId('capture-project-opt-none').click();
  await page.getByTestId('activity-title').fill('Pick a typeface');
  await page.getByTestId('activity-add').click();
  const row = page.getByTestId('inbox').locator('li', { hasText: 'Pick a typeface' });
  const rowPick = row.getByTestId(/^promote-target-/);
  await rowPick.click();
  await expect(page.getByRole('option', { name: 'Brand refresh' })).toBeVisible();
  await page.getByTestId(/^promote-target-.*-new-open$/).click();
  await page.getByTestId(/^promote-target-.*-new-name$/).fill('Website');
  await page.getByTestId(/^promote-target-.*-new-create$/).click();
  await expect(rowPick).toContainText('Website');
  await expect(row.getByRole('button', { name: 'Assign', exact: true })).toBeEnabled();

  // (a row with a project picked completes straight away, so open the dialog from a fresh one)
  await page.getByTestId('activity-title').fill('Choose the colours');
  await page.getByTestId('activity-add').click();
  await page.getByTestId('inbox').locator('li', { hasText: 'Choose the colours' }).getByTestId(/^inbox-check-/).click();
  const target = page.getByTestId('inbox-complete-target');
  await target.click();
  await page.getByTestId('inbox-complete-target-new-open').click();
  await page.getByTestId('inbox-complete-target-new-name').fill('Launch plan');
  await page.getByTestId('inbox-complete-target-new-create').click();
  await expect(target).toContainText('Launch plan');
  await expect(page.getByTestId('inbox-complete-promote')).toBeEnabled();
});

test('a task with details shows a notebook icon right after its title, in every list', async ({ page }) => {
  await register(page, 'notebook');
  await goto(page, 'tasks');
  await page.getByTestId('activity-title').fill('Plan the offsite');
  await page.getByTestId('activity-add').click();
  const row = page.getByTestId('inbox').locator('li', { hasText: 'Plan the offsite' });
  await expect(row).toBeVisible();
  const title = row.getByTestId(/^title-/);
  const mark = row.getByTestId(/^has-details-/);
  await expect(mark).toHaveCount(0); // no details yet, no icon

  // write some details in the card (click the empty part of the title line: it opens the card)
  const line = await row.locator('.px-t-title').boundingBox();
  await row.locator('.px-t-title').click({ position: { x: line!.width - 8, y: line!.height / 2 } });
  await expect(page.getByTestId('td-dialog')).toBeVisible();
  await showDetailsField(page);
  await page.getByTestId('td-details').fill('Venue shortlist and budget.');
  await page.getByTestId('td-details').blur();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('td-dialog')).toHaveCount(0);

  // the icon follows the title on the same line, ahead of the project picker
  await expect(mark).toHaveCount(1);
  const [t, m, p] = await Promise.all([title.boundingBox(), mark.boundingBox(), row.getByTestId(/^promote-target-/).boundingBox()]);
  expect(m!.x).toBeGreaterThanOrEqual(t!.x + t!.width - 1);
  expect(m!.x + m!.width).toBeLessThanOrEqual(p!.x + 1);
  expect(Math.abs(m!.y + m!.height / 2 - (t!.y + t!.height / 2))).toBeLessThan(t!.height);

  // …and on the other tab
  await page.getByTestId('tasks-tab-bystatus').click();
  await expect(page.getByTestId('status-inbox').getByTestId(/^has-details-/)).toHaveCount(1);
});

test('the notebook icon stays to the right of a title that wraps onto several lines', async ({ page }) => {
  await register(page, 'notebookwrap');
  await goto(page, 'tasks');
  const long =
    'Prepare the full quarterly offsite agenda, book the venue and the catering, confirm travel for every attendee, ' +
    'and circulate the pre-read packet to the whole leadership team well before the first session starts';
  await page.getByTestId('activity-title').fill(long);
  await page.getByTestId('activity-add').click();
  const row = page.getByTestId('inbox').locator('li', { hasText: 'Prepare the full quarterly offsite agenda' });
  await expect(row).toBeVisible();

  // open the card from the keyboard (a long title leaves no empty spot to click) and add details
  await row.focus();
  await row.press('Enter');
  await expect(page.getByTestId('td-dialog')).toBeVisible();
  await showDetailsField(page);
  await page.getByTestId('td-details').fill('Everything the offsite needs.');
  await page.getByTestId('td-details').blur();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('td-dialog')).toHaveCount(0);

  const title = row.getByTestId(/^title-/);
  const mark = row.getByTestId(/^has-details-/);
  await expect(mark).toHaveCount(1);
  const [t, m] = await Promise.all([title.boundingBox(), mark.boundingBox()]);
  // the title really did wrap (taller than one 13px line), and the mark sits to its right, on its height
  expect(t!.height).toBeGreaterThan(30);
  expect(m!.x).toBeGreaterThanOrEqual(t!.x + t!.width - 1);
  expect(m!.y).toBeGreaterThanOrEqual(t!.y - 1);
  expect(m!.y + m!.height).toBeLessThanOrEqual(t!.y + t!.height + 1);
});

test('the Inbox × asks before deleting — Keep and Escape leave the item, Delete removes it', async ({ page }) => {
  await register(page, 'delete');
  await goto(page, 'tasks');
  for (const t of ['Keep me', 'Drop me']) {
    await page.getByTestId('activity-title').fill(t);
    await page.getByTestId('activity-add').click();
    await expect(page.getByTestId('inbox')).toContainText(t);
  }
  const row = (t: string) => page.getByTestId('inbox').locator('li', { hasText: t });

  // the question opens right beside the ×; nothing is deleted yet
  await row('Drop me').getByRole('button', { name: 'delete' }).click();
  await expect(page.getByTestId('inbox-delete-confirm')).toBeVisible();
  await expect(page.getByTestId('inbox')).toContainText('Drop me');

  // Escape and Keep both dismiss it
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inbox-delete-confirm')).toHaveCount(0);
  await row('Drop me').getByRole('button', { name: 'delete' }).click();
  await page.getByTestId('inbox-delete-confirm').getByRole('button', { name: 'Keep' }).click();
  await expect(page.getByTestId('inbox-delete-confirm')).toHaveCount(0);
  await expect(page.getByTestId('inbox')).toContainText('Drop me');

  // Delete removes only that item
  await row('Drop me').getByRole('button', { name: 'delete' }).click();
  await page.getByTestId('inbox-delete-yes').click();
  await expect(page.getByTestId('inbox')).not.toContainText('Drop me');
  await expect(page.getByTestId('inbox')).toContainText('Keep me');
});

test('By date: Open is the default; All lists everything newest first (deleted too, with Restore); Open checks off; pins hold through a reload', async ({ page }) => {
  await register(page, 'bydate');
  await goto(page, 'tasks');
  for (const t of ['First made', 'Second made', 'Third made', 'Fourth made']) {
    await page.getByTestId('activity-title').fill(t);
    await page.getByTestId('activity-add').click();
    await expect(page.getByTestId('inbox')).toContainText(t);
  }
  await page.getByTestId('tasks-tab-bydate').click();
  const list = page.getByTestId('bydate-list');
  // a row that leaves (deleted, checked off, swapped for its "deleted" form) keeps an
  // inert ghost copy while it collapses (row-exit.ts): look only at the live rows
  const live = 'li:not(.px-row-ghost)';
  const titles = () => list.locator(`${live} .px-t-title`);
  const row = (t: string) => list.locator(live, { hasText: t });
  // Open tasks is the default, and sits left of All tasks
  await expect(page.getByTestId('bydate')).toHaveAttribute('data-mode', 'open');
  await expect(page.getByTestId('bydate').getByRole('radio')).toHaveText(['Open tasks', 'All tasks']);
  await page.getByTestId('bydate-mode-all').click();
  await expect(page.getByTestId('bydate')).toHaveAttribute('data-mode', 'all');
  await expect(titles()).toHaveText(['Fourth made', 'Third made', 'Second made', 'First made']);

  // pin the oldest: it moves to the top, and stays there after a reload
  await row('First made').getByRole('button', { name: 'Pin to top' }).click();
  await expect(titles()).toHaveText(['First made', 'Fourth made', 'Third made', 'Second made']);
  await page.reload();
  await goto(page, 'tasks');
  await page.getByTestId('tasks-tab-bydate').click();
  await expect(titles()).toHaveText(['First made', 'Fourth made', 'Third made', 'Second made']);

  // delete asks first; in All the task stays listed as deleted, with Restore
  await row('Second made').getByRole('button', { name: 'delete' }).click();
  await page.getByTestId('inbox-delete-yes').click();
  await expect(row('Second made')).toContainText('deleted');
  await expect(row('Second made').getByRole('button', { name: 'Restore' })).toBeVisible();

  // Open: no deleted, no done; checking one off takes it out of Open but keeps it in All
  await page.getByTestId('bydate-mode-open').click();
  await expect(page.getByTestId('bydate')).toHaveAttribute('data-mode', 'open');
  await expect(titles()).toHaveText(['First made', 'Fourth made', 'Third made']);
  await row('Third made').getByRole('button', { name: 'Complete this capture' }).click();
  await page.getByTestId('inbox-complete-unfocused').click();
  await expect(titles()).toHaveText(['First made', 'Fourth made']);
  await page.getByTestId('bydate-mode-all').click();
  await expect(row('Third made')).toContainText('done');

  // the mode is remembered
  await page.getByTestId('bydate-mode-open').click();
  await goto(page, 'myday');
  await goto(page, 'tasks');
  await page.getByTestId('tasks-tab-bydate').click();
  await expect(page.getByTestId('bydate')).toHaveAttribute('data-mode', 'open');
});

test('capture → promote lands the task under its project group; the Inbox group clears', async ({ page }) => {
  await register(page, 'promote');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  await page.getByTestId('activity-title').fill('Sharpen the gouges');
  await page.getByTestId('activity-add').click();
  const inboxRow = page.getByTestId('inbox').locator('li', { hasText: 'Sharpen the gouges' });
  await expect(inboxRow).toBeVisible();

  // the picker starts empty ("Assign project"); wait for the seeded project to
  // sync so it is a promote target, choose it, then promote
  const picker = inboxRow.getByTestId(/^promote-target-/);
  await expect(picker).toBeEnabled({ timeout: 30_000 });
  await expect(picker).toContainText('Assign project');
  await expect(inboxRow.getByRole('button', { name: 'Assign', exact: true })).toBeDisabled();
  await picker.click();
  // (the picker's own bubbles — the capture bar's project <select> has a "Launch" option too)
  await page.locator('.px-ppick-opt', { hasText: 'Launch' }).click();
  await expect(picker).toContainText('Launch');
  await inboxRow.getByRole('button', { name: 'Assign', exact: true }).click();

  // it leaves the Inbox group and now lives under the "Launch" project group
  await expect(page.getByTestId('inbox')).not.toContainText('Sharpen the gouges');
  await expect(page.getByTestId(`project-group-${ids.p}`)).toContainText('Sharpen the gouges');
});

test('substeps: a synced step renders, and a UI-added + toggled step survives reload (W3/D4)', async ({ page }) => {
  await register(page, 'steps');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), task: randomUUID(), seededStep: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Build', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.task, node_type: 'task', title: 'Lay the drip lines', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 120 }),
        // a step created on "another device" → proves cross-client down-sync
        cmd('step.add', { id: ids.seededStep, task_id: ids.task, title: 'Measure the runs', sort_order: 'a0' }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  await expect(page.getByTestId(`task-row-${ids.task}`)).toBeVisible({ timeout: 30_000 });
  // the seeded step is counted on the expander (down-sync)
  const toggle = page.getByTestId(`steps-toggle-${ids.task}`);
  await expect(toggle).toContainText('1 step', { timeout: 30_000 });

  await toggle.click();
  const panel = page.getByTestId(`substeps-${ids.task}`);
  await expect(panel.getByText('Measure the runs')).toBeVisible();

  // add a step through the UI (Enter to save)
  await page.getByTestId(`step-add-${ids.task}`).fill('Cut tubing to length');
  await page.getByTestId(`step-add-${ids.task}`).press('Enter');
  await expect(panel.getByText('Cut tubing to length')).toBeVisible();

  // toggle the new step done
  const added = panel.locator('.px-sstep', { hasText: 'Cut tubing to length' });
  await added.getByRole('button', { name: 'toggle step' }).click();
  await expect(added).toHaveClass(/px-sstep--done/);

  // click a step's text → rename it in place (Enter saves)
  await panel.getByTestId(`step-title-${ids.seededStep}`).click();
  const editor = panel.getByTestId(`step-rename-input-${ids.seededStep}`);
  await editor.fill('Measure the runs twice');
  await editor.press('Enter');
  await expect(panel.getByText('Measure the runs twice')).toBeVisible();

  // reload → both steps survive, the toggled one is still done
  await page.reload();
  await goto(page, 'tasks');
  await page.getByTestId(`steps-toggle-${ids.task}`).click();
  const panel2 = page.getByTestId(`substeps-${ids.task}`);
  await expect(panel2.getByText('Measure the runs twice')).toBeVisible({ timeout: 30_000 });
  await expect(panel2.locator('.px-sstep', { hasText: 'Cut tubing to length' })).toHaveClass(/px-sstep--done/);

  // the small x on a step deletes it without opening the task
  await panel2.getByTestId(`step-delete-${ids.seededStep}`).click({ force: true });
  await expect(panel2.getByText('Measure the runs twice')).toHaveCount(0);
  await expect(panel2.getByText('Cut tubing to length')).toBeVisible();
});

test('Closed › Completed lists finished tasks (the tick reopens); Closed › Recently deleted restores a task with its steps', async ({ page }) => {
  await register(page, 'archive');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), done: randomUUID(), doomed: randomUUID(), step: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Garden', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.done, node_type: 'task', title: 'Order mulch', sort_order: 'a0', parent_id: ids.p }),
        cmd('node.create', { id: ids.doomed, node_type: 'task', title: 'Lay the drip lines', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 60 }),
        cmd('step.add', { id: ids.step, task_id: ids.doomed, title: 'Measure the runs', sort_order: 'a0' }),
        cmd('node.check_off', { id: ids.done, completed_at: new Date().toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  await expect(page.getByTestId(`task-row-${ids.doomed}`)).toBeVisible({ timeout: 30_000 });

  // ── Closed › Completed: the finished task, under Today, with its project; the tick reopens it ──
  await page.getByTestId('tasks-tab-closed').click();
  await page.getByTestId('closed-view-completed').click();
  const done = page.getByTestId(`completed-${ids.done}`);
  await expect(done).toBeVisible({ timeout: 30_000 });
  await expect(done).toContainText('Garden');
  await expect(page.getByTestId('completed-list')).toContainText('Today');
  await page.getByTestId(`reopen-${ids.done}`).click();
  await expect(done).toHaveCount(0);

  // ── delete a task from its card… ──
  await page.getByTestId('tasks-tab-byproject').click();
  await page.getByTestId(`task-row-${ids.doomed}`).locator('.px-t-meta').click();
  await page.getByTestId('td-delete').click();
  await page.getByTestId('td-delete-confirm').click();
  await expect(page.getByTestId(`task-row-${ids.doomed}`)).toHaveCount(0);

  // ── …it waits in Closed › Recently deleted; Restore brings it back with its step ──
  await page.getByTestId('tasks-tab-closed').click();
  await page.getByTestId('closed-view-deleted').click();
  const gone = page.getByTestId(`deleted-${ids.doomed}`);
  await expect(gone).toBeVisible({ timeout: 30_000 });
  await expect(gone).toContainText('Garden');
  await page.getByTestId(`restore-${ids.doomed}`).click();
  await expect(gone).toHaveCount(0, { timeout: 30_000 });

  await page.getByTestId('tasks-tab-byproject').click();
  await expect(page.getByTestId(`task-row-${ids.doomed}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`steps-toggle-${ids.doomed}`)).toHaveText('1 step', { timeout: 30_000 });

  // ── and the server kept it: still there after a reload ──
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
  await page.reload();
  await goto(page, 'tasks');
  await expect(page.getByTestId(`task-row-${ids.doomed}`)).toBeVisible({ timeout: 30_000 });
});

test('a project group’s pentagon wears the colour of its vision', async ({ page }) => {
  await register(page, 'vcolour');
  const ids = { v1: randomUUID(), r1: randomUUID(), p1: randomUUID(), t1: randomUUID(), v2: randomUUID(), r2: randomUUID(), p2: randomUUID(), t2: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v1, node_type: 'vision', title: 'Work', sort_order: 'a0', attributes: { color: 'red' } }),
        cmd('node.create', { id: ids.r1, node_type: 'roadmap', title: 'Plan A', sort_order: 'a0', parent_id: ids.v1 }),
        cmd('node.create', { id: ids.p1, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r1 }),
        cmd('node.create', { id: ids.t1, node_type: 'task', title: 'Write the note', sort_order: 'a0', parent_id: ids.p1 }),
        cmd('node.create', { id: ids.v2, node_type: 'vision', title: 'Home', sort_order: 'a1', attributes: { color: 'teal' } }),
        cmd('node.create', { id: ids.r2, node_type: 'roadmap', title: 'Plan B', sort_order: 'a0', parent_id: ids.v2 }),
        cmd('node.create', { id: ids.p2, node_type: 'project', title: 'Garden', sort_order: 'a0', parent_id: ids.r2 }),
        cmd('node.create', { id: ids.t2, node_type: 'task', title: 'Order mulch', sort_order: 'a0', parent_id: ids.p2 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  await expect(page.getByTestId(`task-row-${ids.t2}`)).toBeVisible({ timeout: 30_000 });
  const bg = (testId: string) => page.getByTestId(testId).evaluate((el) => getComputedStyle(el).fill);
  // #dc2626 (red) and #0d9488 (teal), as the browser reports them
  expect(await bg(`project-dot-${ids.p1}`)).toBe('rgb(220, 38, 38)');
  expect(await bg(`project-dot-${ids.p2}`)).toBe('rgb(13, 148, 136)');
});

test('a project pentagon’s outline thickens with the project’s completion', async ({ page }) => {
  await register(page, 'pcomplete');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: [randomUUID(), randomUUID(), randomUUID(), randomUUID()] };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
        ...ids.t.map((id, i) => cmd('node.create', { id, node_type: 'task', title: `Task ${i}`, sort_order: `a${i}`, parent_id: ids.p })),
        cmd('node.check_off', { id: ids.t[0], completed_at: new Date().toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const dot = page.getByTestId(`project-dot-${ids.p}`);
  // one of four equal tasks done: a quarter of the way from a thin line to solid
  await expect(dot).toHaveAttribute('data-completion', '25', { timeout: 30_000 });
  const rings = () => dot.locator('path').evaluate((el) => (el.getAttribute('d') ?? '').split('M').filter(Boolean).length);
  expect(await rings()).toBe(2); // still an outline (outer + inner edge)

  // the inner ring's top vertex (`M0 -y…`): its distance from the centre is the hole's size
  const innerTop = () => dot.locator('path').evaluate((el) => Number(/^\S+ (-?[\d.]+)/.exec((el.getAttribute('d') ?? '').split('M')[2] ?? '')?.[1]));
  const at25 = await innerTop();

  // a second task done (on another device): the line thickens, the hole shrinks
  const res = await page.request.post('/sync/upload', {
    data: { device_id: 'e2e-seed', commands: [cmd('node.check_off', { id: ids.t[1], completed_at: new Date().toISOString() })] },
  });
  expect(res.ok()).toBeTruthy();
  await expect(dot).toHaveAttribute('data-completion', '50', { timeout: 30_000 });
  expect(Math.abs(await innerTop())).toBeLessThan(Math.abs(at25));

  // the Roadmap's project pentagon follows the same rule: half done, the same band
  const onTasks = await dot.locator('path').getAttribute('d');
  await goto(page, 'roadmap');
  const door = page.getByTestId(`rf-card-${ids.p}`).locator('.px-rf-door');
  await expect(door).toHaveAttribute('data-completion', '50', { timeout: 30_000 });
  expect(await door.locator('.px-rf-band').getAttribute('d')).toBe(onTasks);
});

test('a project heading folds its tasks away, and the fold survives a reload', async ({ page }) => {
  await register(page, 'fold');
  const ids = { v: randomUUID(), r: randomUUID(), p1: randomUUID(), p2: randomUUID(), a: randomUUID(), b: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p1, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.p2, node_type: 'project', title: 'Garden', sort_order: 'a1', parent_id: ids.r }),
        cmd('node.create', { id: ids.a, node_type: 'task', title: 'Write the note', sort_order: 'a0', parent_id: ids.p1 }),
        cmd('node.create', { id: ids.b, node_type: 'task', title: 'Order mulch', sort_order: 'a0', parent_id: ids.p2 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const launch = page.getByTestId(`project-toggle-${ids.p1}`);
  await expect(page.getByTestId(`task-row-${ids.a}`)).toBeVisible({ timeout: 30_000 });
  await expect(launch).toHaveAttribute('aria-expanded', 'true'); // open by default

  // fold Launch: its task goes, the heading and its count stay, Garden is untouched
  await launch.click();
  await expect(launch).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId(`task-row-${ids.a}`)).toBeHidden();
  await expect(launch).toContainText('Launch');
  await expect(launch).toContainText('1');
  await expect(page.getByTestId(`task-row-${ids.b}`)).toBeVisible();

  // a reload keeps it folded
  await page.reload();
  await goto(page, 'tasks');
  await expect(page.getByTestId(`task-row-${ids.b}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`project-toggle-${ids.p1}`)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId(`task-row-${ids.a}`)).toBeHidden();

  // capturing into the folded project opens it, so the new task is not lost from view
  await page.getByTestId('capture-project').click();
  await page.getByTestId(`capture-project-opt-${ids.p1}`).click();
  await page.getByTestId('activity-title').fill('Book the venue');
  await page.getByTestId('activity-add').click();
  await expect(page.getByTestId(`project-toggle-${ids.p1}`)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId(`project-group-${ids.p1}`).getByText('Book the venue')).toBeVisible();

  // unfold works by click too
  await page.getByTestId(`project-toggle-${ids.p2}`).click();
  await expect(page.getByTestId(`task-row-${ids.b}`)).toBeHidden();
  await page.getByTestId(`project-toggle-${ids.p2}`).click();
  await expect(page.getByTestId(`task-row-${ids.b}`)).toBeVisible();
});

test('an Unassigned task: pick a project, Assign takes focus, Enter assigns it', async ({ page }) => {
  await register(page, 'assignfocus');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), a: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.a, node_type: 'activity', title: 'Call the plumber', sort_order: 'a0' }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const row = page.getByTestId('inbox').locator('li', { hasText: 'Call the plumber' });
  await expect(row).toBeVisible({ timeout: 30_000 });
  const picker = row.getByTestId(/^promote-target-/);
  const assign = row.getByRole('button', { name: 'Assign', exact: true });
  await expect(picker).toBeEnabled({ timeout: 30_000 });
  await expect(assign).toBeDisabled();

  // choose a project: focus moves on to Assign (enabled by the choice)
  await picker.click();
  await page.getByTestId(`promote-target-${await picker.getAttribute('data-testid').then((t) => t!.replace('promote-target-', ''))}-opt-${ids.p}`).click();
  await expect(assign).toBeEnabled();
  await expect(assign).toBeFocused();

  // Enter assigns: the task leaves Unassigned and appears under its project
  await page.keyboard.press('Enter');
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId(`project-group-${ids.p}`)).toContainText('Call the plumber');
});

test('a half-typed capture is still there after switching to another page and back', async ({ page }) => {
  await register(page, 'draft');

  // Tasks capture bar
  await goto(page, 'tasks');
  await page.getByTestId('activity-title').fill('Call the plumber');
  await goto(page, 'agenda');
  await goto(page, 'tasks');
  await expect(page.getByTestId('activity-title')).toHaveValue('Call the plumber');

  // My Day capture bar is its own field
  await goto(page, 'myday');
  await expect(page.getByTestId('myday-capture-title')).toHaveValue('');
  await page.getByTestId('myday-capture-title').fill('Water the ficus');
  await goto(page, 'tasks');
  await goto(page, 'myday');
  await expect(page.getByTestId('myday-capture-title')).toHaveValue('Water the ficus');

  // capturing it empties the field for good
  await page.getByTestId('myday-capture-add').click();
  await goto(page, 'tasks');
  await goto(page, 'myday');
  await expect(page.getByTestId('myday-capture-title')).toHaveValue('');
});

test('the capture bar: picking where a capture goes moves focus on, so Enter captures', async ({ page }) => {
  await register(page, 'capturefocus');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const titleField = page.getByTestId('activity-title');
  const pick = page.getByTestId('capture-project');
  const group = page.getByTestId(`project-group-${ids.p}`);
  await pick.click();
  await expect(page.getByTestId(`capture-project-opt-${ids.p}`)).toBeVisible({ timeout: 30_000 });

  // ── title typed first: the pick hands focus to Capture, Enter captures into the project ──
  await page.keyboard.press('Escape');
  await titleField.fill('Write the note');
  await pick.click();
  await page.getByTestId(`capture-project-opt-${ids.p}`).click();
  await expect(page.getByTestId('activity-add')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(titleField).toHaveValue('');
  await expect(group).toContainText('Write the note');

  // ── nothing typed yet: the pick hands focus back to the title, type + Enter captures ──
  await pick.click();
  await page.getByTestId(`capture-project-opt-${ids.p}`).click();
  await expect(titleField).toBeFocused();
  await page.keyboard.type('Book the venue');
  await page.keyboard.press('Enter');
  await expect(group).toContainText('Book the venue');
});

test('every list on Tasks shows an open item’s due date, in red once it is past', async ({ page }) => {
  await register(page, 'pastdue');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), late: randomUUID(), ahead: randomUUID(), first: randomUUID(), held: randomUUID(), done: randomUUID(), capture: randomUUID() };
  // dates far from any "today", so the day-reset hour cannot move them
  const task = (id: string, title: string, sort: string, due: string | null) =>
    cmd('node.create', { id, node_type: 'task', title, sort_order: sort, parent_id: ids.p, ...(due ? { due_date: due } : {}) });
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
        task(ids.late, 'Late task', 'a0', '2020-01-02'),
        task(ids.ahead, 'Future task', 'a1', '2099-01-02'),
        task(ids.first, 'Goes first', 'a2', null),
        task(ids.held, 'Held up and late', 'a3', '2020-01-03'),
        task(ids.done, 'Finished long ago', 'a4', '2020-01-05'),
        cmd('edge.create', { id: randomUUID(), predecessor_id: ids.first, successor_id: ids.held, edge_type: 'FS', lag_minutes: 0 }),
        cmd('node.create', { id: ids.capture, node_type: 'activity', title: 'Late capture', sort_order: 'a0', due_date: '2020-01-04' }),
        cmd('node.check_off', { id: ids.done, completed_at: new Date().toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const past = /px-due--past/;
  const due = (row: ReturnType<Page['locator']>) => row.getByTestId('due-date');
  const inList = (testId: string, title: string) => page.getByTestId(testId).locator('li', { hasText: title });

  // ── By project: the project's rows and Unassigned ──
  await expect(due(page.getByTestId(`task-row-${ids.late}`))).toHaveClass(past, { timeout: 30_000 });
  await expect(due(page.getByTestId(`task-row-${ids.held}`))).toHaveClass(past);
  await expect(due(page.getByTestId(`task-row-${ids.ahead}`))).not.toHaveClass(past);
  await expect(due(inList('inbox', 'Late capture'))).toHaveClass(past);

  // ── By status: Available, Blocked and Unassigned ──
  await page.getByTestId('tasks-tab-bystatus').click();
  await expect(due(inList('status-available', 'Late task'))).toHaveClass(past);
  await expect(due(inList('status-available', 'Future task'))).not.toHaveClass(past);
  await expect(due(inList('status-blocked', 'Held up and late'))).toHaveClass(past);
  await expect(due(inList('status-inbox', 'Late capture'))).toHaveClass(past);

  // ── By date › All: open items turn red, a finished one never does ──
  await page.getByTestId('tasks-tab-bydate').click();
  await page.getByTestId('bydate-mode-all').click();
  await expect(due(page.getByTestId(`bydate-${ids.late}`))).toHaveClass(past);
  await expect(due(page.getByTestId(`bydate-${ids.capture}`))).toHaveClass(past);
  await expect(due(page.getByTestId(`bydate-${ids.ahead}`))).not.toHaveClass(past);
  await expect(due(page.getByTestId(`bydate-${ids.done}`))).not.toHaveClass(past);

  // ── By date › Open: the same open items, red; the finished one isn't listed ──
  await page.getByTestId('bydate-mode-open').click();
  await expect(due(page.getByTestId(`bydate-${ids.late}`))).toHaveClass(past);
  await expect(due(page.getByTestId(`bydate-${ids.held}`))).toHaveClass(past);
  await expect(page.getByTestId(`bydate-${ids.done}`)).toHaveCount(0);
});