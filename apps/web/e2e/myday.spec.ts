/**
 * My Day DoD e2e (Playwright, web redesign W2/D5):
 *   - All Available lists the newest task first — not by parent-project priority
 *     (the older task's project has the higher priority, and still ranks second),
 *     and a row still shows its project's priority;
 *   - a client-side project filter chip scopes the list to one project;
 *   - the "Done today" section is collapsed by default and expands on click.
 *
 * Requires the live stack (see playwright.config.ts). The order itself is
 * unit-tested in test/myday-lists.test.ts; this proves the My Day wiring.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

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
  await page.locator('input[autocomplete="name"]').fill('My Day User');
  await page.getByTestId('email').fill(`e2e-myday-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

test('My Day: newest first, project filter, and the collapsed Done-today section', async ({ page }) => {
  await register(page, 'compose');
  const ids = {
    v: randomUUID(), r: randomUUID(),
    pHigh: randomUUID(), pLow: randomUUID(),
    board: randomUUID(), crit: randomUUID(),
    tHigh: randomUUID(), tLow: randomUUID(), tDone: randomUUID(),
  };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        // Zebra scores high, Apple scores low → Zebra has the higher priority, but
        // its task is the older one, so it lists second (newest first).
        cmd('node.create', { id: ids.pHigh, node_type: 'project', title: 'Zebra Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.pLow, node_type: 'project', title: 'Apple Project', sort_order: 'a1', parent_id: ids.r }),
        cmd('board.create', { id: ids.board, title: 'Priorities' }),
        cmd('criterion.create', { id: ids.crit, board_id: ids.board, label: 'Impact', weight: 5 }),
        cmd('score.set', { id: randomUUID(), criterion_id: ids.crit, project_id: ids.pHigh, score: 10 }),
        cmd('score.set', { id: randomUUID(), criterion_id: ids.crit, project_id: ids.pLow, score: 0 }),
        // one available task under each project (no due date, no blocker): Zebra's here,
        // Apple's in a later upload, so it is plainly the newer one
        cmd('node.create', { id: ids.tHigh, node_type: 'task', title: 'Zebra Task', sort_order: 'a0', parent_id: ids.pHigh, estimate_minutes: 30 }),
        // a task completed today → the "Done today" section
        cmd('node.create', { id: ids.tDone, node_type: 'task', title: 'Finished Task', sort_order: 'a1', parent_id: ids.pLow, estimate_minutes: 30 }),
        cmd('node.check_off', { id: ids.tDone, completed_at: new Date().toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  // one upload is one transaction: its rows can share a created_at, so the newer task comes in its own
  await expect(page.getByTestId(`myday-row-${ids.tHigh}`)).toBeVisible({ timeout: 30_000 });
  const later = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [cmd('node.create', { id: ids.tLow, node_type: 'task', title: 'Apple Task', sort_order: 'a0', parent_id: ids.pLow, estimate_minutes: 30 })],
    },
  });
  expect(later.ok()).toBeTruthy();

  // ── newest first, whatever the projects' priority ──
  await expect(page.getByTestId(`myday-row-${ids.tLow}`)).toBeVisible({ timeout: 30_000 });
  const rows = page.getByTestId('worklist').locator('li');
  await expect(rows.first()).toContainText('Apple Task');
  await expect(rows.nth(1)).toContainText('Zebra Task');
  // the priority is still shown on the row (once the decision board has synced)
  await expect(page.getByTestId(`myday-row-${ids.tHigh}`)).toContainText('prio 10.0', { timeout: 30_000 });

  // ── project filter: the Apple chip scopes the list to Apple's task ──
  await page.getByTestId(`filter-${ids.pLow}`).click();
  await expect(page.getByTestId(`myday-row-${ids.tLow}`)).toBeVisible();
  await expect(page.getByTestId(`myday-row-${ids.tHigh}`)).toHaveCount(0);
  await page.getByTestId('filter-all').click();
  await expect(page.getByTestId(`myday-row-${ids.tHigh}`)).toBeVisible();

  // ── Done today: present in the DOM but collapsed by default; expands on click ──
  await expect(page.getByTestId('sec-done')).toBeVisible();
  await expect(page.getByTestId('done-list')).toContainText('Finished Task');
  await expect(page.getByText('Finished Task')).toBeHidden();
  await page.getByTestId('sec-done').click();
  await expect(page.getByText('Finished Task')).toBeVisible();
});

test('My Day: Started lists tasks with time logged or a step done, last clocked into first', async ({ page }) => {
  await register(page, 'started');
  const ids = {
    v: randomUUID(), r: randomUUID(), p: randomUUID(),
    untouched: randomUUID(), early: randomUUID(), late: randomUUID(), steps: randomUUID(), stepOpen: randomUUID(),
    s1: randomUUID(), s2: randomUUID(), e1: randomUUID(), e2: randomUUID(),
  };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const task = (id: string, title: string, sort: string) => cmd('node.create', { id, node_type: 'task', title, sort_order: sort, parent_id: ids.p });
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        task(ids.untouched, 'Untouched', 'a0'),
        task(ids.early, 'Clocked earlier', 'a1'),
        task(ids.late, 'Clocked later', 'a2'),
        task(ids.steps, 'Steps only', 'a3'),
        task(ids.stepOpen, 'Step not done', 'a4'),
        cmd('timer.clock_in', { entry_id: ids.e1, task_id: ids.early, started_at: ago(180) }),
        cmd('timer.clock_out', { entry_id: ids.e1, ended_at: ago(150) }),
        cmd('timer.clock_in', { entry_id: ids.e2, task_id: ids.late, started_at: ago(60) }),
        cmd('timer.clock_out', { entry_id: ids.e2, ended_at: ago(30) }),
        cmd('step.add', { id: ids.s1, task_id: ids.steps, title: 'Did this', sort_order: 'a0' }),
        cmd('step.toggle', { id: ids.s1, done: true }),
        cmd('step.add', { id: ids.s2, task_id: ids.stepOpen, title: 'Not yet', sort_order: 'a0' }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await expect(page.getByTestId(`myday-row-${ids.untouched}`)).toBeVisible({ timeout: 30_000 });

  await page.getByTestId('myday-list-pick').click();
  await expect(page.getByTestId('myday-list-pick-opt-started')).toContainText('Started');
  await page.getByTestId('myday-list-pick-opt-started').click();
  // a row leaving keeps an inert ghost while it collapses: read only the live rows
  const titles = page.getByTestId('worklist').locator('li:not(.px-row-ghost) .px-t-title');
  await expect(titles).toHaveText(['Clocked later', 'Clocked earlier', 'Steps only'], { timeout: 30_000 });

  // the choice is remembered, like the other lists
  await page.reload();
  await expect(titles).toHaveText(['Clocked later', 'Clocked earlier', 'Steps only'], { timeout: 30_000 });
});

test('My Day: a capture is due today, waits under the bar, and keeps its date when promoted', async ({ page }) => {
  await register(page, 'capture');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Capture Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Capture Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Capture Project', sort_order: 'a0', parent_id: ids.r }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // ── capture: no parent needed; it lands under the bar, dated today ──
  await page.getByTestId('myday-capture-title').fill('Call the plumber');
  await page.getByTestId('myday-capture-add').click();
  await expect(page.getByTestId('myday-capture-title')).toHaveValue('');
  const captured = page.getByTestId('myday-captured').locator('li', { hasText: 'Call the plumber' });
  await expect(captured).toBeVisible();
  await expect(captured).toContainText('Today');

  // ── the same item is in the Tasks Inbox (one Inbox, not a My Day copy) ──
  await page.getByTestId('nav-tasks').click();
  await expect(page.getByTestId('inbox')).toContainText('Call the plumber');
  await page.getByTestId('nav-myday').click();

  // ── promote into the project: it becomes a real task, due today, in Available now ──
  const row = page.getByTestId('myday-captured').locator('li', { hasText: 'Call the plumber' });
  const activityId = ((await row.getAttribute('data-testid')) ?? '').replace('myday-captured-', '');
  expect(activityId).not.toBe('');
  // the picker starts empty ("Assign project"); once the project has synced it is a choice
  const pick = page.getByTestId(`myday-promote-target-${activityId}`);
  await expect(pick).toBeEnabled({ timeout: 30_000 });
  await expect(pick).toContainText('Assign project');
  await expect(page.getByTestId(`myday-promote-${activityId}`)).toBeDisabled();
  await pick.click();
  await page.getByTestId(`myday-promote-target-${activityId}-opt-${ids.p}`).click();
  // picking a project hands focus to Assign, so Enter assigns
  await expect(page.getByTestId(`myday-promote-${activityId}`)).toBeFocused();
  await page.keyboard.press('Enter');
  const promoted = page.getByTestId(`myday-row-${activityId}`);
  await expect(promoted).toBeVisible({ timeout: 30_000 });
  await expect(promoted.locator('.px-due--today')).toHaveText('Today');
  await expect(page.getByTestId('myday-captured')).toHaveCount(0);
});

test('My Day: the capture bar captures into a project, and a capture checks off from its bubble', async ({ page }) => {
  await register(page, 'capture-to');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Home Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Home Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Bathroom', sort_order: 'a0', parent_id: ids.r }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  const title = page.getByTestId('myday-capture-title');
  const pick = page.getByTestId('myday-capture-project');
  await expect(pick).toContainText('Unassigned — assign later');
  await expect(page.getByTestId('worklist-skeleton')).toHaveCount(0);

  // ── at the bottom of the window, the dropdown opens upward ──
  await pick.scrollIntoViewIfNeeded();
  let box = (await pick.boundingBox())!;
  const vp = page.viewportSize()!;
  let curH = vp.height;
  for (let i = 0; i < 3 && curH - (box.y + box.height) >= 48; i += 1) {
    curH = Math.max(180, Math.round(box.y + box.height + 24));
    await page.setViewportSize({ width: vp.width, height: curH });
    await pick.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    box = (await pick.boundingBox())!;
  }
  await pick.click();
  const opt = page.getByTestId(`myday-capture-project-opt-${ids.p}`);
  await expect(opt).toBeVisible({ timeout: 30_000 });
  const pop = page.locator('.px-ppick-pop');
  await expect(pop).toHaveAttribute('data-side', 'up');
  await expect(pop).toHaveCSS('transform', 'none');
  const popBox = (await pop.boundingBox())!;
  expect(popBox.y).toBeGreaterThanOrEqual(0);
  expect(popBox.y + popBox.height).toBeLessThanOrEqual(box.y); // above the trigger, not over it
  await page.setViewportSize(vp);

  // ── into the project: picked with nothing typed, focus goes back to the title; Enter captures ──
  await pick.click();
  await opt.click();
  await expect(title).toBeFocused();
  await page.keyboard.type('Order the tiles');
  await page.keyboard.press('Enter');
  await expect(title).toHaveValue('');
  // a real task, due today — so it is in Available now, not under the bar
  const row = page.getByTestId('worklist').locator('li', { hasText: 'Order the tiles' });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row.locator('.px-due--today')).toHaveText('Today');
  await expect(page.getByTestId('myday-captured')).toHaveCount(0);
  await expect(pick).toHaveAttribute('data-value', ids.p); // the choice stays for the next capture

  // ── back to Unassigned: it waits under the bar, with the round check on its left ──
  await pick.click();
  await page.getByTestId('myday-capture-project-opt-none').click();
  await title.fill('Return the ladder');
  await page.getByTestId('myday-capture-add').click();
  const captured = page.getByTestId('myday-captured').locator('li', { hasText: 'Return the ladder' });
  await expect(captured).toBeVisible();
  const capturedId = ((await captured.getAttribute('data-testid')) ?? '').replace('myday-captured-', '');
  const check = page.getByTestId(`myday-captured-check-${capturedId}`);
  const checkBox = (await check.boundingBox())!;
  const titleBox = (await captured.locator('.px-t-title').boundingBox())!;
  expect(checkBox.x).toBeLessThan(titleBox.x);

  // ── checking it off asks, as on Tasks: give it a project, or complete it unfocused ──
  await check.click();
  await expect(page.getByTestId('inbox-complete-dialog')).toBeVisible();
  await page.getByTestId('inbox-complete-unfocused').click();
  await expect(page.getByTestId('myday-captured')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('done-list')).toContainText('Return the ladder');
});

test('My Day: split focus keeps only the ticked timers and clocks out of the rest', async ({ page }) => {
  await register(page, 'keep');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), a: randomUUID(), b: randomUUID(), c: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Keep Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Keep Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Keep Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.a, node_type: 'task', title: 'Alpha Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
        cmd('node.create', { id: ids.b, node_type: 'task', title: 'Beta Task', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 30 }),
        cmd('node.create', { id: ids.c, node_type: 'task', title: 'Gamma Task', sort_order: 'a2', parent_id: ids.p, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await expect(page.getByTestId(`myday-row-${ids.c}`)).toBeVisible({ timeout: 30_000 });

  // Alpha and Beta run together (both ticked: split every way)
  await page.getByTestId(`clock-in-${ids.a}`).click();
  await expect(page.getByTestId('run-banner')).toHaveCount(1);
  await page.getByTestId(`clock-in-${ids.b}`).click();
  await page.getByTestId('clockin-split').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(2);

  // Gamma: untick Alpha → the split button keeps Beta only
  await page.getByTestId(`clock-in-${ids.c}`).click();
  await expect(page.getByTestId('clockin-split')).toHaveText('Split 3 ways');
  await page.getByTestId(`clockin-keep-${ids.a}`).uncheck();
  await expect(page.getByTestId('clockin-split')).toHaveText('Split 2 ways'); // Beta + Gamma
  await page.getByTestId('clockin-split').click();
  await expect(page.getByTestId('review-save')).toBeVisible(); // Alpha, clocked out
  await page.getByTestId('review-save').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(2);
  await expect(page.getByTestId('run-banner').filter({ hasText: 'Alpha Task' })).toHaveCount(0);
  await expect(page.getByTestId('run-banner').filter({ hasText: 'Beta Task' })).toHaveCount(1);
  await expect(page.getByTestId('run-banner').filter({ hasText: 'Gamma Task' })).toHaveCount(1);

  // nothing ticked → nothing to keep: only Clock out & switch is left
  await page.getByTestId(`clock-in-${ids.a}`).click();
  await page.getByTestId(`clockin-keep-${ids.b}`).uncheck();
  await page.getByTestId(`clockin-keep-${ids.c}`).uncheck();
  await expect(page.getByTestId('clockin-split')).toBeDisabled();
  await expect(page.getByTestId('clockin-switch')).toBeEnabled();
});

test('My Day: split focus — run two timers together, clock out of one, then switch', async ({ page }) => {
  await register(page, 'split');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), a: randomUUID(), b: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Split Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Split Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Split Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.a, node_type: 'task', title: 'Alpha Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
        cmd('node.create', { id: ids.b, node_type: 'task', title: 'Beta Task', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await expect(page.getByTestId(`myday-row-${ids.b}`)).toBeVisible({ timeout: 30_000 });

  // ── first timer: no question asked ──
  await page.getByTestId(`clock-in-${ids.a}`).click();
  await expect(page.getByTestId('clockin-dialog')).toHaveCount(0);
  await expect(page.getByTestId('run-banner')).toHaveCount(1);

  // ── second: the pop-up offers switch or split; split keeps both running ──
  await page.getByTestId(`clock-in-${ids.b}`).click();
  await expect(page.getByTestId('clockin-dialog')).toBeVisible();
  await expect(page.getByTestId(`clockin-keep-${ids.a}`)).toBeChecked(); // ticked = stays clocked in
  await page.getByTestId('clockin-split').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(2);
  // no "Split focus" banner — the per-task cards say "logging 1/2"
  await expect(page.getByTestId('split-note')).toHaveCount(0);
  await expect(page.getByTestId('timer-more')).toHaveText('+1');
  // the bubble leads with the longest-running task (Alpha, clocked in first)
  await expect(page.getByTestId('timer-menu-toggle')).toContainText('Alpha Task');

  // ── clicking the topbar timer lists every running timer in a small menu ──
  await expect(page.getByTestId('timer-menu')).toHaveCount(0);
  await page.getByTestId('timer-menu-toggle').click();
  await expect(page.getByTestId('timer-menu')).toBeVisible();
  await expect(page.getByTestId('timer-menu').getByRole('menuitem')).toHaveCount(2);
  await expect(page.getByTestId(`timer-menu-row-${ids.a}`)).toContainText('Alpha Task');
  await expect(page.getByTestId(`timer-menu-row-${ids.b}`)).toContainText('Beta Task');
  // hovering a row shows the task's whole title (its tooltip), not a generic hint
  await expect(page.getByTestId(`timer-menu-open-${ids.a}`)).toHaveAttribute('title', 'Alpha Task');
  await expect(page.getByTestId(`timer-menu-open-${ids.b}`)).toHaveAttribute('title', 'Beta Task');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('timer-menu')).toHaveCount(0);

  // ── the menu hangs down over the page and must stay ON TOP of it — Tasks pins its own
  // header there, which once covered it (toBeVisible alone can't tell: it was "visible", underneath) ──
  await page.getByTestId('nav-tasks').click();
  await expect(page.getByTestId('activity-title')).toBeVisible(); // the screen is in (it loads lazily)
  await page.getByTestId('timer-menu-toggle').click();
  await expect(page.getByTestId('timer-menu')).toBeVisible();
  await expect
    .poll(() =>
      page.getByTestId('timer-menu').evaluate((m) => {
        const r = m.getBoundingClientRect();
        return [0.25, 0.75].every((f) => m.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * f)));
      }),
    )
    .toBe(true);
  await page.keyboard.press('Escape');
  await page.getByTestId('nav-myday').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(2);

  // ── clicking a task in the menu opens THAT task's details card (and closes the menu) ──
  await page.getByTestId('timer-menu-toggle').click();
  await page.getByTestId(`timer-menu-open-${ids.a}`).click();
  await expect(page.getByTestId('td-dialog')).toBeVisible();
  await expect(page.getByTestId('td-title')).toHaveValue('Alpha Task');
  await expect(page.getByTestId('timer-menu')).toHaveCount(0);
  await page.getByTestId('td-done').click();
  await expect(page.getByTestId('td-dialog')).toHaveCount(0);

  // ── clock out of ONE from its own card: its review, the other keeps running ──
  await page.getByTestId(`run-clock-out-${ids.a}`).click();
  await expect(page.getByTestId('review-save')).toBeVisible();
  await page.getByTestId('review-save').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(1);
  await expect(page.getByTestId('run-banner')).toContainText('Beta Task');

  // ── switch: clock in to Alpha again → every running timer (Beta) stops, Alpha runs ──
  await page.getByTestId(`clock-in-${ids.a}`).click();
  await expect(page.getByTestId(`clockin-keep-${ids.b}`)).toBeChecked();
  await page.getByTestId('clockin-switch').click();
  await expect(page.getByTestId('review-save')).toBeVisible(); // Beta's review
  await expect(page.getByTestId('review-cancel')).toHaveCount(0); // already stopped by the switch: nothing to cancel
  await page.getByTestId('review-save').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(1);
  await expect(page.getByTestId('run-banner')).toContainText('Alpha Task');
  await page.getByTestId('timer-clock-out').click();
  await page.getByTestId('review-save').click();
  await expect(page.getByTestId('running-timer')).toHaveCount(0);
});

test('My Day: the running task walks back to its vision, one prism per layer', async ({ page }) => {
  await register(page, 'trail');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), m: randomUUID(), t: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Trail Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Trail Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Trail Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.m, node_type: 'milestone', title: 'Trail Milestone', sort_order: 'a0', parent_id: ids.p }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Trail Task', sort_order: 'a0', parent_id: ids.m, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // nothing is running yet, so there is no chain to show
  await expect(page.getByTestId(`myday-row-${ids.t}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('why-this-matters')).toHaveCount(0);

  await page.getByTestId(`clock-in-${ids.t}`).click();
  await expect(page.getByTestId('running-timer')).toContainText('Trail Task');

  // vision first, the running task last — and only the running task is "now"
  const rows = page.getByTestId('why-this-matters').locator('li');
  await expect(rows).toHaveCount(5);
  await expect(page.getByTestId('why-this-matters').locator('.px-card-h')).toHaveText('Why this matters 5 prisms');
  await expect(rows.nth(0)).toContainText('Trail Vision');
  await expect(rows.nth(3)).toContainText('Trail Milestone');
  await expect(rows.nth(4)).toContainText('Trail Task');
  await expect(rows.nth(4)).toHaveAttribute('aria-current', 'step');
  await expect(page.getByTestId('why-this-matters').locator('[aria-current]')).toHaveCount(1);

  await page.getByTestId('timer-clock-out').click();
  await page.getByTestId('review-save').click(); // the timer stops once the review is saved
  await expect(page.getByTestId('why-this-matters')).toHaveCount(0);
});

test('My Day: the running task has its own Clock out, which opens the session review', async ({ page }) => {
  await register(page, 'runout');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Own Clock Out Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await expect(page.getByTestId(`myday-row-${ids.t}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`run-clock-out-${ids.t}`)).toHaveCount(0);

  await page.getByTestId(`clock-in-${ids.t}`).click();
  await expect(page.getByTestId('run-banner')).toContainText('Own Clock Out Task');
  // the banner's mark is a pulsing rounded pentagon in the project's colour, not the Prisms logo
  await expect(page.getByTestId('run-mark-core')).toHaveClass(/px-pdot--blue/);
  await expect(page.getByTestId('run-mark')).toHaveClass(/px-run-mark--pent/);
  await expect(page.getByTestId('run-mark').locator('.px-run-wave')).toHaveCount(1); // the one trailing ring
  // no logo in the banner: just the Clock out button's stop icon, plus the project's pentagon (also an svg)
  await expect(page.getByTestId('run-banner').locator('svg:not(.px-pdot)')).toHaveCount(1);
  // the topbar pill wears the same pulsing pentagon (white): same ring, 14px in the 42px topbar vs 16px on the run card
  await expect(page.getByTestId('timer-mark')).toBeVisible();
  await expect(page.getByTestId('timer-mark')).toHaveClass(/px-run-mark--pent/);
  await expect(page.getByTestId('timer-mark').locator('.px-run-wave')).toHaveCount(1);
  // the topbar pill and run card grow in as they appear; measure once both have settled
  await expect(page.getByTestId('running-timer')).toHaveCSS('transform', 'none');
  await expect(page.locator('.px-run-card').first()).toHaveCSS('transform', 'none');
  const sizeOf = (id: string) => page.getByTestId(id).evaluate((el) => `${el.getBoundingClientRect().width}x${el.getBoundingClientRect().height}`);
  expect(await sizeOf('timer-mark')).toBe('14x14');
  expect(await sizeOf('run-mark')).toBe('16x16');
  // …and both counters read the same time
  await expect
    .poll(async () => (await page.getByTestId('timer-elapsed').innerText()) === (await page.locator('.px-run-clock').innerText()))
    .toBe(true);
  await expect(page.getByTestId('running-timer').locator('svg')).toHaveCount(1); // only the stop icon

  // with one timer, the pill's task opens that task's details card; its tooltip is the whole title
  await expect(page.getByTestId('timer-open-task')).toHaveAttribute('title', 'Own Clock Out Task');
  await page.getByTestId('timer-open-task').click();
  await expect(page.getByTestId('td-dialog')).toBeVisible();
  await expect(page.getByTestId('td-title')).toHaveValue('Own Clock Out Task');
  await page.getByTestId('td-done').click();
  await expect(page.getByTestId('td-dialog')).toHaveCount(0);

  // the task's own banner stops the timer — no need to reach for the topbar pill
  await page.getByTestId(`run-clock-out-${ids.t}`).click();
  await expect(page.getByTestId('review-save')).toBeVisible();
  await page.getByTestId('review-save').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(0);
  await expect(page.getByTestId('running-timer')).toHaveCount(0);
  await expect(page.getByTestId(`clock-in-${ids.t}`)).toBeEnabled();
});

test('My Day: a task with steps expands and collapses them, on its row and in its run card', async ({ page }) => {
  await register(page, 'steps');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), withSteps: randomUUID(), bare: randomUUID(), s1: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Steps Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Steps Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Steps Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.withSteps, node_type: 'task', title: 'Stepped Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
        cmd('node.create', { id: ids.bare, node_type: 'task', title: 'Bare Task', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 30 }),
        cmd('step.add', { id: ids.s1, task_id: ids.withSteps, title: 'First step', sort_order: 'a0' }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await expect(page.getByTestId(`myday-row-${ids.bare}`)).toBeVisible({ timeout: 30_000 });

  // only the task WITH steps gets the bubble
  const toggle = page.getByTestId(`steps-toggle-${ids.withSteps}`);
  await expect(toggle).toHaveText('1 step', { timeout: 30_000 });
  await expect(page.getByTestId(`steps-toggle-${ids.bare}`)).toHaveCount(0);

  // expand: the checklist shows; adding and ticking work here too; no card opens
  const panel = page.getByTestId(`substeps-${ids.withSteps}`);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByText('First step')).toBeVisible();
  await expect(page.getByTestId('td-dialog')).toHaveCount(0);
  await page.getByTestId(`step-add-${ids.withSteps}`).fill('Second step');
  await page.getByTestId(`step-add-${ids.withSteps}`).press('Enter');
  await expect(panel.getByText('Second step')).toBeVisible();
  await page.getByTestId(`step-toggle-${ids.s1}`).click();
  await expect(toggle).toHaveText('1/2 steps');

  // collapse
  await toggle.click();
  await expect(panel).toHaveCount(0);

  // clocked in: the run card carries the same bubble
  await page.getByTestId(`clock-in-${ids.withSteps}`).click();
  const banner = page.getByTestId('run-banner');
  await expect(banner).toContainText('Stepped Task');
  await banner.getByTestId(`steps-toggle-${ids.withSteps}`).click();
  await expect(panel.getByText('Second step')).toBeVisible();
  await expect(page.getByTestId('td-dialog')).toHaveCount(0);
  await banner.getByTestId(`steps-toggle-${ids.withSteps}`).click();
  await expect(panel).toHaveCount(0);
});

test('My Day: project pentagons wear the colour of their vision; the run mark stays blue', async ({ page }) => {
  await register(page, 'vcolour');
  const ids = { v1: randomUUID(), r1: randomUUID(), p1: randomUUID(), a: randomUUID(), done: randomUUID(), v2: randomUUID(), r2: randomUUID(), p2: randomUUID(), b: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v1, node_type: 'vision', title: 'Work', sort_order: 'a0', attributes: { color: 'red' } }),
        cmd('node.create', { id: ids.r1, node_type: 'roadmap', title: 'Plan A', sort_order: 'a0', parent_id: ids.v1 }),
        cmd('node.create', { id: ids.p1, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r1 }),
        cmd('node.create', { id: ids.a, node_type: 'task', title: 'Write the note', sort_order: 'a0', parent_id: ids.p1, estimate_minutes: 30 }),
        cmd('node.create', { id: ids.done, node_type: 'task', title: 'Already done', sort_order: 'a1', parent_id: ids.p1, estimate_minutes: 30 }),
        cmd('node.create', { id: ids.v2, node_type: 'vision', title: 'Home', sort_order: 'a1', attributes: { color: 'teal' } }),
        cmd('node.create', { id: ids.r2, node_type: 'roadmap', title: 'Plan B', sort_order: 'a0', parent_id: ids.v2 }),
        cmd('node.create', { id: ids.p2, node_type: 'project', title: 'Garden', sort_order: 'a0', parent_id: ids.r2 }),
        cmd('node.create', { id: ids.b, node_type: 'task', title: 'Order mulch', sort_order: 'a0', parent_id: ids.p2, estimate_minutes: 30 }),
        cmd('node.check_off', { id: ids.done, completed_at: new Date().toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  const RED = 'rgb(220, 38, 38)';
  const TEAL = 'rgb(13, 148, 136)';
  // a project pentagon is an SVG (its colour is `fill`); the run mark is a plain span (`background`)
  const bg = (loc: ReturnType<Page['locator']>) =>
    loc.evaluate((el) => (el instanceof SVGElement ? getComputedStyle(el).fill : getComputedStyle(el).backgroundColor));
  const row = (id: string) => page.getByTestId(`myday-row-${id}`);
  await expect(row(ids.b)).toBeVisible({ timeout: 30_000 });

  // available rows, and the project filter chips
  expect(await bg(row(ids.a).locator('.px-pdot'))).toBe(RED);
  expect(await bg(row(ids.b).locator('.px-pdot'))).toBe(TEAL);
  expect(await bg(page.getByTestId(`filter-${ids.p1}`).locator('.px-pdot'))).toBe(RED);
  expect(await bg(page.getByTestId(`filter-${ids.p2}`).locator('.px-pdot'))).toBe(TEAL);

  // a done row (the Done-today section starts collapsed)
  if ((await page.getByTestId('sec-done').getAttribute('aria-expanded')) !== 'true') await page.getByTestId('sec-done').click();
  expect(await bg(page.getByTestId(`myday-done-${ids.done}`).locator('.px-pdot'))).toBe(RED);

  // clocked in: the card's pentagon takes the vision colour…
  await page.getByTestId(`clock-in-${ids.b}`).click();
  const banner = page.getByTestId('run-banner');
  await expect(banner).toContainText('Order mulch');
  expect(await bg(banner.locator('.px-pdot'))).toBe(TEAL);
  // the pulsing mark is blue whichever project (and vision) the task is in
  expect(await bg(page.getByTestId('run-mark-core'))).toBe('rgb(47, 107, 255)');
});
