/**
 * Agenda: a click on a block's bottom edge (its resize handle) that doesn't
 * drag selects the block, as a click anywhere else on it does; a drag there
 * still only changes how long it is. Requires the live stack.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { dateIn, weekCol } from './util/agenda';
import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

/** Bring `hour` near the top of every calendar scroller. */
async function showHour(page: Page, hour: number, hourPx: number): Promise<void> {
  await page.evaluate(
    ([h, px]) => {
      for (const el of document.querySelectorAll<HTMLElement>('.px-cal-scroll')) el.scrollTop = Math.max(0, h * px - 20);
    },
    [hour, hourPx] as const,
  );
}

test('agenda: a click on a block’s edge selects it; a drag there resizes it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Edge Select');
  await page.getByTestId('email').fill(`e2e-edge-select-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  // one placed block, mid-afternoon tomorrow (New York)
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID(), b: randomUUID() };
  const at = (hourUtc: number) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(hourUtc, 0, 0, 0);
    return d.toISOString();
  };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'V', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Edge Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
        cmd('block.create', { id: ids.b, task_id: ids.t, starts_at: at(19), ends_at: at(20) }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'agenda');
  await weekCol(page, dateIn(at(19), 'America/New_York')); // tomorrow may be in next week's columns
  const block = page.getByTestId(`block-${ids.b}`);
  await expect(block).toBeVisible({ timeout: 30_000 });
  const hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));
  const blockCard = page.getByTestId('timeblock-card');
  const edge = page.getByTestId(`resize-${ids.b}`);
  await showHour(page, 13, hourPx);

  // 1. a click on the edge selects the block (its card opens), its length unchanged
  await edge.click();
  await expect(blockCard).toBeVisible();
  await expect(block).toHaveAttribute('data-duration-min', '60');

  // 2. a press on empty grid deselects it
  await block.locator('xpath=..').click({ position: { x: 12, y: 10 * hourPx + 2 } });
  await expect(blockCard).toHaveCount(0);

  // 3. a drag on the edge resizes it and selects nothing
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + hourPx / 2, { steps: 6 });
  await page.mouse.up();
  await expect(block).not.toHaveAttribute('data-duration-min', '60', { timeout: 15_000 });
  await expect(blockCard).toHaveCount(0);
});
