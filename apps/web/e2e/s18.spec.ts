/**
 * S18 DoD e2e (Playwright):
 *   - the daily-target ring fills during an OFFLINE clock-in on a skill task
 *     (the running timer folds into today's minutes — live incremental
 *     overlay, §7.2);
 *   - a kanban card dragged to another day re-dates the task and persists
 *     across a reload (node.set_dates).
 *
 * (The "streak flips at the day-reset hour" DoD item is a clock-injected core
 * unit test — packages/core/test/aggregates/streaks.test.ts.)
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { openOnAllAvailable } from './util/myday';
import { goto } from './util/nav';

test.beforeEach(({ page }) => openOnAllAvailable(page));

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1, // R6: clients emit the §7.11 version (absent = below-floor rejection)
});

async function register(page: import('@playwright/test').Page, tag: string) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('S18 User');
  await page.getByTestId('email').fill(`e2e-s18-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

test('daily-target ring fills during an offline clock-in on a skill task', async ({ page, context }) => {
  await register(page, 'ring');

  const ids = { vision: randomUUID(), habit: randomUUID(), task: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'Wellness', sort_order: 'a0' }),
        cmd('habit.create', {
          id: ids.habit, vision_id: ids.vision, title: 'Piano', rrule: 'FREQ=DAILY',
          streak_mode: 'daily', daily_target_minutes: 1, level_thresholds_hours: [1, 10],
        }),
        // a parentless task justified by the habit (I3) — practice counts here
        cmd('node.create', { id: ids.task, node_type: 'task', title: 'Practice', sort_order: 'a0', habit_id: ids.habit, estimate_minutes: 60 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // the skill task syncs down to the worklist
  await expect(page.getByText('Practice')).toBeVisible({ timeout: 30_000 });

  // ring starts empty
  await goto(page, 'habits');
  const ring = page.getByTestId(`ring-${ids.habit}`);
  await expect(ring).toHaveAttribute('data-fill', '0.000');

  // --- offline clock-in on the skill task ------------------------------
  await context.setOffline(true);
  await goto(page, 'myday');
  await page.getByTestId(`clock-in-${ids.task}`).click();
  await expect(page.getByTestId('run-banner')).toBeVisible();

  // back to habits — the ring fills live from the running timer
  await goto(page, 'habits');
  await expect.poll(async () => Number(await page.getByTestId(`ring-${ids.habit}`).getAttribute('data-fill')), { timeout: 10_000 }).toBeGreaterThan(0);

  await context.setOffline(false);
});

test('habit CRUD: create, edit (daily target), delete through the UI', async ({ page }) => {
  await register(page, 'crud');

  // a vision to attach habits to
  const vision = randomUUID();
  const seed = await page.request.post('/sync/upload', {
    data: { device_id: 'e2e-seed', commands: [cmd('node.create', { id: vision, node_type: 'vision', title: 'Wellness', sort_order: 'a0' })] },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'habits');
  // wait for the vision to sync so the composer can attach to it
  await page.getByTestId('habit-new').click();
  await expect(page.getByTestId(`habit-vision-${vision}`)).toContainText('Wellness', { timeout: 30_000 });

  // create: done after 30 min of practice a day
  await page.getByTestId('habit-title').fill('Read');
  await page.getByTestId('habit-done-target').click();
  await page.getByTestId('habit-target').fill('30');
  await page.getByTestId('habit-add').click();
  const row = page.getByTestId('habits').locator('li', { hasText: 'Read' });
  await expect(row).toContainText('of 30 min today');

  // update — change the daily target in the habit's sheet (it opens on a new habit)
  await page.getByTestId('edit-target').fill('45');
  await page.getByTestId('edit-target').press('Enter');
  await expect(page.getByTestId('habits').locator('li', { hasText: 'Read' })).toContainText('of 45 min today');

  // delete, after a confirm
  await page.getByTestId('habit-sheet').locator('[data-testid^="habit-delete-"]').click();
  await page.getByTestId('habit-delete-confirm').click();
  await expect(page.locator('[data-testid^="habit-card-"]', { hasText: 'Read' })).toHaveCount(0);
  // it was the only one: the board gives way to the templates
  await expect(page.getByTestId('habits-empty')).toBeVisible();
});

test('projects: editing project dates in the details panel moves it onto Timeline and persists', async ({ page }) => {
  await register(page, 'proj-dates');

  const ids = { vision: randomUUID(), roadmap: randomUUID(), project: randomUUID(), task: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.roadmap, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.vision }),
        cmd('node.create', { id: ids.project, node_type: 'project', title: 'Ship v2', sort_order: 'a0', parent_id: ids.roadmap }),
        cmd('node.create', { id: ids.task, node_type: 'task', title: 'Build core', sort_order: 'a0', parent_id: ids.project, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'gallery');
  const card = page.getByTestId(`pj-card-${ids.project}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.click();

  await expect(page.getByTestId('pj-detail-panel')).toBeVisible();
  await page.getByTestId('pj-sec-dates').click();
  await page.getByTestId('pj-detail-start').fill('2026-06-01');
  await page.getByTestId('pj-detail-due').fill('2026-07-15');
  await page.getByTestId('pj-detail-due').press('Enter');
  // the details card sits over the page: close it (Ok) before using the tabs
  await page.getByTestId('pj-detail-done').click();
  await expect(page.getByTestId('pj-detail-panel')).toHaveCount(0);

  // switch to Timeline — the project now sits as a bar on the calendar runway
  await goto(page, 'timeline');
  await page.getByTestId('pj-tl-scale-fit').click();
  await expect(page.getByTestId(`pj-tl-bar-${ids.project}`)).toBeVisible();

  // …and the dates persist across a reload (local OPFS + synced)
  await page.reload();
  await page.getByTestId('pj-tl-scale-fit').click();
  await expect(page.getByTestId(`pj-tl-bar-${ids.project}`)).toBeVisible({ timeout: 20_000 });
});
