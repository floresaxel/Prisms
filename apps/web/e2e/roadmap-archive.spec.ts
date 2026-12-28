/**
 * Plan › Roadmap: a vision's current roadmap, its alternates, and the archive
 * (graph/archive.ts), against the live stack.
 *
 * Picking an alternate asks: switch the vision over to it, or just view it.
 * Switching archives the roadmap that was current: its projects and tasks leave
 * every list and the project pickers, and show only under Projects › Archived and
 * Tasks › Archived — until the roadmap is restored. Requires the live stack.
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
  await page.locator('input[autocomplete="name"]').fill('Archive User');
  await page.getByTestId('email').fill(`e2e-rmarch-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

async function synced(page: Page): Promise<void> {
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
}

test('switching roadmaps archives the old one’s projects and tasks, and restoring brings them back', async ({ page }) => {
  test.setTimeout(150_000);
  await register(page);

  //   Launch (vision)
  //   ├─ Plan A (roadmap, current) ── Alpha (project) ── Write the brief (task)
  //   └─ Plan B (roadmap, alternate) ── Beta (project) ── Call the venue (task)
  const id = { v: randomUUID(), ra: randomUUID(), rb: randomUUID(), pa: randomUUID(), pb: randomUUID(), ta: randomUUID(), tb: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: id.v, node_type: 'vision', title: 'Launch', sort_order: 'a0', attributes: { color: 'blue' } }),
        cmd('node.create', { id: id.ra, node_type: 'roadmap', title: 'Plan A', sort_order: 'a0', parent_id: id.v }),
        cmd('node.create', { id: id.rb, node_type: 'roadmap', title: 'Plan B', sort_order: 'a1', parent_id: id.v }),
        cmd('node.create', { id: id.pa, node_type: 'project', title: 'Alpha', sort_order: 'a0', parent_id: id.ra }),
        cmd('node.create', { id: id.pb, node_type: 'project', title: 'Beta', sort_order: 'a0', parent_id: id.rb }),
        cmd('node.create', { id: id.ta, node_type: 'task', title: 'Write the brief', sort_order: 'a0', parent_id: id.pa, estimate_minutes: 30 }),
        cmd('node.create', { id: id.tb, node_type: 'task', title: 'Call the venue', sort_order: 'a0', parent_id: id.pb, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // --- the switcher: Plan A is the current roadmap; picking Plan B asks first ---
  await goto(page, 'roadmap');
  await page.getByTestId('rm-switch').click({ timeout: 30_000 });
  await expect(page.getByTestId(`rm-standing-${id.ra}`)).toHaveText('Current');
  await expect(page.getByTestId(`rm-item-${id.rb}`)).toHaveAttribute('data-standing', 'alternate');
  await page.getByTestId(`rm-item-${id.rb}`).click();
  const dialog = page.getByTestId('rm-switch-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('rm-switch-archives')).toContainText('“Plan A” is archived');
  await expect(page.getByTestId('rm-switch-archives')).toContainText('1 project and 1 task');

  // Just view: Plan B opens as an alternate, nothing changes
  await page.getByTestId('rm-switch-view').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('rm-detail')).toHaveAttribute('data-roadmap', id.rb);
  await expect(page.getByTestId('rm-standing-note')).toContainText('Alternate');
  await expect(page.getByTestId('rm-standing-text')).toContainText('“Plan A”');

  // --- switch, from the roadmap itself: no "Just view" now, it is already on screen ---
  await page.getByTestId('rm-note-switch').click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('rm-switch-view')).toHaveCount(0);
  await page.getByTestId('rm-switch-confirm').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('rm-standing-note')).toHaveCount(0);
  await page.getByTestId('rm-switch').click();
  await expect(page.getByTestId(`rm-standing-${id.rb}`)).toHaveText('Current');
  await expect(page.getByTestId(`rm-standing-${id.ra}`)).toHaveText('Archived');
  await page.keyboard.press('Escape');
  await synced(page);

  // --- Tasks: Plan A's task is only under Archived, and Alpha is not offered to capture into ---
  await goto(page, 'tasks');
  await expect(page.getByText('Call the venue').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Write the brief')).toHaveCount(0);
  await page.getByTestId('capture-project').click();
  await expect(page.getByTestId(`capture-project-opt-${id.pb}`)).toBeVisible();
  await expect(page.getByTestId(`capture-project-opt-${id.pa}`)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId('tasks-closed-open').click();
  await page.getByTestId('closed-view-archived').click();
  await expect(page.getByTestId(`archived-${id.ta}`)).toContainText('Write the brief');
  await expect(page.getByTestId(`archived-${id.ta}`)).toContainText('Alpha');
  await expect(page.getByTestId(`archived-${id.tb}`)).toHaveCount(0);

  // --- Projects: Alpha is only under Archived; Restore brings Plan A back as an alternate ---
  await goto(page, 'projects');
  await expect(page.getByTestId(`pj-card-${id.pb}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`pj-card-${id.pa}`)).toHaveCount(0);
  await page.getByTestId('pj-filter-standing-archived').click();
  await expect(page.getByTestId(`pj-card-${id.pa}`)).toBeVisible();
  await expect(page.getByTestId(`pj-card-${id.pb}`)).toHaveCount(0);
  await page.getByTestId(`pj-archive-restore-${id.ra}`).click();
  // the archive empties, so the filter goes back to every project — both of them
  await expect(page.getByTestId('pj-filter-standing-archived')).toHaveCount(0);
  await expect(page.getByTestId(`pj-card-${id.pa}`)).toBeVisible();
  await expect(page.getByTestId(`pj-card-${id.pb}`)).toBeVisible();
  await synced(page);

  // a reload agrees: it all went out as real commands
  await page.reload();
  await goto(page, 'roadmap');
  await page.getByTestId('rm-switch').click({ timeout: 30_000 });
  await expect(page.getByTestId(`rm-standing-${id.rb}`)).toHaveText('Current');
  await expect(page.getByTestId(`rm-item-${id.ra}`)).toHaveAttribute('data-standing', 'alternate');
});
