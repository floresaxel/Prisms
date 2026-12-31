/**
 * Task details › time log e2e (Playwright): the Duration row's "… logged" note
 * opens the task's sessions; a start moves (timer.adjust), a bad time is caught
 * in the row before anything is sent, and a session is deleted after a confirm
 * (timer.delete) — both reach the server.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { asEpochMillis, bucketDate, localInstant } from '@prisms/core';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { goto } from './util/nav';
import { openDetails } from './util/tasks';

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';
const TZ = 'America/New_York';
const atLocal = (date: string, hh: number, mm = 0): string => new Date(localInstant(date, hh, TZ, mm)).toISOString();

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Time Log User');
  await page.getByTestId('email').fill(`e2e-time-log-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

/** Details long enough to fill the page: a short one keeps the page small, so there would be no room to give up. */
const PAGE_OF_NOTES = Array.from({ length: 16 }, (_, i) => `Note ${i + 1}: who to quote, what to link, when it goes out.`).join('\n\n');

test('the logged note opens the time log: move a start, refuse a bad one, delete a session', async ({ page }) => {
  await register(page);
  // yesterday (calendar day, New York): two sessions, 09:00–10:00 and 13:00–13:30
  const today = bucketDate(asEpochMillis(Date.now()), 0, TZ);
  const day = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), task: randomUUID(), a: randomUUID(), b: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.task, node_type: 'task', title: 'Write the press release', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 180, description: PAGE_OF_NOTES }),
        cmd('timer.clock_in', { entry_id: ids.a, task_id: ids.task, started_at: atLocal(day, 9) }),
        cmd('timer.clock_out', { entry_id: ids.a, ended_at: atLocal(day, 10) }),
        cmd('timer.clock_in', { entry_id: ids.b, task_id: ids.task, started_at: atLocal(day, 13) }),
        cmd('timer.clock_out', { entry_id: ids.b, ended_at: atLocal(day, 13, 30) }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'byproject');
  const row = page.getByTestId(`task-row-${ids.task}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await openDetails(row);
  await expect(page.getByTestId('td-dialog')).toBeVisible();

  // ── the note is a button that opens the log, newest session first ──
  const logged = page.getByTestId('td-logged');
  await expect(logged).toContainText('logged');
  await expect(page.getByTestId('td-timelog')).toHaveCount(0);
  // the live editor is in and the typefaces are down: nothing moves from here on but the log
  await expect(page.locator('[data-testid="td-details"][contenteditable="true"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const height = async (css: string) => Math.round((await page.locator(css).boundingBox())!.height);
  const cardAtRest = await height('.px-modal.px-td');
  const pageAtRest = await height('.px-td-write');
  await logged.click();
  await expect(logged).toHaveAttribute('aria-expanded', 'true');
  const log = page.getByTestId('td-timelog');

  // ── right under its button, in room the writing area gives up: the card keeps its size… ──
  await expect.poll(() => height('.px-td-write')).toBeLessThan(pageAtRest - 60);
  await expect(page.locator('[data-sliding]')).toHaveCount(0);
  expect(Math.abs((await height('.px-modal.px-td')) - cardAtRest)).toBeLessThanOrEqual(1);
  const button = (await logged.boundingBox())!;
  const below = (await log.boundingBox())!.y - (button.y + button.height);
  expect(below).toBeGreaterThan(0);
  expect(below).toBeLessThan(20);
  // ── …and the writing area has it back once the log is closed ──
  await logged.click();
  await expect(log).toHaveCount(0);
  await expect.poll(async () => Math.abs((await height('.px-td-write')) - pageAtRest)).toBeLessThanOrEqual(1);
  await logged.click();
  await expect(log.locator('.px-td-log-row')).toHaveCount(2);
  await expect(log.locator('.px-td-log-row').first()).toHaveAttribute('data-testid', `td-log-${ids.b}`);
  await expect(page.getByTestId(`td-log-start-${ids.a}`)).toHaveValue(/^(9:00 AM|09:00)$/);
  await expect(page.getByTestId(`td-log-end-${ids.a}`)).toHaveValue(/^(10:00 AM|10:00)$/);

  // ── move A's start half an hour earlier: it now runs 1 h 30 m, marked edited (*) ──
  const startA = page.getByTestId(`td-log-start-${ids.a}`);
  await startA.fill('8:30');
  await startA.press('Enter');
  await expect(startA).toHaveValue(/^(8:30 AM|08:30)$/);
  await expect(page.getByTestId(`td-log-error-${ids.a}`)).toHaveCount(0);
  await expect(page.getByTestId(`td-log-dur-${ids.a}`)).toHaveText('1h 30m*');
  await expect(page.getByTestId(`td-log-edited-${ids.a}`)).toBeVisible();

  // ── a start after the end is caught in the row; Escape puts it back, the card stays ──
  const startB = page.getByTestId(`td-log-start-${ids.b}`);
  await startB.fill('14:00');
  await startB.press('Enter');
  await expect(page.getByTestId(`td-log-error-${ids.b}`)).toHaveText('A session has to end after it starts.');
  await startB.focus();
  await startB.press('Escape');
  await expect(startB).toHaveValue(/^(1:00 PM|13:00)$/);
  await expect(page.getByTestId(`td-log-error-${ids.b}`)).toHaveCount(0);
  await expect(page.getByTestId('td-dialog')).toBeVisible();

  // ── delete B after a confirm ──
  await page.getByTestId(`td-log-${ids.b}`).hover();
  await page.getByTestId(`td-log-del-${ids.b}`).click();
  await page.getByTestId(`td-log-del-confirm-${ids.b}`).click();
  await expect(page.getByTestId(`td-log-${ids.b}`)).toHaveCount(0);
  await expect(log.locator('.px-td-log-row')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('time-log.png') });

  // ── both reached the server ──
  const sql = postgres(DB_URL, { max: 1 });
  try {
    await expect
      .poll(async () => {
        const rows = await sql`SELECT id, started_at, deleted_at FROM time_entries WHERE id IN (${ids.a}, ${ids.b})`;
        const a = rows.find((r) => r['id'] === ids.a);
        const b = rows.find((r) => r['id'] === ids.b);
        return [a && new Date(a['started_at'] as string).toISOString(), b?.['deleted_at'] != null];
      }, { timeout: 30_000 })
      .toEqual([atLocal(day, 8, 30), true]);
  } finally {
    await sql.end();
  }

  // ── and come back after a reload ──
  await page.reload();
  await goto(page, 'byproject');
  await expect(row).toBeVisible({ timeout: 30_000 });
  await openDetails(row);
  await page.getByTestId('td-logged').click();
  await expect(page.getByTestId('td-timelog').locator('.px-td-log-row')).toHaveCount(1);
  await expect(page.getByTestId(`td-log-start-${ids.a}`)).toHaveValue(/^(8:30 AM|08:30)$/);
  await expect(page.getByTestId(`td-log-dur-${ids.a}`)).toHaveText('1h 30m*');
  await expect(page.getByTestId(`td-log-edited-${ids.a}`)).toBeVisible();
});

test('a long time log scrolls in place and clicking the emphasized logged pill collapses it', async ({ page }) => {
  await register(page);
  const today = bucketDate(asEpochMillis(Date.now()), 0, TZ);
  const day = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), task: randomUUID() };
  const commands = [
    cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
    cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
    cmd('node.create', { id: ids.p, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.r }),
    cmd('node.create', { id: ids.task, node_type: 'task', title: 'Many sessions task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 600 }),
    ...Array.from({ length: 12 }, (_, i) => {
      const entryId = randomUUID();
      const startHour = 8 + i;
      return [
        cmd('timer.clock_in', { entry_id: entryId, task_id: ids.task, started_at: atLocal(day, startHour, 0) }),
        cmd('timer.clock_out', { entry_id: entryId, ended_at: atLocal(day, startHour, 30) }),
      ];
    }).flat(),
  ];
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands,
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'byproject');
  const row = page.getByTestId(`task-row-${ids.task}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await openDetails(row);
  await expect(page.getByTestId('td-dialog')).toBeVisible();

  const logged = page.getByTestId('td-logged');
  await expect(logged).toHaveAttribute('aria-expanded', 'false');
  await expect(logged).not.toHaveClass(/px-td-logged--open/);

  await logged.click();
  await expect(logged).toHaveAttribute('aria-expanded', 'true');
  await expect(logged).toHaveClass(/px-td-logged--open/);
  const list = page.getByTestId('td-timelog-list');
  await expect(list.locator('.px-td-log-row')).toHaveCount(12);

  const metrics = await list.evaluate((el) => {
    const cs = getComputedStyle(el);
    el.scrollTop = 120;
    return {
      overflowY: cs.overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
    };
  });
  expect(metrics.overflowY).toBe('auto');
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  expect(metrics.scrollTop).toBeGreaterThan(0);
  await expect(page.getByTestId('td-done')).toBeInViewport();
  await page.mouse.move(0, 0);
  await expect(logged).toHaveCSS('color', 'rgb(26, 69, 184)');
  await page.screenshot({ path: test.info().outputPath('time-log-scroll.png') });

  await logged.click();
  await expect(logged).toHaveAttribute('aria-expanded', 'false');
  await expect(logged).not.toHaveClass(/px-td-logged--open/);
  await expect(page.getByTestId('td-timelog')).toHaveCount(0);
});
