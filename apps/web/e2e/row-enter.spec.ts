/**
 * A task added to a list opens into place instead of appearing (row-exit.ts):
 * its height grows from nothing, it fades in, and it holds a faint tint for a
 * moment. This samples the new row on every animation frame from the moment it
 * is in the list, to prove it moves.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { expect, test } from '@playwright/test';

import { goto } from './util/nav';

interface Sample {
  h: number;
  op: number;
  bg: string;
  opening: boolean;
}

test('a task added to a list opens into place', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Enter User');
  await page.getByTestId('email').fill(`e2e-row-enter-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 30_000 });

  await goto(page, 'tasks');
  await page.getByTestId('activity-title').fill('First capture');
  await page.getByTestId('activity-add').click();
  await expect(page.getByTestId('inbox')).toContainText('First capture');
  await page.waitForTimeout(1_000); // the list has been on the page a while: rows added now are arrivals

  // watch for the new row from the moment it is in the list
  const sampled = page.evaluate(
    () =>
      new Promise<Sample[]>((resolve) => {
        const out: Sample[] = [];
        const find = () =>
          [...document.querySelectorAll<HTMLElement>('[data-testid="inbox"] > li')].find((li) => !li.classList.contains('px-row-ghost') && li.textContent?.includes('Second capture'));
        const t0 = { at: 0 };
        const tick = () => {
          const row = find();
          if (row) {
            if (!t0.at) t0.at = performance.now();
            const cs = getComputedStyle(row);
            out.push({ h: Math.round(row.getBoundingClientRect().height * 10) / 10, op: Number(cs.opacity), bg: cs.backgroundColor, opening: row.classList.contains('px-row-in') });
          }
          if (!t0.at || performance.now() - t0.at < 1_600) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.getByTestId('activity-title').fill('Second capture');
  await page.getByTestId('activity-add').click();
  const s = await sampled;

  const full = s.at(-1)!.h;
  expect(full).toBeGreaterThan(20);
  // it grew through in-between heights and faded in (a busy runner drops frames: one each is enough)
  expect(s.some((x) => x.h > 1 && x.h < full - 2)).toBe(true);
  expect(s.some((x) => x.op > 0.05 && x.op < 0.95)).toBe(true);
  expect(s[0]!.opening).toBe(true);
  // tinted, then back to its own background
  expect(s.some((x) => x.bg !== s.at(-1)!.bg)).toBe(true);
  expect(s.at(-1)!.opening).toBe(false);
  expect(s.at(-1)!.op).toBe(1);
});

/**
 * An opening row only clips what it holds: it must not be something that scrolls. If it
 * is, bringing one of its buttons into view while it is still short (focus does that, and
 * so does Playwright before a click) scrolls the row inside itself; it scrolls back as it
 * grows, and the project list just opened from it takes that for the page moving, and shuts.
 */
test('a list opened from a row that is still opening stays open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Enter User');
  await page.getByTestId('email').fill(`e2e-row-enter-pick-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 30_000 });

  await goto(page, 'byproject');
  await page.getByTestId('activity-title').fill('First capture');
  await page.getByTestId('activity-add').click();
  await expect(page.getByTestId('inbox')).toContainText('First capture');
  await page.waitForTimeout(1_000); // the list has been on the page a while: rows added now are arrivals

  // catch the new row part-way open, bring its picker into view and press it, then let it finish
  const caught = page.evaluate(
    () =>
      new Promise<{ height: number; scrolled: number }>((resolve) => {
        const tick = () => {
          const row = [...document.querySelectorAll<HTMLElement>('[data-testid="inbox"] > li.px-row-in')].find((li) => li.textContent?.includes('Second capture'));
          const height = row?.getBoundingClientRect().height ?? 0;
          if (!row || height < 1) return void requestAnimationFrame(tick);
          const pick = row.querySelector<HTMLElement>('[data-testid^="promote-target-"]')!;
          pick.scrollIntoView({ block: 'nearest' });
          pick.click();
          resolve({ height, scrolled: row.scrollTop });
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.getByTestId('activity-title').fill('Second capture');
  await page.getByTestId('activity-add').click();
  const { height, scrolled } = await caught;

  const row = page.getByTestId('inbox').locator('li', { hasText: 'Second capture' });
  await expect(row).not.toHaveClass(/px-row-in/); // open all the way
  expect(height).toBeLessThan((await row.boundingBox())!.height); // it was caught part-way
  await expect(row.getByTestId(/^promote-target-/)).toHaveAttribute('aria-expanded', 'true');
  expect(scrolled).toBe(0);
});
