import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Nothing on the page is on its way anywhere (what pulses for ever does not count). Two equal
 * positions are not enough to tell: what has only just started has not moved yet either.
 */
export async function settled(page: Page): Promise<void> {
  const moving = () => document.getAnimations().filter((a) => a.playState !== 'finished' && Number.isFinite(a.effect?.getComputedTiming().endTime)).length;
  await expect.poll(() => page.evaluate(moving)).toBe(0);
}

/** From a row on Tasks into the task's details card, by the icon that comes out as the row is pointed at. */
export async function openDetails(row: Locator): Promise<void> {
  await row.hover();
  await row.getByTestId(/^open-details-/).click();
}
