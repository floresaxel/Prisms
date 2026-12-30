/**
 * A habit kept before it was added here: give it an earlier first day when it is made,
 * mark the days since, and the streak counts them. A later first day asks before it
 * leaves check-offs behind, and moving it back brings them in again. A weekly habit is
 * kept by a check-off on any day of the week, whatever weekday it starts on.
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`, payload, schema_version: 1 });
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A fresh account with a vision, on the Habits page. */
async function onHabits(page: Page, tag: string, more: (vision: string) => ReturnType<typeof cmd>[] = () => []): Promise<string> {
  const vision = randomUUID();
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Habit Start');
  await page.getByTestId('email').fill(`e2e-hstart-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
  const seed = await page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands: [cmd('node.create', { id: vision, node_type: 'vision', title: 'Wellness', sort_order: 'a0' }), ...more(vision)] } });
  expect(seed.ok()).toBeTruthy();
  expect(((await seed.json()) as { results: { result: string }[] }).results.map((r) => r.result)).not.toContain('rejected');
  await goto(page, 'habits');
  return vision;
}
/** Its name opens it: elsewhere on the card there are days to press. */
async function openSheet(page: Page, title: string): Promise<void> {
  await page.locator('[data-testid^="habit-card-"]').getByRole('button', { name: title, exact: true }).click({ timeout: 30_000 });
  await expect(page.getByTestId('habit-sheet')).toBeVisible();
}
const streak = (page: Page) => page.getByTestId('habit-sheet').locator('.px-hb-det-stats b').first();
/** The user's day, as the page has it (it turns over at 4 am, not midnight). */
const todayOf = async (page: Page) => (await page.getByTestId('habit-sheet').locator('.px-hr-cell--today').getAttribute('data-date'))!;
const mark = (page: Page, day: string) => page.getByTestId(`sheet-cell-${day}`).click();

test('a daily habit started before it was added: mark the days, move the start, bring it back', async ({ page }) => {
  const vision = await onHabits(page, 'daily');
  await page.getByTestId('habit-new').click();
  await expect(page.getByTestId(`habit-vision-${vision}`)).toContainText('Wellness', { timeout: 30_000 });
  await page.getByTestId('habit-title').fill('Stretch');
  const start = page.getByTestId('habit-start');
  const today = (await start.getAttribute('max'))!;
  await expect(start).toHaveValue(today); // today unless said otherwise
  await expect(page.getByTestId('habit-form')).toContainText('Today');
  await start.fill(addDays(today, -4));
  await expect(page.getByTestId('habit-form')).toContainText('mark the days you already kept');
  await page.getByTestId('habit-add').click();

  // its sheet opens with the past days ready to mark, back to the first one and no further
  await expect(page.getByTestId('sheet-backfill')).toHaveAttribute('aria-pressed', 'true');
  expect(await todayOf(page)).toBe(today);
  await expect(page.getByTestId(`sheet-cell-${addDays(today, -5)}`)).toHaveAttribute('aria-label', /Not started yet/);
  for (const back of [4, 3, 2, 1]) await mark(page, addDays(today, -back));
  await page.getByTestId('sheet-check').click();
  await expect(streak(page)).toHaveText('5');

  // and after a reload
  await expect(page.getByTestId('sync-state')).toHaveText(/synced/i);
  await page.reload();
  await openSheet(page, 'Stretch');
  await expect(streak(page)).toHaveText('5', { timeout: 30_000 });
  const edit = page.getByTestId('edit-start');
  await expect(edit).toHaveValue(addDays(today, -4));

  // a later first day would leave two check-offs out: it asks, and "keep" changes nothing
  await edit.fill(addDays(today, -2));
  await expect(page.getByTestId('edit-start-ask')).toContainText('2 check-offs before then would stop counting');
  await page.getByTestId('edit-start-keep').click();
  await expect(edit).toHaveValue(addDays(today, -4));
  await expect(streak(page)).toHaveText('5');
  await edit.fill(addDays(today, -2));
  await page.getByTestId('edit-start-move').click();
  await expect(streak(page)).toHaveText('3');
  // moved back, they count again
  await edit.fill(addDays(today, -4));
  await expect(streak(page)).toHaveText('5');
  await expect(page.getByTestId('edit-start-mark')).toBeVisible();
});

test('a weekly habit is kept on any day of the week, wherever its start falls', async ({ page }) => {
  const habit = randomUUID();
  await onHabits(page, 'weekly', (vision) => [cmd('habit.create', { id: habit, vision_id: vision, title: 'Long walk', rrule: 'FREQ=WEEKLY', streak_mode: 'weekly' })]);
  await openSheet(page, 'Long walk');
  const today = await todayOf(page);
  // three weeks ago, on another weekday than today
  await page.getByTestId('edit-start').fill(addDays(today, -22));
  await page.getByTestId('edit-start-mark').click();
  const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  await mark(page, addDays(monday, -7 + 5)); // last week's Saturday
  await mark(page, addDays(monday, -14 + 1)); // the Tuesday before
  await page.getByTestId('sheet-check').click();
  await expect(streak(page)).toHaveText('3');
});

test('a day older than the habit’s own map is marked in the Journal', async ({ page }) => {
  const habit = randomUUID();
  await onHabits(page, 'journal', (vision) => [cmd('habit.create', { id: habit, vision_id: vision, title: 'Read', rrule: 'FREQ=DAILY', streak_mode: 'daily' })]);
  await openSheet(page, 'Read');
  const today = await todayOf(page);
  const day = addDays(today, -200);
  await page.getByTestId('edit-start').fill(day);
  await expect(page.getByTestId('habit-sheet')).toContainText('can be marked in the Journal');

  await goto(page, 'journal');
  const months = (Number(today.slice(0, 4)) - Number(day.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(day.slice(5, 7));
  for (let i = 0; i < months; i += 1) await page.getByTestId('journal-cal-prev').click();
  await page.locator(`[data-testid="journal-cal-${day}"]`).click();
  const chip = page.getByTestId(`journal-${day}`).getByTestId(`day-habit-${habit}`);
  await expect(chip).toHaveAttribute('data-met', 'false');
  await chip.click();
  await expect(chip).toHaveAttribute('data-met', 'true');
});
