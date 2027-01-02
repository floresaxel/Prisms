import { expect, type Page } from '@playwright/test';

const SIDES_KEY = 'prisms.myday.sides';
const LIST_KEY = 'prisms.myday.tab';

/** Before the page is opened: what this device remembers of My Day, unless a test changed it since. */
async function remember(page: Page, entries: Record<string, string>): Promise<void> {
  await page.addInitScript((kept) => {
    try {
      for (const [key, value] of Object.entries(kept)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    } catch {
      /* a page with no storage (about:blank) */
    }
  }, entries);
}

/**
 * My Day opens on its itinerary alone. A spec that works with what Could be added (`could`), or
 * with today's hours (`day`), wants that side open. Call it before the page is opened. In a window
 * under 1340 px beside the sidebar there is room for one of them.
 */
export const openSides = (page: Page, sides: { day?: boolean; could?: boolean }): Promise<void> => remember(page, { [SIDES_KEY]: JSON.stringify({ day: false, could: false, ...sides }) });

/**
 * Could be added shows what is for today. A spec that lands there after signing in and works with
 * tasks that have no date wants the whole list instead, and the side it is on open.
 * Call it before the page is opened (`test.beforeEach`); a list picked in the test stays.
 */
export const openOnAllAvailable = (page: Page): Promise<void> => remember(page, { [LIST_KEY]: 'available', [SIDES_KEY]: JSON.stringify({ day: false, could: true }) });

/**
 * A timezone in which it is mid-morning now, for a spec about the hours: run at night, there would
 * be no day left to plan. Give it to the browser (`test.use({ timezoneId })`) AND to the account
 * (`settings.update`), which would follow the browser anyway, but only after a moment.
 */
export function morningZone(now = new Date()): string {
  const off = ((10 - now.getUTCHours() + 36) % 24) - 12;
  return off === 0 ? 'UTC' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`; // (its signs are the other way round)
}

/** "YYYY-MM-DD" in `zone`, `days` from now. My Day turns over at 4 am. */
export function dayIn(zone: string, days = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now() + (days * 24 - 4) * 3_600_000);
}

/** A list of Could be added. */
export async function pickList(page: Page, key: 'today' | 'available' | 'overdue' | 'blocked' | 'priority' | 'started' | 'bottlenecks' | 'done'): Promise<void> {
  await page.getByTestId('day-list').click();
  await page.getByTestId(`day-list-${key}`).click();
}

/** Open a task's row under Could be added, if it is not yet. */
export async function openRow(page: Page, id: string): Promise<void> {
  const open = page.getByTestId(`task-open-${id}`);
  if ((await open.count()) === 0) await page.getByTestId(`title-${id}`).click();
  await expect(open).toBeVisible();
}

/** Start a task from its row (a task that waits on something: "Start anyway"). */
export async function startTask(page: Page, id: string, { force = false } = {}): Promise<void> {
  await expect(page.getByTestId(`myday-row-${id}`)).toBeVisible({ timeout: 30_000 });
  await openRow(page, id);
  await page.getByTestId(force ? `force-clock-in-${id}` : `clock-in-${id}`).click();
}
