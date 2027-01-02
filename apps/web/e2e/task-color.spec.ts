/**
 * A task's colour, picked from the circle in its details: the To schedule list,
 * the button that opens it and the task's block on the calendar all wear it, and
 * it is still there after a reload. Auto gives the task its vision's colour back.
 *
 * Needs the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { nextWeek, openToSchedule, showNextWeek } from './util/agenda';
import { registerFast } from './util/auth';
import { goto } from './util/nav';

const TZ = 'America/New_York';
const ROSE = '#e11d48';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

test('a colour picked in the task details shows in To schedule and on the calendar', async ({ page }) => {
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), loose: randomUUID(), placed: randomUUID(), block: randomUUID() };
  const day = nextWeek(TZ)[3];
  await registerFast(page, 'task-color', {
    commands: [
      cmd('node.create', { id: ids.v, node_type: 'vision', title: 'V', sort_order: 'a0' }),
      cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: ids.v }),
      cmd('node.create', { id: ids.p, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: ids.r }),
      cmd('node.create', { id: ids.loose, node_type: 'task', title: 'Still to place', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
      cmd('node.create', { id: ids.placed, node_type: 'task', title: 'Already placed', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 60 }),
      cmd('block.create', { id: ids.block, task_id: ids.placed, starts_at: `${day}T19:00:00.000Z`, ends_at: `${day}T20:00:00.000Z` }),
    ],
  });
  const colourOf = (testId: string) => page.getByTestId(testId).evaluate((el) => getComputedStyle(el).getPropertyValue('--px-vc').trim());
  const circle = page.getByTestId('td-color');
  const close = async () => {
    await page.getByTestId('td-done').click();
    await expect(page.getByTestId('td-dialog')).toHaveCount(0);
  };

  await goto(page, 'agenda');
  await showNextWeek(page, TZ);
  await expect(page.getByTestId(`block-${ids.block}`)).toBeVisible({ timeout: 30_000 });
  await openToSchedule(page);
  const row = `todo-${ids.loose}`;
  const before = await colourOf(row);
  expect(before).not.toBe(ROSE);

  // ── the task still to schedule: its row opens the details, the circle the palette ──
  await page.getByTestId(row).click();
  await expect(circle).toHaveAttribute('aria-label', 'Colour: Auto');
  await circle.click();
  await expect(page.getByTestId('td-color-pop').getByRole('radio')).toHaveCount(21);
  await page.getByTestId('td-color-rose').click();
  await expect(page.getByTestId('td-color-pop')).toHaveCount(0);
  await expect(circle).toHaveAttribute('aria-label', 'Colour: Rose');
  await close();
  await expect.poll(() => colourOf(row)).toBe(ROSE);
  await expect(page.locator('.px-ag-dock-dots i').first()).toHaveAttribute('style', new RegExp(ROSE));

  // ── the one on the calendar: picked from the All tasks list, worn by its block ──
  await page.getByTestId('todo-list-pick').click();
  await page.getByRole('option', { name: /All tasks/ }).click();
  await page.getByTestId(`todo-${ids.placed}`).click();
  await circle.click();
  await page.getByTestId('td-color-rose').click();
  await close();
  await expect.poll(() => colourOf(`block-${ids.block}`)).toBe(ROSE);

  // ── kept over a reload, and Auto takes it off again ──
  await page.reload();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 30_000 });
  await openToSchedule(page);
  await expect.poll(() => colourOf(row)).toBe(ROSE);
  await page.getByTestId(row).click();
  await circle.click();
  await expect(page.getByTestId('td-color-rose')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('td-color-auto').click();
  await expect(circle).toHaveAttribute('aria-label', 'Colour: Auto');
  await close();
  await expect.poll(() => colourOf(row)).toBe(before);
});
