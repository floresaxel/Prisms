/**
 * My Day's running-task card ARRIVES when a task is clocked in and DEPARTS when
 * it is clocked out (row-exit.ts). This samples the card on every animation frame
 * to prove it moves both ways.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

interface Sample {
  h: number;
  op: number;
  ghost: boolean;
}

/** Sample the running card (or its departing ghost) every frame, from when it first shows. */
function sample(page: Page, ghost: boolean): Promise<Sample[]> {
  return page.evaluate(
    (ghost) =>
      new Promise<Sample[]>((resolve) => {
        const out: Sample[] = [];
        let from = 0;
        const tick = () => {
          const el = document.querySelector<HTMLElement>(ghost ? '.px-run-card.px-row-ghost' : '.px-run-card:not(.px-row-ghost)');
          if (el) {
            if (!from) from = performance.now();
            out.push({ h: el.getBoundingClientRect().height, op: Number(getComputedStyle(el).opacity), ghost: el.classList.contains('px-row-ghost') });
          }
          if (from && (performance.now() - from > 900 || (ghost && !el))) resolve(out);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    ghost,
  );
}

test('the running card arrives on clock-in and departs on clock-out', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Card User');
  await page.getByTestId('email').fill(`e2e-run-card-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 30_000 });

  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Moving Task', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 30 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await expect(page.getByTestId(`myday-row-${ids.t}`)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_000); // the stack has been on the page a while: a card now is an arrival

  const arriving = sample(page, false);
  await page.getByTestId(`clock-in-${ids.t}`).click();
  const a = await arriving;
  const full = a.at(-1)!.h;
  expect(full).toBeGreaterThan(40);
  expect(a.some((x) => x.h > 1 && x.h < full - 2)).toBe(true); // opened through in-between heights
  expect(a.some((x) => x.op > 0.05 && x.op < 0.95)).toBe(true); // faded in
  expect(a.at(-1)!.op).toBe(1);

  // clocking out asks for the session review first; the timer stops (and the card goes) on save
  await page.getByTestId(`run-clock-out-${ids.t}`).click();
  await expect(page.getByTestId('review-save')).toBeVisible();
  const departing = sample(page, true);
  await page.getByTestId('review-save').click();
  const d = await departing;
  expect(d.some((x) => x.h > 1 && x.h < full - 2)).toBe(true); // closed through in-between heights
  expect(d.some((x) => x.op < 0.95)).toBe(true); // faded away
  await expect(page.locator('.px-run-card')).toHaveCount(0);
});
