/**
 * Task IDs and task templates (Plan › Projects) against the live stack: keep a
 * task as a template from its row, edit it, make tasks from it in two projects,
 * and read the IDs on the cards. The numbers come from the database, so this is
 * the part the unit tests cannot show: "#1" for the first task, and "#T1-…" on
 * every task made from template T1, after the template itself is gone too.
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

async function register(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Template User');
  await page.getByTestId('email').fill(`e2e-templates-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

async function synced(page: Page): Promise<void> {
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
}

test('a task kept as a template makes tasks that share its ID', async ({ page }) => {
  test.setTimeout(90_000);
  await register(page);
  const [v, r, launch, garden, report, plain] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
  const node = (id: string, node_type: string, title: string, parent_id: string | null, extra: Record<string, unknown> = {}) =>
    cmd('node.create', { id, node_type, title, sort_order: 'a0', ...(parent_id ? { parent_id } : {}), ...extra });
  const res = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e',
      commands: [
        node(v, 'vision', 'Work', null),
        node(r, 'roadmap', 'This year', v),
        node(launch, 'project', 'Launch', r),
        node(garden, 'project', 'Garden', r, { sort_order: 'a1' }),
        node(report, 'task', 'Weekly report', launch, { estimate_minutes: 90, description: 'Numbers first', attributes: { location: 'Desk' } }),
        cmd('step.add', { id: randomUUID(), task_id: report, title: 'Draft', sort_order: 'a0' }),
        cmd('step.add', { id: randomUUID(), task_id: report, title: 'Send', sort_order: 'a1' }),
        node(plain, 'task', 'Book the venue', launch, { sort_order: 'a1' }),
      ],
    },
  });
  expect(res.ok()).toBe(true);

  await goto(page, 'projects');
  await page.getByRole('tab', { name: 'List' }).click();
  await page.getByTestId(`pj-row-${launch}`).click();
  const tasks = (project: string) => page.getByTestId(`pj-tasks-${project}`);
  await expect(tasks(launch)).toContainText('Weekly report');

  // keep it as a template, and open that template from the same button
  await tasks(launch).getByText('Weekly report').hover();
  await page.getByTestId(`pj-task-tpl-${report}`).click();
  await expect(page.getByTestId(`pj-task-tpl-${report}`)).toHaveAttribute('title', /Saved as a template/);
  await page.getByTestId(`pj-task-tpl-${report}`).click();
  const dialog = page.getByTestId('tpl-dialog');
  await expect(page.getByTestId('tpl-title')).toHaveValue('Weekly report');
  await expect(page.getByTestId('tpl-hours')).toHaveValue('1.5');
  await expect(page.getByTestId('tpl-location')).toHaveValue('Desk');
  await expect(page.getByTestId('tpl-details')).toHaveValue('Numbers first');
  await expect(page.getByTestId('tpl-steps').getByRole('textbox')).toHaveCount(2);
  await expect(dialog.getByText('T1', { exact: true }).first()).toBeVisible({ timeout: 30_000 });

  // change it: a new name, and one more step
  await page.getByTestId('tpl-title').fill('Friday report');
  await page.getByTestId('tpl-title').blur();
  await page.getByTestId('tpl-step-new').fill('File it');
  await page.getByTestId('tpl-step-new').press('Enter');
  await expect(page.getByTestId('tpl-steps').getByRole('textbox')).toHaveCount(3);

  // add it to the other project from here…
  await page.getByTestId('tpl-add-btn').click();
  await page.getByTestId(`tpl-add-to-opt-${garden}`).click();
  await expect(page.getByTestId('tpl-added')).toContainText('Garden');
  await page.getByTestId('tpl-done').click();
  await expect(dialog).toHaveCount(0);

  // …and to this one from under its tasks
  await page.getByTestId(`pj-tpl-add-to-${launch}`).click();
  await page.getByTestId(`pj-tpl-add-to-${launch}-pop`).getByText('Friday report').click();
  await expect(tasks(launch)).toContainText('Friday report');
  await synced(page);

  const idOf = async (project: string, title: string, expected: string, steps = 0) => {
    await tasks(project).getByText(title).click();
    await expect(page.getByTestId('td-ref')).toHaveText(expected, { timeout: 30_000 });
    if (steps) await expect(page.getByTestId('td-steps')).toContainText(`0 of ${steps}`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('td-dialog')).toHaveCount(0);
  };
  await idOf(launch, 'Weekly report', '#1'); // the original is not from the template
  await idOf(launch, 'Book the venue', '#2');
  await idOf(launch, 'Friday report', '#T1-4', 3);
  await page.getByTestId(`pj-row-${garden}`).click();
  await idOf(garden, 'Friday report', '#T1-3');

  // the template goes; the tasks made from it, and their IDs, stay
  await page.getByTestId('pj-templates-btn').click();
  await page.getByTestId('tpl-delete').click();
  await page.getByTestId('tpl-delete-confirm').click();
  await expect(page.getByTestId('tpl-new-form')).toBeVisible();
  await page.getByTestId('tpl-done').click();
  await synced(page);
  await page.reload();
  await page.getByRole('tab', { name: 'List' }).click();
  await page.getByTestId(`pj-row-${garden}`).click();
  await idOf(garden, 'Friday report', '#T1-3');

  // templates are no tasks: none on the Tasks tab
  await goto(page, 'tasks');
  await expect(page.getByText('Friday report')).toHaveCount(2);
});
