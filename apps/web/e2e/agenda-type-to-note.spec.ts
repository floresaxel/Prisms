import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

async function openAgenda(page: Page, label: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Note User');
  await page.getByTestId('email').fill(`e2e-${label}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 60_000 });
  await goto(page, 'agenda');
  await expect(page.getByTestId('journal-rich')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.px-journal--ready')).toHaveCount(1);
}

/**
 * The Agenda's note at rest: its formatting buttons and lock show only while the
 * card is hovered or written in, and typing on the screen with no field focused
 * goes into the note (RichJournalEditor `typeAnywhere`).
 */
test('the note’s tools wait for a hover or typing, and stray typing goes into the note', async ({ page }) => {
  test.setTimeout(120_000);
  await openAgenda(page, 'agenda-type-note');
  const card = page.locator('.px-agenda-journal');
  const tools = card.locator('.px-md-toolbar-clip');
  const lock = page.getByTestId('journal-preview-toggle');
  const editor = page.getByTestId('journal-rich');
  const heading = page.locator('h1', { hasText: 'Agenda' });
  const toolsHeight = () => tools.evaluate((el) => Math.round(el.getBoundingClientRect().height));

  // 1. at rest: no tools; hovering brings them without resizing the card
  await heading.hover();
  await expect.poll(toolsHeight).toBe(0);
  const rest = (await card.boundingBox())!.height;
  await card.hover();
  await expect.poll(toolsHeight).toBeGreaterThan(20);
  await page.waitForTimeout(300); // the fold has finished
  expect(Math.abs((await card.boundingBox())!.height - rest)).toBeLessThan(2);
  await heading.hover();
  await expect.poll(toolsHeight).toBe(0);

  // 2. typing with nothing focused lands in the note, first letter included
  await page.keyboard.type('Hello');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText('Hello');
  await expect.poll(toolsHeight).toBeGreaterThan(20); // out while writing
  await expect(lock).toHaveCSS('opacity', '1');

  // 3. after clicking away they go; typing again carries on at the end
  await heading.click();
  await expect(editor).not.toBeFocused();
  await expect.poll(toolsHeight).toBe(0);
  await expect(lock).toHaveCSS('opacity', '0');
  await page.keyboard.type('!');
  await expect(editor).toHaveText('Hello!');

  // 4. another field keeps its own typing
  const title = page.getByTestId('journal-title');
  await title.click();
  await page.keyboard.type('Monday');
  await expect(title).toHaveValue('Monday');
  await expect(editor).toHaveText('Hello!');

  // 5. a locked note takes none, and its lock hides once the pointer has gone
  await lock.click();
  await expect(page.getByTestId('journal-preview')).toBeVisible();
  await heading.hover();
  await expect(lock).toHaveCSS('opacity', '0');
  await page.keyboard.type('nope');
  await expect(page.getByTestId('journal-preview')).toHaveText('Hello!');
});