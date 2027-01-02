/**
 * The Tasks page as it is used: a task opens under its own line and into its details, Date
 * draws the days beside every task (press one, drag the mark, drag it off), a long project
 * shows its first few, a row drags onto another project, and the views, late tasks and one
 * day alone narrow the list. All, where Tasks opens, has every task on one sheet that fits the window.
 * The rules are in test/tasks-page.test.ts and test/tasks-once.test.ts.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { addDays, asEpochMillis, bucketDate } from '@prisms/core';
import { expect, test, type Locator, type Page } from '@playwright/test';

import { registerFast } from './util/auth';
import { goto } from './util/nav';
import { settled } from './util/tasks';

test.use({ viewport: { width: 1440, height: 900 } });

let seq = 0;
const cmd = (name: string, payload: unknown) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`, payload, schema_version: 1 });

interface Seeded {
  p1: string;
  p2: string;
  soon: string;
  loose: string;
  late: string;
  other: string;
  capture: string;
  many: string[];
}

/** An account with a project of nine tasks and one of one, and a capture. Dates are set from the app's own today. */
async function setUp(page: Page, view: 'once' | 'byproject' = 'byproject'): Promise<Seeded> {
  const id = { v: randomUUID(), r: randomUUID(), p1: randomUUID(), p2: randomUUID(), soon: randomUUID(), loose: randomUUID(), late: randomUUID(), other: randomUUID(), capture: randomUUID() };
  const many = Array.from({ length: 6 }, () => randomUUID());
  const today = bucketDate(asEpochMillis(Date.now()), 4, 'America/New_York'); // the app's day starts at 4 am, in the browser's timezone (playwright.config.ts)
  const task = (tid: string, title: string, sort: string, parent: string, extra: object = {}) => cmd('node.create', { id: tid, node_type: 'task', title, sort_order: sort, parent_id: parent, ...extra });
  await registerFast(page, 'tasks-page', {
    name: 'Page User',
    syncTimeoutMs: 60_000,
    commands: [
      cmd('node.create', { id: id.v, node_type: 'vision', title: 'Home', sort_order: 'a0', attributes: { color: 'teal' } }),
      cmd('node.create', { id: id.r, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: id.v }),
      cmd('node.create', { id: id.p1, node_type: 'project', title: 'Kitchen', sort_order: 'a0', parent_id: id.r }),
      cmd('node.create', { id: id.p2, node_type: 'project', title: 'Garden', sort_order: 'a1', parent_id: id.r }),
      task(id.soon, 'Order tile samples', 'a0', id.p1, { estimate_minutes: 45, due_date: addDays(today, 3) }),
      task(id.late, 'Call the plumber', 'a1', id.p1, { estimate_minutes: 10, due_date: '2020-01-02' }),
      task(id.loose, 'Pick a paint colour', 'a2', id.p1, { estimate_minutes: 30 }),
      ...many.map((m, i) => task(m, `Cupboard ${i + 1}`, `b${i}`, id.p1)),
      task(id.other, 'Cut back the roses', 'a0', id.p2, { estimate_minutes: 60 }),
      cmd('node.create', { id: id.capture, node_type: 'activity', title: 'Return the drill', sort_order: 'a0' }),
      cmd('node.set_description', { id: id.soon, description: 'Ask for matt ones.' }),
    ],
  });
  await goto(page, 'tasks');
  await expect(page.getByTestId(`task-row-${id.other}`)).toBeVisible({ timeout: 30_000 });
  if (view !== 'once') await page.getByTestId(`tasks-tab-${view}`).click();
  return { ...id, many };
}

/** Its middle, once it stands still: a row slides to its new place when its task is planned. */
const centre = async (l: Locator) => {
  await settled(l.page());
  await expect.poll(async () => { const was = await l.boundingBox(); await l.page().waitForTimeout(80); const now = await l.boundingBox(); return was !== null && now !== null && was.x === now.x && was.y === now.y; }).toBe(true);
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4);
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

test('a task opens under its own line, without its note; Open details opens the card, note and all', async ({ page }) => {
  const id = await setUp(page);
  const row = page.getByTestId(`task-row-${id.soon}`);
  const panel = page.getByTestId(`task-open-${id.soon}`);
  await expect(row).toContainText('45m');
  const closed = (await row.boundingBox())!.height;

  await row.getByTestId(`title-${id.soon}`).click();
  await expect(panel).toBeVisible();
  await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(closed + 60);
  await expect(panel).not.toContainText('Ask for matt ones.');
  await expect(page.getByTestId('td-dialog')).toHaveCount(0);
  // one at a time
  await page.getByTestId(`title-${id.late}`).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId(`task-open-${id.late}`)).toBeVisible();

  // a step and a duration, right there
  await page.getByTestId(`title-${id.soon}`).click();
  await page.getByTestId(`step-add-${id.soon}`).fill('Pick two');
  await page.getByTestId(`step-add-${id.soon}`).press('Enter');
  await expect(page.getByTestId(`steps-count-${id.soon}`)).toHaveText('0/1');
  await page.getByTestId(`task-estimate-${id.soon}`).click();
  await page.getByTestId('task-duration-pop').getByRole('button', { name: '1h 30m' }).click();
  await expect(page.getByTestId(`task-estimate-${id.soon}`)).toContainText('1h 30m');

  // the details card, with the note; closed, the task is still open behind it
  await page.getByTestId(`task-details-${id.soon}`).click();
  const card = page.getByTestId('td-dialog');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Ask for matt ones.');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(panel).toBeVisible();
  // …and straight from the line, without opening it
  await row.getByTestId(`title-${id.soon}`).waitFor();
  await page.keyboard.press('Escape');
  await page.getByTestId(`task-row-${id.other}`).hover();
  await page.getByTestId(`open-details-${id.other}`).click();
  await expect(card).toBeVisible();
  await expect(page.getByTestId('td-title')).toHaveValue('Cut back the roses');
});

test('an opened task folds from its corner, or on a click elsewhere', async ({ page }) => {
  const id = await setUp(page, 'once');
  const panel = page.getByTestId(`task-open-${id.soon}`);
  for (const view of ['once', 'byproject', 'bydate']) {
    await page.getByTestId(`tasks-tab-${view}`).click();
    await settled(page);
    await page.getByTestId(`title-${id.soon}`).click();
    await expect(panel).toBeVisible();
    await settled(page);
    // the chevron is in the panel's right corner, over nothing else
    const shut = page.getByTestId(`task-collapse-${id.soon}`);
    const [b, p] = [(await shut.boundingBox())!, (await panel.boundingBox())!];
    expect(p.x + p.width - (b.x + b.width), view).toBeGreaterThan(0);
    expect(p.x + p.width - (b.x + b.width), view).toBeLessThan(12);
    await shut.click();
    await expect(panel).toHaveCount(0);

    // its own menu, drawn on the page, does not fold it; the page does
    await page.getByTestId(`title-${id.soon}`).click();
    await page.getByTestId(`task-estimate-${id.soon}`).click();
    await page.getByTestId('task-duration-pop').getByRole('button', { name: '1h 30m' }).click();
    await expect(page.getByTestId('task-duration-pop')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await page.getByTestId('activity-title').click();
    await expect(panel).toHaveCount(0);
  }
});

test('an opened task folds from its own empty space, not from just beside its buttons', async ({ page }) => {
  const id = await setUp(page, 'once');
  for (const view of ['once', 'byproject', 'bydate'] as const) {
    if (view !== 'once') await page.getByTestId(`tasks-tab-${view}`).click();
    const panel = page.getByTestId(`task-open-${id.soon}`);
    await page.getByTestId(`title-${id.soon}`).click();
    await expect(panel, view).toBeVisible();
    await settled(page);
    const project = (await page.getByTestId(`task-project-${id.soon}`).boundingBox())!;
    await page.mouse.click(project.x + project.width + 5, project.y + project.height / 2);
    await page.waitForTimeout(400); // longer than it takes to fold
    await expect(panel, view).toBeVisible();
    const step = (await page.getByTestId(`step-add-${id.soon}`).boundingBox())!;
    await page.mouse.click(step.x + step.width + 60, step.y + step.height / 2);
    await expect(panel, view).toHaveCount(0);
  }
});

test('an opened title that wraps keeps its first line, and its check, as far from the top as on the closed line', async ({ page }) => {
  const id = await setUp(page, 'once');
  const title = page.getByTestId(`title-${id.soon}`);
  await title.click();
  await title.click(); // opened, it renames
  await page.getByTestId(`title-input-${id.soon}`).fill('Order tile samples in every colour the shop has, and ask them how long each of them takes to arrive once it is ordered, and what it costs to send back the ones that do not suit the kitchen');
  await page.getByTestId(`title-input-${id.soon}`).press('Enter');
  await page.keyboard.press('Escape');
  /** From the top of the line to the first line of its title and to its check. */
  const tops = () => page.getByTestId(`task-row-${id.soon}`).evaluate((row, tid) => {
    const words = document.createRange();
    words.selectNodeContents(row.querySelector(`[data-testid="title-${tid}"]`)!);
    const line = row.querySelector('.px-tl-line')!.getBoundingClientRect();
    const lines = [...words.getClientRects()].map((r) => r.top);
    return { title: Math.min(...lines) - line.top, check: row.querySelector('.px-ckb')!.getBoundingClientRect().top - line.top, tall: Math.max(...lines) - Math.min(...lines) };
  }, id.soon);
  for (const view of ['once', 'byproject', 'bydate'] as const) {
    await page.getByTestId(`tasks-tab-${view}`).click();
    await expect(page.getByTestId(`task-open-${id.soon}`)).toHaveCount(0);
    await settled(page);
    const closed = await tops();
    await title.click();
    await expect(page.getByTestId(`task-open-${id.soon}`)).toBeVisible();
    await settled(page);
    const open = await tops();
    expect(open.tall, view).toBeGreaterThan(15); // it does wrap
    expect(Math.abs(open.title - closed.title), view).toBeLessThan(0.6);
    expect(Math.abs(open.check - closed.check), view).toBeLessThan(0.6);
    await page.getByTestId(`task-collapse-${id.soon}`).click();
  }
});
test('an opened line and its panel are one piece, with steps under it or none', async ({ page }) => {
  const id = await setUp(page);
  for (const task of [id.capture, id.soon]) {
    await page.getByTestId(`title-${task}`).click();
    const panel = page.getByTestId(`task-open-${task}`);
    await expect(panel).toBeVisible();
    await settled(page);
    const gap = await panel.evaluate((el) => {
      const slide = el.closest('.px-tl-slide')!;
      return slide.getBoundingClientRect().top - slide.parentElement!.querySelector('.px-tl-line')!.getBoundingClientRect().bottom;
    });
    expect(Math.abs(gap)).toBeLessThan(0.5);
  }
});

test('names, tasks and their check-off circles scroll in one piece, in every view', async ({ page }) => {
  const id = await setUp(page);
  await page.setViewportSize({ width: 1440, height: 420 }); // short, so that every view has something to scroll
  await page.getByTestId(`tasks-more-${id.p1}`).click();
  for (const view of ['byproject', 'bystatus', 'bydate']) {
    await page.getByTestId(`tasks-tab-${view}`).click();
    await expect(page.getByTestId(`tasks-tab-${view}`)).toHaveAttribute('aria-selected', 'true');
    await settled(page);
    // how far each group's name, each line and each circle went when the page was scrolled
    const moved = await page.locator('.px-content').evaluate((box) => {
      const parts = [...box.querySelectorAll('.px-tl-gt, .px-tl-line, .px-tl-line .px-ckb')];
      const tops = () => parts.map((el) => el.getBoundingClientRect().top);
      box.scrollTop = 0;
      const before = tops();
      return [60, 140, box.scrollHeight].map((to) => {
        box.scrollTop = to;
        const now = tops();
        return { by: box.scrollTop, names: parts.filter((el) => el.matches('.px-tl-gt')).length, circles: parts.filter((el) => el.matches('.px-ckb')).length, off: Math.max(...now.map((y, i) => Math.abs(before[i]! - y - box.scrollTop))) };
      });
    });
    for (const m of moved) {
      expect(m.by, view).toBeGreaterThan(50);
      expect(m.names, view).toBeGreaterThan(0);
      expect(m.circles, view).toBeGreaterThan(0);
      expect(m.off, view).toBeLessThan(0.5);
    }
  }
});

test('on All a project keeps its name and count under the header while its tasks scroll, until the next one takes their place', async ({ page }) => {
  const id = await setUp(page, 'once');
  /** Scrolled to `to`: where the header ends, and each heading and list, top to bottom; `clear`: nothing is drawn over a heading that has stuck. */
  const at = (to: number) => page.locator('.px-content').evaluate((box, top) => {
    box.scrollTop = top;
    const edge = box.querySelector('.px-tasks-top')!.getBoundingClientRect().bottom;
    const blocks = [...box.querySelectorAll<HTMLElement>('.px-ao-b')].map((b) => {
      const h = b.querySelector('.px-ao-h')!.getBoundingClientRect();
      const over = [0.3, 0.6, 0.9].map((x) => document.elementFromPoint(h.x + h.width * x, h.bottom - 4)?.closest('.px-ao-h'));
      return { name: b.getAttribute('aria-label'), says: b.querySelector('.px-ao-h small')!.textContent, x: h.x, top: h.top, bottom: h.bottom, end: b.getBoundingClientRect().bottom, clear: over.every((el) => el === b.querySelector('.px-ao-h')) };
    });
    return { by: box.scrollTop, edge, blocks };
  }, to);

  // side by side: the long project's heading stays as its tasks go under it
  await page.setViewportSize({ width: 1440, height: 420 });
  await settled(page);
  for (const to of [60, 120]) {
    const { by, edge, blocks } = await at(to);
    const kitchen = blocks.find((b) => b.name === 'Kitchen')!;
    expect(by).toBe(to);
    expect(Math.abs(kitchen.top - edge)).toBeLessThanOrEqual(1.5);
    expect(kitchen.says).toContain('9 open');
    expect(kitchen.clear).toBe(true);
  }

  // one under another: the next heading pushes the last one off, and then stands in its place
  await page.setViewportSize({ width: 480, height: 420 });
  // this narrow, the sidebar folds to its rail, over the page; until it has begun to, nothing is moving for settled() to wait for
  await expect(page.locator('.px-sidebar')).toHaveAttribute('data-state', 'rail');
  await settled(page);
  await expect.poll(async () => new Set((await at(0)).blocks.map((b) => b.x)).size).toBe(1);
  await page.getByTestId(`task-row-${id.other}`).evaluate((row) => { row.closest<HTMLElement>('.px-ao')!.style.paddingBottom = '400px'; }); // room to scroll the last one up
  const start = await at(0);
  const garden = start.blocks.findIndex((b) => b.name === 'Garden');
  const reach = start.blocks[garden]!.top - start.edge; // scrolled this far, Garden's heading is at the header
  const before = start.blocks[garden - 1]!;
  expect(before.name).toBe('Kitchen');
  const held = await at(reach - 120);
  expect(Math.abs(held.blocks[garden - 1]!.top - held.edge)).toBeLessThanOrEqual(1.5);
  expect(held.blocks[garden - 1]!.clear).toBe(true);
  const pushed = await at(reach - 20);
  expect(pushed.blocks[garden - 1]!.top).toBeLessThan(pushed.edge - 5);
  expect(pushed.blocks[garden - 1]!.bottom).toBeLessThanOrEqual(pushed.blocks[garden]!.top);
  const taken = await at(reach + 15);
  expect(Math.abs(taken.blocks[garden]!.top - taken.edge)).toBeLessThanOrEqual(1.5);
  expect(taken.blocks[garden - 1]!.bottom).toBeLessThanOrEqual(taken.edge);
});

test('Date draws the days beside each task: press one, drag the mark, drag it off, ask for a later one', async ({ page }) => {
  const id = await setUp(page);
  await page.getByTestId('tasks-tab-bydate').click();
  const day = (task: string, key: number | 'later') => page.getByTestId(`task-days-${task}`).locator(`[data-day="${key}"]`);
  const mark = (task: string) => page.getByTestId(`task-mark-${task}`);
  await expect(day(id.soon, 3).getByTestId(`task-mark-${id.soon}`)).toHaveText('45m');
  await expect(day(id.late, 0)).toContainText('late');

  // the marks stand under their day's heading
  const head = await centre(page.getByTestId('tasks-day-3'));
  expect(Math.abs((await centre(mark(id.soon))).x - head.x)).toBeLessThan(2);

  // press a day: planned, and the row stayed shut (it has no date yet, so it may be past the first few)
  await page.getByTestId(`tasks-more-${id.p1}`).click();
  await expect(mark(id.loose)).toHaveCount(0);
  await day(id.loose, 2).click();
  await expect(day(id.loose, 2).getByTestId(`task-mark-${id.loose}`)).toHaveText('30m');
  await expect(page.getByTestId(`task-open-${id.loose}`)).toHaveCount(0);
  await expect(page.getByTestId('tasks-day-2')).toContainText('30m');

  // drag the mark to another day: the heading lights up on the way
  await drag(page, await centre(mark(id.loose)), await centre(day(id.loose, 5)));
  await expect(page.getByTestId('tasks-day-5')).toHaveAttribute('data-aim', '');
  await page.mouse.up();
  await expect(day(id.loose, 5).getByTestId(`task-mark-${id.loose}`)).toBeVisible();
  await expect(page.getByTestId('tasks-day-5')).not.toHaveAttribute('data-aim', '');

  // Escape while dragging changes nothing
  await drag(page, await centre(mark(id.loose)), await centre(day(id.loose, 1)));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(day(id.loose, 5).getByTestId(`task-mark-${id.loose}`)).toBeVisible();

  // off the days: no date (and letting go after that Escape was not a press on the row)
  const at = await centre(mark(id.loose));
  await expect(page.getByTestId(`task-open-${id.loose}`)).toHaveCount(0);
  await drag(page, at, { x: at.x - 500, y: at.y });
  await page.mouse.up();
  await expect(mark(id.loose)).toHaveCount(0);

  // Later asks which day
  await day(id.loose, 'later').click();
  await expect(page.getByTestId('task-day-pop')).toBeVisible();
  await page.getByTestId('task-day-pop').getByRole('button', { name: 'Tomorrow' }).click();
  await expect(day(id.loose, 1).getByTestId(`task-mark-${id.loose}`)).toBeVisible();

  // one day alone
  await page.getByTestId('tasks-day-1').click();
  await expect(page.getByTestId('tasks-panel').locator('li.px-tl-row')).toHaveCount(1);
  await page.getByTestId('tasks-day-1').click();
  await expect(page.getByTestId(`task-row-${id.other}`)).toBeVisible();

  // it was saved, not only shown
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
  await page.reload();
  await goto(page, 'tasks');
  await page.getByTestId('tasks-tab-bydate').click();
  await expect(day(id.loose, 1).getByTestId(`task-mark-${id.loose}`)).toBeVisible({ timeout: 30_000 });

  // names and titles keep their columns from one view to the other
  const x = async () => (await page.getByTestId(`title-${id.other}`).boundingBox())!.x;
  const onDate = await x();
  await page.getByTestId('tasks-tab-byproject').click();
  await expect(page.getByTestId(`task-days-${id.other}`)).toHaveCount(0);
  expect(Math.abs((await x()) - onDate)).toBeLessThan(1);
});

test('a long project shows its first few; a row drags onto another project; a capture is assigned from its line', async ({ page }) => {
  const id = await setUp(page);
  const kitchen = page.getByTestId(`project-group-${id.p1}`);
  const garden = page.getByTestId(`project-group-${id.p2}`);
  const rows = kitchen.locator('li.px-tl-row:not(.px-row-ghost)');
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText('Call the plumber'); // the late one leads
  await page.getByTestId(`tasks-more-${id.p1}`).click();
  await expect(rows).toHaveCount(9);
  // the page scrolls, not the project (once it has glided open)
  await expect.poll(() => kitchen.evaluate((ul) => ul.scrollHeight - ul.clientHeight)).toBeLessThanOrEqual(1);
  await page.getByTestId(`tasks-more-${id.p1}`).click();
  await expect(rows).toHaveCount(5);

  // Escape puts a carried row back, and letting go of the button after that is not a press on it
  const title = await centre(page.getByTestId(`title-${id.soon}`));
  await drag(page, title, { x: title.x + 60, y: title.y });
  await expect(page.locator('.px-tl-ghost')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.px-tl-ghost')).toHaveCount(0);
  await page.waitForTimeout(150); // people let go a moment later
  await page.mouse.up();
  await centre(page.getByTestId(`title-${id.soon}`));
  await expect(page.getByTestId(`task-open-${id.soon}`)).toHaveCount(0);

  // drag, taken by its title
  await drag(page, await centre(page.getByTestId(`title-${id.soon}`)), await centre(garden));
  await expect(page.locator('.px-tl-ghost')).toHaveCount(1);
  await page.mouse.up();
  await expect(garden).toContainText('Order tile samples');
  await expect(kitchen).not.toContainText('Order tile samples');
  await expect(page.locator('.px-tl-ghost')).toHaveCount(0);
  await expect(page.getByTestId(`task-open-${id.soon}`)).toHaveCount(0); // the drop is not a press

  // Unassigned: pick a project on the line and it is there
  await page.getByTestId(`inbox-row-${id.capture}`).hover();
  await page.getByTestId(`promote-target-${id.capture}`).click();
  await page.getByTestId(`promote-target-${id.capture}-opt-${id.p2}`).click();
  await expect(garden).toContainText('Return the drill');
  await expect(page.getByTestId('inbox')).toContainText('Nothing unassigned.');

  // "Add" beside a project aims the bar at it
  await garden.hover();
  await page.getByTestId(`tasks-add-${id.p2}`).click();
  await expect(page.getByTestId('capture-project')).toHaveAttribute('data-value', id.p2);
  await expect(page.getByTestId('activity-title')).toBeFocused();
});

test('one project alone, and Undo after a check-off', async ({ page }) => {
  const id = await setUp(page);
  const rows = page.getByTestId('tasks-panel').locator('li.px-tl-row:not(.px-row-ghost)');
  await page.getByTestId('byproject-filter-btn').click();
  await page.getByTestId(`byproject-filter-proj-${id.p2}`).click();
  await page.keyboard.press('Escape');
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('tasks-total')).toHaveText('1 open1h');
  await page.getByTestId('byproject-filter-clear').click();
  await expect(page.getByTestId('tasks-total')).toContainText('11 open');

  await page.getByTestId(`task-check-${id.late}`).click();
  await expect(page.getByTestId(`task-row-${id.late}`)).toHaveCount(0);
  await page.getByTestId('tasks-undo').click();
  await expect(page.getByTestId(`task-row-${id.late}`)).toBeVisible();
  await expect(page.getByTestId('tasks-total')).toContainText('11 open');
});

test('without room for the days, Date groups by day; a phone-wide window has no sideways scroll', async ({ page }) => {
  const id = await setUp(page);
  await page.setViewportSize({ width: 760, height: 900 });
  await page.getByTestId('tasks-tab-bydate').click();
  await expect(page.getByTestId('day-group-late')).toContainText('Call the plumber');
  await expect(page.getByTestId('day-group-week')).toContainText('Order tile samples');
  await expect(page.getByTestId(`task-days-${id.soon}`)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByTestId('day-group-late')).toBeVisible();
  expect(await page.locator('.px-content').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('Tasks opens on All, which fits every task in the window; its lights dim and move nothing; the closed ones show beside them or alone', async ({ page }) => {
  const id = await setUp(page, 'once');
  // closed tasks are not a view of their own, nor on any other view
  await expect(page.getByRole('tablist').getByRole('tab')).toHaveText(['All', 'Project', 'Status', 'Date']);
  await expect(page.getByTestId('tasks-tab-once')).toHaveAttribute('aria-selected', 'true');
  const sheet = page.getByTestId('tasks-once');
  const rows = sheet.locator('li.px-tl-row:not(.px-row-ghost)');
  await expect(rows).toHaveCount(11); // no "more": all ten tasks and the capture
  await settled(page);
  const spare = () => page.locator('.px-content').evaluate((e) => e.scrollHeight - e.clientHeight);
  expect(await spare()).toBeLessThanOrEqual(1);
  await expect(page.getByTestId(`task-row-${id.late}`)).toContainText('d late');

  // a light dims the rest where they stand
  const places = () => rows.evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return [e.dataset.flipId, Math.round(b.x), Math.round(b.y)].join(' '); }));
  const before = await places();
  await page.getByTestId('once-light-late').click();
  await expect(sheet.locator('li.px-tl-row:not(.px-ao-dim)')).toHaveCount(1);
  await expect(page.getByTestId('once-light-late')).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
  expect(await places()).toEqual(before);
  await page.getByTestId('once-light-late').click(); // pressed again, it goes out
  await expect(sheet.locator('.px-ao-dim')).toHaveCount(0);

  // a task opens in place, and drags onto another project
  await page.getByTestId(`title-${id.soon}`).click();
  await expect(page.getByTestId(`task-open-${id.soon}`)).toBeVisible();
  await page.getByTestId(`task-row-${id.soon}`).locator('.px-tl-end-w').click(); // its title would rename it now
  await expect(page.locator('.px-tl-open')).toHaveCount(0);
  const garden = page.getByTestId(`project-group-${id.p2}`);
  await drag(page, await centre(page.getByTestId(`title-${id.soon}`)), await centre(garden));
  await page.mouse.up();
  await expect(garden).toContainText('Order tile samples');

  // checked off, it leaves; Done has it, in its project
  await page.getByTestId(`task-check-${id.other}`).click();
  await expect(page.getByTestId(`task-row-${id.other}`)).toHaveCount(0);
  await page.getByTestId('once-done').click();
  await expect(garden.getByTestId(`done-${id.other}`)).toContainText('Today');

  // the line over the closed sections puts the open tasks away; nothing else was picked, so only Done stays
  await page.getByTestId('once-only').click();
  await expect(rows).toHaveCount(1);
  await expect(garden.getByTestId(`done-${id.other}`)).toBeVisible();
  await expect(page.getByTestId('inbox')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Add' })).toHaveCount(0); // nothing is captured into here
  // Deleted joins it; Restore brings the task back
  await page.getByTestId('once-only').click();
  await page.getByTestId(`title-${id.loose}`).click();
  await page.getByTestId(`task-delete-${id.loose}`).click();
  await page.getByTestId('inbox-delete-yes').click();
  await expect(page.getByTestId(`task-row-${id.loose}`)).toHaveCount(0);
  await page.getByTestId('once-deleted').click();
  await page.getByTestId('once-only').click();
  await expect(rows).toHaveCount(2);
  await page.getByTestId(`restore-${id.loose}`).click();
  await expect(rows).toHaveCount(1);

  // a light is about open tasks: it brings them back, and the picked sections stay
  await page.getByTestId('once-light-late').click();
  await expect(page.getByTestId('once-only')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId(`task-row-${id.loose}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('once-done')).toHaveAttribute('aria-pressed', 'true');
});

test('By recency: every task without its project, the last one edited, clocked or added first', async ({ page }) => {
  const id = await setUp(page, 'once');
  const pick = async (what: string) => {
    await page.getByTestId('byproject-filter-btn').click();
    await page.getByTestId(`byproject-filter-${what}`).click();
    await expect(page.getByTestId('byproject-filter-menu')).toHaveCount(0);
  };
  // side by side in the menu
  await page.getByTestId('byproject-filter-btn').click();
  const all = (await page.getByTestId('byproject-filter-all').boundingBox())!;
  const recent = (await page.getByTestId('byproject-filter-recent').boundingBox())!;
  expect(recent.x).toBeGreaterThanOrEqual(all.x + all.width);
  expect(Math.abs(recent.y - all.y)).toBeLessThan(1);
  await page.getByTestId('byproject-filter-recent').click();

  const rows = page.getByTestId('tasks-once').locator('li.px-tl-row:not(.px-row-ghost)');
  const first = rows.first();
  await expect(page.getByTestId('byproject-filter-btn')).toHaveText('By recency');
  await expect(rows).toHaveCount(11);
  await expect(page.locator('[data-testid^="project-group-"], .px-ao-h')).toHaveCount(0);

  // edited: it keeps its place while it is open, then goes to the top
  const row = page.getByTestId(`task-row-${id.many[2]}`);
  await page.getByTestId(`title-${id.many[2]}`).click();
  await page.getByTestId(`task-estimate-${id.many[2]}`).click();
  await page.getByTestId('task-duration-pop').getByRole('button', { name: '1h 30m' }).click();
  await expect(page.getByTestId(`task-estimate-${id.many[2]}`)).toContainText('1h 30m');
  await expect(page.getByTestId(`task-open-${id.many[2]}`)).toBeVisible();
  await row.locator('.px-tl-end-w').click();
  await expect(first).toContainText('Cupboard 3');

  // clocked, long after it was added
  const entry = randomUUID();
  const soon = new Date(Date.now() + 5_000).toISOString();
  expect((await page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands: [cmd('timer.clock_in', { entry_id: entry, task_id: id.other, started_at: soon })] } })).ok()).toBeTruthy();
  await expect(first).toContainText('Cut back the roses');

  // the same order on Project, without the projects; any choice of projects brings them back
  await page.getByTestId('tasks-tab-byproject').click();
  await expect(page.getByTestId('tasks-recent').locator('li.px-tl-row')).toHaveCount(11);
  await expect(page.getByTestId('tasks-recent').locator('li.px-tl-row').first()).toContainText('Cut back the roses');
  await pick('all');
  await expect(page.getByTestId(`project-group-${id.p1}`)).toBeVisible();
  await expect(page.getByTestId('tasks-recent')).toHaveCount(0);

  // added: on top
  await page.getByTestId('tasks-tab-once').click();
  await pick('recent');
  await page.waitForTimeout(5_000); // past the clock-in, which was set a little ahead
  await page.getByTestId('activity-title').fill('Buy a new tap');
  await page.getByTestId('activity-title').press('Enter');
  await expect(first).toContainText('Buy a new tap');
  await page.getByTestId('byproject-filter-clear').click();
  await expect(page.getByTestId(`project-group-${id.p2}`)).toBeVisible();
});
