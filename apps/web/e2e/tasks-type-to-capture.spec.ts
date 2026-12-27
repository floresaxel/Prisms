import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`, payload, schema_version: 1 });

/**
 * Type to capture (type-to-capture.ts): on Tasks, typing goes into the capture bar
 * — on open, after clicking a tab or the page, after closing a card — while a task's
 * title being renamed and the details card keep their own typing.
 */
test('typing on Tasks goes into the capture bar, unless another field has focus', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Ttc User');
  await page.getByTestId('email').fill(`e2e-type-capture-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 60_000 });
  const [v, r, p, a] = Array.from({ length: 4 }, () => randomUUID());
  await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: v, node_type: 'vision', title: 'V', sort_order: 'a0' }),
        cmd('node.create', { id: r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: v }),
        cmd('node.create', { id: p, node_type: 'project', title: 'Garden', sort_order: 'a0', parent_id: r }),
        cmd('node.create', { id: a, node_type: 'task', title: 'Order mulch', sort_order: 'a0', parent_id: p }),
      ],
    },
  });
  await goto(page, 'tasks');
  const bar = page.getByTestId('activity-title');
  await expect(page.getByTestId(`task-row-${a}`)).toBeVisible({ timeout: 30_000 });

  // 1. on open, typing goes straight in
  await expect(bar).toBeFocused();
  await page.keyboard.type('Buy seeds');
  await expect(bar).toHaveValue('Buy seeds');
  await page.keyboard.press('Enter');
  await expect(bar).toHaveValue('');

  // 2. after clicking a tab (not a field), typing still lands in the bar
  await page.getByTestId('tasks-tab-bystatus').click();
  await page.keyboard.type('Water');
  await expect(bar).toHaveValue('Water');

  // 3. after clicking empty page, too
  await page.locator('h1', { hasText: 'Tasks' }).click();
  await page.keyboard.type(' beds');
  await expect(bar).toHaveValue('Water beds');

  // 4. renaming a task title keeps its own typing
  await page.getByTestId('tasks-tab-byproject').click();
  const title = page.getByTestId(`title-${a}`);
  await title.click(); // opens the task…
  await expect(page.getByTestId(`task-open-${a}`)).toBeVisible();
  await title.click(); // …where its title renames
  await page.keyboard.type('X');
  await expect(bar).toHaveValue('Water beds');
  await expect(page.getByTestId(`title-input-${a}`)).toHaveValue(/X/);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(`title-input-${a}`)).toHaveCount(0);

  // 5. the details card's fields keep theirs
  await page.getByTestId(`task-details-${a}`).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.type('zz');
  await expect(bar).toHaveValue('Water beds');
  await page.getByTestId('td-done').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.type('!');
  await expect(bar).toHaveValue('Water beds!');
});
