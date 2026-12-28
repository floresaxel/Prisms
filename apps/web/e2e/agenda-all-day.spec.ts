/**
 * Agenda all-day items, calendar-style: a task dropped on a day's header is
 * scheduled for that whole day (its local midnight → the next), shown in the
 * header's all-day lane, never on the hour grid. It can be carried back into
 * the hours, a timed block can be carried up into the lane, and the cards'
 * "All day" toggle does the same. An item may run over several days: one bar
 * across them, set from its card or by dragging its right end. Requires the live stack.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Locator } from '@playwright/test';
import postgres from 'postgres';

import { clickGrid, nextWeek, openToSchedule, showHour, showNextWeek } from './util/agenda';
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
    await expect(card.getByTestId('tb-toggle-allday')).toHaveAttribute('aria-pressed', 'true');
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
    await clickGrid(page, page.getByTestId('day-body-2'), { x: 12, y: 8 * hourPx + 2 });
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

/** Pick an all-day item's last day on its card's calendar, which opens on the month it ends in now. */
async function pickUntil(card: Locator, day: string): Promise<void> {
  await card.getByTestId('tb-days').click();
  const cal = card.getByTestId('tb-range-cal');
  const cell = cal.locator(`[data-day="${day}"]`);
  if ((await cell.count()) === 0) await cal.getByRole('button', { name: 'Next month' }).click();
  await cell.click();
  await expect(cal).toHaveCount(0);
  await expect(card.getByTestId('tb-until')).toContainText(String(Number(day.slice(8))));
}

test('agenda: an all-day item runs over several days, as one bar across them', async ({ page }) => {
  const sql = postgres(DB_URL);
  try {
    await page.goto('/');
    await page.getByRole('link', { name: 'Register' }).click();
    await page.locator('input[autocomplete="name"]').fill('Many Days');
    const email = `e2e-many-days-${Date.now()}@prisms.test`;
    await page.getByTestId('email').fill(email);
    await page.getByTestId('password').fill('e2e-password-123');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('sync-state')).toBeVisible();
    await goto(page, 'agenda');
    const week = await showNextWeek(page, TZ);

    /** The dates it is stored as, New York time: its first day, and the midnight it ends at. */
    const stored = async () =>
      (
        await sql<{ span: string }[]>`
          SELECT to_char(starts_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD HH24:MI') || ' > ' || to_char(ends_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD HH24:MI') AS span
          FROM schedule_blocks WHERE title = 'Sanse' AND all_day AND deleted_at IS NULL
            AND user_id::text = (SELECT id FROM "user" WHERE email = ${email})`
      ).map((r) => r.span);
    const through = (first: number, after: number) => [`${week[first]} 00:00 > ${week[after]} 00:00`];
    /** Which columns hold a piece of it. */
    const cols = () =>
      page.evaluate(() => [0, 1, 2, 3, 4, 5, 6].filter((i) => [...document.querySelectorAll(`[data-testid="allday-${i}"] .px-cal-allday-item`)].some((e) => e.textContent?.includes('Sanse'))));

    // 1. named on Tuesday, for three days: the bar runs on as the card is set, and the card leaves it in view
    const lane = (await page.getByTestId('allday-1').boundingBox())!;
    await page.mouse.click(lane.x + lane.width / 2, lane.y + lane.height / 2);
    const card = page.getByTestId('timeblock-create-card');
    await card.getByTestId('tb-toggle-task').click();
    await page.getByTestId('slot-draft-title').fill('Sanse');
    await card.getByTestId('tb-color-teal').click();
    await pickUntil(card, week[3]!);
    expect(await cols()).toEqual([1, 2, 3]);
    expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(lane.y + lane.height);
    await card.getByTestId('tb-save').click();
    await expect.poll(cols).toEqual([1, 2, 3]);
    await expect.poll(stored, { timeout: 30_000 }).toEqual(through(1, 4));

    // 2. the pieces meet: every one draws the same bar in the same place
    const pieces = page.locator('.px-cal-days--head .px-cal-allday-item', { hasText: 'Sanse' });
    const boxes = await pieces.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right, r.top]));
    for (const b of boxes) for (const i of [0, 1, 2]) expect(Math.abs(b[i]! - boxes[0]![i]!)).toBeLessThan(1);

    // 3. its right end dragged to Saturday
    const grip = page.locator('.px-cal-days--head .px-cal-allday-grip').last();
    const g = (await grip.boundingBox())!;
    const sat = (await page.getByTestId('allday-5').boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(sat.x + sat.width / 2, g.y + 60, { steps: 6 });
    await expect.poll(cols).toEqual([1, 2, 3, 4, 5]);
    await page.mouse.up();
    await expect.poll(stored, { timeout: 30_000 }).toEqual(through(1, 6));

    // 4. carried a day earlier by its middle: as long as it was
    const wed = (await page.getByTestId('allday-2').boundingBox())!;
    await page.mouse.move(wed.x + wed.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await expect(page.locator('.px-cal-drop').first()).toBeVisible({ timeout: 5000 });
    await page.getByTestId('day-head-1').hover();
    await page.mouse.up();
    await expect.poll(cols).toEqual([0, 1, 2, 3, 4]);
    await expect.poll(stored, { timeout: 30_000 }).toEqual(through(0, 5));

    // 5. its card shortens it, and what synced back says the same after a reload
    await page.locator('.px-cal-days--head .px-cal-allday-item', { hasText: 'Sanse' }).first().click({ position: { x: 20, y: 6 } });
    const placed = page.getByTestId('timeblock-card');
    await expect(placed.getByTestId('tb-color-teal')).toHaveAttribute('aria-checked', 'true');
    await placed.getByTestId('tb-color-rose').click();
    await pickUntil(placed, week[1]!);
    await expect.poll(cols).toEqual([0, 1]);
    await expect.poll(stored, { timeout: 30_000 }).toEqual(through(0, 2));
    await page.reload();
    await showNextWeek(page, TZ);
    await expect.poll(cols, { timeout: 30_000 }).toEqual([0, 1]);
    await expect(pieces.first()).toHaveCSS('background-color', 'rgb(225, 29, 72)'); // rose
  } finally {
    await sql.end({ timeout: 5 });
  }
});
