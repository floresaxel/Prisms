import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

async function register(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Tag User');
  await page.getByTestId('email').fill(`e2e-tag-quiet-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 60_000 });
}

/**
 * "Add a tag…" shows only while the note is hovered or being typed in, on the
 * Agenda and the Journal alike; tags already on the note stay put.
 */
for (const screen of ['agenda', 'journal'] as const) {
  test(`${screen}: the add-a-tag field waits for a hover or typing`, async ({ page }) => {
    test.setTimeout(120_000);
    await register(page);
    await goto(page, screen);
    await expect(page.locator('.px-journal--ready')).toHaveCount(1, { timeout: 30_000 });
    const note = page.locator('.px-journal');
    const editor = page.getByTestId('journal-rich');
    const input = page.getByTestId('journal-tag-input');
    const away = page.locator('h1').first();

    // typing: the note gets its tag row, and the field is out while writing
    await editor.click();
    await page.keyboard.insertText('Some words');
    await expect(input).toHaveCSS('opacity', '1');

    // away, not focused: gone
    await away.click();
    await away.hover();
    await expect(input).toHaveCSS('opacity', '0');

    // hover the note: back
    await note.hover();
    await expect(input).toHaveCSS('opacity', '1');

    // a tag added stays visible after the pointer leaves; the field hides
    await input.click();
    await page.keyboard.type('work');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('journal-tag-work')).toBeVisible();
    await away.click();
    await away.hover();
    await expect(input).toHaveCSS('opacity', '0');
    await expect(page.getByTestId('journal-tag-work')).toHaveCSS('opacity', '1');
  });
}
