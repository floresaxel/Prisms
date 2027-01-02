/**
 * Between My Day and the Agenda: today's side and the Agenda's sheet grow and shrink into each
 * other, the clocked-in tile travels from one to the other, and the Agenda's Today button leads
 * back to My Day while today is the day picked.
 *
 * Needs the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { registerFast } from './util/auth';
import { morningZone } from './util/myday';
import { settled } from './util/tasks';

const ZONE = morningZone();
test.use({ timezoneId: ZONE });

/** The transition's boxes that are on the move, from the next switch. */
const travels = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const t0 = performance.now();
        const tick = () => {
          const on = document.getAnimations().flatMap((a) => (a.effect instanceof KeyframeEffect && a.effect.pseudoElement?.startsWith('::view-transition-group(px-day-')) ? [a.effect.pseudoElement] : []);
          if (on.length > 0 || performance.now() - t0 > 8000) resolve([...new Set(on)].sort());
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );

test('the clocked-in tile travels to the Agenda and back, and Today leads to My Day', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 860 });
  const above = { vision: randomUUID(), roadmap: randomUUID(), project: randomUUID() };
  const [task, entry] = [randomUUID(), randomUUID()];
  let seq = 0;
  const cmd = (name: string, payload: object) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`, payload, schema_version: 1 });
  await registerFast(page, 'morph', {
    commands: [
      cmd('settings.update', { timezone: ZONE }),
      cmd('node.create', { id: above.vision, node_type: 'vision', title: 'Work', sort_order: 'a0' }),
      cmd('node.create', { id: above.roadmap, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: above.vision }),
      cmd('node.create', { id: above.project, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: above.roadmap }),
      cmd('node.create', { id: task, node_type: 'task', title: 'Draft the email', sort_order: 'a0', parent_id: above.project }),
      cmd('timer.clock_in', { entry_id: entry, task_id: task, started_at: new Date(Date.now() - 40 * 60_000).toISOString() }),
    ],
  });
  await settled(page);
  await page.getByTestId('day-agenda-open').click();
  const tile = page.getByTestId('day-hours').locator('.px-cal-entry--live');
  await expect(tile).toHaveText('Draft the email');

  const names = ['::view-transition-group(px-day-sheet)', `::view-transition-group(px-day-tile-${await tile.getAttribute('data-session')})`];
  const going = travels(page);
  await page.getByTestId('day-open-agenda').click();
  expect(await going).toEqual(names);
  const live = page.locator('.px-agenda-cal .px-cal-entry--live');
  await expect(live).toHaveText('Draft the email');
  await expect(page.locator('html')).not.toHaveClass(/px-vt-day/);
  await expect(live).not.toHaveAttribute('data-travels');

  // another day picked: Today again, which picks today, and then My Day
  await expect(page.getByTestId('agenda-my-day')).toHaveText('My Day');
  await page.getByTestId('week-next').click();
  await page.getByTestId('week-today').click();
  await page.waitForTimeout(700); // (the days slide back)
  const back = travels(page);
  await page.getByTestId('agenda-my-day').click();
  expect(await back).toEqual(names);
  await expect(page.getByTestId('day-hours')).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/px-vt-day/);
});
