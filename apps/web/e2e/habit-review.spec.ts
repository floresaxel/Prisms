/**
 * Habits that complete themselves, and the Dashboard's habit review.
 *  - A daily target or a quota met by the clock writes today's check-off on
 *    its own (no click), and the row reaches the server.
 *  - Dashboard › Habits: the calendar heatmap shades each day by progress,
 *    the stats and the per-habit table follow the picked range and habit.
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

/** Noon, `daysAgo` days back, local time (safely inside that day's bucket). */
function noon(daysAgo: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(12, 0, 0, 0);
  return d;
}
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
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
  await expect(page.getByTestId(`habit-check-${ids.target}`)).toHaveText('Done ✓', { timeout: 40_000 });
  const sql = postgres(DB_URL, { max: 1 });
  try {
    await expect
      .poll(async () => (await sql`SELECT habit_id FROM habit_completions WHERE habit_id IN (${ids.target}, ${ids.quota}) AND deleted_at IS NULL`).length, { timeout: 40_000 })
      .toBe(2);
  } finally {
    await sql.end();
  }
});

test('Dashboard › Habits: heatmap, stats, ranges and picking one habit', async ({ page }) => {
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

  await goto(page, 'dashboard');
  const card = page.getByTestId('habit-review');
  await expect(card.getByTestId(`habit-review-row-${ids.deep}`)).toBeVisible({ timeout: 30_000 });
  const cell = (daysAgo: number) => card.getByTestId(`habit-cell-${localDate(noon(daysAgo))}`);

  // All habits: both done → darkest; Read done + Deep work half → level 3; neither → empty
  await expect(cell(1)).toHaveAttribute('data-level', '4', { timeout: 30_000 });
  await expect(cell(3)).toHaveAttribute('data-level', '3');
  await expect(cell(4)).toHaveAttribute('data-level', '0');
  // 4 weeks = 28 day cells (some may be in the future this week)
  await expect(card.locator('[data-testid^="habit-cell-"]')).not.toHaveCount(0);

  // hover a day: the tooltip names it
  await cell(3).hover();
  await expect(card.getByTestId('habit-tip')).toContainText('1 of 2 done');
  await expect(card.getByTestId('habit-tip')).toContainText('30m clocked');

  // pick Deep work: its own shades, its own stats
  await card.getByTestId(`habit-pick-${ids.deep}`).click();
  await expect(cell(3)).toHaveAttribute('data-level', '2');
  await expect(cell(1)).toHaveAttribute('data-level', '4');
  await expect(card.getByTestId('habit-review-done')).toHaveText('3');
  await expect(card.getByTestId('habit-review-streak')).toHaveText('2');

  // a longer range shows more weeks
  const before = await card.locator('.px-hr-col').count();
  await card.getByTestId('habit-range-3m').click();
  await expect(card.locator('.px-hr-col')).toHaveCount(13);
  expect(before).toBe(4);

  if (process.env['SHOT_DIR']) {
    await card.getByTestId('habit-pick-all').click();
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: `${process.env['SHOT_DIR']}/habit-review.png` });
    for (const r of ['4w', 'year'] as const) {
      await card.getByTestId(`habit-range-${r}`).click();
      await card.screenshot({ path: `${process.env['SHOT_DIR']}/habit-review-${r}.png` });
    }
  }
});
