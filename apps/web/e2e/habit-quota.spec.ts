/**
 * Time goals (quota habits): "clock N hours on a vision / a project inside it
 * every period". Created in the composer and edited in the habit's sheet; the
 * card's progress bar and "now" line follow the time clocked under the chosen
 * node, and the goal survives a reload (server accepted + synced back down).
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { registerFast } from './util/auth';
import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: import('@playwright/test').Page) {
  await registerFast(page, 'quota', { name: 'Quota User', email: `e2e-quota-${Date.now()}@prisms.test` });
}

test('a clocked-time quota on a project, then on the whole vision', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), alpha: randomUUID(), beta: randomUUID(), a1: randomUUID(), b1: randomUUID() };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const e1 = randomUUID();
  const e2 = randomUUID();
  // The sessions below start 90 minutes ago, which just after the default 4 a.m. reset is still
  // yesterday, and on a Monday last week. So the day turns over half a day from now instead. (The
  // hour is New York's, as the browser is: playwright.config.)
  const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('settings.update', { day_reset_hour: (hourNow + 12) % 24 }),
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Craft', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.alpha, node_type: 'project', title: 'Alpha', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.beta, node_type: 'project', title: 'Beta', sort_order: 'a1', parent_id: ids.r }),
        cmd('node.create', { id: ids.a1, node_type: 'task', title: 'Alpha work', sort_order: 'a0', parent_id: ids.alpha, estimate_minutes: 60 }),
        cmd('node.create', { id: ids.b1, node_type: 'task', title: 'Beta work', sort_order: 'a0', parent_id: ids.beta, estimate_minutes: 60 }),
        // 45 min on Alpha, then 30 min on Beta — both closed, both today
        cmd('timer.clock_in', { entry_id: e1, task_id: ids.a1, started_at: ago(90) }),
        cmd('timer.clock_out', { entry_id: e1, ended_at: ago(45) }),
        cmd('timer.clock_in', { entry_id: e2, task_id: ids.b1, started_at: ago(40) }),
        cmd('timer.clock_out', { entry_id: e2, ended_at: ago(10) }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'habits');
  await page.getByTestId('habit-new').click();
  await expect(page.getByTestId(`habit-vision-${ids.v}`)).toBeVisible({ timeout: 30_000 });

  // ── create a time goal: 1 h a week clocked on Alpha ──
  await page.getByTestId('habit-kind-time').click();
  await page.getByTestId('habit-title').fill('Alpha hours');
  await page.getByTestId('habit-quota-cad-week').click();
  await page.getByTestId('habit-quota-hours').fill('1');
  // the vision itself plus every project inside it
  await expect(page.getByTestId(`habit-quota-node-${ids.v}`)).toContainText('Craft');
  await expect(page.getByTestId(`habit-quota-node-${ids.v}`)).toContainText('whole vision');
  await expect(page.getByTestId(`habit-quota-node-${ids.beta}`)).toBeVisible();
  await page.getByTestId(`habit-quota-node-${ids.alpha}`).click();
  await expect(page.getByTestId('habit-sentence')).toHaveText('Alpha hours is met when 1h a week is clocked on Alpha.');
  await page.getByTestId('habit-add').click();

  const card = page.locator('[data-testid^="habit-card-"]', { hasText: 'Alpha hours' });
  const quota = card.locator('[data-testid^="quota-"]');
  await expect(quota).toHaveText('45m of 1h this week', { timeout: 30_000 });
  await expect(card.locator('[data-testid^="habit-stats-"]')).toHaveText('1h a week on Alpha');
  await expect(card.locator('[data-testid^="ring-"]')).toHaveAttribute('data-fill', '0.750');
  // a quota is met by the clock: no check-off, a Start instead
  await expect(card.locator('[data-testid^="habit-check-"]')).toHaveCount(0);
  await expect(card.locator('[data-testid^="habit-start-"]')).toBeVisible();

  // ── edit in the sheet (open since it was created): count the whole vision → 75 min ≥ 1 h → met, streak 1 ──
  await expect(page.getByTestId('edit-title')).toHaveValue('Alpha hours');
  await expect(page.getByTestId('edit-quota-hours')).toHaveValue('1');
  await page.getByTestId(`edit-quota-node-${ids.v}`).click();
  await expect(quota).toHaveText('1h 15m · met this week');
  await expect(card.locator('[data-testid^="habit-stats-"]')).toHaveText('1h a week on Craft');
  await expect(card.locator('[data-testid^="streak-"]')).toHaveText('1');

  // ── the server kept it: wait for the upload, reload, still there ──
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
  await page.reload();
  await goto(page, 'habits');
  await expect(page.locator('[data-testid^="habit-card-"]', { hasText: 'Alpha hours' }).locator('[data-testid^="quota-"]')).toHaveText('1h 15m · met this week', { timeout: 30_000 });
  if (process.env['SHOT_DIR']) await page.screenshot({ path: `${process.env['SHOT_DIR']}/habit-quota.png`, fullPage: true });
});

test('on My Day a timed habit is done by its time, never by a press', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), work: randomUUID(), guitar: randomUUID(), practice: randomUUID(), goal: randomUUID(), water: randomUUID() };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const send = async (commands: unknown[]) => {
    const res = await page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands } });
    expect(res.ok()).toBeTruthy();
    const { results } = (await res.json()) as { results: { result: string }[] };
    expect(results.filter((r) => r.result === 'rejected')).toEqual([]);
  };
  const clocked = (task: string, from: number, to: number) => {
    const entry = randomUUID();
    return [cmd('timer.clock_in', { entry_id: entry, task_id: task, started_at: ago(from) }), cmd('timer.clock_out', { entry_id: entry, ended_at: ago(to) })];
  };
  // the day turns over half a day from now, as above
  const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  await send([
    cmd('settings.update', { day_reset_hour: (hourNow + 12) % 24 }),
    cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Music', sort_order: 'a0' }),
    cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
    cmd('node.create', { id: ids.p, node_type: 'project', title: 'Album', sort_order: 'a0', parent_id: ids.r }),
    cmd('node.create', { id: ids.work, node_type: 'task', title: 'Write a song', sort_order: 'a0', parent_id: ids.p }),
    cmd('habit.create', { id: ids.guitar, vision_id: ids.v, title: 'Guitar', rrule: 'FREQ=DAILY', streak_mode: 'daily', daily_target_minutes: 30 }),
    cmd('node.create', { id: ids.practice, node_type: 'task', title: 'Guitar practice', sort_order: 'a1', habit_id: ids.guitar }),
    cmd('habit.create', { id: ids.goal, vision_id: ids.v, title: 'Album hours', rrule: 'FREQ=DAILY', streak_mode: 'daily', quota_node_id: ids.p, quota_minutes: 60 }),
    cmd('habit.create', { id: ids.water, vision_id: ids.v, title: 'Water', rrule: 'FREQ=DAILY', streak_mode: 'daily' }),
    ...clocked(ids.practice, 150, 140),
  ]);

  await goto(page, 'myday');
  const chip = (id: string) => page.getByTestId(`day-habit-${id}`);
  await expect(chip(ids.guitar)).toContainText('10/30m', { timeout: 30_000 });
  for (const [id, goal] of [[ids.guitar, '30m'], [ids.goal, '1h']] as const) {
    await chip(id).click();
    await expect(page.getByTestId('day-habit-goal')).toHaveText(`Done once ${goal} is clocked`);
    await expect(page.getByTestId('day-habit-clock')).toHaveText('Start now');
    await expect(page.getByTestId('day-habit-check')).toHaveCount(0);
    if (process.env['SHOT_DIR']) await page.screenshot({ path: `${process.env['SHOT_DIR']}/myday-timed-${goal}.png` });
    await chip(id).click();
    await expect(page.getByTestId('day-habit-pop')).toHaveCount(0);
    await expect(chip(id)).toHaveAttribute('data-met', 'false');
  }
  // a plain habit is still one press
  await chip(ids.water).click();
  await expect(chip(ids.water)).toHaveAttribute('data-met', 'true');

  // the rest of the time comes in (one after the other: time on two at once is split): both are done by it
  await send([...clocked(ids.practice, 135, 110), ...clocked(ids.work, 105, 40)]);
  await expect(chip(ids.guitar)).toHaveAttribute('data-met', 'true', { timeout: 30_000 });
  await expect(chip(ids.goal)).toHaveAttribute('data-met', 'true', { timeout: 30_000 });
  await chip(ids.guitar).click();
  await expect(page.getByTestId('day-habit-pop')).toBeVisible();
  await expect(page.getByTestId('day-habit-check')).toHaveCount(0);
});

test('a time habit wears the pulsing dot while a task that counts towards it is clocked in', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), work: randomUUID(), guitar: randomUUID(), practice: randomUUID(), goal: randomUUID() };
  const entry = randomUUID();
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const send = async (commands: unknown[]) => {
    const res = await page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands } });
    const { results } = (await res.json()) as { results: { result: string }[] };
    expect(results.filter((r) => r.result === 'rejected')).toEqual([]);
  };
  const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  await send([
    cmd('settings.update', { day_reset_hour: (hourNow + 12) % 24 }),
    cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Music', sort_order: 'a0' }),
    cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
    cmd('node.create', { id: ids.p, node_type: 'project', title: 'Album', sort_order: 'a0', parent_id: ids.r }),
    cmd('node.create', { id: ids.work, node_type: 'task', title: 'Write a song', sort_order: 'a0', parent_id: ids.p }),
    cmd('habit.create', { id: ids.guitar, vision_id: ids.v, title: 'Guitar', rrule: 'FREQ=DAILY', streak_mode: 'daily', daily_target_minutes: 30 }),
    cmd('node.create', { id: ids.practice, node_type: 'task', title: 'Guitar practice', sort_order: 'a1', habit_id: ids.guitar }),
    cmd('habit.create', { id: ids.goal, vision_id: ids.v, title: 'Album hours', rrule: 'FREQ=DAILY', streak_mode: 'daily', quota_node_id: ids.p, quota_minutes: 60 }),
    cmd('timer.clock_in', { entry_id: entry, task_id: ids.work, started_at: at(5) }),
  ]);
  const dot = (place: string) => page.getByTestId(place).getByTestId('running-dot');
  for (const [screen, name] of [['myday', 'day-habit'], ['habits', 'habit-card'], ['journal', 'day-habit']] as const) {
    await goto(page, screen);
    await expect(dot(`${name}-${ids.goal}`).first(), screen).toBeVisible({ timeout: 30_000 });
    await expect(dot(`${name}-${ids.guitar}`), screen).toHaveCount(0);
    if (process.env['SHOT_DIR']) await page.screenshot({ path: `${process.env['SHOT_DIR']}/dot-${screen}.png` });
  }
  await send([cmd('timer.clock_out', { entry_id: entry, ended_at: at(0) })]);
  await goto(page, 'myday');
  await expect(dot(`day-habit-${ids.goal}`)).toHaveCount(0, { timeout: 30_000 });
});
