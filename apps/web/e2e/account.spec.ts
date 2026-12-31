/**
 * Settings › Account against the real server: two-step sign-in from turning it on to
 * signing in with it, and ending another device's session. Requires the live stack.
 */
import { createHmac } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-123';

/** What an authenticator app shows for this key right now (RFC 6238). */
function codeNow(key: string): string {
  const bits = [...key.replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(step).digest();
  return String((mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const signIn = async (page: Page, email: string) => {
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('submit').click();
};
const openAccount = async (page: Page) => {
  await page.goto('/settings');
  await page.getByTestId('settings-tab-account').click();
  await expect(page.getByTestId('account-devices')).toBeVisible();
};

test('account: two-step sign-in, and signing out another device', async ({ page, browser }) => {
  const email = `e2e-account-${Date.now()}@prisms.test`;
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Account User');
  await signIn(page, email);
  await expect(page.getByTestId('sync-state')).toBeVisible();

  // a second device, signed in with the password alone
  const other = await (await browser.newContext()).newPage();
  await other.goto('/');
  await signIn(other, email);
  await expect(other.getByTestId('sync-state')).toBeVisible();

  await openAccount(page);
  await expect(page.getByTestId('account-device')).toHaveCount(2);
  await page.getByTestId('two-step-start').click();
  await page.getByTestId('two-step-password').fill(PASSWORD);
  await page.getByTestId('two-step-go').click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  const key = await page.getByTestId('two-step-key').innerText();
  await page.getByTestId('two-step-code').fill(codeNow(key));
  await page.getByTestId('two-step-confirm').click();
  await expect(page.getByTestId('backup-codes').locator('li')).toHaveCount(10);
  const [backup] = await page.getByTestId('backup-codes').locator('li').allInnerTexts();
  await page.getByTestId('backup-codes-done').click();
  await expect(page.getByTestId('two-step-state')).toHaveText(/^On/);

  // the other device goes: with its next visit it is asked for the password, and now the code too
  await page.getByRole('button', { name: /^Sign out Chrome/ }).click();
  await expect(page.getByTestId('account-device')).toHaveCount(1);
  await other.reload();
  await expect(other.getByTestId('password')).toBeVisible();
  await signIn(other, email);
  await other.getByTestId('auth-code').fill('000000');
  await other.getByTestId('submit').click();
  await expect(other.getByTestId('auth-error')).toContainText('not right');
  await other.getByTestId('auth-code').fill(codeNow(key));
  await other.getByTestId('submit').click();
  await expect(other.getByTestId('sync-state')).toBeVisible();

  // and a backup code will do instead
  await page.getByTestId('sign-out').click();
  await signIn(page, email);
  await page.getByTestId('auth-code').fill(backup!);
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
  await other.context().close();
});
