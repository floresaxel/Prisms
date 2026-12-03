/**
 * Dashboard › Logged time against the live stack: the day's total and its split
 * per project (overlapping timers share their time), the last 7 days, and
 * picking another day.
 *
 * Set LOGGED_SHOTS=<dir> to also save screenshots there.
 */
import { randomUUID } from 'node:crypto';

import { asEpochMillis, bucketDate, localInstant } from '@prisms/core';
import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

const TZ = 'America/New_York'; // a fresh account's default timezone
const today = bucketDate(asEpochMillis(Date.now()), 4, TZ);
const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const SHOTS = process.env.LOGGED_SHOTS;

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});
const atLocal = (date: string, hh: number, mm = 0): string => new Date(localInstant(date, hh, TZ, mm)).toISOString();

async function register(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Logged User');
  await page.getByTestId('email').fill(`e2e-logged-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 30_000 });
}

async function upload(page: Page, commands: unknown[]): Promise<void> {
  const res = await page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands } });
  expect(res.ok(), await res.text()).toBeTruthy();
  const body = (await res.json()) as { results?: { result: string }[] };
  expect((body.results ?? []).filter((r) => r.result !== 'applied')).toEqual([]);
}

function branch(visionTitle: string, projectTitle: string, taskTitle: string) {
  const [vision, roadmap, project, task] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  return {
    project,
    task,
    commands: [
      cmd('node.create', { id: vision, node_type: 'vision', title: visionTitle, sort_order: 'a0' }),
      cmd('node.create', { id: roadmap, node_type: 'roadmap', title: `${visionTitle} roadmap`, sort_order: 'a0', parent_id: vision }),
      cmd('node.create', { id: project, node_type: 'project', title: projectTitle, sort_order: 'a0', parent_id: roadmap }),
      cmd('node.create', { id: task, node_type: 'task', title: taskTitle, sort_order: 'a0', parent_id: project }),
    ],
  };
}

const clock = (task: string, from: string, to: string) => {
  const entry = randomUUID();
  return [cmd('timer.clock_in', { entry_id: entry, task_id: task, started_at: from }), cmd('timer.clock_out', { entry_id: entry, ended_at: to })];
};

test('Logged time: total per day, split per project, and another day picked', async ({ page }) => {
  await register(page);
  const run = branch('Health', 'Marathon', 'Long run');
  const novel = branch('Craft', 'Novel', 'Draft chapter');
  await upload(page, [
    ...run.commands,
    ...novel.commands,
    ...clock(run.task, atLocal(today, 7), atLocal(today, 8, 30)), // 1h30 Marathon
    ...clock(novel.task, atLocal(today, 10), atLocal(today, 11)), // 10:00–11:00 Novel…
    ...clock(run.task, atLocal(today, 10, 30), atLocal(today, 11)), // …sharing 10:30–11:00 with Marathon
    ...clock(novel.task, atLocal(yesterday, 9), atLocal(yesterday, 10)), // 1h yesterday
  ]);

  await page.setViewportSize({ width: 1280, height: 900 });
  await goto(page, 'dashboard');
  const card = page.getByTestId('logged-time');
  // 1h30 + 1h of wall-clock (the overlap counted once) = 2h30
  await expect(page.getByTestId('logged-day-total')).toHaveText('2h 30m', { timeout: 30_000 });
  await expect(page.getByTestId(`logged-project-${run.project}`)).toContainText('Marathon');
  await expect(page.getByTestId(`logged-project-${run.project}`)).toContainText('1h 45m');
  await expect(page.getByTestId(`logged-project-${novel.project}`)).toContainText('45m');
  // most time first
  await expect(card.locator('[data-testid^="logged-project-"]').first()).toContainText('Marathon');
  await expect(page.getByTestId(`logged-week-${today}`)).toContainText('2h 30m');
  await expect(page.getByTestId(`logged-week-${yesterday}`)).toContainText('1h');
  await expect(card.locator('[data-testid^="logged-week-"]')).toHaveCount(7);
  if (SHOTS) await card.screenshot({ path: `${SHOTS}/logged-today.png` });

  await page.getByTestId(`logged-week-${yesterday}`).click();
  await expect(page.getByTestId(`logged-week-${yesterday}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('logged-day-total')).toHaveText('1h');
  await expect(card.locator('[data-testid^="logged-project-"]')).toHaveCount(1);
  await expect(page.getByTestId(`logged-project-${novel.project}`)).toContainText('1h');
  if (SHOTS) await card.screenshot({ path: `${SHOTS}/logged-yesterday.png` });
});
