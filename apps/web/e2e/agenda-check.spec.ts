/**
 * Agenda: a scheduled task is completed from the check in its block's corner, and
 * reopened from it; and a session that was clocked into without finishing its task
 * stays where it was while a plan finds time for the rest. Requires the live stack.
 *
 * The browser's clock is set to last week's Wednesday, 14:40 in New York (as in
 * agenda-plans.spec.ts), so the week always has days gone by and days ahead.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { registerFast } from './util/auth';
import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

/** Last week's Monday (UTC midnight), and New York's hours on the days after it. */
const monday = (() => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7);
  return d.getTime();
})();
const offset = 12 - Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(monday + 2 * 86_400_000 + 12 * 3_600_000));
const at = (day: number, clock: string): string => {
  const [h, m] = clock.split(':').map(Number) as [number, number];
  return new Date(monday + day * 86_400_000 + (h + offset) * 3_600_000 + m * 60_000).toISOString();
};
const dateOf = (day: number): string => new Date(monday + day * 86_400_000).toISOString().slice(0, 10);

async function openWeek(page: Page) {
  await page.clock.install({ time: new Date(at(2, '14:40')) });

  const tree = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const make = (title: string, day: number, from: string, to: string) => ({ task: randomUUID(), block: randomUUID(), title, day, from, to });
  const t = {
    sets: make('Problem set 6', 1, '13:00', '14:30'),
    notes: make('Release notes', 2, '15:00', '16:00'),
    call: make('Call the bank', 2, '17:00', '17:30'),
    run: make('Intervals', 2, '18:00', '18:45'),
    qa: make('Template QA', 3, '9:30', '11:00'),
  };
  const [capture, captured, entry] = [randomUUID(), randomUUID(), randomUUID()];
  await registerFast(page, 'agenda-check', {
    name: 'Check User',
    syncTimeoutMs: 60_000,
    commands: [
      cmd('node.create', { id: tree.v, node_type: 'vision', title: 'Launch', sort_order: 'a0' }),
      cmd('node.create', { id: tree.r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: tree.v }),
      cmd('node.create', { id: tree.p, node_type: 'project', title: 'Web app', sort_order: 'a0', parent_id: tree.r }),
      ...Object.values(t).flatMap((x, i) => [
        cmd('node.create', { id: x.task, node_type: 'task', title: x.title, sort_order: `a${i}`, parent_id: tree.p, estimate_minutes: 90 }),
        cmd('block.create', { id: x.block, task_id: x.task, starts_at: at(x.day, x.from), ends_at: at(x.day, x.to) }),
      ]),
      // a capture, scheduled before it has a project
      cmd('node.create', { id: capture, node_type: 'activity', title: 'Renew the pass', sort_order: 'a9' }),
      cmd('block.create', { id: captured, task_id: capture, starts_at: at(3, '13:00'), ends_at: at(3, '14:00') }),
      // Tuesday's session: an hour of its hour and a half clocked, the task not finished
      cmd('timer.clock_in', { entry_id: entry, task_id: t.sets.task, started_at: at(1, '13:00') }),
      cmd('timer.clock_out', { entry_id: entry, ended_at: at(1, '14:00') }),
    ],
  });
  await goto(page, 'agenda');
  await expect(page.getByTestId(`block-${t.qa.block}`)).toBeVisible({ timeout: 30_000 });
  return { t, captured };
}

test.use({ viewport: { width: 1440, height: 900 } }); // tall enough for an hour to show a block's two lines

test('agenda: a task is completed and reopened from the check on its block', async ({ page }) => {
  test.setTimeout(120_000);
  const { t, captured } = await openWeek(page);
  const block = page.getByTestId(`block-${t.notes.block}`);
  const check = page.getByTestId(`block-check-${t.notes.block}`);
  const card = page.getByTestId('timeblock-card');

  // 1. nowhere to be seen until the pointer comes close to the block, then in its top right corner
  await expect(check).toHaveCSS('opacity', '0');
  const b = (await block.boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + b.height + 40);
  await expect(check).toHaveCSS('opacity', '0');
  await page.mouse.move(b.x + 20, b.y + b.height + 8);
  await expect(check).toHaveCSS('opacity', '1');
  const c = (await check.boundingBox())!;
  expect(b.x + b.width - (c.x + c.width)).toBeLessThan(8);
  expect(c.y - b.y).toBeLessThan(8);
  await expect(page.getByTestId('rail-now-card')).toContainText('Release notes');

  // 2. one click: done where it stands, its card still shut, and no longer what comes next
  await check.click();
  await expect(check).toHaveAttribute('aria-pressed', 'true');
  await expect(check).toHaveCSS('cursor', 'pointer');
  await expect(block).toHaveClass(/px-cal-block--done/);
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('rail-now-card')).toContainText('Call the bank');

  // 3. it is green while the pointer rests on it, and offers to reopen when it comes back
  const face = check.locator('.px-ckb-face');
  const green = await face.evaluate((el) => getComputedStyle(el).fill);
  await page.mouse.move(b.x + 10, b.y + b.height + 60);
  await expect(face).toHaveCSS('fill', green);
  await check.hover();
  await expect(face).not.toHaveCSS('fill', green);
  await check.click();
  await expect(check).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('rail-now-card')).toContainText('Release notes');

  // 4. a short block has one too, which stays once its task is done; the rest of a block still opens its card
  await page.getByTestId(`block-${t.call.block}`).hover();
  await expect(check).toHaveCSS('opacity', '0');
  await page.getByTestId(`block-check-${t.call.block}`).click();
  await expect(page.getByTestId(`block-check-${t.call.block}`)).toHaveAttribute('aria-pressed', 'true');
  await block.click({ position: { x: 20, y: 24 } });
  await expect(card).toBeVisible();
  await card.hover();
  await expect(check).toHaveCSS('opacity', '0');
  await expect(page.getByTestId(`block-check-${t.call.block}`)).toHaveCSS('opacity', '1');

  // 5. a capture with no project is asked about first
  await page.getByTestId(`block-${captured}`).hover();
  await page.getByTestId(`block-check-${captured}`).click();
  await expect(page.getByTestId('inbox-complete-dialog')).toBeVisible();
  await page.getByTestId('inbox-complete-unfocused').click();
  await expect(page.getByTestId(`block-check-${captured}`)).toHaveAttribute('aria-pressed', 'true');
});

test('agenda plans: the rest of a session that did not finish gets its own, shorter block', async ({ page }) => {
  test.setTimeout(120_000);
  const { t } = await openWeek(page);
  const session = page.getByTestId(`block-${t.sets.block}`);
  const dayOf = (el: ReturnType<Page['locator']>) => el.evaluate((n) => n.closest('[data-date]')!.getAttribute('data-date'));

  // an hour and a half estimated, an hour logged
  await expect(page.getByTestId('agenda-behind')).toHaveText('30m behind');
  await page.getByTestId('agenda-plans').click();
  await page.getByTestId('plan-new-left').click();
  await expect(page.getByTestId('plan-bar')).toBeVisible();
  const rest = page.locator('.px-cal-block[data-bid^="new:"][data-testid]');
  await expect(rest).toHaveCount(1);
  await expect(rest).toHaveAttribute('data-duration-min', '30');
  await expect(rest).toContainText('Problem set 6');
  expect(await dayOf(session)).toBe(dateOf(1));
  await expect(session).toHaveAttribute('data-duration-min', '90');
  await expect(page.getByTestId('plan-changes')).toContainText('Worked Tue');

  // used, it is a block like any other; the session is still the record of Tuesday
  await page.getByTestId('plan-use').click();
  await expect(page.getByTestId('agenda-toast')).toContainText('On Plan B from');
  const both = page.locator('.px-cal-block[data-testid]', { hasText: 'Problem set 6' });
  await expect(both).toHaveCount(2);
  expect(await dayOf(session)).toBe(dateOf(1));
  await expect(page.getByTestId('agenda-behind')).toHaveCount(0);

  // finishing the task from either block finishes it on both
  const made = both.and(page.locator(`:not([data-bid="${t.sets.block}"])`));
  await made.hover();
  await made.locator('.px-cal-check').click();
  await expect(page.getByTestId(`block-check-${t.sets.block}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(made.locator('.px-cal-check')).toHaveAttribute('aria-pressed', 'true');
});
