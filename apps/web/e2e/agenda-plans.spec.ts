/**
 * Agenda plans, one step back: the Plan button shrinks the week to a card among its
 * saved plans; one of them is opened, arranged and used, and the real blocks move
 * from now on. Requires the live stack.
 *
 * The browser's clock is set to last week's Wednesday, 14:40 in New York, so the
 * week always has days gone by and days ahead whatever day this runs.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

/** Last week's Monday (UTC midnight), and New York's hours on the days after it (5 hours behind in winter, 4 in summer). */
const monday = (() => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7);
  return d.getTime();
})();
const offset = (() => {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(monday + 2 * 86_400_000 + 12 * 3_600_000));
  return 12 - h;
})();
const at = (day: number, clock: string): string => {
  const [h, m] = clock.split(':').map(Number) as [number, number];
  return new Date(monday + day * 86_400_000 + (h + offset) * 3_600_000 + m * 60_000).toISOString();
};
const dateOf = (day: number): string => new Date(monday + day * 86_400_000).toISOString().slice(0, 10);

async function openWeek(page: Page) {
  await page.clock.install({ time: new Date(at(2, '14:40')) });
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Plan User');
  await page.getByTestId('email').fill(`e2e-plans-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 60_000 });

  const tree = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const make = (title: string, day: number, from: string, to: string) => ({ task: randomUUID(), block: randomUUID(), title, day, from, to });
  const t = {
    tests: make('Conflict tests', 1, '9:30', '11:30'),
    sets: make('Problem set 6', 1, '13:00', '14:30'),
    run: make('Intervals', 2, '18:00', '18:45'),
    qa: make('Template QA', 3, '9:30', '11:00'),
    price: make('Pricing draft', 4, '9:30', '11:00'),
  };
  const dentist = randomUUID();
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: tree.v, node_type: 'vision', title: 'Launch', sort_order: 'a0' }),
        cmd('node.create', { id: tree.r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: tree.v }),
        cmd('node.create', { id: tree.p, node_type: 'project', title: 'Web app', sort_order: 'a0', parent_id: tree.r }),
        ...Object.values(t).flatMap((x, i) => [
          cmd('node.create', { id: x.task, node_type: 'task', title: x.title, sort_order: `a${i}`, parent_id: tree.p, estimate_minutes: 60 }),
          cmd('block.create', { id: x.block, task_id: x.task, starts_at: at(x.day, x.from), ends_at: at(x.day, x.to) }),
        ]),
        cmd('block.create', { id: dentist, block_kind: 'timeblock', title: 'Dentist', starts_at: at(3, '15:00'), ends_at: at(3, '15:45'), anchor_type: 'both' }),
        cmd('node.check_off', { id: t.tests.task, completed_at: at(1, '11:30') }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await goto(page, 'agenda');
  await expect(page.getByTestId(`block-${t.price.block}`)).toBeVisible({ timeout: 30_000 });
  return { t, dentist };
}

/** The day a block is drawn on, and its time as the block says it. */
const placeOf = async (page: Page, block: string): Promise<string> => {
  const el = page.getByTestId(`block-${block}`);
  const date = await el.evaluate((n) => n.closest('[data-date]')!.getAttribute('data-date'));
  return `${date} ${(await el.locator('.px-cal-block-time').innerText()).replace(/\s+/g, ' ')}`;
};

test('agenda plans: step back, arrange a backup, use it, and find it again after a reload', async ({ page }) => {
  test.setTimeout(150_000);
  const { t, dentist } = await openWeek(page);
  const mondayBefore = await placeOf(page, t.sets.block);
  expect(mondayBefore).toContain(dateOf(1));

  // 1. one step back: the week in use, what was missed, and a card to add a plan
  await expect(page.getByTestId('agenda-behind')).toHaveText('1h 30m behind');
  await page.getByTestId('agenda-plans').click();
  await expect(page.getByTestId('plan-card-A')).toContainText('In use');
  await expect(page.getByTestId('plans-missed')).toContainText('1 task not done');

  // 2. what is left, packed from now on, opened full size and named
  await page.getByTestId('plan-new-left').click();
  await page.getByTestId('plan-name').fill('Low energy');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('plan-bar')).toContainText('Low energy');
  await expect.poll(() => placeOf(page, t.sets.block)).toContain(dateOf(2)); // the missed one is next
  await expect(page.getByTestId(`was-${t.sets.block}`)).toBeVisible();
  await expect(page.getByTestId(`resize-${t.tests.block}`)).toHaveCount(0); // done work stays put

  // 3. a drag arranges the plan
  const day = page.getByTestId('day-body-5');
  const block = page.getByTestId(`block-${t.price.block}`);
  await block.scrollIntoViewIfNeeded();
  const [b, d] = [(await block.boundingBox())!, (await day.boundingBox())!];
  await page.mouse.move(b.x + 20, b.y + 6);
  await page.mouse.down();
  await page.mouse.move(b.x + 60, b.y + 30, { steps: 4 });
  await page.mouse.move(d.x + d.width / 2, b.y + 6, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => placeOf(page, t.price.block)).toContain(dateOf(5));
  const arranged = await placeOf(page, t.price.block);

  // 4. back among the cards, the calendar has not moved; one task is found in both plans
  await page.getByTestId('plan-all').click();
  await expect(page.getByTestId('plan-says-B')).toContainText('Catches 1 missed');
  await page.getByTestId('plan-card-B').locator(`[data-task="${t.sets.task}"]`).hover();
  await expect(page.getByTestId('plan-tip')).toContainText('not done');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('plans-overview')).toHaveCount(0);
  expect(await placeOf(page, t.sets.block)).toBe(mondayBefore);

  // 5. P steps back again; Use moves the real blocks
  await page.keyboard.press('p');
  await page.getByTestId('plan-use-B').click();
  await expect(page.getByTestId('agenda-toast')).toContainText('On Plan B from');
  await expect.poll(() => placeOf(page, t.price.block)).toBe(arranged);
  await expect(page.getByTestId('agenda-plans')).toContainText('Plan B');
  await expect(page.getByTestId('agenda-behind')).toHaveCount(0);
  expect(await placeOf(page, dentist)).toContain(dateOf(3));

  // 6. it is all still so after a reload, plan A there to come back to
  await page.waitForTimeout(1500);
  await page.reload();
  await expect.poll(() => placeOf(page, t.price.block), { timeout: 30_000 }).toBe(arranged);
  await expect(page.getByTestId('agenda-plans')).toContainText('Plan B');
  await page.getByTestId('agenda-plans').click();
  await expect(page.getByTestId('plan-card-A')).toBeVisible();
});

test('agenda plans: a word that starts with p still goes into the day’s note', async ({ page }) => {
  test.setTimeout(120_000);
  await openWeek(page);
  const editor = page.getByTestId('journal-rich');
  await expect(page.locator('.px-journal--ready')).toHaveCount(1);
  await page.locator('h1', { hasText: 'Agenda' }).click();
  await page.keyboard.type('plan the trip', { delay: 40 });
  await expect(editor).toHaveText('plan the trip');
  await expect(page.getByTestId('plans-overview')).toHaveCount(0);
  // on its own, it is the shortcut
  await page.locator('h1', { hasText: 'Agenda' }).click();
  await page.waitForTimeout(700);
  await page.keyboard.press('p');
  await expect(page.getByTestId('plans-overview')).toBeVisible();
  await expect(editor).toHaveText('plan the trip');
});

/**
 * The glass over the hours' ends, and the same glass painted afresh: how many of
 * its pixels differ. Only the left of it, clear of today's pulsing now mark.
 * Null where the ends are the CSS fade (no WebGL, or a slow machine).
 */
const glassDrift = (page: Page): Promise<number | null> =>
  page.evaluate(async () => {
    const list = document.querySelector<HTMLElement>('[data-testid="cal-scroll-0"]')!;
    const cv = list.parentElement!.querySelector<HTMLCanvasElement>('canvas.px-rows-glass');
    if (!cv || cv.style.display === 'none') return null;
    const read = () => cv.getContext('2d')!.getImageData(0, 0, Math.floor(cv.width * 0.3), cv.height).data;
    const was = read();
    list.firstElementChild!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); // repaints both ends
    await new Promise((r) => setTimeout(r, 300));
    const now = read();
    let drawn = 0;
    let off = 0;
    for (let i = 0; i < now.length; i += 4) {
      if (now[i + 3]! > 0) drawn++;
      if ([0, 1, 2, 3].some((k) => Math.abs(now[i + k]! - was[i + k]!) > 8)) off++;
    }
    return drawn === 0 ? null : off;
  });

test('agenda plans: the glass at the hours’ ends lines up with the days once a plan has zoomed in, and back', async ({ page }) => {
  test.setTimeout(120_000);
  await openWeek(page);
  let glass = await glassDrift(page);
  for (let i = 0; glass === null && i < 10; i++) {
    await page.waitForTimeout(500); // the page may still be settling
    glass = await glassDrift(page);
  }
  test.skip(glass === null, 'the ends are not glass here');

  // into a plan
  await page.getByTestId('agenda-plans').click();
  await page.getByTestId('plan-new-left').click();
  await expect(page.getByTestId('plan-bar')).toBeVisible();
  await page.waitForTimeout(1200); // the zoom (440 ms), and the glass easing in
  expect(await glassDrift(page)).toBe(0);

  // out to the cards, and back to the calendar
  await page.getByTestId('plan-all').click();
  await expect(page.getByTestId('plans-overview')).toBeVisible();
  await page.waitForTimeout(700);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('plans-overview')).toHaveCount(0);
  await page.waitForTimeout(1200);
  expect(await glassDrift(page)).toBe(0);
});

test('agenda plans: a button in the bar is not lost while the plan’s name is still being typed', async ({ page }) => {
  test.setTimeout(120_000);
  await openWeek(page);
  await page.getByTestId('agenda-plans').click();
  await page.getByTestId('plan-new-left').click();
  await page.getByTestId('plan-name').fill('Low');
  await page.waitForTimeout(700); // the bar has slid in
  // near its right edge, where the bar shrinking on the press would leave the pointer beside it
  const b = (await page.getByTestId('plan-all').boundingBox())!;
  await page.mouse.move(b.x + b.width - 5, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect(page.getByTestId('plans-overview')).toBeVisible();
  await expect(page.getByTestId('plan-card-B')).toContainText('Low'); // and what was typed is kept
});
