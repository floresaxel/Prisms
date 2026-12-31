/**
 * A task with a live timer wears the pulsing dot in front of its title in the task
 * lists: Tasks (Project and Status) and Agenda (its side list, as To schedule and as All tasks).
 * Other tasks have none, and it goes when the timer stops. On the Agenda's grid the
 * running session is drawn up to now with the dot, and so is today's block of its task.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { asEpochMillis, bucketDate, localInstant } from '@prisms/core';
import { expect, test, type Page } from '@playwright/test';

import { openOnAllAvailable } from './util/myday';
import { dateIn, dayBody, openToSchedule } from './util/agenda';
import { goto } from './util/nav';

test.beforeEach(({ page }) => openOnAllAvailable(page));

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Dot User');
  await page.getByTestId('email').fill(`e2e-runningdot-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

test('the pulsing dot marks the clocked-in task in the Tasks and Agenda lists', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), a: randomUUID(), b: randomUUID(), entry: randomUUID() };
  const upload = (commands: unknown[]) => page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands } });
  const seed = await upload([
    cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
    cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
    cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
    cmd('node.create', { id: ids.a, node_type: 'task', title: 'Write the note', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
    cmd('node.create', { id: ids.b, node_type: 'task', title: 'Book the venue', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 30 }),
    cmd('timer.clock_in', { entry_id: ids.entry, task_id: ids.a, started_at: new Date(Date.now() - 5 * 60_000).toISOString() }),
  ]);
  expect(seed.ok()).toBeTruthy();
  const dot = '[data-testid="running-dot"]';

  // ── Tasks › Project ──
  await goto(page, 'tasks');
  const rowA = page.getByTestId(`task-row-${ids.a}`);
  await expect(rowA).toBeVisible({ timeout: 30_000 });
  await expect(rowA.locator(dot)).toHaveCount(1);
  await expect(page.getByTestId(`task-row-${ids.b}`).locator(dot)).toHaveCount(0);

  // ── Tasks › Status ──
  await page.getByTestId('tasks-tab-bystatus').click();
  const statusA = page.getByTestId('status-available').locator('li', { hasText: 'Write the note' });
  await expect(statusA.locator(dot)).toHaveCount(1);
  await expect(page.getByTestId('status-available').locator('li', { hasText: 'Book the venue' }).locator(dot)).toHaveCount(0);

  // ── Agenda: To schedule, and the All tasks list picked from its title ──
  await goto(page, 'agenda');
  await openToSchedule(page);
  const todoA = page.getByTestId(`todo-${ids.a}`);
  await expect(todoA).toBeVisible({ timeout: 30_000 });
  await expect(todoA.locator(dot)).toHaveCount(1);
  await expect(page.getByTestId(`todo-${ids.b}`).locator(dot)).toHaveCount(0);
  await page.getByTestId('todo-list-pick').click();
  await expect(page.getByTestId('todo-list-pick-menu')).toBeVisible();
  await page.getByTestId('todo-list-pick-opt-all').click();
  await expect(page.getByTestId('todo-list-pick')).toHaveAttribute('data-value', 'all');
  await expect(todoA.locator(dot)).toHaveCount(1);

  // ── stopping the timer takes the dot away ──
  const stop = await upload([cmd('timer.clock_out', { entry_id: ids.entry, ended_at: new Date().toISOString() })]);
  expect(stop.ok()).toBeTruthy();
  await expect(todoA.locator(dot)).toHaveCount(0, { timeout: 30_000 });
});

test('the dot sits left of a long title, level with the completion circle', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID(), entry: randomUUID() };
  const long =
    'Make the auto generated note title from the journal a grey color so that the user is more enticed to change it, and keep going for long enough that it takes several rows';
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: long, sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
        cmd('timer.clock_in', { entry_id: ids.entry, task_id: ids.t, started_at: new Date(Date.now() - 5 * 60_000).toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const row = page.getByTestId(`task-row-${ids.t}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const dot = row.getByTestId('running-dot');
  await expect(dot).toHaveCount(1);
  const title = row.getByTestId(`title-${ids.t}`);
  const check = row.getByTestId(`task-check-${ids.t}`);
  const [d, t, c] = await Promise.all([dot.boundingBox(), title.boundingBox(), check.boundingBox()]);
  expect(d).not.toBeNull();
  expect(t).not.toBeNull();
  expect(c).not.toBeNull();
  expect(t!.height).toBeLessThan(30); // however long, the title takes one line
  expect(d!.x).toBeGreaterThanOrEqual(c!.x + c!.width - 1); // right of the completion circle…
  expect(d!.x + d!.width).toBeLessThanOrEqual(t!.x + 1); // …and to the LEFT of the title, not above it
  // level with the completion circle
  const mid = (b: { y: number; height: number }) => b.y + b.height / 2;
  expect(Math.abs(mid(d!) - mid(c!))).toBeLessThanOrEqual(1);
});
test('the Agenda grid shows the session being logged, and the live dot on its task’s block today', async ({ page }) => {
  await register(page);
  const tz = 'America/New_York';
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const HOUR = 3_600_000;
  const midnight = localInstant(bucketDate(asEpochMillis(now), 0, tz), 0, tz);
  const started = now - 90 * 60_000;
  // the running task's own block: today, at an hour well clear of the session
  const planned = midnight + (now - midnight < 12 * HOUR ? 18 : 1) * HOUR;
  const ids = {
    v: randomUUID(), r: randomUUID(), p: randomUUID(), a: randomUUID(), b: randomUUID(),
    entry: randomUUID(), today: randomUUID(), tomorrow: randomUUID(), other: randomUUID(),
  };
  const upload = (commands: unknown[]) => page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands } });
  const seed = await upload([
    cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
    cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
    cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
    cmd('node.create', { id: ids.a, node_type: 'task', title: 'Write the note', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
    cmd('node.create', { id: ids.b, node_type: 'task', title: 'Book the venue', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 30 }),
    cmd('block.create', { id: ids.today, task_id: ids.a, starts_at: iso(planned), ends_at: iso(planned + HOUR) }),
    cmd('block.create', { id: ids.tomorrow, task_id: ids.a, starts_at: iso(midnight + 34 * HOUR), ends_at: iso(midnight + 35 * HOUR) }),
    // another task's block, over the running session
    cmd('block.create', { id: ids.other, task_id: ids.b, starts_at: iso(Math.max(midnight, now - HOUR)), ends_at: iso(now + HOUR) }),
    cmd('timer.clock_in', { entry_id: ids.entry, task_id: ids.a, started_at: iso(started) }),
  ]);
  expect(seed.ok()).toBeTruthy();
  const dot = '[data-testid="running-dot"]';

  await goto(page, 'agenda');
  const live = dayBody(page, dateIn(new Date(), 'America/New_York')).getByTestId(`live-session-${ids.entry}`);
  await expect(live).toBeVisible({ timeout: 30_000 });
  await expect(live).toContainText('Write the note');
  await expect(live.locator(dot)).toHaveCount(1);

  // it ends on the now line, and the block it overlaps sits beside it rather than over it. Just
  // after midnight only a sliver of it is in today, and the grid holds every item to 16px
  // (MIN_ITEM_PX in Agenda.tsx): then it ends 16px below its top instead.
  const [s, line, o] = await Promise.all([
    live.boundingBox(),
    page.getByTestId('now-line').boundingBox(),
    page.getByTestId(`block-${ids.other}`).boundingBox(),
  ]);
  const lineMid = line!.y + line!.height / 2;
  expect(Math.abs(s!.y + s!.height - Math.max(lineMid, s!.y + 16))).toBeLessThanOrEqual(2);
  expect(s!.x + s!.width <= o!.x + 1 || o!.x + o!.width <= s!.x + 1).toBe(true);

  // the dot: on its task's block today; not on tomorrow's, nor on another task's
  await expect(page.getByTestId(`block-${ids.today}`).locator(dot)).toHaveCount(1);
  await expect(page.getByTestId(`block-${ids.tomorrow}`).locator(dot)).toHaveCount(0);
  await expect(page.getByTestId(`block-${ids.other}`).locator(dot)).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/agenda-live.png` });

  // split focus: another task clocked in and out meanwhile is still seen, beside the running session
  const past = randomUUID();
  const split = await upload([
    cmd('timer.clock_in', { entry_id: past, task_id: ids.b, started_at: iso(now - 80 * 60_000) }),
    cmd('timer.clock_out', { entry_id: past, ended_at: iso(now - 20 * 60_000) }),
  ]);
  expect(split.ok()).toBeTruthy();
  const logged = dayBody(page, dateIn(new Date(), 'America/New_York')).locator('.px-cal-entry:not(.px-cal-entry--live)');
  if (now - 80 * 60_000 >= midnight) {
    await expect(logged).toHaveCount(1, { timeout: 30_000 });
    const [l, e] = await Promise.all([live.boundingBox(), logged.boundingBox()]);
    expect(l!.x + l!.width <= e!.x + 1 || e!.x + e!.width <= l!.x + 1).toBe(true);
  }

  // a click opens the task
  await live.click();
  await expect(page.getByRole('dialog')).toContainText('Write the note');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // clocking out leaves the plain logged entry, and no dot
  const stop = await upload([cmd('timer.clock_out', { entry_id: ids.entry, ended_at: new Date().toISOString() })]);
  expect(stop.ok()).toBeTruthy();
  await expect(live).toHaveCount(0, { timeout: 30_000 });
  if (started >= midnight) await expect(logged).toHaveCount(2);
  await expect(page.getByTestId(`block-${ids.today}`).locator(dot)).toHaveCount(0);
});