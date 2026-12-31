import type { Page } from '@playwright/test';

/**
 * My Day opens on Today: what is due, planned or picked for the day. A spec that lands there
 * after signing in and works with tasks that have no date wants the whole list instead.
 * Call it before the page is opened (`test.beforeEach`); a list picked in the test stays.
 */
export async function openOnAllAvailable(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      if (localStorage.getItem('prisms.myday.tab') === null) localStorage.setItem('prisms.myday.tab', 'available');
    } catch {
      /* a page with no storage (about:blank) */
    }
  });
}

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

/** Behind More: Started, Overdue, Bottlenecks, Blocked, By priority, Done today. */
export async function pickList(page: Page, key: 'priority' | 'started' | 'overdue' | 'bottlenecks' | 'blocked' | 'done'): Promise<void> {
  await page.getByTestId('day-more').click();
  await page.getByTestId(`day-more-${key}`).click();
}
