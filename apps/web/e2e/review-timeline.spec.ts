/**
 * Review › Timeline e2e (Playwright): a day's sessions as bars on their tasks'
 * tracks. A bar is carried to another time and trimmed by an end with a real
 * mouse, an edit is taken back, a time is typed in the row under the track; the
 * server has what the screen shows, and so does a reload.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { addDays, asEpochMillis, bucketDate, localInstant } from '@prisms/core';
import { expect, test, type Locator, type Page } from '@playwright/test';
import postgres from 'postgres';

import { registerFast } from './util/auth';
import { goto } from './util/nav';

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';
const TZ = 'America/New_York';
/** Yesterday, as the app counts days (they start at 4 am): all of it is over. */
const DAY = addDays(bucketDate(asEpochMillis(Date.now()), 4, TZ), -1);
const at = (hh: number, mm = 0): string => new Date(localInstant(DAY, hh, TZ, mm)).toISOString();

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

/** Two tasks of one project: the brief 9–10 and 14–15, the call 11–12:30. */
async function open(page: Page) {
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), brief: randomUUID(), call: randomUUID(), a: randomUUID(), b: randomUUID(), c: randomUUID() };
  const logged = (id: string, task: string, from: string, to: string) => [
    cmd('timer.clock_in', { entry_id: id, task_id: task, started_at: from }),
    cmd('timer.clock_out', { entry_id: id, ended_at: to }),
    cmd('timer.review', { entry_id: id, focus_factor: 1, completed_session: false }),
  ];
  await registerFast(page, 'review-timeline', {
    commands: [
      cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
      cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.v }),
      cmd('node.create', { id: ids.p, node_type: 'project', title: 'Spring launch', sort_order: 'a0', parent_id: ids.r }),
      cmd('node.create', { id: ids.brief, node_type: 'task', title: 'Write the press release', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 180 }),
      cmd('node.create', { id: ids.call, node_type: 'task', title: 'Call the printer', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 60 }),
      ...logged(ids.a, ids.brief, at(9), at(10)),
      ...logged(ids.c, ids.call, at(11), at(12, 30)),
      ...logged(ids.b, ids.brief, at(14), at(15)),
    ],
  });
  await goto(page, 'review');
  await page.getByTestId('tab-timeline').click();
  // today has nothing yet: the way to the day that has
  await page.getByTestId('timeline-nearest').click();
  await expect(page.getByTestId(`timeline-clip-${ids.a}`)).toBeVisible({ timeout: 30_000 });
  return ids;
}

/** Pixels an hour takes, off the track itself: it is the whole day long. */
const hourPx = (clip: Locator): Promise<number> =>
  clip.evaluate((el, hours) => el.parentElement!.getBoundingClientRect().width / hours, (localInstant(addDays(DAY, 1), 4, TZ) - localInstant(DAY, 4, TZ)) / 3_600_000);

async function drag(page: Page, grip: Locator, dx: number, hold?: () => Promise<void>): Promise<void> {
  const box = (await grip.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await hold?.();
  await page.mouse.up();
}

test('sessions are moved, trimmed, taken back and typed on the timeline', async ({ page }) => {
  const ids = await open(page);
  const a = page.getByTestId(`timeline-clip-${ids.a}`);
  const c = page.getByTestId(`timeline-clip-${ids.c}`);
  await expect(page.getByTestId('timeline-total')).toHaveText('3h 30m logged · 2 tasks');
  await expect(page.getByTestId(`timeline-track-total-${ids.brief}`)).toHaveText('2h');
  const hour = await hourPx(a);

  // ── carried an hour earlier: the time shows while it is held, and it stays where it is dropped ──
  const was = (await a.boundingBox())!;
  await drag(page, a, -hour, async () => {
    await expect(page.getByTestId('timeline-tip')).toHaveText('8:00 AM – 9:00 AM 1h');
    await page.screenshot({ path: test.info().outputPath('held.png') });
  });
  await expect(page.getByTestId('timeline-toast')).toContainText('8:00 AM – 9:00 AM');
  await expect.poll(async () => Math.round((await a.boundingBox())!.x - was.x)).toBe(Math.round(-hour));
  await expect(page.getByTestId(`timeline-edit-${ids.brief}`)).not.toHaveClass(/px-unfold--open/);

  // ── its end pulled half an hour out ──
  await drag(page, page.getByTestId(`timeline-clip-end-${ids.a}`), hour / 2);
  await expect(page.getByTestId('timeline-toast')).toContainText('8:00 AM – 9:30 AM');
  await expect(page.getByTestId(`timeline-track-total-${ids.brief}`)).toHaveText('2h 30m');
  await expect(page.getByTestId('timeline-total')).toHaveText('4h logged · 2 tasks');

  // ── the call moved, then taken back from the keyboard ──
  await drag(page, c, hour);
  await expect(page.getByTestId('timeline-toast')).toContainText('12:00 PM – 1:30 PM');
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('timeline-toast')).toContainText('back');
  await expect(c).toHaveAttribute('aria-label', /11:00 AM – 12:30 PM/);

  // ── a click opens its times under its track ──
  await c.click();
  const row = page.getByTestId(`timeline-edit-${ids.call}`);
  await expect(row).toHaveClass(/px-unfold--open/);
  const start = page.getByTestId(`td-log-start-${ids.c}`);
  await expect(start).toHaveValue('11:00 AM');
  await start.fill('10:48');
  await start.press('Enter');
  await expect(c).toHaveAttribute('aria-label', /10:48 AM – 12:30 PM/);
  await page.screenshot({ path: test.info().outputPath('picked.png') });

  // ── and deletes it ──
  await page.getByTestId(`timeline-clip-${ids.b}`).click();
  await page.getByTestId(`td-log-del-${ids.b}`).click();
  await page.getByTestId(`td-log-del-confirm-${ids.b}`).click();
  await expect(page.getByTestId(`timeline-clip-${ids.b}`)).toHaveCount(0);

  // ── the server has all of it ──
  const sql = postgres(DB_URL, { max: 1 });
  try {
    await expect
      .poll(async () => {
        const rows = await sql`SELECT id, started_at, ended_at, deleted_at FROM time_entries WHERE id IN (${ids.a}, ${ids.b}, ${ids.c})`;
        const of = (id: string) => rows.find((r) => r['id'] === id)!;
        const times = (id: string) => [of(id)['started_at'], of(id)['ended_at']].map((t) => new Date(t as string).toISOString());
        return [times(ids.a), times(ids.c), of(ids.b)['deleted_at'] !== null];
      }, { timeout: 30_000 })
      .toEqual([[at(8), at(9, 30)], [at(10, 48), at(12, 30)], true]);
  } finally {
    await sql.end();
  }

  // ── and so has a reload, which comes back to the tab ──
  await page.reload();
  await page.getByTestId('timeline-nearest').click();
  await expect(a).toHaveAttribute('aria-label', /8:00 AM – 9:30 AM/, { timeout: 30_000 });
  await expect(page.getByTestId(`timeline-clip-${ids.b}`)).toHaveCount(0);

  // ── days are gone through as fast as the button is pressed: no press is lost to the change ──
  const back = (await page.getByTestId('timeline-week-prev').boundingBox())!;
  for (let i = 0; i < 3; i += 1) await page.mouse.click(back.x + back.width / 2, back.y + back.height / 2);
  await expect(page.getByTestId(`timeline-day-${addDays(DAY, -21)}`)).toHaveAttribute('aria-current', 'date');
});

test('zoomed in, the tracks go along the day by the wheel and by hand, and the names stay', async ({ page }) => {
  const ids = await open(page);
  const a = page.getByTestId(`timeline-clip-${ids.a}`);
  const scroller = page.getByTestId('timeline-scroll');
  const left = () => scroller.evaluate((el) => el.scrollLeft);
  const name = page.getByTestId(`timeline-open-${ids.brief}`);
  const nameX = (await name.boundingBox())!.x;

  // ── Ctrl + wheel zooms about the pointer: the bar under it stays under it ──
  const before = (await a.boundingBox())!;
  const x = before.x + before.width / 2;
  const y = before.y + before.height / 2;
  const fitted = await hourPx(a);
  await page.mouse.move(x, y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await expect.poll(() => hourPx(a)).toBeGreaterThan(fitted * 1.5);
  const after = (await a.boundingBox())!;
  expect(Math.abs(after.x + after.width / 2 - x)).toBeLessThan(3);

  // ── the empty track, pulled ──
  const from = await left();
  const gap = after.x + after.width + 140; // after the first session, well before the next
  await page.mouse.move(gap, y);
  await page.mouse.down();
  await page.mouse.move(gap - 120, y, { steps: 5 });
  await page.mouse.up();
  expect(Math.round((await left()) - from)).toBe(120);
  expect((await name.boundingBox())!.x).toBe(nameX);
  await page.screenshot({ path: test.info().outputPath('zoomed.png') });

  // ── held against the edge, the tracks slide on under the bar ──
  const view = (await scroller.boundingBox())!;
  const c = page.getByTestId(`timeline-clip-${ids.c}`);
  const at0 = await left();
  await page.mouse.move((await c.boundingBox())!.x + 60, (await c.boundingBox())!.y + 10);
  await page.mouse.down();
  await page.mouse.move(view.x + view.width - 8, y, { steps: 6 });
  await expect.poll(left).toBeGreaterThan(at0 + 100);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(c).toHaveAttribute('aria-label', /11:00 AM – 12:30 PM/);

  // ── Fit: everything in view again ──
  await page.getByTestId('timeline-fit').click();
  await expect.poll(() => hourPx(a)).toBeCloseTo(fitted, 0);
  await expect(page.getByTestId(`timeline-clip-${ids.b}`)).toBeInViewport({ ratio: 1 });
});
