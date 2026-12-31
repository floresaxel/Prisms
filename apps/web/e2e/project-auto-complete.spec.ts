/**
 * Plan › Projects: a project is never completed by hand. It completes itself once
 * every task in it is done, and then leaves the project pickers (nothing new is
 * assigned to it). Reopen, offered only on a complete project, brings it back into
 * the pickers even at 100%. Requires the live stack.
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

async function register(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Complete User');
  await page.getByTestId('email').fill(`e2e-pjdone-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

test('a project completes from its tasks, leaves the pickers, and Reopen brings it back', async ({ page }) => {
  test.setTimeout(150_000);
  await register(page);

  //   Launch (vision) ── Plan (roadmap)
  //     ├─ Shipped (project) ── Write the brief (task, done)
  //     └─ Ongoing (project) ── Call the venue (task, open)
  const id = { v: randomUUID(), r: randomUUID(), done: randomUUID(), open: randomUUID(), td: randomUUID(), to: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: id.v, node_type: 'vision', title: 'Launch', sort_order: 'a0', attributes: { color: 'blue' } }),
        cmd('node.create', { id: id.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: id.v }),
        cmd('node.create', { id: id.done, node_type: 'project', title: 'Shipped', sort_order: 'a0', parent_id: id.r }),
        cmd('node.create', { id: id.open, node_type: 'project', title: 'Ongoing', sort_order: 'a1', parent_id: id.r }),
        cmd('node.create', { id: id.td, node_type: 'task', title: 'Write the brief', sort_order: 'a0', parent_id: id.done }),
        cmd('node.create', { id: id.to, node_type: 'task', title: 'Call the venue', sort_order: 'a0', parent_id: id.open }),
        cmd('node.check_off', { id: id.td, completed_at: new Date(Date.now() - 3_600_000).toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // --- the complete project is not offered to capture into; the open one is ---
  await goto(page, 'tasks');
  await expect(page.getByText('Call the venue').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('capture-project').click();
  await expect(page.getByTestId(`capture-project-opt-${id.open}`)).toBeVisible();
  await expect(page.getByTestId(`capture-project-opt-${id.done}`)).toHaveCount(0);
  await page.keyboard.press('Escape');

  // --- an open project has no Complete button (and nothing to reopen) ---
  await goto(page, 'projects');
  await page.getByTestId(`pj-card-${id.open}`).click({ timeout: 30_000 });
  await expect(page.getByTestId('pj-detail-panel')).toBeVisible();
  await expect(page.getByTestId('pj-detail-complete')).toHaveCount(0);
  await expect(page.getByTestId('pj-detail-reopen')).toHaveCount(0);
  await page.getByTestId('pj-detail-done').click();

  // --- the complete one offers Reopen ---
  await page.getByTestId(`pj-card-${id.done}`).click();
  await expect(page.getByTestId('pj-detail-panel')).toBeVisible();
  await expect(page.getByTestId('pj-detail-complete')).toHaveCount(0);
  await page.getByTestId('pj-detail-panel').screenshot({ path: 'test-results/project-auto-complete-done.png' });
  await page.getByTestId('pj-detail-reopen').click();
  await expect(page.getByTestId('pj-detail-reopen')).toHaveCount(0);
  await page.getByTestId('pj-detail-panel').screenshot({ path: 'test-results/project-auto-complete-reopened.png' });
  await page.getByTestId('pj-detail-done').click();

  // --- reopened at 100%, it is offered again ---
  await goto(page, 'tasks');
  await page.getByTestId('capture-project').click({ timeout: 30_000 });
  await expect(page.getByTestId(`capture-project-opt-${id.done}`)).toBeVisible();
});
