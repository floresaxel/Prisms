/**
 * README screenshot capture — NOT part of the e2e gate.
 *
 * Unlike the other specs it cannot seed itself: the shots are only worth
 * publishing against a rich, hand-curated dataset (a week of blocks, weeks of
 * habit history, a burndown with actual slope), and some of that needs
 * backdated `created_at` values the server deliberately refuses to accept from
 * a client (R17). So it signs in to an account you prepared and skips unless
 * SHOT_CAPTURE=1, keeping `pnpm --filter @prisms/web e2e` green on any machine.
 *
 * Run:  SHOT_CAPTURE=1 pnpm --filter @prisms/web exec playwright test shots
 */
import { expect, test } from '@playwright/test';

import { exposeDb } from './util/db';
import { goto } from './util/nav';

const EMAIL = process.env.SHOT_EMAIL ?? 'alex@prisms.test';
const PASSWORD = process.env.SHOT_PASSWORD ?? 'prisms-demo-shots-2026';
const OUT = '../../docs/screenshots';

// 1x is deliberate: GitHub renders README images at ~800 CSS px, so a 1440-wide
// capture is already ~1.8x there. deviceScaleFactor 2 tripled the repo payload
// for pixels nothing displays.
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

test('capture', async ({ page }) => {
  test.skip(process.env.SHOT_CAPTURE !== '1', 'set SHOT_CAPTURE=1 to regenerate README screenshots');
  test.setTimeout(300_000);

  await exposeDb(page);
  await page.goto('/');
  await page.getByTestId('email').fill(EMAIL);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('submit').click();

  // wait for the replica to sync down (poll the local SQLite row count directly:
  // any given row may render inside a collapsed section, so DOM is a poor signal)
  await expect(page.getByTestId('sync-state')).toBeVisible();
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const db = (window as unknown as { __db?: { getAll: (q: string) => Promise<unknown[]> } }).__db;
          if (!db) return 0;
          const rows = (await db.getAll('SELECT count(*) AS n FROM nodes WHERE deleted_at IS NULL')) as { n: number }[];
          return rows[0]?.n ?? 0;
        }),
      { timeout: 90_000, intervals: [1000] },
    )
    .toBeGreaterThan(30);
  await page.waitForTimeout(3500);

  const shot = async (name: string) => {
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${OUT}/${name}.png` });
  };

  await goto(page, 'myday');
  await shot('my-day');

  await goto(page, 'vision');
  await shot('vision');

  await goto(page, 'roadmap');
  const switcher = page.locator('.px-cv-switch, [data-testid="rm-switch"]').first();
  if (await switcher.count()) {
    await switcher.click();
    const launchItem = page.locator('[data-testid^="rm-item-"]', { hasText: '2026–27 Platform Launch' }).first();
    if (await launchItem.count()) await launchItem.click();
  }
  await page.mouse.move(900, 400);
  await page.keyboard.press('f');
  await shot('roadmap');

  const freeBtn = page
    .locator('[data-testid="rf-mode-free"], button[aria-label*="Free flow" i], button[title*="Free flow" i]')
    .first();
  if (await freeBtn.count()) {
    await freeBtn.click();
    await page.waitForTimeout(600);
    await page.keyboard.press('f');
    await shot('roadmap-free');
    const structBtn = page
      .locator('[data-testid="rf-mode-structured"], button[aria-label*="Structured" i], button[title*="Structured" i]')
      .first();
    if (await structBtn.count()) await structBtn.click();
  }

  await goto(page, 'gallery');
  await shot('projects-gallery');

  await goto(page, 'timeline');
  await shot('projects-timeline');

  await goto(page, 'projects');
  await page.getByTestId('tab-outline').click();
  await shot('projects-outline');

  await goto(page, 'decisions');
  await shot('projects-decisions');

  await goto(page, 'agenda');
  await shot('agenda');

  await goto(page, 'tasks');
  // expand one task's checklist so the substeps are visible in the shot
  await page
    .locator('li.px-trow', { hasText: 'Write the aggregation query layer' })
    .locator('[data-testid^="steps-toggle-"]')
    .click();
  await shot('tasks');

  await goto(page, 'habits');
  await shot('habits');

  await goto(page, 'journal');
  await shot('journal');

  await goto(page, 'dashboard');
  await page.getByTestId('toggle-estimated-overlay').click();
  await shot('analytics');

  await page.getByTestId('completion-view-landscape').click();
  await page.getByTestId('completion').scrollIntoViewIfNeeded();
  await shot('analytics-landscape');

  await goto(page, 'automations');
  await shot('automations');
});
