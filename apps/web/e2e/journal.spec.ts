/**
 * Journal e2e (Playwright) against the live stack — J6 DoD + J7 WYSIWYG:
 *   1. create a note in the TipTap editor (emoji intact) → reload keeps it → edit
 *      → delete (dot gone); the day-panel Export .md downloads the stored markdown;
 *   2. FRESH-DEVICE LAZY-LOAD PROOF (asserted, not claimed): a note seeded in a
 *      PAST month is NOT in the local replica until that month is viewed, while
 *      the current month's note IS — proving the month-bucketed `journal_month`
 *      stream pulls zero journal rows until a month is opened;
 *   3. an offline write shows immediately (overlay) and syncs on reconnect —
 *      one row, no ghost;
 *   4. J7: toolbar formatting + an INTERACTIVE task checkbox round-trip through
 *      the markdown `content` field (`- [ ]` ⇄ `- [x]`), the headline J7 affordance.
 *
 * The store/server prove convergence + the D5 ack-rewrite deterministically
 * (packages/ui journal-overlay + apps/server journal.integration); this drives the
 * browser surface. Requires the live stack (see playwright.config.ts). `__db` is
 * exposed by the app behind a localhost guard (App.tsx — dev + CI vite-preview are
 * both localhost, never prod) so the lazy-load proof can page-eval the local replica.
 *
 * The editor is a TipTap contenteditable (`journal-rich`), NOT a form field, so we
 * drive it with click + keyboard.insertText (atomic unicode, unlike per-char type)
 * and assert on the SERVER-stored markdown / rendered nodes rather than `.fill`/
 * `.toHaveValue`. WYSIWYG serialization is normalized, so content checks use
 * containment, not byte-equality (byte-exact emoji is proven in the unit archive test).
 */
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

import { addDays, asEpochMillis, bucketDate } from '@prisms/core';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

import { todayHead } from './util/agenda';
import { exposeDb } from './util/db';
import { goto } from './util/nav';
import { registerFast } from './util/auth';

const TZ = 'America/New_York'; // a fresh account's default day-reset timezone
/**
 * The two screens do NOT agree on what "today" is, so the spec cannot use one
 * date for both.
 *
 * The Agenda's columns are CALENDAR days (`bucketDate(now, 0, tz)` in
 * Agenda.tsx), and its note panel defaults to the same — so a note written
 * there is filed under the calendar date. The Journal screen asks the fact
 * context (`fc.today(now)`), which honours a fresh account's default
 * `day_reset_hour` of 4 — so between local midnight and 4am it opens the
 * PREVIOUS day.
 *
 * For those four hours the two are different days, and an assertion has to name
 * the one belonging to the screen it is made on. (That divergence is the app's,
 * not this spec's, and it is on `main` too — see the note in the PR.)
 */
const DAY_RESET = 4;
/** What the Agenda calls today, and therefore what a note written there is filed under. */
const today = bucketDate(asEpochMillis(Date.now()), 0, TZ);
/** What the Journal screen opens on. Equal to `today` for twenty hours of every day. */
const journalToday = bucketDate(asEpochMillis(Date.now()), DAY_RESET, TZ);
const daysAgo = (n: number): string => addDays(today, -n);
const yearOf = (d: string): string => d.slice(0, 4);

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: Page, label: string): Promise<void> {
  await exposeDb(page);
  await registerFast(page, 'journal', { name: 'J6 User', email: `e2e-${label}-${Date.now()}@prisms.test`, password: 'e2e-password-123' });
}

/** Replace the TipTap editor's whole content with `text` (insertText = atomic unicode). */
async function setEditor(page: Page, text: string): Promise<Locator> {
  const editor = page.getByTestId('journal-rich');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(text);
  return editor;
}

/** Count non-deleted local journal rows for a day (the LOCAL replica, via __db). */
const localCount = (page: Page, entryDate: string): Promise<number> =>
  page.evaluate(async (d) => {
    const db = (window as unknown as { __db: { getAll(sql: string, p: unknown[]): Promise<{ n: number }[]> } }).__db;
    const rows = await db.getAll('SELECT count(*) AS n FROM journal_entries WHERE entry_date = ? AND deleted_at IS NULL', [d]);
    return Number(rows[0]?.n ?? 0);
  }, entryDate);

/** Optimistic journal effects still held on this device (the overlay, via __db). */
const heldJournalEffects = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const db = (window as unknown as { __db: { getAll(sql: string): Promise<{ n: number }[]> } }).__db;
    const rows = await db.getAll("SELECT count(*) AS n FROM overlay_effects WHERE table_name = 'journal_entries'");
    return Number(rows[0]?.n ?? 0);
  });

/** All live journal days the SERVER holds for the signed-in user (source of truth). */
const serverDays = async (page: Page): Promise<string[]> => {
  const res = await page.request.get('/sync/journal/export');
  if (!res.ok()) return [];
  return ((await res.json()) as { entries: { entry_date: string }[] }).entries.map((e) => e.entry_date);
};

/** The SERVER-stored markdown for one day (undefined if absent) — the persisted truth. */
const serverContent = async (page: Page, entryDate: string): Promise<string | undefined> => {
  const res = await page.request.get('/sync/journal/export');
  if (!res.ok()) return undefined;
  const j = (await res.json()) as { entries: { entry_date: string; content: string }[] };
  return j.entries.find((e) => e.entry_date === entryDate)?.content;
};

test('create → reload → edit → delete (WYSIWYG) with emoji; day Export .md downloads it', async ({ page }) => {
  await register(page, 'journal-crud');
  await goto(page, 'agenda');
  await todayHead(page).click(); // the week runs Monday to Sunday: today's column is not always the first

  await expect(page.getByTestId('journal-rich')).toBeVisible();
  const editor = await setEditor(page, 'Standup notes 👨‍👩‍👧‍👦 shipped it');
  await editor.blur(); // flush the debounced save

  // the dot appears on today (overlay is instant) and the server persists it.
  await expect(page.getByTestId(`note-dot-${today}`)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => serverContent(page, today), { timeout: 30_000 }).toContain('Standup notes');
  const stored = (await serverContent(page, today))!;
  expect(stored).toContain('👨‍👩‍👧‍👦'); // ZWJ emoji byte-intact through the WYSIWYG (D6)

  // The Agenda's note panel carries ONE control — the lock/edit toggle — so
  // export and delete are exercised on the Journal screen, which keeps the "⋯"
  // menu. Lock here, and the same markdown renders read-only.
  await page.getByTestId('journal-preview-toggle').click();
  await expect(page.getByTestId('journal-preview')).toBeVisible();
  await expect(page.getByTestId('journal-rich')).toHaveCount(0);
  await expect(page.getByTestId('journal-menu')).toHaveCount(0); // no menu on the Agenda

  // The lock stops answering for the length of the fold it starts, so that a
  // double click cannot lock and immediately unlock again. The three assertions
  // above run well inside that window, so clicking straight through them lands
  // in it and is dropped — wait it out, then prove the unlock actually took
  // rather than discovering it much later as an empty editor.
  // On a slow runner a click can still land inside that window and be dropped
  // (CI, main, 2026-11-13), so retry — but only while the toggle still says
  // locked, so a click that DID take is never toggled straight back.
  await page.waitForTimeout(300);
  const toggle = page.getByTestId('journal-preview-toggle');
  // And let the lock SETTLE first — acked, and its locked row synced down — so the
  // state read below is the note's and not a frame in between. Reading it early
  // once found "unlocked" with no unlock sent (CI, PR #27): the lock had been
  // dropped from the overlay on the ack while the row still said unlocked.
  await expect.poll(() => heldJournalEffects(page), { timeout: 30_000 }).toBe(0);
  await expect(toggle).toHaveAttribute('data-state', 'locked');
  await expect(async () => {
    if ((await toggle.getAttribute('data-state')) === 'locked') await toggle.click(); // back to editing
    await expect(toggle).toHaveAttribute('data-state', 'unlocked', { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId('journal-rich')).toBeVisible();

  // Export .md downloads exactly the stored markdown, named <today>.md. Wait for
  // the note's TEXT, not just the panel: the panel mounts before its row loads,
  // and exporting in that window would write the file from an empty draft.
  await goto(page, 'journal');
  // Pick the day the note was actually written on rather than trusting the
  // screen's default: the Journal screen opens on the day-reset day, which is
  // the PREVIOUS one between midnight and 4am, while the note above was filed
  // under the Agenda's calendar day. Selecting it is a no-op the rest of the day.
  await page.getByTestId(`journal-cal-${today}`).click();
  await expect(page.getByTestId(`journal-${today}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`journal-${today}`).getByTestId('journal-rich')).toContainText('Standup notes', {
    timeout: 30_000,
  });
  // Scoped like the assertion above: the day click cross-fades, so for ~100ms
  // the panel left behind still carries its own copy of this menu.
  const dayPanel = page.getByTestId(`journal-${today}`);
  await dayPanel.getByTestId('journal-menu').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), dayPanel.getByTestId('journal-export').click()]);
  expect(dl.suggestedFilename()).toBe(`${today}.md`);
  expect(await readFile(await dl.path(), 'utf8')).toBe(stored);

  // reload → the note survives (came back from the server) and renders in the editor.
  await page.reload();
  await goto(page, 'agenda');
  await todayHead(page).click();
  await expect(page.getByTestId('journal-rich')).toContainText('Standup notes', { timeout: 30_000 });

  // edit (append) → converges as ONE row; then delete from the Journal screen →
  // the Agenda's day marker disappears.
  await page.getByTestId('journal-rich').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' — edited ✏️');
  await page.getByTestId('journal-rich').blur();
  await expect.poll(async () => (await serverDays(page)).length, { timeout: 30_000 }).toBe(1);
  await goto(page, 'journal');
  await page.getByTestId(`journal-cal-${today}`).click(); // the written day, not the screen's default
  await page.getByTestId(`journal-${today}`).getByTestId('journal-menu').click();
  await page.getByTestId(`journal-${today}`).getByTestId('journal-delete').click();
  await expect.poll(async () => (await serverDays(page)).length, { timeout: 30_000 }).toBe(0);
  await goto(page, 'agenda');
  await expect(page.getByTestId(`note-dot-${today}`)).toHaveCount(0);
});

test('a lock the server has acked stays locked while its row has not synced down', async ({ page }) => {
  // The note's row is already on this device, so "the row is here" says nothing
  // about whether the LOCK has arrived. Confirming on presence dropped the lock
  // from the overlay at the ack and the note read unlocked again until the locked
  // row synced. Downloads are stopped here so that window never closes: the lock
  // has to hold on its own, from the row's stamp.
  await register(page, 'journal-lockhold');
  await goto(page, 'agenda');
  await todayHead(page).click();
  const editor = await setEditor(page, 'Locked while offline-ish');
  await editor.blur();
  await expect.poll(() => serverContent(page, today), { timeout: 30_000 }).toContain('Locked while offline-ish');
  await expect.poll(() => heldJournalEffects(page), { timeout: 30_000 }).toBe(0); // written AND synced down

  // stop downloads; uploads are driven separately and keep going
  await page.evaluate(async () => {
    await (window as unknown as { __db: { disconnect(): Promise<void> } }).__db.disconnect();
  });
  const toggle = page.getByTestId('journal-preview-toggle');
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'locked');

  // the server takes the lock…
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const db = (window as unknown as { __db: { getAll(sql: string): Promise<{ n: number }[]> } }).__db;
          return Number((await db.getAll("SELECT count(*) AS n FROM client_commands WHERE status = 'pending'"))[0]?.n ?? 0);
        }),
      { timeout: 30_000 },
    )
    .toBe(0);
  // …and through the drains that follow, with the locked row unable to arrive,
  // the note stays locked: the overlay holds the lock until a row stamped by it.
  await page.waitForTimeout(1_500);
  await expect(toggle).toHaveAttribute('data-state', 'locked');
  await expect(page.getByTestId('journal-rich')).toHaveCount(0);
  expect(await heldJournalEffects(page)).toBe(1);
});

test('fresh-device lazy-load: a past-month note is NOT local until viewed; the .md archive is server-sourced', async ({ page }) => {
  await register(page, 'journal-lazy');
  const pastA = daysAgo(42); // ~6 weeks ago → a past month, exactly 6 weeks of week-prev away
  const monthA = pastA.slice(0, 7);
  const pastContent = 'from a past month 🇫🇷';
  // Seed one note TODAY (current month) and one in the PAST month, via the command API.
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('journal.write', { id: randomUUID(), entry_date: today, content: 'today note' }),
        cmd('journal.write', { id: randomUUID(), entry_date: pastA, content: pastContent }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // Open the Agenda: it subscribes the CURRENT week's month(s) only.
  await goto(page, 'agenda');
  // today's note syncs down (current month subscribed) …
  await expect.poll(() => localCount(page, today), { timeout: 30_000 }).toBe(1);
  // … but the PAST month's note is NOT local (its month was never subscribed).
  expect(await localCount(page, pastA)).toBe(0);

  // The Settings `.md` archive is SERVER-sourced, so it INCLUDES the never-synced
  // past month (a local "export all" would have truncated it).
  await goto(page, 'settings');
  await page.getByTestId('settings-tab-data').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('journal-export-archive').click()]);
  expect(dl.suggestedFilename()).toMatch(/^prisms-journal_.*\.zip$/);
  const files = unzipSync(new Uint8Array(await readFile(await dl.path())));
  expect(strFromU8(files[`journal/${yearOf(pastA)}/${pastA}.md`]!)).toBe(pastContent);
  expect(Object.keys(files)).toContain(`journal/${yearOf(today)}/${today}.md`);

  // Now VIEW the past month on the Agenda (6 weeks back) → its rows sync lazily.
  await goto(page, 'agenda');
  for (let i = 0; i < 6; i++) await page.getByTestId('week-prev').click();
  await expect(page.getByTestId(`note-dot-${pastA}`)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => localCount(page, pastA), { timeout: 30_000 }).toBe(1); // NOW local (asserted)
  expect(monthA).not.toBe(today.slice(0, 7)); // sanity: it really was a different month
});

test('offline write shows immediately (overlay) and syncs on reconnect — one row, no ghost', async ({ page, context }) => {
  await register(page, 'journal-offline');
  await expect(page.getByTestId('sync-state')).toHaveText('synced', { timeout: 30_000 });
  await goto(page, 'agenda');

  await context.setOffline(true);
  await todayHead(page).click();
  await setEditor(page, 'written offline 🌍');
  await page.getByTestId('journal-rich').blur();
  await expect(page.getByTestId(`note-dot-${today}`)).toBeVisible(); // overlay shows it WHILE offline

  await context.setOffline(false);
  await expect.poll(() => serverDays(page), { timeout: 30_000 }).toEqual([today]); // synced on reconnect

  await page.reload();
  await goto(page, 'agenda');
  await todayHead(page).click();
  await expect(page.getByTestId('journal-rich')).toContainText('written offline', { timeout: 30_000 });
  // POLLED on purpose: the text above is satisfied by the OVERLAY, which does not
  // require the canonical row to have replicated yet — a bare read here raced the
  // sync-down and saw 0 (CI run 30453866775, green on re-run of the same commit).
  // Polling still proves "no ghost duplicate": a real duplicate stays at 2 and times out.
  await expect.poll(() => localCount(page, today), { timeout: 30_000 }).toBe(1);
});

test('standalone Journal screen: lists the current month, opens a note, lazily loads a past month, archive downloads', async ({ page }) => {
  await register(page, 'journal-screen');
  const pastA = daysAgo(40); // always a prior month (day-of-month ≤ 31 < 40)
  const monthA = pastA.slice(0, 7);
  const pastContent = 'past month note 🗓️';
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('journal.write', { id: randomUUID(), entry_date: journalToday, content: '# Today\nstandup notes' }),
        cmd('journal.write', { id: randomUUID(), entry_date: pastA, content: pastContent }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  expect(monthA).not.toBe(journalToday.slice(0, 7)); // sanity: the seed really is a different month

  await goto(page, 'journal');

  // the current month opens expanded → today's note syncs down and lists. It has no
  // title, so its row is the date alone.
  await expect(page.getByTestId('journal-today-empty')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('journal-today')).toHaveText(/^Today, \w{3} \d{1,2}$/);
  await expect(page.getByTestId(`journal-day-${journalToday}`)).toHaveCount(0);

  // the past month renders as a header but COLLAPSED — its day is not listed yet.
  await expect(page.getByTestId(`journal-month-${monthA}`)).toBeVisible();
  await expect(page.getByTestId(`journal-day-${pastA}`)).toHaveCount(0);

  // clicking today loads it in the shared day editor. Scoped to the day for the
  // same reason as the past-month assertion below: the switch cross-fades, so a
  // bare `journal-rich` can match the panel being left as well as the one arrived
  // at, and a strict-mode violation is not something the retry can wait out.
  await page.getByTestId('journal-today').click();
  await expect(page.getByTestId(`journal-${journalToday}`).getByTestId('journal-rich')).toContainText('standup notes', {
    timeout: 15_000,
  });

  // expand the past month → its rows sync LAZILY (the day appears only now).
  await page.getByTestId(`journal-month-${monthA}`).click();
  await expect(page.getByTestId(`journal-day-${pastA}`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`journal-day-${pastA}`).click();
  // Scoped to the day: switching days cross-fades, so for ~100ms the panel you
  // came FROM is still on screen behind the one you moved to and a bare
  // `journal-rich` matches both. The day you asked for is the one to assert on.
  await expect(page.getByTestId(`journal-${pastA}`).getByTestId('journal-rich')).toContainText('past month note', {
    timeout: 15_000,
  });

  // the Journal screen no longer offers the archive; it lives in Settings and is
  // server-sourced, so it includes BOTH months (even the lazy one).
  await expect(page.getByTestId('journal-archive')).toHaveCount(0);
  await goto(page, 'settings');
  await page.getByTestId('settings-tab-data').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('journal-export-archive').click()]);
  expect(dl.suggestedFilename()).toMatch(/^prisms-journal_.*\.zip$/);
  const files = unzipSync(new Uint8Array(await readFile(await dl.path())));
  expect(strFromU8(files[`journal/${yearOf(pastA)}/${pastA}.md`]!)).toBe(pastContent);
  expect(Object.keys(files)).toContain(`journal/${yearOf(journalToday)}/${journalToday}.md`);
});

test('Journal: a pinned Today row opens an empty today and brings you back from another day', async ({ page }) => {
  await register(page, 'journal-today-row');
  const past = daysAgo(3);
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [cmd('journal.write', { id: randomUUID(), entry_date: past, content: 'three days ago' })],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await goto(page, 'journal');

  // today has NO note (an empty day is never stored) — the row is there anyway,
  // above every month header, and today's panel is the one open
  const row = page.getByTestId('journal-today');
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('journal-today-empty')).toHaveText('No note yet');
  expect(await page.getByTestId('journal-months').locator('button').first().getAttribute('data-testid')).toBe('journal-today');
  await expect(page.getByTestId(`journal-${journalToday}`)).toBeVisible();
  await expect(page.getByTestId(`journal-day-${journalToday}`)).toHaveCount(0);

  // wander to another day, then use the row to come back
  const pastDay = page.getByTestId(`journal-day-${past}`);
  if (past.slice(0, 7) !== journalToday.slice(0, 7)) await page.getByTestId(`journal-month-${past.slice(0, 7)}`).click();
  await pastDay.click();
  await expect(page.getByTestId(`journal-${past}`)).toBeVisible();
  await expect(row).toHaveAttribute('aria-current', 'false');
  await row.click();
  await expect(page.getByTestId(`journal-${journalToday}`)).toBeVisible();
  await expect(row).toHaveAttribute('aria-current', 'true');

  // write something today: the row stops saying there is no note, and once the
  // note is titled it shows the title
  await page.getByTestId(`journal-${journalToday}`).getByTestId('journal-rich').click();
  await page.keyboard.type('shipped the Today row');
  await expect(page.getByTestId('journal-today-empty')).toHaveCount(0, { timeout: 30_000 });
  await expect(row).not.toContainText('shipped the Today row');
  const title = page.getByTestId(`journal-${journalToday}`).getByTestId('journal-title');
  await expect(title).toHaveAttribute('placeholder', 'How is today going?');
  await title.fill('Shipping day');
  await title.press('Enter');
  await expect(row).toContainText('Shipping day', { timeout: 30_000 });
});
test('a reload opens the day it is where you are, not the day it is in New York', async ({ browser }, testInfo) => {
  // A new account is in New York until its own settings are read. One of these two is on
  // another day than New York at any hour: the furthest ahead, or the furthest behind.
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(Date.now() - DAY_RESET * 3_600_000));
  const zone = hour < 5 ? 'Pacific/Pago_Pago' : 'Pacific/Kiritimati';
  const there = bucketDate(asEpochMillis(Date.now()), DAY_RESET, zone);
  expect(there).not.toBe(journalToday);

  const { baseURL } = testInfo.project.use;
  const context = await browser.newContext({ baseURL, timezoneId: zone });
  const page = await context.newPage();
  await register(page, 'journal-far-zone');
  await goto(page, 'journal');
  // the account follows the device, and by then everything is read
  await expect(page.getByTestId(`journal-${there}`)).toBeVisible({ timeout: 30_000 });
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await expect(page.getByTestId(`journal-${there}`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('journal-today')).toHaveAttribute('aria-current', 'true');
  }
  await context.close();
});

test('J7 WYSIWYG: toolbar task list + an interactive checkbox round-trip to markdown', async ({ page }) => {
  await register(page, 'journal-wysiwyg');
  await goto(page, 'agenda');
  await todayHead(page).click();
  const editor = page.getByTestId('journal-rich');
  await expect(editor).toBeVisible();

  // Build a task item via the toolbar (deterministic — no reliance on input rules).
  await editor.click();
  await page.getByTestId('rt-task').click();
  await page.keyboard.insertText('buy milk');
  await editor.blur();

  // serialized as an UNCHECKED task in the stored markdown.
  await expect.poll(() => serverContent(page, today), { timeout: 30_000 }).toContain('[ ] buy milk');

  // Toggle the RENDERED checkbox → the stored markdown flips to CHECKED ([x]).
  await editor.getByRole('checkbox').first().click();
  await editor.blur();
  await expect.poll(() => serverContent(page, today), { timeout: 30_000 }).toContain('[x] buy milk');

  // reload → the checkbox comes back CHECKED (state persisted through markdown, not DOM).
  await page.reload();
  await goto(page, 'agenda');
  await todayHead(page).click();
  await expect(page.getByTestId('journal-rich').getByRole('checkbox').first()).toBeChecked({ timeout: 30_000 });
});
