/**
 * Analytics › Hours by vision & project against the live stack:
 *  - Sidebar tab renamed to "Analytics" on `/analytics` (and `/dashboard` redirects there)
 *  - Cumulative logged hours sum per vision (across days & projects, split-focus aware)
 *  - Bar chart of logged hours per project
 *  - Toggle to overlay estimated hours on each project bar (showing under/over/estimated-only)
 *  - Clicking a vision card filters the project bar chart
 *
 * Set ANALYTICS_SHOTS=<dir> to save screenshots there for visual review.
 */
import { randomUUID } from 'node:crypto';

import { asEpochMillis, bucketDate, localInstant } from '@prisms/core';
import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

const TZ = 'America/New_York';
const today = bucketDate(asEpochMillis(Date.now()), 4, TZ);
const daysAgo = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const SHOTS = process.env.ANALYTICS_SHOTS;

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
  await page.locator('input[autocomplete="name"]').fill('Analytics User');
  await page.getByTestId('email').fill(`e2e-analytics-${Date.now()}@prisms.test`);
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

const clock = (task: string, from: string, to: string) => {
  const entry = randomUUID();
  return [
    cmd('timer.clock_in', { entry_id: entry, task_id: task, started_at: from }),
    cmd('timer.clock_out', { entry_id: entry, ended_at: to }),
  ];
};

test('Analytics: renamed tab, cumulative vision hours, project bar chart, and estimated hours overlay', async ({ page }) => {
  await register(page);

  const vHealth = randomUUID();
  const rHealth = randomUUID();
  const pMarathon = randomUUID();
  const tRun = randomUUID();
  const pStrength = randomUUID();
  const tLift = randomUUID();

  const vCraft = randomUUID();
  const rCraft = randomUUID();
  const pNovel = randomUUID();
  const tDraft = randomUUID();
  const tEdit = randomUUID();
  const pEssays = randomUUID();
  const tEssay = randomUUID();

  const vMusic = randomUUID(); // 0h logged vision

  const board = randomUUID();
  const crit = randomUUID();

  await upload(page, [
    // Vision 1: Health (cobalt)
    cmd('node.create', { id: vHealth, node_type: 'vision', title: 'Health', sort_order: 'a0', attributes: { color: 'emerald' } }),
    cmd('node.create', { id: rHealth, node_type: 'roadmap', title: 'Training', sort_order: 'a0', parent_id: vHealth }),
    cmd('node.create', { id: pMarathon, node_type: 'project', title: 'Marathon Prep', sort_order: 'a0', parent_id: rHealth }),
    cmd('node.create', { id: tRun, node_type: 'task', title: 'Long runs', sort_order: 'a0', parent_id: pMarathon, estimate_minutes: 360 }), // 6h est
    cmd('node.create', { id: pStrength, node_type: 'project', title: 'Core Strength', sort_order: 'a1', parent_id: rHealth }),
    cmd('node.create', { id: tLift, node_type: 'task', title: 'Kettlebell cycle', sort_order: 'a0', parent_id: pStrength, estimate_minutes: 120 }), // 2h est

    // Vision 2: Craft (amber)
    cmd('node.create', { id: vCraft, node_type: 'vision', title: 'Craft', sort_order: 'b0', attributes: { color: 'cobalt' } }),
    cmd('node.create', { id: rCraft, node_type: 'roadmap', title: 'Writing', sort_order: 'a0', parent_id: vCraft }),
    cmd('node.create', { id: pNovel, node_type: 'project', title: 'Novel Draft', sort_order: 'a0', parent_id: rCraft }),
    cmd('node.create', { id: tDraft, node_type: 'task', title: 'Chapter 1-4', sort_order: 'a0', parent_id: pNovel, estimate_minutes: 240 }), // 4h est
    cmd('node.create', { id: tEdit, node_type: 'task', title: 'Line edit', sort_order: 'a1', parent_id: pNovel, estimate_minutes: 60 }), // +1h est -> 5h total est
    cmd('node.create', { id: pEssays, node_type: 'project', title: 'Essays', sort_order: 'a1', parent_id: rCraft }),
    cmd('node.create', { id: tEssay, node_type: 'task', title: 'Outline essay', sort_order: 'a0', parent_id: pEssays, estimate_minutes: 180 }), // 3h est, 0h logged

    // Vision 3: Music (0 logged hours)
    cmd('node.create', { id: vMusic, node_type: 'vision', title: 'Music', sort_order: 'c0', attributes: { color: 'amber' } }),

    // Priority board so Analytics shows a full, realistic layout
    cmd('board.create', { id: board, title: 'Focus' }),
    cmd('criterion.create', { id: crit, board_id: board, label: 'Impact', weight: 5 }),
    cmd('score.set', { id: randomUUID(), criterion_id: crit, project_id: pNovel, score: 9 }),
    cmd('score.set', { id: randomUUID(), criterion_id: crit, project_id: pMarathon, score: 7 }),

    // Logged time across several days:
    // Marathon Prep: 2h (2 days ago) + 2h 30m (today) = 4h 30m logged (vs 6h est)
    ...clock(tRun, atLocal(daysAgo(2), 7), atLocal(daysAgo(2), 9)),
    ...clock(tRun, atLocal(today, 7), atLocal(today, 9, 30)),
    // Core Strength: 2h 45m logged (vs 2h est -> OVER estimate!)
    ...clock(tLift, atLocal(daysAgo(1), 17), atLocal(daysAgo(1), 19, 45)),
    // Novel Draft: 3h logged across two days (vs 5h est), then check off Line edit
    ...clock(tEdit, atLocal(daysAgo(3), 10), atLocal(daysAgo(3), 11, 30)),
    cmd('node.check_off', { id: tEdit, completed_at: atLocal(daysAgo(2), 16) }),
    ...clock(tDraft, atLocal(today, 11), atLocal(today, 12, 30)),
  ]);

  await page.setViewportSize({ width: 1360, height: 920 });

  // Sidebar tab is renamed to Analytics
  await expect(page.getByTestId('nav-dashboard')).toContainText('Analytics');
  await goto(page, 'dashboard');
  await expect(page).toHaveURL(/\/analytics$/);
  await expect(page.locator('h1')).toHaveText('Analytics');

  // Cumulative logged hours per vision:
  // Health = 4h 30m + 2h 45m = 7h 15m; Craft = 3h; Music = 0m; Total = 10h 15m
  await expect(page.getByTestId('vision-hours-total')).toContainText('10h 15m logged', { timeout: 30_000 });
  await expect(page.getByTestId(`vision-hours-total-${vHealth}`)).toHaveText('7h 15m');
  await expect(page.getByTestId(`vision-hours-total-${vCraft}`)).toHaveText('3h');
  await expect(page.getByTestId(`vision-hours-total-${vMusic}`)).toHaveText('0m');

  // Bar chart shows the 3 logged projects (Essays has 0h logged so hidden while overlay is off)
  await expect(page.getByTestId(`project-hours-bar-${pMarathon}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-bar-${pNovel}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-bar-${pStrength}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-bar-${pEssays}`)).toHaveCount(0);
  await expect(page.getByTestId(`project-hours-estimated-${pMarathon}`)).toHaveCount(0);

  if (SHOTS) await page.screenshot({ path: `${SHOTS}/analytics-default.png`, fullPage: true });

  // Toggle "Overlay estimated hours" ON
  await page.getByTestId('toggle-estimated-overlay').click();
  await expect(page.getByTestId('toggle-estimated-overlay')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('estimated-overlay-legend')).toBeVisible();
  await expect(page.getByTestId(`project-hours-estimated-${pMarathon}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-estimated-${pStrength}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-estimated-${pNovel}`)).toBeVisible();
  // Estimated-only project (Essays: 3h est, 0m logged) also shows up cleanly with its estimated frame
  await expect(page.getByTestId(`project-hours-bar-${pEssays}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-estimated-${pEssays}`)).toBeVisible();

  // Hovering an over-estimate bar shows its tooltip with variance
  await page.getByTestId(`project-hours-bar-${pStrength}`).hover();
  await expect(page.getByTestId('project-hours-tip')).toContainText('Core Strength');
  await expect(page.getByTestId('project-hours-tip')).toContainText('45m over estimate');

  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/analytics-estimated-overlay.png` });
    await page.getByTestId('completion').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/analytics-lower-sections.png` });
    await page.getByTestId('vision-hours').scrollIntoViewIfNeeded();
  }

  // Clicking a vision card filters the project bar chart
  await page.getByTestId(`vision-hours-${vHealth}`).click();
  await expect(page.getByTestId(`vision-hours-${vHealth}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`project-hours-bar-${pMarathon}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-bar-${pStrength}`)).toBeVisible();
  await expect(page.getByTestId(`project-hours-bar-${pNovel}`)).toHaveCount(0);

  if (SHOTS) await page.getByTestId('vision-hours').screenshot({ path: `${SHOTS}/analytics-filtered-health.png` });

  // Reset filter
  await page.getByTestId('vision-hours-clear-filter').click();
  await expect(page.getByTestId(`project-hours-bar-${pNovel}`)).toBeVisible();

  // Legacy /dashboard URL redirects cleanly to /analytics
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/analytics$/);
  await expect(page.getByTestId('dashboard')).toBeVisible();
});
