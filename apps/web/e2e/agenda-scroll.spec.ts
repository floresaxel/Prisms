/**
 * Agenda: the days, weeks and months scroll. Sideways over the sheet (or up and
 * down over the day headers) moves the days, up and down moves the month; each
 * comes to rest on a whole page. Requires the live stack.
 */
import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

/** A trackpad swipe with the pointer where it is: `n` small steps, a frame or so apart. */
async function swipe(page: Page, dx: number, dy: number, n = 10): Promise<void> {
  // sent without waiting for each to be handled: a pause between two would be the fingers lifting
  const sent: Promise<void>[] = [];
  for (let i = 0; i < n; i++) {
    sent.push(page.mouse.wheel(dx, dy));
    await new Promise((r) => setTimeout(r, 14));
  }
  await Promise.all(sent);
}

const landed = async (page: Page) => {
  await expect(page.locator('.px-cal-days--moving, .px-cal-days--sizing, .px-ag-mo-rows--pan, html.px-vt-unfold')).toHaveCount(0);
  // nothing of the move is left on the page
  expect(await page.locator('.px-cal-days > .px-cal-col, .px-ag-mo-row').evaluateAll((els) => els.filter((e) => (e as HTMLElement).style.transform !== '').length)).toBe(0);
};

const plus = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

test('agenda: the days, weeks and months scroll and settle on a whole page', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Agenda Scroll');
  await page.getByTestId('email').fill(`e2e-agenda-scroll-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
  await goto(page, 'agenda');

  await page.getByTestId('view-week').click();
  await landed(page);
  const head = page.getByTestId('day-head-0');
  await expect(head).toHaveAttribute('data-date', /\d{4}-\d{2}-\d{2}/);
  const monday = (await head.getAttribute('data-date'))!;
  const hours = page.getByTestId('cal-scroll-0');
  const box = (await hours.boundingBox())!;
  const overHours = () => page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  // a swipe over the hours moves on a week, and leaves the hours where they are
  await overHours();
  const top = await hours.evaluate((e) => e.scrollTop);
  await swipe(page, 40, 1);
  await expect(head).toHaveAttribute('data-date', plus(monday, 7));
  await landed(page);
  expect(await hours.evaluate((e) => e.scrollTop)).toBe(top);

  // …and back
  await swipe(page, -40, 0);
  await expect(head).toHaveAttribute('data-date', monday);
  await landed(page);

  // a nudge springs back
  await swipe(page, 5, 0, 4);
  await landed(page);
  await expect(head).toHaveAttribute('data-date', monday);

  // up and down over the hours is the hours'
  await page.mouse.wheel(0, 120);
  await expect.poll(() => hours.evaluate((e) => e.scrollTop)).not.toBe(top);
  await expect(head).toHaveAttribute('data-date', monday);

  // …and over the day headers, a notch of a mouse wheel is a week
  const names = (await page.getByTestId('day-head-3').boundingBox())!;
  await page.mouse.move(names.x + names.width / 2, names.y + names.height / 2);
  await page.mouse.wheel(0, 120);
  await expect(head).toHaveAttribute('data-date', plus(monday, 7));
  await landed(page);
  await page.getByTestId('week-today').click();
  await expect(head).toHaveAttribute('data-date', monday);
  await landed(page);

  // the Day view goes day by day, its rail following
  await page.getByTestId('view-day').click();
  await landed(page);
  const today = (await head.getAttribute('data-date'))!;
  await overHours();
  await swipe(page, 40, 0);
  await expect(head).toHaveAttribute('data-date', plus(today, 1));
  await landed(page);

  // the month goes up and down, and stops on a whole month
  await page.getByTestId('view-month').click();
  const month = page.getByTestId('agenda-month');
  await expect(month).toBeVisible();
  await landed(page);
  const from = (await month.getAttribute('data-month'))!;
  const next = plus(`${from}-28`, 7).slice(0, 7);
  await overHours();
  await swipe(page, 0, 35);
  await expect(month).toHaveAttribute('data-month', next);
  await landed(page);
  await expect(page.getByTestId(`month-day-${next}-01`)).toBeInViewport({ ratio: 1 });
  await page.mouse.wheel(0, -120);
  await expect(month).toHaveAttribute('data-month', from);
  await landed(page);
});