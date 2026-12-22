/**
 * The Agenda's Week view is the calendar week (Monday to Sunday, the Settings
 * week format), not a run of days from today — so "three days out" may sit in
 * next week's columns, and today is not always column 0. Specs address a day by
 * its DATE through these, never by a fixed column.
 */
import { expect, type Locator, type Page } from '@playwright/test';

/** The `YYYY-MM-DD` an instant falls on in `timeZone`. */
export const dateIn = (instant: Date | string, timeZone: string): string =>
  new Date(instant).toLocaleDateString('en-CA', { timeZone });

/** The `YYYY-MM-DD` that is `days` from today in `timeZone`. */
export const dayFromToday = (days: number, timeZone: string): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return dateIn(d, timeZone);
};

const addDaysIso = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Next week's seven dates, Monday first (the default ISO week): a week the
 * Week view shows whole, every day of it still to come — page to it with
 * `showNextWeek`. Column N of that page is `nextWeek(tz)[N]`.
 */
export function nextWeek(timeZone: string): string[] {
  const today = dateIn(new Date(), timeZone);
  const back = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Mon 0 … Sun 6
  const monday = addDaysIso(today, 7 - back);
  return Array.from({ length: 7 }, (_, i) => addDaysIso(monday, i));
}

/**
 * Wait for a week paged to to finish sliding in. The new dates are in the page
 * from the slide's first frame, with their columns still on the move: a place
 * measured before it lands (`clickGrid`, a drag) is another day's by the time
 * the pointer gets there.
 */
async function weekLanded(page: Page): Promise<void> {
  await expect(page.locator('.px-cal-days--moving')).toHaveCount(0);
}

/** Page the Week view on to next week (as `nextWeek` lists it), unless it is showing already. */
export async function showNextWeek(page: Page, timeZone: string): Promise<string[]> {
  const week = nextWeek(timeZone);
  const head = page.getByTestId('day-head-0');
  await expect(head).toHaveAttribute('data-date', /\d{4}-\d{2}-\d{2}/, { timeout: 30_000 });
  if ((await head.getAttribute('data-date')) !== week[0]) await page.getByTestId('week-next').click();
  await expect(page.getByTestId('day-head-0')).toHaveAttribute('data-date', week[0]!);
  await weekLanded(page);
  return week;
}

const headOf = (page: Page, date: string): Locator => page.locator(`.px-cal-col-head[data-date="${date}"][data-testid^="day-head-"]`);

/**
 * The Week view's column for `date` (its `day-head-N` / `day-N` / `drop-col-N`
 * index), paging the calendar to that week first when it is not showing.
 */
export async function weekCol(page: Page, date: string): Promise<number> {
  for (let i = 0; i < 6; i++) {
    const head = headOf(page, date);
    if ((await head.count()) === 1) {
      await weekLanded(page);
      return Number((await head.getAttribute('data-testid'))!.replace('day-head-', ''));
    }
    const first = await page.getByTestId('day-head-0').getAttribute('data-date');
    await page.getByTestId(first !== null && first < date ? 'week-next' : 'week-prev').click();
    await expect(headOf(page, date).or(page.getByTestId('day-head-0'))).not.toHaveCount(0);
  }
  throw new Error(`the Agenda never showed ${date}`);
}

/** Today's column head in the Week view showing today. */
export const todayHead = (page: Page): Locator => page.locator('.px-cal-col-head[aria-current="date"]');

/** The hour grid of `date`'s column, wherever in the week it sits. */
export const dayBody = (page: Page, date: string): Locator =>
  page.locator(`[data-testid^="day-"][data-date="${date}"] > .px-cal-col-body`);

/**
 * Bring `hour` near the top of every hour grid: `above` px below the grid's top
 * (default 20), or `aboveShare` of its height. Until the user has scrolled the
 * hours themselves (a wheel, a touch, a press or a key in them), the Agenda
 * re-opens them on now or the morning whenever the grid's height changes — and
 * a script setting `scrollTop` is not the user, so a late height change used to
 * undo it and leave a spec's drags in the edge zone that scrolls the hours. So
 * it also says so the way a wheel does: a still one, which scrolls nothing (and
 * moves no pointer, so a drag held across it carries on).
 */
export async function showHour(page: Page, hour: number, hourPx: number, opts: { above?: number; aboveShare?: number } = {}): Promise<void> {
  await page.evaluate(
    ([h, px, above, share]) => {
      for (const el of document.querySelectorAll<HTMLElement>('.px-cal-scroll')) {
        el.scrollTop = Math.max(0, h * px - (share > 0 ? el.clientHeight * share : above));
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 0 }));
      }
    },
    [hour, hourPx, opts.above ?? 20, opts.aboveShare ?? 0] as const,
  );
}

/**
 * Click a point of an hour grid (`position` from its top-left) where it is
 * right now — so only once the grid is where it will stay (`showNextWeek` and
 * `weekCol` wait for that). Not `locator.click({ position })`: a click Playwright retries (the
 * grid still settling a frame after `showHour`: "element is not stable") scrolls
 * the target into view again with another alignment, which moved the hours out
 * from under the spec — the draft then sat near the top of the view, in the edge
 * zone that scrolls the hours while something is carried.
 */
export async function clickGrid(page: Page, grid: Locator, position: { x: number; y: number }): Promise<void> {
  const box = (await grid.boundingBox())!;
  await page.mouse.click(box.x + position.x, box.y + position.y);
}

/** Bring the To schedule list up over the rail (it slides away to the day otherwise). */
export async function openToSchedule(page: Page): Promise<void> {
  const list = page.getByTestId('agenda-sched');
  if ((await list.getAttribute('data-open')) === 'true') return;
  await page.getByTestId('agenda-sched-open').click();
  await expect(list).toHaveAttribute('data-open', 'true');
}
