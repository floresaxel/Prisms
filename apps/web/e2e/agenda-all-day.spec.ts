/**
 * Agenda all-day items, calendar-style: a task dropped on a day's header is
 * scheduled for that whole day (its local midnight → the next), shown in the
 * header's all-day lane, never on the hour grid. It can be carried back into
 * the hours, a timed block can be carried up into the lane, and the cards'
 * "All day" toggle does the same. Requires the live stack.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { nextWeek, openToSchedule, showNextWeek } from './util/agenda';
import { goto } from './util/nav';

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';
const TZ = 'America/New_York';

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

interface BlockRow {
  all_day: boolean;
  local_start: string;
  hours: number;
}

test('agenda: a task dropped on a day header is scheduled all day, and moves between the lane and the hours', async ({ page }) => {
  const sql = postgres(DB_URL);
  /** The task's one live block, as Postgres has it: all-day flag, New York start time, length in hours. */
  const blockOf = async (taskId: string): Promise<BlockRow | null> => {
    const rows = await sql<BlockRow[]>`
      SELECT all_day,
             to_char(starts_at AT TIME ZONE ${TZ}, 'HH24:MI') AS local_start,
             round(extract(epoch FROM ends_at - starts_at) / 3600)::int AS hours
      FROM schedule_blocks WHERE task_id = ${taskId} AND deleted_at IS NULL`;
    return rows[0] ?? null;
  };
  try {
    await page.goto('/');
    await page.getByRole('link', { name: 'Register' }).click();
    await page.locator('input[autocomplete="name"]').fill('All Day');
    await page.getByTestId('email').fill(`e2e-all-day-${Date.now()}@prisms.test`);
    await page.getByTestId('password').fill('e2e-password-123');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('sync-state')).toBeVisible();

    // two tasks: one to drop on a header, one already placed at a time (next Thursday, 2pm New York).
    // Next week is shown whole, every day of it to come: its columns are week[0] (Monday) … week[6].
    const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t1: randomUUID(), t2: randomUUID(), b2: randomUUID() };
    const week = nextWeek(TZ);
    const at = (col: number, hourUtc: number) => `${week[col]}T${String(hourUtc).padStart(2, '0')}:00:00.000Z`;
    const seed = await page.request.post('/sync/upload', {
      data: {
        device_id: 'e2e-seed',
        commands: [
          cmd('node.create', { id: ids.v, node_type: 'vision', title: 'V', sort_order: 'a0' }),
          cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: ids.v }),
          cmd('node.create', { id: ids.p, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: ids.r }),
          cmd('node.create', { id: ids.t1, node_type: 'task', title: 'Whole Day Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 90 }),
          cmd('node.create', { id: ids.t2, node_type: 'task', title: 'Timed Task', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 60 }),
          cmd('block.create', { id: ids.b2, task_id: ids.t2, starts_at: at(3, 19), ends_at: at(3, 20) }),
        ],
      },
    });
    expect(seed.ok()).toBeTruthy();

    await goto(page, 'agenda');
    await showNextWeek(page, TZ);
    await expect(page.getByTestId(`block-${ids.b2}`)).toBeVisible({ timeout: 30_000 });
    const hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));

    // 1. hold the task row (the To schedule list, up over the rail) and let go over Tuesday's header: it lands in the all-day lane
    await openToSchedule(page);
    const row = page.getByTestId(`todo-${ids.t1}`);
    await row.hover();
    await page.mouse.down();
    await expect(page.locator('.px-cal-drop').first()).toBeVisible({ timeout: 5000 });
    // an empty lane is no more than its border: aim at the day's name, the header takes the drop
    await page.getByTestId('day-head-1').hover();
    await page.mouse.up();
    const lane1 = page.getByTestId('allday-1');
    await expect(lane1.locator('.px-cal-allday-item', { hasText: 'Whole Day Task' })).toBeVisible();
    // …it has left the to-schedule list (it IS scheduled), and is nowhere on the hour grid
    await expect(page.getByTestId(`todo-${ids.t1}`)).toHaveCount(0);
    await expect(page.locator('.px-cal-block', { hasText: 'Whole Day Task' })).toHaveCount(0);
    await expect.poll(() => blockOf(ids.t1), { timeout: 30_000 }).toEqual({ all_day: true, local_start: '00:00', hours: 24 });

    // 2. click it: its card says All day, with no times to edit
    await lane1.locator('.px-cal-allday-item', { hasText: 'Whole Day Task' }).click();
    const card = page.getByTestId('timeblock-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('tb-allday-meta')).toContainText('All day');
    await expect(card.getByTestId('tb-start')).toHaveCount(0);
    await expect(card.getByTestId('tb-toggle-allday')).toHaveAttribute('aria-pressed', 'true');

    // 3. All day off: it takes a 9am slot as long as its estimate (90 min)
    await card.getByTestId('tb-toggle-allday').click();
    await expect(lane1.locator('.px-cal-allday-item')).toHaveCount(0);
    await expect(page.locator('.px-cal-block', { hasText: 'Whole Day Task' })).toBeVisible();
    await expect.poll(() => blockOf(ids.t1), { timeout: 30_000 }).toEqual({ all_day: false, local_start: '09:00', hours: 2 });

    // 4. …and back on
    await expect(card.getByTestId('tb-toggle-allday')).toHaveAttribute('aria-pressed', 'false');
    await card.getByTestId('tb-toggle-allday').click();
    await expect(lane1.locator('.px-cal-allday-item', { hasText: 'Whole Day Task' })).toBeVisible();
    await expect.poll(() => blockOf(ids.t1), { timeout: 30_000 }).toEqual({ all_day: true, local_start: '00:00', hours: 24 });
    await page.getByTestId('tb-close').click();
    await expect(card).toHaveCount(0);

    // 5. carry the all-day item down into Tuesday's hours: it becomes a timed block at the drop
    const chip = lane1.locator('.px-cal-allday-item', { hasText: 'Whole Day Task' });
    await chip.hover();
    await page.mouse.down();
    await expect(page.locator('.px-cal-drop').first()).toBeVisible({ timeout: 5000 });
    await showHour(page, 10, hourPx);
    // held by its middle: aim 45 min (half its 90) below 11:00
    await page.getByTestId('drop-col-1').hover({ position: { x: 20, y: 11 * hourPx + 0.75 * hourPx } });
    await page.mouse.up();
    await expect(lane1.locator('.px-cal-allday-item')).toHaveCount(0);
    await expect(page.locator('.px-cal-block', { hasText: 'Whole Day Task' })).toBeVisible();
    await expect.poll(() => blockOf(ids.t1), { timeout: 30_000 }).toEqual({ all_day: false, local_start: '11:00', hours: 2 });

    // 6. carry a timed block up onto another day's header: it becomes that day's all-day item
    await showHour(page, 13, hourPx);
    const timed = page.getByTestId(`block-${ids.b2}`);
    await timed.hover();
    await page.mouse.down();
    await expect(page.locator('.px-cal-drop').first()).toBeVisible({ timeout: 5000 });
    await page.getByTestId('day-head-4').hover();
    await page.mouse.up();
    await expect(page.getByTestId('allday-4').locator('.px-cal-allday-item', { hasText: 'Timed Task' })).toBeVisible();
    await expect(page.getByTestId(`block-${ids.b2}`)).toHaveCount(0);
    await expect.poll(() => blockOf(ids.t2), { timeout: 30_000 }).toEqual({ all_day: true, local_start: '00:00', hours: 24 });

    // 7. a new item drawn on the grid with "All day" on lands in the lane, not the hours
    await showHour(page, 7, hourPx);
    await page.getByTestId('day-body-2').click({ position: { x: 12, y: 8 * hourPx + 2 } });
    const create = page.getByTestId('timeblock-create-card');
    await expect(create).toBeVisible();
    await page.getByTestId('slot-draft-title').fill('Offsite');
    await create.getByTestId('tb-toggle-allday').click();
    await expect(create.getByTestId('tb-start')).toHaveCount(0);
    await create.getByTestId('tb-save').click();
    await expect(page.getByTestId('allday-2').locator('.px-cal-allday-item', { hasText: 'Offsite' })).toBeVisible();
    await expect(page.locator('.px-cal-block', { hasText: 'Offsite' })).toHaveCount(0);

    // 8. what synced back down says the same after a reload: the flag made the round trip
    await expect
      .poll(
        async () =>
          (await sql`SELECT 1 FROM schedule_blocks b JOIN nodes n ON n.id = b.task_id
                     WHERE n.title = 'Offsite' AND b.all_day AND b.deleted_at IS NULL AND n.user_id = b.user_id
                       AND b.user_id = (SELECT user_id FROM nodes WHERE id = ${ids.t1})`).length,
        { timeout: 30_000 },
      )
      .toBe(1);
    await page.reload();
    await showNextWeek(page, TZ); // the page opens on this week again
    await expect(page.getByTestId('allday-4').locator('.px-cal-allday-item', { hasText: 'Timed Task' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('allday-2').locator('.px-cal-allday-item', { hasText: 'Offsite' })).toBeVisible();
    await expect(page.locator('.px-cal-block', { hasText: 'Whole Day Task' })).toBeVisible();
    await expect(page.locator('.px-cal-block', { hasText: 'Timed Task' })).toHaveCount(0);
  } finally {
    await sql.end({ timeout: 5 });
  }
});
