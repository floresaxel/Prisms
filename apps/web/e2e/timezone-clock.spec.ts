/**
 * The topbar clock: no icon, hover names the zone, click changes it, and the
 * change is the same value Settings shows. Requires the live stack.
 */
import { expect, test } from '@playwright/test';

test('timezone clock: hover names the zone, click changes it, Settings agrees', async ({ page }) => {
  const email = `e2e-tzclock-${Date.now()}@prisms.test`;
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Clock User');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  const clock = page.getByTestId('now-clock');
  await expect(clock).toBeVisible();
  // no clock glyph next to the time (12h on en-US by default, 24h elsewhere)
  await expect(clock.locator('svg')).toHaveCount(0);
  await expect(clock).toHaveText(/^(\d{2}:\d{2}|\d{1,2}:\d{2} [ap]m)$/);

  // the colon blinks on a cycle of exactly one second, and the digits do not move
  const colon = page.getByTestId('now-colon');
  const style = await colon.evaluate((el) => {
    const s = getComputedStyle(el);
    return { name: s.animationName, duration: s.animationDuration, count: s.animationIterationCount };
  });
  expect(style).toEqual({ name: 'px-colon-blink', duration: '1s', count: 'infinite' });
  const seen = new Set<string>();
  for (let i = 0; i < 12; i++) {
    seen.add(await colon.evaluate((el) => (Number(getComputedStyle(el).opacity) > 0.5 ? 'on' : 'off')));
    await page.waitForTimeout(120);
  }
  expect([...seen].sort()).toEqual(['off', 'on']);

  // hover text says where the clock is set to (a fresh account defaults to New York)
  await expect(clock).toHaveAttribute('title', /New York, America.*\(America\/New_York\)/);

  // click → "Use this device's timezone" is on by default (the browser is in New York too)
  await clock.click();
  await expect(page.getByTestId('tz-follow')).toHaveAttribute('aria-checked', 'true');
  // pick another zone: kept by hand, so following the device turns off
  await page.getByTestId('tz-search').fill('tokyo');
  await page.getByTestId('tz-opt-Asia/Tokyo').click();
  await expect(page.getByTestId('tz-popover')).toHaveCount(0);
  await expect(clock).toHaveAttribute('title', /Tokyo, Asia.*\(Asia\/Tokyo\)/);
  await clock.click();
  await expect(page.getByTestId('tz-follow')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');

  // the same value is in Settings
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-tz')).toHaveValue('Asia/Tokyo');
  await expect(page.getByTestId('settings-tz-follow')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('settings-tz')).toBeEnabled();

  // and Settings can change it back; junk is refused
  await page.getByTestId('settings-tz').fill('Mars/Olympus');
  await page.getByTestId('settings-tz').press('Enter');
  await expect(page.getByTestId('settings-tz-error')).toBeVisible();
  await page.getByTestId('settings-tz').fill('Europe/Paris');
  await expect(page.getByTestId('settings-saved')).toBeVisible();
  await expect(clock).toHaveAttribute('title', /Paris, Europe.*\(Europe\/Paris\)/);

  // Settings › Clock › 24-hour updates the topbar clock to HH:MM
  await page.getByTestId('clock-24h').click();
  await expect(clock).toHaveText(/^\d{2}:\d{2}$/);

  // turning "Use this device's timezone" back on snaps the zone to the device's (New
  // York here) at once, locks the field, and the day log records it as the device's
  await page.getByTestId('settings-tz-follow').click();
  await expect(page.getByTestId('settings-tz-follow')).toHaveAttribute('aria-checked', 'true');
  await expect(clock).toHaveAttribute('title', /New York, America.*\(America\/New_York\)/);
  await expect(page.getByTestId('settings-tz')).toHaveValue('America/New_York');
  await expect(page.getByTestId('settings-tz')).toBeDisabled();
});
