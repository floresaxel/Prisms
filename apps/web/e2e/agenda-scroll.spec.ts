/**
 * Agenda: the days, weeks and months scroll. Sideways over the sheet (or up and
 * down over the day headers) moves the days, up and down moves the month; each
 * comes to rest on a whole page. The arrow keys do the same. Requires the live stack.
 */
import { expect, test, type Page } from '@playwright/test';

import { registerFast } from './util/auth';
import { goto } from './util/nav';

/** Where the pointer is. */
let at = { x: 0, y: 0 };
/** A trackpad swipe there: `n` small steps, one a frame (sent from the page, so a busy machine cannot spread them out). */
async function swipe(page: Page, dx: number, dy: number, n = 10): Promise<void> {
  await page.evaluate(
    async ([x, y, deltaX, deltaY, steps]) => {
      for (let i = 0; i < steps; i++) {
        document.elementFromPoint(x, y)!.dispatchEvent(new WheelEvent('wheel', { deltaX, deltaY, clientX: x, clientY: y, bubbles: true, cancelable: true }));
        await new Promise((r) => requestAnimationFrame(r));
      }
    },
    [at.x, at.y, dx, dy, n] as const,
  );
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
  await registerFast(page, 'agenda-scroll', { name: 'Agenda Scroll' });
  await goto(page, 'agenda');

  await page.getByTestId('view-week').click();
  await landed(page);
  const head = page.getByTestId('day-head-0');
  await expect(head).toHaveAttribute('data-date', /\d{4}-\d{2}-\d{2}/);
  const monday = (await head.getAttribute('data-date'))!;
  const hours = page.getByTestId('cal-scroll-0');
  const box = (await hours.boundingBox())!;
  const overHours = () => {
    at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return page.mouse.move(at.x, at.y);
  };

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

  // up and down over the hours is the hours'. From their top: in the evening they open at their
  // very end, with nothing further down to scroll to
  await hours.evaluate((e) => { e.scrollTop = 0; });
  await page.mouse.wheel(0, 120);
  await expect.poll(() => hours.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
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

  // the arrow keys do the same: a month on and back, then weeks
  await page.keyboard.press('ArrowRight');
  await expect(month).toHaveAttribute('data-month', next);
  await landed(page);
  await page.keyboard.press('ArrowLeft');
  await expect(month).toHaveAttribute('data-month', from);
  await landed(page);
  await page.keyboard.press('ArrowDown');
  await expect(month).toHaveAttribute('data-month', next);
  await landed(page);
  await page.keyboard.press('ArrowUp');
  await expect(month).toHaveAttribute('data-month', from);
  await landed(page);
  await page.getByTestId('view-week').click();
  await landed(page);
  const start = (await head.getAttribute('data-date'))!;
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(head).toHaveAttribute('data-date', plus(start, 14));
  await landed(page);
  await page.keyboard.press('ArrowLeft');
  await expect(head).toHaveAttribute('data-date', plus(start, 7));
  await landed(page);

  // up and down scroll the hours, an hour at a time, and leave the week be
  const hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));
  /** Which hour the hours start on: near enough, as the glass may step aside for a slow machine on the way. */
  const firstHour = () => hours.evaluate((e, px) => Math.round(e.scrollTop / px), hourPx);
  // (seen on screen before the keys: without the glass, Chromium drops a smooth scroll asked for in the same frame as a jump)
  await hours.evaluate((e) => {
    e.scrollTop = 0;
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await expect.poll(firstHour).toBe(0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect.poll(firstHour).toBe(3);
  await page.waitForTimeout(400);
  await page.keyboard.press('ArrowUp');
  await expect.poll(firstHour).toBe(2);
  await expect(head).toHaveAttribute('data-date', plus(start, 7));
  // …but in the day's note the arrows move the caret
  const note = page.getByTestId('agenda-side').locator('[contenteditable="true"]').first();
  await note.click();
  await page.keyboard.type('ab');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('x');
  await expect(note).toContainText('axb');
  await expect(head).toHaveAttribute('data-date', plus(start, 7));
});

test('agenda: an arrow key pressed right after the hours were moved still counts', async ({ page }) => {
  await registerFast(page, 'agenda-moved', { name: 'Agenda Moved' });
  await goto(page, 'agenda');
  await page.getByTestId('view-week').click();
  await landed(page);
  const hours = page.getByTestId('cal-scroll-0');
  const hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));
  await hours.evaluate((e, px) => { e.scrollTop = 2 * px; }, hourPx);
  await page.waitForTimeout(400);
  test.skip(!(await hours.evaluate((e) => e.parentElement!.classList.contains('px-rows--glass'))), 'no glass here, and it is the glass that lost them');
  // all in one go: the glass has not heard of the move when the keys come
  await hours.evaluate((e) => {
    e.scrollTop = 0;
    for (let i = 0; i < 3; i++) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  });
  await expect.poll(() => hours.evaluate((e, px) => Math.round(e.scrollTop / px), hourPx)).toBe(3);
});
test('agenda: when the glass steps aside for a slow machine, the hours still get to where the arrow keys sent them', async ({ page }) => {
  // every picture of the glass takes too long, so it goes after a few frames of scrolling: on the way
  await page.addInitScript(() => {
    const draw = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function (...args) {
      for (const until = performance.now() + 14; performance.now() < until; );
      draw.apply(this, args);
    };
  });
  await registerFast(page, 'agenda-slow', { name: 'Agenda Slow' });
  await goto(page, 'agenda');
  await page.getByTestId('view-week').click();
  await landed(page);
  const hours = page.getByTestId('cal-scroll-0');
  const glass = () => hours.evaluate((e) => e.parentElement!.classList.contains('px-rows--glass'));
  const hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));
  await hours.evaluate((e) => { e.scrollTop = 0; });
  await page.waitForTimeout(300);
  test.skip(!(await glass()), 'no WebGL here, so no glass to step aside');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await expect.poll(glass).toBe(false);
  await expect.poll(() => hours.evaluate((e, px) => Math.round((e.scrollTop / px) * 10) / 10, hourPx)).toBe(3);
});
