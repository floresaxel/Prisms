/**
 * Agenda: the header's Focus time puts one session on the calendar that holds up to
 * five tasks. They are pooled on its card, count as scheduled, are finished from it,
 * and are all still there once the server has them. Requires the live stack.
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { goto } from './util/nav';

test.setTimeout(120_000);

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});
const NAMES = ['Write the outline', 'Answer the reviewers', 'Fix the figures', 'Check the references', 'Send the draft', 'Book the room'];

test('agenda: focus time pools up to five tasks in one session', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Focus Time');
  await page.getByTestId('email').fill(`e2e-focus-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  const [v, r, p] = [randomUUID(), randomUUID(), randomUUID()];
  const tasks = NAMES.map((title) => ({ id: randomUUID(), title }));
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: v, node_type: 'vision', title: 'V', sort_order: 'a0' }),
        cmd('node.create', { id: r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: v }),
        cmd('node.create', { id: p, node_type: 'project', title: 'Thesis', sort_order: 'a0', parent_id: r }),
        ...tasks.map((t, i) => cmd('node.create', { id: t.id, node_type: 'task', title: t.title, sort_order: `a${i}`, parent_id: p, estimate_minutes: 30 })),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'agenda');
  await expect(page.getByTestId('agenda-sched-count')).toHaveText('6', { timeout: 30_000 });

  // 1. the button drafts a session, its search open on the tasks
  await page.getByTestId('agenda-focus-time').click();
  const card = page.getByTestId('timeblock-create-card');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('focus-add')).toBeFocused();

  // 2. five go in (one found by typing), and no sixth
  await page.keyboard.type('refer');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`focus-task-${tasks[3]!.id}`)).toBeVisible();
  for (const i of [0, 1, 2, 4]) await page.getByTestId(`focus-add-opt-${tasks[i]!.id}`).click();
  await expect(page.getByTestId('focus-count')).toContainText('5 of 5');
  await expect(page.getByTestId('focus-add')).toHaveCount(0);
  await expect(page.getByTestId('focus-sum')).toContainText('2h 30m of tasks');
  await page.getByTestId('tb-dur-fit').click();
  await expect(page.getByTestId('focus-sum')).not.toContainText('over');
  await page.getByTestId('tb-save').click();
  await expect(card).toHaveCount(0);

  // 3. one block, listing its tasks; only the task left out is still to schedule
  const block = page.locator('.px-cal-block--focus');
  await expect(block).toHaveCount(1);
  await expect(block).toHaveAttribute('data-focus', '5');
  await expect(block).toHaveAttribute('data-duration-min', '150');
  await expect(block).toContainText('Focus time');
  await expect(block).toContainText('Check the references');
  await expect(page.getByTestId('agenda-sched-count')).toHaveText('1');

  // 4. worked through from its card
  await block.click();
  await expect(page.getByTestId('timeblock-card')).toBeVisible();
  await page.getByTestId(`focus-check-${tasks[3]!.id}`).click();
  await expect(page.getByTestId(`focus-check-${tasks[3]!.id}`)).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId(`focus-remove-${tasks[4]!.id}`).click();
  await expect(page.getByTestId('focus-count')).toContainText('4 of 5');
  await page.getByTestId('tb-close').click();
  await expect(page.getByTestId('agenda-sched-count')).toHaveText('2');
  await expect(block.locator('.px-cal-focus--done')).toHaveText('Check the references');

  // 5. another device, which has only what the server gives it, shows the same session
  const elsewhere = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1440, height: 900 } });
  const other = await elsewhere.newPage();
  await other.goto('/agenda');
  const theirs = other.locator('.px-cal-block--focus');
  await expect(theirs).toHaveAttribute('data-focus', '4', { timeout: 45_000 });
  await expect(theirs.locator('.px-cal-focus--done')).toHaveText('Check the references');
  await elsewhere.close();

  // 6. deleted and taken back, it comes back with its tasks
  await block.click();
  await page.getByTestId('tb-delete').click();
  await expect(block).toHaveCount(0);
  await expect(page.getByTestId('agenda-sched-count')).toHaveText('5');
  await page.getByTestId('agenda-toast-undo').click();
  await expect(block).toHaveAttribute('data-focus', '4');
});
