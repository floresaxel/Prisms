import type { Locator } from '@playwright/test';

/** From a row on Tasks into the task's details card, by the icon that comes out as the row is pointed at. */
export async function openDetails(row: Locator): Promise<void> {
  await row.hover();
  await row.getByTestId(/^open-details-/).click();
}
