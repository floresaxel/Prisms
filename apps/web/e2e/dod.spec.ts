/**
 * S15 DoD e2e (Playwright). Register → seed data renders from local SQLite
 * (PowerSync sync-down) → airplane-mode reload still works.
 *
 * The optimistic-rollback step (one vision past the I2 quota) clicked the
 * Dashboard's "New vision" button, which is gone; the Vision screen's button
 * stops at the quota, so no UI path overflows it any more. The server's
 * E_MAX_VISIONS rejection is covered in apps/server dispatcher tests.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { MAX_VISIONS } from '@prisms/core';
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

test('login → seed renders, airplane reload',async ({ page, context }) => {
  const email = `e2e-${Date.now()}@prisms.test`;

  // --- register through the UI -------------------------------------------
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('E2E User');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();

  // app shell renders once authenticated
  await expect(page.getByTestId('sync-state')).toBeVisible();

  // --- seed this user's data via the command API (shares the cookie) -----
  const visionIds = Array.from({ length: MAX_VISIONS }, () => randomUUID());
  const ids = {
    v2: visionIds[1]!,
    roadmap: randomUUID(), project: randomUUID(), t1: randomUUID(), t2: randomUUID(),
  };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        ...visionIds.map((id, i) =>
          cmd('node.create', { id, node_type: 'vision', title: `Vision ${i + 1}`, sort_order: `a${i}` }),
        ),
        cmd('node.create', { id: ids.roadmap, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v2 }),
        cmd('node.create', { id: ids.project, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.roadmap }),
        cmd('node.create', { id: ids.t1, node_type: 'task', title: 'Task One', sort_order: 'a0', parent_id: ids.project, estimate_minutes: 60 }),
        cmd('node.create', { id: ids.t2, node_type: 'task', title: 'Task Two', sort_order: 'a1', parent_id: ids.project, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // --- DoD 1: seed renders from local SQLite (synced down) ---------------
  await expect(page.getByText('Task One')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Task Two')).toBeVisible();

  // --- DoD 2: airplane-mode reload still works (app shell + OPFS) --------
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Task One')).toBeVisible({ timeout: 20_000 });
  await context.setOffline(false);

  // --- the seeded visions show on the Vision screen ------------------------
  await goto(page, 'vision');
  for (let i = 1; i <= MAX_VISIONS; i++) await expect(page.getByText(`Vision ${i}`, { exact: true }).first()).toBeVisible();
});
