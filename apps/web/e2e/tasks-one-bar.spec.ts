/**
 * Tasks' one bar (screens/Tasks.tsx TasksCaptureForm + components/TaskFind.tsx): the
 * capture bar only captures until its switch is on, then it searches every task.
 * The unit tests cover what matches; here it is the real page: focus, the
 * details card opening over the search, the dialog's own Escape, a deleted task.
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`, payload, schema_version: 1 });

test('the capture bar searches every task, only once its switch is on', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('One Bar');
  await page.getByTestId('email').fill(`e2e-one-bar-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 60_000 });

  const [v, r, p, plumber, invoice, cafe, done, gone] = Array.from({ length: 8 }, () => randomUUID()) as [string, string, string, string, string, string, string, string];
  const task = (id: string, title: string, sort: string) => cmd('node.create', { id, node_type: 'task', title, sort_order: sort, parent_id: p });
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: v, node_type: 'vision', title: 'Home', sort_order: 'a0' }),
        cmd('node.create', { id: r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: v }),
        cmd('node.create', { id: p, node_type: 'project', title: 'House', sort_order: 'a0', parent_id: r }),
        task(plumber, 'Call the plumber about the sink', 'a0'),
        task(invoice, 'Send the December invoice', 'a1'),
        task(cafe, 'Pick a Café for Lena', 'a2'),
        task(done, 'Send the November invoice', 'a3'),
        task(gone, 'Try the invoice app', 'a4'),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  const bar = page.getByTestId('activity-title');
  const panel = page.getByTestId('task-find');
  const toggle = page.getByTestId('task-find-toggle');
  const found = (id: string) => page.getByTestId(`task-find-${id}`);
  await expect(page.getByTestId(`task-row-${gone}`)).toBeVisible({ timeout: 30_000 });
  await expect(bar).toBeFocused();

  // ── capturing: typing never searches, "/" is only text, and Enter captures ──
  await page.keyboard.type('/call the plumber');
  await expect(bar).toHaveValue('/call the plumber');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(bar).toHaveValue('');
  await expect(page.getByTestId('inbox')).toContainText('/call the plumber');

  // ── the switch searches: the bar keeps its length, any word order, no accents needed ──
  const length = async () => (await bar.boundingBox())!.width;
  const side = page.locator('.px-capture-side');
  // Capture slides away once the title is sent: measure when it has
  await expect.poll(async () => { const was = await length(); await page.waitForTimeout(100); return (await length()) - was; }).toBe(0);
  const before = await length();
  await toggle.click();
  await expect(bar).toBeFocused();
  await page.keyboard.type('plumb');
  await expect(found(plumber)).toBeVisible();
  await bar.fill('lena cafe');
  await expect(found(cafe)).toHaveAttribute('aria-selected', 'true');
  expect(await length()).toBe(before);
  await expect(side).toHaveAttribute('inert');

  // ── Enter opens it over the search; Escape closes the card, and only the card ──
  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog');
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(bar).toHaveValue('lena cafe');
  await expect(panel).toBeVisible();
  await expect(bar).toBeFocused();

  // ── a row opens on a click; pressing beside the card leaves the search up too ──
  await found(cafe).click();
  await expect(card).toBeVisible();
  await page.mouse.click(5, 400);
  await expect(card).toHaveCount(0);
  await expect(panel).toBeVisible();

  // ── checked off and deleted elsewhere: still found, after the open ones ──
  const change = await page.request.post('/sync/upload', {
    data: { device_id: 'e2e-seed', commands: [cmd('node.check_off', { id: done, completed_at: new Date().toISOString() }), cmd('node.soft_delete', { id: gone })] },
  });
  expect(change.ok()).toBeTruthy();
  await bar.fill('invoice');
  await expect(found(gone)).toHaveAttribute('data-state', 'deleted', { timeout: 30_000 });
  await expect(found(done)).toHaveAttribute('data-state', 'done');
  await expect(panel.getByRole('option').first()).toHaveAttribute('data-testid', `task-find-${invoice}`);
  await page.getByTestId(`task-find-restore-${gone}`).click();
  await expect(found(gone)).toHaveAttribute('data-state', 'open');

  // ── nothing found: it can be captured instead, and Escape would have gone back ──
  await bar.fill('hang the curtains');
  await page.getByTestId('task-find-capture').click();
  await expect(bar).toHaveValue('hang the curtains');
  await expect(bar).toBeFocused();
  await expect(side).not.toHaveAttribute('inert');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('inbox')).toContainText('hang the curtains');

  // ── switching off goes back to capturing, with the half-typed title; so does a click elsewhere ──
  await bar.fill('half a thought');
  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(bar).toHaveValue('');
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await expect(bar).toHaveValue('half a thought');
  await expect(bar).toBeFocused();
  await expect(side).not.toHaveAttribute('inert');
  await toggle.click();
  await expect(panel).toBeVisible();
  await page.locator('h1', { hasText: 'Tasks' }).click();
  await expect(panel).toHaveCount(0);
  await expect(side).not.toHaveAttribute('inert');
});
