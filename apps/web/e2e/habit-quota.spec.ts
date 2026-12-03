/**
 * Time-quota habits: "clock N hours on a vision / a project inside it every
 * period". Created and edited through the Habits form; the ring, the quota
 * line and the met badge follow the time clocked under the chosen node, and
 * the quota survives a reload (server accepted + synced back down).
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Quota User');
  await page.getByTestId('email').fill(`e2e-quota-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

test('a clocked-time quota on a project, then on the whole vision', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), alpha: randomUUID(), beta: randomUUID(), a1: randomUUID(), b1: randomUUID() };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const e1 = randomUUID();
  const e2 = randomUUID();
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Craft', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.alpha, node_type: 'project', title: 'Alpha', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.beta, node_type: 'project', title: 'Beta', sort_order: 'a1', parent_id: ids.r }),
        cmd('node.create', { id: ids.a1, node_type: 'task', title: 'Alpha work', sort_order: 'a0', parent_id: ids.alpha, estimate_minutes: 60 }),
        cmd('node.create', { id: ids.b1, node_type: 'task', title: 'Beta work', sort_order: 'a0', parent_id: ids.beta, estimate_minutes: 60 }),
        // 45 min on Alpha, then 30 min on Beta — both closed, both today
        cmd('timer.clock_in', { entry_id: e1, task_id: ids.a1, started_at: ago(90) }),
        cmd('timer.clock_out', { entry_id: e1, ended_at: ago(45) }),
        cmd('timer.clock_in', { entry_id: e2, task_id: ids.b1, started_at: ago(40) }),
        cmd('timer.clock_out', { entry_id: e2, ended_at: ago(10) }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'habits');
  await expect(page.getByTestId('habit-vision')).toHaveValue(ids.v, { timeout: 30_000 });

  // ── create: 1 h per week clocked on Alpha ──
  await page.getByTestId('habit-title').fill('Alpha hours');
  await page.getByTestId('habit-kind').selectOption('quota');
  await page.getByTestId('habit-mode').selectOption('weekly');
  await page.getByTestId('habit-quota-hours').fill('1');
  // the vision itself plus every project inside it
  await expect(page.getByTestId('habit-quota-node').locator('option')).toHaveText(['Craft (whole vision)', '— Alpha', '— Beta']);
  await page.getByTestId('habit-quota-node').selectOption(ids.alpha);
  await page.getByTestId('habit-add').click();

  const card = page.locator('.px-hb-card', { hasText: 'Alpha hours' });
  const quota = card.locator('[data-testid^="quota-"]');
  await expect(quota).toContainText('45m / 1h this week on Alpha', { timeout: 30_000 });
  await expect(card.locator('[data-testid^="ring-"]')).toHaveAttribute('data-fill', '0.750');
  await expect(card.locator('[data-testid^="habit-quota-state-"]')).toHaveText('75% this week');
  // a quota is met by the clock: no check-off button
  await expect(card.locator('[data-testid^="habit-check-"]')).toHaveCount(0);

  // ── edit: count the whole vision → 75 min ≥ 1 h → met, streak 1 ──
  await card.locator('[data-testid^="habit-edit-"]').click();
  await expect(page.getByTestId('edit-kind')).toHaveValue('quota');
  await expect(page.getByTestId('edit-quota-hours')).toHaveValue('1');
  await page.getByTestId('edit-quota-node').selectOption(ids.v);
  await page.getByTestId('edit-save').click();
  await expect(quota).toContainText('1h 15m / 1h this week on Craft · met');
  await expect(card.locator('[data-testid^="habit-quota-state-"]')).toHaveText('Met ✓');
  await expect(card.locator('[data-testid^="streak-"]')).toHaveText('1');

  // ── the server kept it: wait for the upload, reload, still there ──
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
  await page.reload();
  await goto(page, 'habits');
  await expect(page.locator('.px-hb-card', { hasText: 'Alpha hours' }).locator('[data-testid^="quota-"]')).toContainText('on Craft · met', { timeout: 30_000 });
  if (process.env['SHOT_DIR']) await page.screenshot({ path: `${process.env['SHOT_DIR']}/habit-quota.png`, fullPage: true });
});
