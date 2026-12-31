/**
 * The "Clock in" tick beside the capture bars' Capture button (CaptureClockIn.tsx):
 *   - greyed out while Unassigned is picked (an Unassigned capture can't be clocked into);
 *   - with a project picked and the tick on, the captured task is clocked into at once;
 *   - My Day has Add and start instead; pressed while a timer runs, it asks
 *     switch-or-split, like any other clock-in.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openOnAllAvailable } from './util/myday';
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

async function register(page: Page, tag: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Capture User');
  await page.getByTestId('email').fill(`e2e-capclk-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

test('the capture bar can clock into the task it just captured', async ({ page }) => {
  await register(page, 'tick');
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
  const tick = page.getByTestId('capture-clockin');
  // Unassigned: nothing to clock into yet
  await expect(tick).toBeDisabled();
  await expect(tick).not.toBeChecked();

  const pick = page.getByTestId('capture-project');
  await pick.click();
  await expect(page.getByTestId(`capture-project-opt-${ids.p}`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`capture-project-opt-${ids.p}`).click();
  await expect(tick).toBeEnabled();
  await tick.check();

  await page.getByTestId('activity-title').fill('Write the press release');
  await page.getByTestId('activity-add').click();
  await expect(page.getByTestId(`project-group-${ids.p}`)).toContainText('Write the press release');

  // My Day shows its timer running
  await goto(page, 'myday');
  await expect(page.getByTestId('run-banner')).toContainText('Write the press release', { timeout: 30_000 });
  await page.getByTestId('myday-capture-title').fill('Book the venue');
  await expect(page.getByTestId('myday-capture-start')).toBeDisabled();
  await page.getByTestId('myday-capture-project').click();
  await page.getByTestId(`myday-capture-project-opt-${ids.p}`).click();

  // a second one while the first runs asks switch-or-split, like any clock-in
  await page.getByTestId('myday-capture-start').click();
  await expect(page.getByTestId('clockin-dialog')).toBeVisible();
  await page.getByTestId('clockin-split').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId('day-now')).toContainText('Book the venue');
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/capture-clock-in.png` : 'test-results/capture-clock-in.png' });
});
