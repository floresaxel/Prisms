/**
 * Starting and stopping a task on My Day moves nothing by a jump: the top of the sheet eases
 * to the height of what it now holds (DayNow.tsx), and what is under it slides along.
 * Sampled on every animation frame.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openOnAllAvailable } from './util/myday';
import { settled } from './util/tasks';

test.beforeEach(({ page }) => openOnAllAvailable(page));

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

/** The height of the top box, and where the capture bar under it is, on every frame for `ms`, starting NOW (not awaited). */
function sample(page: Page, ms: number): () => Promise<{ h: number; y: number }[]> {
  const run = page.evaluate(
    (ms) =>
      new Promise<{ h: number; y: number }[]>((resolve) => {
        const out: { h: number; y: number }[] = [];
        const t0 = performance.now();
        const tick = () => {
          const box = document.querySelector('[data-testid="day-now"]')!.getBoundingClientRect();
          out.push({ h: box.height, y: document.querySelector('.px-dy-cap')!.getBoundingClientRect().top });
          if (performance.now() - t0 < ms) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
  return () => run;
}
test('the top of My Day eases as a task is started and stopped', async ({ page }) => {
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
  await settled(page);

  const eased = (s: { h: number; y: number }[], from: number, to: number) => {
    const [lo, hi] = [Math.min(from, to), Math.max(from, to)];
    expect(hi - lo).toBeGreaterThan(10);
    expect(s.some((x) => x.h > lo + 2 && x.h < hi - 2)).toBe(true); // through in-between heights
    expect(s.every((x) => x.h >= lo - 1 && x.h <= hi + 1)).toBe(true); // and never past either end
    const gap = s[0]!.y - s[0]!.h;
    expect(s.every((x) => Math.abs(x.y - x.h - gap) < 1.5)).toBe(true); // what is under it goes along
  };
  const height = async () => (await page.getByTestId('day-now').boundingBox())!.height;

  const idle = await height();
  const starting = sample(page, 900);
  await page.getByTestId(`clock-in-${ids.t}`).click();
  const up = await starting();
  await expect(page.getByTestId('run-banner')).toContainText('Moving Task');
  await settled(page);
  const running = await height();
  eased(up, idle, running);

  // stopping asks for the session review first; the timer stops on save
  await page.getByTestId(`run-clock-out-${ids.t}`).click();
  await expect(page.getByTestId('review-save')).toBeVisible();
  const stopping = sample(page, 1200);
  await page.getByTestId('review-save').click();
  const down = await stopping();
  await expect(page.getByTestId('run-banner')).toHaveCount(0);
  await settled(page);
  eased(down, running, await height());
});
