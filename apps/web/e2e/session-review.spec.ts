/**
 * Review tab e2e (Playwright). A session closed with "Review later" is a regular
 * review item on the tab: set its focus multiple (it steps with arrows like the
 * task card's Duration, and is kept in the row), then Save — which saves it
 * through `timer.review` and takes the item away for good. The nav badge and the
 * tab's count include the pending sessions; a session that already has a multiple
 * is never an item.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { openOnAllAvailable } from './util/myday';
import { goto } from './util/nav';

test.beforeEach(({ page }) => openOnAllAvailable(page));

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';
/** HH:MM of an instant in New York, the zone the e2e browser + accounts are in. */
const nyClock = (ms: number): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
/** "9:10 PM" — the same, as a 12-hour Clock setting writes it. */
const nyClock12 = (ms: number): string => {
  const [h, m] = nyClock(ms).split(':').map(Number) as [number, number];
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
/** The New York calendar day of an instant. */
const nyDay = (ms: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(ms);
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
  await page.locator('input[autocomplete="name"]').fill('Log User');
  await page.getByTestId('email').fill(`e2e-session-review-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

async function seedWorld(page: Page, titles: string[]): Promise<{ tasks: string[]; commands: ReturnType<typeof cmd>[] }> {
  const v = randomUUID();
  const r = randomUUID();
  const p = randomUUID();
  const tasks = titles.map(() => randomUUID());
  const commands = [
    cmd('node.create', { id: v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
    cmd('node.create', { id: r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: v }),
    cmd('node.create', { id: p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: r }),
    ...titles.map((title, i) => cmd('node.create', { id: tasks[i]!, node_type: 'task', title, sort_order: `a${i}`, parent_id: p, estimate_minutes: 120 })),
  ];
  return { tasks, commands };
}

test('a session put off with "Review later" is a review item; Save takes it away', async ({ page }) => {
  await register(page);
  const world = await seedWorld(page, ['Deep Work', 'Meetings']);
  const entries = { a: randomUUID(), b: randomUUID() };
  const end = Date.now() - 5 * 60_000;
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        ...world.commands,
        // 60 minutes on Deep Work, never reviewed (it was put off)
        cmd('timer.clock_in', { entry_id: entries.a, task_id: world.tasks[0], started_at: new Date(end - 60 * 60_000).toISOString() }),
        cmd('timer.clock_out', { entry_id: entries.a, ended_at: new Date(end).toISOString() }),
        // 30 minutes on Meetings, already reviewed at ×0.8 — not an item
        cmd('timer.clock_in', { entry_id: entries.b, task_id: world.tasks[1], started_at: new Date(end - 150 * 60_000).toISOString() }),
        cmd('timer.clock_out', { entry_id: entries.b, ended_at: new Date(end - 120 * 60_000).toISOString() }),
        cmd('timer.review', { entry_id: entries.b, focus_factor: 0.8, completed_session: false }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'review');
  const item = page.getByTestId(`session-review-${entries.a}`);
  await expect(item).toBeVisible({ timeout: 30_000 });
  await expect(item).toContainText('Deep Work');
  await expect(item).toContainText('1h 0m logged');
  await expect(item).toContainText('Session review');
  await expect(page.getByTestId(`session-review-${entries.b}`)).toHaveCount(0); // reviewed: no item
  // there is no clock-in log on the tab any more
  await expect(page.getByTestId('clock-log')).toHaveCount(0);
  // a regular review item: counted in the tab's total and the nav badge
  await expect(page.getByTestId('review-count')).toHaveText('(1)');
  await expect(page.getByTestId('nav-review')).toContainText('1');
  // and filed under Info
  await page.getByTestId('review-filter-info').click();
  await expect(item).toBeVisible();
  await page.getByTestId('review-filter-error').click();
  await expect(item).toHaveCount(0);
  await page.getByTestId('review-filter-all').click();
  await expect(item).toBeVisible();

  // ── set the multiple in the item: it counts at 1.0 until then, and stepping does NOT clear it ──
  await expect(page.getByTestId(`sr-focus-${entries.a}`)).toHaveValue('1.0');
  await expect(page.getByTestId(`sr-counted-${entries.a}`)).toHaveText('1h 0m counted');
  await expect(page.getByTestId(`sr-up-${entries.a}`)).toBeDisabled(); // already at 1.0
  await page.getByTestId(`sr-down-${entries.a}`).click();
  await expect(page.getByTestId(`sr-focus-${entries.a}`)).toHaveValue('0.9');
  await expect(page.getByTestId(`sr-counted-${entries.a}`)).toHaveText('54m counted');
  const sf = page.getByTestId(`sr-focus-${entries.a}`);
  await sf.focus();
  await sf.press('ArrowDown');
  await expect(sf).toHaveValue('0.8');
  // a typed value below the old 0.3 floor is accepted as it is
  await sf.fill('0.1');
  await sf.press('Enter');
  await expect(sf).toHaveValue('0.1');
  // the arrows then walk down to ×0 and back up one tenth at a time — no jump
  await page.getByTestId(`sr-down-${entries.a}`).click();
  await expect(sf).toHaveValue('0');
  await expect(page.getByTestId(`sr-counted-${entries.a}`)).toHaveText('0m counted');
  await expect(page.getByTestId(`sr-down-${entries.a}`)).toBeDisabled();
  const walk: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    await page.getByTestId(`sr-up-${entries.a}`).click();
    walk.push(await sf.inputValue());
  }
  expect(walk).toEqual(['0.1', '0.2', '0.3', '0.4']);
  for (let i = 0; i < 4; i += 1) await page.getByTestId(`sr-down-${entries.a}`).click();
  await expect(sf).toHaveValue('0');
  for (let i = 0; i < 3; i += 1) await page.getByTestId(`sr-up-${entries.a}`).click();
  await expect(sf).toHaveValue('0.3');  await sf.fill('lots'); // junk puts the last good value back
  await sf.press('Enter');
  await expect(sf).toHaveValue('0.3');
  await sf.fill('0.9'); // Escape abandons a half-typed edit
  await sf.press('Escape');
  await expect(sf).toHaveValue('0.3');
  await sf.fill('0.9');
  await sf.press('Enter');
  await expect(sf).toHaveValue('0.9');
  await page.waitForTimeout(500);
  await expect(item).toBeVisible(); // still an item, still in the list

  // ── Save: the item goes for good, and the multiple was saved ──
  await page.getByTestId(`sr-clear-${entries.a}`).click();
  await expect(item).toHaveCount(0);
  await expect(page.getByTestId('review-count')).toHaveText('(0)');
  await expect(page.getByTestId('review-empty')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('review-empty')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`session-review-${entries.a}`)).toHaveCount(0);
});

test('a session closed with "Review later" shows up as a review item, and clearing it takes it away', async ({ page }) => {
  await register(page);
  const world = await seedWorld(page, ['Later Task']);
  const seed = await page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands: world.commands } });
  expect(seed.ok()).toBeTruthy();

  await expect(page.getByTestId(`clock-in-${world.tasks[0]}`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`clock-in-${world.tasks[0]}`).click();
  await expect(page.getByTestId('run-banner')).toContainText('Later Task');
  await page.getByTestId(`run-clock-out-${world.tasks[0]}`).click();
  await page.getByTestId('review-later').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(0);

  await goto(page, 'review');
  const item = page.locator('[data-testid^="session-review-"]');
  await expect(item).toHaveCount(1, { timeout: 30_000 });
  await expect(item).toContainText('Later Task');

  // review it (×0.9) and clear it
  await item.locator('[data-testid^="sr-down-"]').click();
  await expect(item.locator('[data-testid^="sr-focus-"]')).toHaveValue('0.9');
  await item.locator('[data-testid^="sr-clear-"]').click();
  await expect(item).toHaveCount(0);
  await expect(page.getByTestId('review-empty')).toBeVisible();
});

test('the clock-out time of a session under review can be changed; Save saves it', async ({ page }) => {
  // a session of about 60 minutes that ended 5 minutes ago, with odd seconds at both ends
  const minute = Math.floor((Date.now() - 5 * 60_000) / 60_000) * 60_000;
  const end = minute + 20_250;
  const start = minute - 60 * 60_000 + 10_125;
  // A clock time is typed on the session's own day, so every time this test
  // types — from 10 minutes before the start to 30 minutes from now — has to
  // fall on one New York day. Near midnight there it cannot: "half an hour
  // from now" would wrap to the small hours and read as before the start.
  test.skip(nyDay(start - 10 * 60_000) !== nyDay(Date.now() + 31 * 60_000), 'its typed times would cross midnight in New York');
  await register(page);
  const world = await seedWorld(page, ['Writing']);
  const entry = randomUUID();
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        ...world.commands,
        cmd('timer.clock_in', { entry_id: entry, task_id: world.tasks[0], started_at: new Date(start).toISOString() }),
        cmd('timer.clock_out', { entry_id: entry, ended_at: new Date(end).toISOString() }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'review');
  const item = page.getByTestId(`session-review-${entry}`);
  await expect(item).toBeVisible({ timeout: 30_000 });
  const endField = page.getByTestId(`sr-end-${entry}`);
  // the e2e browser is en-US, so until Settings says otherwise the clock is 12-hour
  await expect(endField).toHaveValue(nyClock12(end));
  await expect(page.getByTestId(`sr-when-${entry}`)).toContainText(/AM|PM/);
  await expect(page.getByTestId(`sr-logged-${entry}`)).toHaveText('1h 0m logged');
  // the recorded clock-out is the latest it goes; ↓ moves it a minute
  await expect(page.getByTestId(`sr-end-up-${entry}`)).toBeDisabled();
  await endField.press('ArrowUp');
  await expect(page.getByTestId(`sr-logged-${entry}`)).toHaveText('1h 0m logged');
  await endField.press('ArrowDown');
  await expect(page.getByTestId(`sr-logged-${entry}`)).toHaveText('59m logged');
  await endField.press('Escape');
  await expect(endField).toHaveValue(nyClock12(end));
  // something that is not a time can't be saved
  await endField.fill('soon');
  await expect(page.getByTestId(`sr-error-${entry}`)).toContainText('isn’t a time');
  await expect(page.getByTestId(`sr-clear-${entry}`)).toBeDisabled();
  await endField.press('Escape');

  // Settings › Clock › 24-hour: the time line and the field follow it
  await goto(page, 'settings');
  await page.getByTestId('clock-24h').click();
  await goto(page, 'review');
  await expect(item).toBeVisible({ timeout: 30_000 });
  await expect(endField).toHaveValue(nyClock(end));
  await expect(page.getByTestId(`sr-when-${entry}`)).not.toContainText(/AM|PM/);

  // stopped 20 minutes earlier: logged + counted follow it at once (×0.5 → 20m)
  await endField.fill(nyClock(end - 20 * 60_000));
  await expect(page.getByTestId(`sr-logged-${entry}`)).toHaveText('40m logged');
  await page.getByTestId(`sr-focus-${entry}`).fill('0.5');
  await page.getByTestId(`sr-focus-${entry}`).press('Enter');
  await expect(page.getByTestId(`sr-counted-${entry}`)).toHaveText('20m counted');
  // a time past the recorded clock-out can't be saved
  await endField.fill(nyClock(end + 2 * 60_000));
  await expect(page.getByTestId(`sr-error-${entry}`)).toHaveText("The session can't end after you clocked out.");
  await expect(page.getByTestId(`sr-clear-${entry}`)).toBeDisabled();
  // Escape puts the recorded time back
  await endField.press('Escape');
  await expect(endField).toHaveValue(nyClock(end));
  await expect(page.getByTestId(`sr-error-${entry}`)).toHaveCount(0);
  // a time before the clock-in reads as an end before the start (not the next day, still to come)
  await endField.fill(nyClock(start - 10 * 60_000));
  await expect(page.getByTestId(`sr-error-${entry}`)).toHaveText("The session can't end before it started.");
  await expect(endField).toHaveClass(/px-sr-end--error/);
  await expect(page.getByTestId(`sr-clear-${entry}`)).toBeDisabled();
  await endField.press('Escape');
  // ▼ moves the clock-out back by 5% of the session (3 of 60 minutes)
  await page.getByTestId(`sr-end-down-${entry}`).click();
  await page.getByTestId(`sr-end-down-${entry}`).click();
  await expect(page.getByTestId(`sr-logged-${entry}`)).toHaveText('54m logged');
  await page.getByTestId(`sr-end-up-${entry}`).click();
  await expect(page.getByTestId(`sr-logged-${entry}`)).toHaveText('57m logged');
  // ▲ stops on the recorded clock-out; ▼ all the way stops on the clock-in, with nothing logged
  await page.getByTestId(`sr-end-up-${entry}`).click();
  await expect(endField).toHaveValue(nyClock(end));
  await expect(page.getByTestId(`sr-end-up-${entry}`)).toBeDisabled();
  const down = page.getByTestId(`sr-end-down-${entry}`);
  for (let i = 0; i < 25 && (await down.isEnabled()); i += 1) await down.click();
  await expect(down).toBeDisabled();
  await expect(endField).toHaveValue(nyClock(start));
  await expect(page.getByTestId(`sr-logged-${entry}`)).toHaveText('0m logged');
  await page.waitForTimeout(500);
  await expect(item).toBeVisible(); // still an item until Clear
  await page.getByTestId(`sr-clear-${entry}`).click();
  await expect(item).toHaveCount(0);

  // the server has the new end and the multiple
  const sql = postgres(DB_URL, { max: 1 });
  try {
    await expect
      .poll(async () => {
        const [row] = await sql`select ended_at, focus_factor from time_entries where id = ${entry}`;
        return row ? `${new Date(row.ended_at as string).getTime()}|${Number(row.focus_factor)}` : null;
      }, { timeout: 30_000 })
      .toBe(`${start}|0.5`);
  } finally {
    await sql.end();
  }
});
test('Clear all asks first, warning items are best reviewed one by one, then clears every item', async ({ page }) => {
  await register(page);
  const world = await seedWorld(page, ['First', 'Second']);
  const entries = [randomUUID(), randomUUID()];
  const end = Date.now() - 5 * 60_000;
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        ...world.commands,
        ...entries.flatMap((id, i) => [
          cmd('timer.clock_in', { entry_id: id, task_id: world.tasks[i], started_at: new Date(end - (i + 1) * 60 * 60_000).toISOString() }),
          cmd('timer.clock_out', { entry_id: id, ended_at: new Date(end - i * 60 * 60_000).toISOString() }),
        ]),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'review');
  await expect(page.locator('[data-testid^="session-review-"]')).toHaveCount(2, { timeout: 30_000 });
  // the item's own button now says Save
  await expect(page.getByTestId(`sr-clear-${entries[0]}`)).toHaveText('Save');

  // Clear all sits over the list's right edge (not in the top bar)
  const btn = await page.getByTestId('review-clear-all').boundingBox();
  const list = await page.locator('ul.px-rows').boundingBox();
  expect(Math.abs(btn!.x + btn!.width - (list!.x + list!.width))).toBeLessThan(2);
  expect(btn!.y).toBeLessThan(list!.y);

  // Cancel leaves everything as it was
  await page.getByTestId('review-clear-all').click();
  const dialog = page.getByTestId('review-clear-all-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('best accuracy');
  await expect(dialog).toContainText('Are you sure?');
  await page.getByTestId('review-clear-all-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-testid^="session-review-"]')).toHaveCount(2);

  // confirmed: every item goes, for good
  await page.getByTestId('review-clear-all').click();
  await expect(page.getByTestId('review-clear-all-confirm')).toHaveText('Clear 2');
  await page.getByTestId('review-clear-all-confirm').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('review-empty')).toBeVisible();
  await expect(page.getByTestId('review-clear-all')).toHaveCount(0); // no items: no button
  await page.reload();
  await expect(page.getByTestId('review-empty')).toBeVisible({ timeout: 30_000 });
});