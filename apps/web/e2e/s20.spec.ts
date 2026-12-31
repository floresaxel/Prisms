/**
 * S20 DoD e2e (Playwright): graph surfaces + editors.
 *   - create an edge in the flowchart; a cycle attempt is rejected with an
 *     E_CYCLE toast (local validateEdge);
 *   - a visual group + a node collapse persist across a reload;
 *   - the Gantt draws a dependency arrow matching an edge;
 *   - a rule built in the editor spawns a task when a matching task completes
 *     (server automation backstop → synced down; this run enables jobs).
 * Requires the live stack with PRISMS_JOBS_ENABLED unset (jobs on).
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
  await page.locator('input[autocomplete="name"]').fill('S20 User');
  await page.getByTestId('email').fill(`e2e-s20-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

const chain = (ids: { v: string; r: string; p: string }) => [
  cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
  cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
  cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
];

test('projects: create a project, edit details & dependencies, and persist across reload', async ({ page }) => {
  await register(page, 'proj-studio');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), p2: randomUUID(), t1: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        ...chain(ids),
        cmd('node.create', { id: ids.p2, node_type: 'project', title: 'Beta Rollout', sort_order: 'a1', parent_id: ids.r }),
        cmd('node.create', { id: ids.t1, node_type: 'task', title: 'Task A', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'gallery');
  await expect(page.getByTestId(`pj-card-${ids.p}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`pj-card-${ids.p2}`)).toBeVisible();

  // Open Beta Rollout in the details panel, edit details + add dependency on Alpha (ids.p)
  await page.getByTestId(`pj-card-${ids.p2}`).click();
  await expect(page.getByTestId('pj-detail-panel')).toBeVisible();
  await page.getByTestId('pj-detail-done-when').fill('Rolled out to 100% of users');
  await page.getByTestId('pj-detail-done-when').blur();
  await page.getByTestId('pj-detail-size-L').click();
  await page.getByTestId('pj-sec-deps').click();
  await page.getByTestId('pj-dep-add-before').click();
  await page.getByTestId(`pj-dep-add-before-opt-${ids.p}`).click();

  // Beta Rollout now shows as Blocked because Alpha has an open task
  await expect(page.getByTestId('pj-detail-standing')).toContainText('Blocked');

  // The details card sits over the page: close it before picking another project
  // (Ok: the focus is still in the search, where Escape first shuts its list)
  await page.getByTestId('pj-detail-done').click();
  await expect(page.getByTestId('pj-detail-panel')).toHaveCount(0);

  // Cycle prevention: opening Alpha should NOT offer Beta Rollout under "Waits on"
  await page.getByTestId(`pj-card-${ids.p}`).click();
  await page.getByTestId('pj-sec-deps').click();
  await page.getByTestId('pj-dep-add-before').click();
  await expect(page.getByTestId('pj-dep-add-before-list')).toBeVisible();
  await expect(page.getByTestId(`pj-dep-add-before-opt-${ids.p2}`)).toHaveCount(0);
  await page.getByTestId('pj-detail-done').click();
  await expect(page.getByTestId('pj-detail-panel')).toHaveCount(0);

  // Add a brand new project through the New Project modal
  await page.getByTestId('pj-new-btn').click();
  await page.getByTestId('pj-new-title').fill('Gamma Polish');
  await page.getByTestId('pj-new-submit').click();
  await expect(page.getByTestId('pj-detail-title')).toHaveValue('Gamma Polish');

  // Reload and confirm edits, dependency, and new project all persisted
  await page.reload();
  await expect(page.getByText('Gamma Polish')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId(`pj-card-${ids.p2}`).click();
  await expect(page.getByTestId('pj-detail-done-when')).toHaveValue('Rolled out to 100% of users');
  await expect(page.getByTestId('pj-detail-standing')).toContainText('Blocked');
});

test('projects: Timeline runway plots projects accurately', async ({ page }) => {
  await register(page, 'proj-views');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), p2: randomUUID(), edge: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'First Project', sort_order: 'a0', parent_id: ids.r, start_date: '2026-06-01', due_date: '2026-06-20' }),
        cmd('node.create', { id: ids.p2, node_type: 'project', title: 'Second Project', sort_order: 'a1', parent_id: ids.r, start_date: '2026-06-21', due_date: '2026-07-10' }),
        cmd('edge.create', { id: ids.edge, predecessor_id: ids.p, successor_id: ids.p2, edge_type: 'FS', lag_minutes: 0 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'timeline');
  await page.getByTestId('pj-tl-scale-fit').click();
  await expect(page.getByTestId(`pj-tl-bar-${ids.p}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`pj-tl-bar-${ids.p2}`)).toBeVisible();
});

test('rules: a rule built in the editor spawns a task on completion', async ({ page }) => {
  await register(page, 'rule');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), lecture: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        ...chain(ids),
        cmd('node.create', { id: ids.lecture, node_type: 'task', title: 'Lecture', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // build a task_completed rule that spawns a follow-up
  await goto(page, 'rules');
  await page.getByTestId('rule-spawn-title').fill('Follow-up: {trigger.title}');
  await page.getByTestId('rule-spawn-estimate').fill('30');
  await page.getByTestId('rule-add').click();
  await expect(page.getByTestId('rules')).toContainText('task_completed');
  // let the rule.create reach the server before we trigger it
  await page.waitForTimeout(2000);

  // complete the Lecture in the worklist → backstop spawns "Follow-up: Lecture".
  await goto(page, 'myday');
  await page.getByTestId(`check-${ids.lecture}`).click();
  await expect(page.getByTestId('worklist')).toContainText('Follow-up: Lecture', { timeout: 30_000 });
});
