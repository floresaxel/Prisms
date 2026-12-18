/**
 * Habits that complete themselves, and the Habits & Skills scoreboard.
 *  - A daily target or a quota met by the clock writes today's check-off on
 *    its own (no click), and the row reaches the server.
 *  - The consistency map shades each day by progress (all daily habits, or one
 *    picked), the metrics band and the map follow the range, "Worth a look"
 *    fixes a goal in one click, and a check-off can be taken back or a missed
 *    day fixed from a card — both reach the server.
 * History is back-dated with SQL on the throwaway e2e account (created_at is
 * server-set). Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { goto } from './util/nav';

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: Page, tag: string) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Review User');
  await page.getByTestId('email').fill(`e2e-hreview-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

// Days are the BROWSER's days: playwright.config pins it (and so the account) to
// New York, while the runner's own zone is UTC on CI. Reading dates in the
// runner's zone put "today" a day ahead between 00:00 and 05:00 UTC.
const ZONE = 'America/New_York';
const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
/** An instant's YYYY-MM-DD in the browser's zone. */
const localDate = (d: Date) => ymd.format(d);
// And the app's day starts at the account's reset hour (4 a.m. by default), not at midnight:
// from 00:00 to 04:00 there it is still yesterday, so "today" is read the app's way.
const DAY_RESET_HOUR = 4;
/** The app's today: the browser zone's date, four hours ago. */
const appToday = () => localDate(new Date(Date.now() - DAY_RESET_HOUR * 3_600_000));
/** Midday, `daysAgo` days back, in the browser's zone (17:00 UTC is 12:00 or 13:00 there — safely inside that day's bucket). */
function noon(daysAgo: number): Date {
  const [y, m, d] = appToday().split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! - daysAgo, 17));
}
/** A closed session of `minutes` starting at noon `daysAgo` days back. */
function session(task: string, daysAgo: number, minutes: number) {
  const entry = randomUUID();
  const start = noon(daysAgo);
  return [
    cmd('timer.clock_in', { entry_id: entry, task_id: task, started_at: start.toISOString() }),
    cmd('timer.clock_out', { entry_id: entry, ended_at: new Date(start.getTime() + minutes * 60_000).toISOString() }),
  ];
}

test('a met daily target or quota checks the habit off by itself', async ({ page }) => {
  await register(page, 'auto');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID(), target: randomUUID(), quota: randomUUID(), practice: randomUUID() };
  const tenAgo = new Date(Date.now() - 10 * 60_000);
  const e1 = randomUUID();
  const e2 = randomUUID();
  // The sessions start ten minutes ago, which just after the default 4 a.m. reset is still
  // yesterday. So move the reset away from now, to an hour that leaves today's date as it was
  // (another date would have the app check the habits off twice, before and after the change).
  const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  const resetHour = hourNow < DAY_RESET_HOUR ? 16 : 0;
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('settings.update', { day_reset_hour: resetHour }),
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Body', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Mobility', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Hips', sort_order: 'a0', parent_id: ids.p }),
        cmd('habit.create', { id: ids.target, vision_id: ids.v, title: 'Stretch', rrule: 'FREQ=DAILY', streak_mode: 'daily', daily_target_minutes: 2 }),
        cmd('node.create', { id: ids.practice, node_type: 'task', title: 'Stretch session', sort_order: 'a1', habit_id: ids.target }),
        cmd('habit.create', {
          id: ids.quota, vision_id: ids.v, title: 'Move', rrule: 'FREQ=DAILY', streak_mode: 'daily', quota_node_id: ids.p, quota_minutes: 3,
        }),
        // 5 min on each, both closed, both today
        cmd('timer.clock_in', { entry_id: e1, task_id: ids.practice, started_at: tenAgo.toISOString() }),
        cmd('timer.clock_out', { entry_id: e1, ended_at: new Date(tenAgo.getTime() + 5 * 60_000).toISOString() }),
        cmd('timer.clock_in', { entry_id: e2, task_id: ids.t, started_at: new Date(tenAgo.getTime() + 5 * 60_000).toISOString() }),
        cmd('timer.clock_out', { entry_id: e2, ended_at: new Date(tenAgo.getTime() + 10 * 60_000).toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // nothing clicked: the target habit turns Done, and both check-offs reach the server
  await goto(page, 'habits');
  await expect(page.getByTestId(`habit-now-${ids.target}`)).toHaveText('Done · 5m practiced', { timeout: 40_000 });
  const sql = postgres(DB_URL, { max: 1 });
  try {
    await expect
      .poll(async () => (await sql`SELECT habit_id FROM habit_completions WHERE habit_id IN (${ids.target}, ${ids.quota}) AND deleted_at IS NULL`).length, { timeout: 40_000 })
      .toBe(2);
  } finally {
    await sql.end();
  }
});

test('Habits & Skills: consistency map, metrics by range, a one-click fix, undo and backfill', async ({ page }) => {
  await register(page, 'dash');
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID(), read: randomUUID(), deep: randomUUID() };
  const readDays = [1, 2, 3, 5, 6, 8, 9, 10, 12, 13]; // checked off
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Mind', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Thesis', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Write', sort_order: 'a0', parent_id: ids.p }),
        cmd('habit.create', { id: ids.read, vision_id: ids.v, title: 'Read', rrule: 'FREQ=DAILY', streak_mode: 'daily' }),
        cmd('habit.create', {
          id: ids.deep, vision_id: ids.v, title: 'Deep work', rrule: 'FREQ=DAILY', streak_mode: 'daily', quota_node_id: ids.p, quota_minutes: 60,
        }),
        ...readDays.map((d) => cmd('habit.check_off', { id: randomUUID(), habit_id: ids.read, occurrence_date: localDate(noon(d)), completed_at: noon(d).toISOString() })),
        ...session(ids.t, 1, 70), // met
        ...session(ids.t, 2, 70), // met
        ...session(ids.t, 3, 30), // half
        ...session(ids.t, 5, 90), // met
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  // both habits existed for the last 20 days
  const sql = postgres(DB_URL, { max: 1 });
  try {
    await sql`UPDATE habits SET created_at = now() - interval '20 days', updated_at = now() WHERE id IN (${ids.read}, ${ids.deep})`;
  } finally {
    await sql.end();
  }

  await goto(page, 'habits');
  const card = page.getByTestId('habit-review');
  await expect(card.getByTestId(`habit-pick-${ids.deep}`)).toBeVisible({ timeout: 30_000 });
  const cell = (daysAgo: number) => card.getByTestId(`habit-cell-${localDate(noon(daysAgo))}`);

  // All daily habits: both done → darkest; Read done + Deep work half → level 3; neither → empty
  await expect(cell(1)).toHaveAttribute('data-level', '4', { timeout: 30_000 });
  await expect(cell(3)).toHaveAttribute('data-level', '3');
  await expect(cell(4)).toHaveAttribute('data-level', '0');

  // hover a day: the tooltip names it
  await cell(3).hover();
  await expect(page.getByTestId('habit-tip')).toContainText('1 of 2 daily habits done');
  await expect(page.getByTestId('habit-tip')).toContainText('30m clocked');

  // pick Deep work: its own shades; its card keeps its streak (yesterday and the day before)
  await card.getByTestId(`habit-pick-${ids.deep}`).click();
  await expect(cell(3)).toHaveAttribute('data-level', '2');
  await expect(cell(1)).toHaveAttribute('data-level', '4');
  await expect(page.getByTestId(`streak-${ids.deep}`)).toHaveText('2');

  // the metrics band follows the range; the map widens to the whole year for Year
  await expect(page.getByTestId('habit-kpi-rate')).toContainText('goals met');
  await expect(card.locator('[data-testid="habit-heatmap"] > .px-hr-col')).toHaveCount(26);
  await page.getByTestId('habit-range-year').click();
  await expect(card.locator('[data-testid="habit-heatmap"] > .px-hr-col')).toHaveCount(52);
  await expect(page.getByTestId('habit-kpi-rate')).toContainText('Completion · year');
  await page.getByTestId('habit-range-4w').click();

  // Worth a look: Deep work is rarely met; its fix sets the goal to what is really put in
  const fix = page.getByTestId(`habit-fix-${ids.deep}`);
  await expect(fix).toHaveText('Set the goal to 15m a day');
  await fix.click();
  await expect(page.getByTestId(`habit-stats-${ids.deep}`)).toHaveText('15m a day on Thesis');

  // check off today, then take it back: the server keeps the undo
  const today = appToday();
  const mark = page.getByTestId(`habit-check-${ids.read}`);
  await mark.click();
  await expect(mark).toHaveText('Done');
  await mark.click();
  await expect(mark).toHaveText('Mark done');
  await expect(page.getByTestId('habit-undo-dialog')).toHaveCount(0); // today's take-back asks nothing
  // and fix a missed day from the card's strip
  await page.getByTestId(`habit-day-${ids.read}-${localDate(noon(4))}`).click();
  await expect(page.getByTestId(`habit-day-${ids.read}-${localDate(noon(4))}`)).toHaveAttribute('aria-pressed', 'true');
  const db = postgres(DB_URL, { max: 1 });
  try {
    await expect
      .poll(async () => (await db`SELECT deleted_at IS NOT NULL AS gone FROM habit_completions WHERE habit_id = ${ids.read} AND occurrence_date = ${today}`).map((r) => r['gone']), { timeout: 40_000 })
      .toEqual([true]);
    await expect
      .poll(async () => (await db`SELECT id FROM habit_completions WHERE habit_id = ${ids.read} AND occurrence_date = ${localDate(noon(4))} AND deleted_at IS NULL`).length, { timeout: 40_000 })
      .toBe(1);

    // taking back a day before today asks first: Cancel keeps it, Take it back removes it
    const past = page.getByTestId(`habit-day-${ids.read}-${localDate(noon(4))}`);
    await past.click();
    await expect(page.getByTestId('habit-undo-dialog')).toBeVisible();
    await page.getByTestId('habit-undo-cancel').click();
    await expect(page.getByTestId('habit-undo-dialog')).toHaveCount(0);
    await expect(past).toHaveAttribute('aria-pressed', 'true');
    await past.click();
    await page.getByTestId('habit-undo-confirm').click();
    await expect(past).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => (await db`SELECT id FROM habit_completions WHERE habit_id = ${ids.read} AND occurrence_date = ${localDate(noon(4))} AND deleted_at IS NULL`).length, { timeout: 40_000 })
      .toBe(0);
  } finally {
    await db.end();
  }

  if (process.env['SHOT_DIR']) {
    await card.getByTestId('habit-pick-all').click();
    await page.screenshot({ path: `${process.env['SHOT_DIR']}/habit-review.png`, fullPage: true });
    for (const r of ['week', 'year'] as const) {
      await page.getByTestId(`habit-range-${r}`).click();
      await page.screenshot({ path: `${process.env['SHOT_DIR']}/habit-review-${r}.png`, fullPage: true });
    }
  }
});
