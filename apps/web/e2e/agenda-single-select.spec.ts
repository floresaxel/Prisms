/**
 * Agenda: one thing on the grid is selected at a time. A new item being named
 * (the create card) and a placed block's card never show together — picking a
 * block closes the draft (kept if it has a title, dropped if empty), and a
 * press on empty grid while either is open only closes it — the next press
 * there starts a new item. Requires the live stack.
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

test('agenda: a block card and a create card are never open together', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Single Select');
  await page.getByTestId('email').fill(`e2e-single-select-${Date.now()}@prisms.test`);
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
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Placed Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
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
  // the block's own column: empty grid above it is where the drafts go
  const column = block.locator('xpath=..');
  const createCard = page.getByTestId('timeblock-create-card');
  const blockCard = page.getByTestId('timeblock-card');

  // 1. a titled draft, then a click on the block: the block's card opens alone
  //    and the draft is kept as a scheduled task
  await showHour(page, 7, hourPx);
  await column.click({ position: { x: 12, y: 8 * hourPx + 2 } });
  await expect(createCard).toBeVisible();
  await page.getByTestId('slot-draft-title').fill('Kept Draft');
  await showHour(page, 13, hourPx);
  await block.click();
  await expect(blockCard).toBeVisible();
  await expect(createCard).toHaveCount(0);
  await expect(page.getByTestId('slot-draft')).toHaveCount(0);
  await expect(page.locator('.px-cal-block', { hasText: 'Kept Draft' })).toHaveCount(1, { timeout: 30_000 });

  // 2. a press on empty grid only closes the block's card — no draft yet; the
  //    next press there opens the draft alone
  await showHour(page, 9, hourPx);
  await column.click({ position: { x: 12, y: 10 * hourPx + 2 } });
  await expect(blockCard).toHaveCount(0);
  await expect(createCard).toHaveCount(0);
  await expect(page.getByTestId('slot-draft')).toHaveCount(0);
  await column.click({ position: { x: 12, y: 10 * hourPx + 2 } });
  await expect(createCard).toBeVisible();
  await expect(blockCard).toHaveCount(0);

  // 2b. with a draft open, a press on empty grid closes it (empty: dropped) and starts no other
  await column.click({ position: { x: 12, y: 11 * hourPx + 2 } });
  await expect(createCard).toHaveCount(0);
  await expect(page.getByTestId('slot-draft')).toHaveCount(0);
  await column.click({ position: { x: 12, y: 10 * hourPx + 2 } });
  await expect(createCard).toBeVisible();

  // 3. an empty draft is dropped when a block is picked — nothing is made
  const before = await page.locator('.px-cal-block').count();
  await showHour(page, 13, hourPx);
  await block.click();
  await expect(blockCard).toBeVisible();
  await expect(createCard).toHaveCount(0);
  await expect(page.locator('.px-cal-block')).toHaveCount(before);
});
