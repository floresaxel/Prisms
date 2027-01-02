/**
 * Week, month and quarter notes e2e (Playwright) against the live stack: written on one
 * device, kept over a reload and there on another one, with what was completed listed
 * under them and no clocked time; and in the archive beside the days.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { asEpochMillis, bucketDate, notePeriodStart, quarterOf, stepPeriod } from '@prisms/core';
import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

import { registerFast } from './util/auth';
import { goto } from './util/nav';

// A fresh account is in New York and its days start at 4 in the morning, as the Journal reads them.
const today = bucketDate(asEpochMillis(Date.now()), 4, 'America/New_York');
const week = notePeriodStart('week', today);
const month = notePeriodStart('month', today);
const quarter = notePeriodStart('quarter', today);

let seq = 0;
const cmd = (name: string, payload: unknown) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`, payload, schema_version: 1 });

/** A project with a task finished now, one clocked but still open, and one finished long ago. */
function plan() {
  const [v, r, p, done, open, old] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const node = (id: string, node_type: string, title: string, parent_id?: string) => cmd('node.create', { id, node_type, title, sort_order: 'a0', ...(parent_id && { parent_id }) });
  return [
    node(v, 'vision', 'Health'),
    node(r, 'roadmap', 'Year', v),
    node(p, 'project', 'Marathon', r),
    node(done, 'task', 'Long run', p),
    node(open, 'task', 'Stretch plan', p),
    node(old, 'task', 'Buy shoes', p),
    cmd('node.check_off', { id: done, completed_at: ago(0) }),
    cmd('node.check_off', { id: old, completed_at: ago(200 * 24 * 60) }),
    cmd('timer.clock_in', { entry_id: randomUUID(), task_id: open, started_at: ago(2) }),
  ];
}

const sheet = (page: Page, key: string) => page.getByTestId(`journal-${key}`);

async function write(page: Page, key: string, text: string): Promise<void> {
  const editor = sheet(page, key).getByTestId('journal-rich');
  await editor.click();
  await page.keyboard.insertText(text);
  await editor.blur();
}

const stored = async (page: Page): Promise<Record<string, string>> => {
  const res = await page.request.get('/sync/journal/export');
  if (!res.ok()) return {};
  const { periods } = (await res.json()) as { periods: { period: string; starts_on: string; content: string }[] };
  return Object.fromEntries(periods.map((p) => [`${p.period}:${p.starts_on}`, p.content]));
};

test('a week, a month and a quarter each have a note, with what was completed and nothing clocked', async ({ page, browser }) => {
  const [email, password] = [`e2e-period-notes-${randomUUID()}@prisms.test`, 'e2e-password-123'];
  await registerFast(page, 'period-notes', { email, password, commands: plan(), route: '/journal' });
  await goto(page, 'journal');
  await expect(sheet(page, today)).toBeVisible({ timeout: 30_000 });

  // from today's note to its week's
  await sheet(page, today).getByTestId('journal-scale-week').click();
  const weekSheet = sheet(page, `week:${week}`);
  await expect(weekSheet.getByTestId(`periodlog-day-${today}`)).toContainText('Long run');
  await expect(weekSheet.getByTestId('periodlog-count')).toHaveText('1');
  await expect(weekSheet).not.toContainText('Stretch plan'); // clocked, not completed
  await write(page, `week:${week}`, 'Ran every day 🎉');
  const title = weekSheet.getByTestId('journal-title');
  await title.fill('Race week');
  await title.press('Enter');
  await expect.poll(() => stored(page), { timeout: 30_000 }).toEqual({ [`week:${week}`]: 'Ran every day 🎉' });
  await expect(page.getByTestId(`journal-cal-week-${week}`)).toHaveAttribute('aria-current', 'true');

  // the month by its name over the calendar, the quarter beside it: notes of their own
  await page.getByTestId('journal-cal-month').click();
  await expect(sheet(page, `month:${month}`).getByTestId('periodlog')).toContainText('Long run');
  await write(page, `month:${month}`, 'A steady month');
  await page.getByTestId('journal-cal-quarter').click();
  await expect(sheet(page, `quarter:${quarter}`).getByTestId('periodlog')).toContainText('Long run');
  await expect(sheet(page, `quarter:${quarter}`)).not.toContainText('Buy shoes');
  await write(page, `quarter:${quarter}`, 'The quarter so far');
  const all = { [`week:${week}`]: 'Ran every day 🎉', [`month:${month}`]: 'A steady month', [`quarter:${quarter}`]: 'The quarter so far' };
  await expect.poll(() => stored(page), { timeout: 30_000 }).toEqual(all);

  // the quarter before holds neither
  await sheet(page, `quarter:${quarter}`).getByTestId('journal-prev').click();
  await expect(sheet(page, `quarter:${stepPeriod('quarter', quarter, -1)}`).getByTestId('journal-rich')).toHaveText('');

  // after a reload the week is in the list by its title, and opens as it was
  await page.reload();
  const row = page.getByTestId('journal-months').getByRole('button', { name: /Race week/ }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(weekSheet.getByTestId('journal-rich')).toContainText('Ran every day');
  await expect(weekSheet.getByTestId('journal-title')).toHaveValue('Race week');

  // and it is there on another device: synced down, not only kept on this one
  const other = await browser.newContext({ timezoneId: 'America/New_York' });
  const phone = await other.newPage();
  const signIn = await phone.request.post('/api/auth/sign-in/email', { headers: { origin: new URL(page.url()).origin }, data: { email, password } });
  expect(signIn.ok(), await signIn.text()).toBeTruthy();
  await phone.goto('/journal');
  await expect(phone.getByTestId('journal-months').getByRole('button', { name: /Race week/ }).first()).toBeVisible({ timeout: 45_000 });
  await phone.getByTestId('journal-cal-quarter').click();
  await expect(sheet(phone, `quarter:${quarter}`).getByTestId('journal-rich')).toContainText('The quarter so far');
  await other.close();

  // the archive has them beside the days
  await goto(page, 'settings');
  await page.getByTestId('settings-tab-data').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('journal-export-archive').click()]);
  const files = unzipSync(new Uint8Array(await readFile(await dl.path())));
  const text = (name: string) => strFromU8(files[`journal/${name.slice(0, 4)}/${name}`]!);
  expect(text(`${week}-week.md`)).toMatch(/^Ran every day 🎉\n\n---\n\n### Completed\n[^]*Long run/);
  expect(text(`${month.slice(0, 7)}.md`)).toContain('A steady month');
  expect(text(`${quarter.slice(0, 4)}-Q${quarterOf(quarter)}.md`)).toContain('The quarter so far');
});

test('a deleted week note comes back with Undo', async ({ page }) => {
  await registerFast(page, 'period-undo', {
    commands: [cmd('period_note.write', { id: randomUUID(), period: 'week', starts_on: week, content: 'Keep me' })],
    route: '/journal',
  });
  await goto(page, 'journal');
  await page.getByTestId(`journal-cal-week-${week}`).click();
  const weekSheet = sheet(page, `week:${week}`);
  await expect(weekSheet.getByTestId('journal-rich')).toContainText('Keep me', { timeout: 30_000 });
  await weekSheet.getByTestId('journal-menu').click();
  await weekSheet.getByTestId('journal-delete').click();
  await expect.poll(() => stored(page), { timeout: 30_000 }).toEqual({});
  await page.getByTestId('journal-toast-undo').click();
  await expect.poll(() => stored(page), { timeout: 30_000 }).toEqual({ [`week:${week}`]: 'Keep me' });
  await expect(weekSheet.getByTestId('journal-rich')).toContainText('Keep me');
});
