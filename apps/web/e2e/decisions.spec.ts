/**
 * Projects › Decisions against the live stack:
 *   - a new board ranks the open projects at once from what Prisms reads by itself, and
 *     hours a week, scores and the order put to use are all there after a reload;
 *   - "Use this order" is what the priority lists follow (Tasks › Status, My Day › By
 *     priority): trying things out before it moves nothing;
 *   - a project set aside takes its tasks off the lists, stays in Projects, and comes back.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openOnAllAvailable, pickList } from './util/myday';
import { goto } from './util/nav';

test.beforeEach(({ page }) => openOnAllAvailable(page));

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

/** A day `n` from today, as a date. */
const day = (n: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function register(page: Page, tag: string) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Decisions User');
  await page.getByTestId('email').fill(`e2e-dec-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

/** Portal (20h, due in four weeks), Exam (5h, due in ten days) and Garden (8h, undated). */
async function seed(page: Page) {
  const ids = { v: randomUUID(), r: randomUUID(), portal: randomUUID(), exam: randomUUID(), garden: randomUUID(), tPortal: randomUUID(), tExam: randomUUID(), tGarden: randomUUID() };
  const project = (id: string, title: string, sort_order: string) => cmd('node.create', { id, node_type: 'project', title, sort_order, parent_id: ids.r });
  const task = (id: string, title: string, parent_id: string, hours: number) => cmd('node.create', { id, node_type: 'task', title, sort_order: 'a0', parent_id, estimate_minutes: hours * 60 });
  const res = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Studio', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Year', sort_order: 'a0', parent_id: ids.v }),
        project(ids.portal, 'Portal', 'a0'),
        project(ids.exam, 'Exam', 'a1'),
        project(ids.garden, 'Garden', 'a2'),
        cmd('node.set_dates', { id: ids.portal, due_date: day(28) }),
        cmd('node.set_dates', { id: ids.exam, due_date: day(10) }),
        task(ids.tPortal, 'Build the portal', ids.portal, 20),
        task(ids.tExam, 'Study for the exam', ids.exam, 5),
        task(ids.tGarden, 'Plant the garden', ids.garden, 8),
      ],
    },
  });
  expect(res.ok()).toBeTruthy();
  return ids;
}

const rows = (page: Page) => page.locator('[data-testid^="dp-row-"] [data-testid^="dp-name-"] > span');
const give = async (page: Page, title: string, score: number) => {
  await page.getByRole('button', { name: new RegExp(`^Impact of ${title}:`) }).click();
  await page.getByTestId(`dp-give-${score}`).click();
  await expect(page.getByRole('button', { name: `Impact of ${title}: ${score}` })).toBeVisible();
};

test('a board ranks and dates the projects, is put to use, and is all there after a reload', async ({ page }) => {
  await register(page, 'use');
  const ids = await seed(page);

  await goto(page, 'decisions');
  await expect(page.getByText('No boards yet')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('new-board').click();
  // before a single score is given, the deadline alone puts the exam first
  await expect(rows(page)).toHaveText(['Exam', 'Portal', 'Garden'], { timeout: 30_000 });
  await expect(page.getByTestId('dp-look-blank')).toContainText('have a score missing');

  await give(page, 'Garden', 10);
  await give(page, 'Portal', 5);
  await give(page, 'Exam', 1);
  await expect(rows(page).first()).toHaveText('Garden');

  // the hours: the line reaches further with more of them
  await expect(page.getByTestId('dp-hours')).toHaveText('10h');
  await expect(page.getByTestId('dp-since')).toHaveText('Not in use');
  await page.getByTestId('dp-hours-more').click();
  await page.getByTestId('dp-hours-more').click();
  await expect(page.getByTestId('dp-hours')).toHaveText('12h');

  // dragging the line up past a project asks for fewer
  const cut = page.getByTestId('dp-cut');
  const from = (await cut.locator('> span').boundingBox())!;
  const first = (await page.getByTestId(`dp-row-${ids.garden}`).boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, first.y + first.height + 6, { steps: 12 });
  await expect(cut).toContainText('1 project done by');
  await page.mouse.up();
  await expect(page.getByTestId('dp-hours')).toHaveText('2h');

  await page.getByTestId('dp-use').click();
  await expect(page.getByTestId('dp-toast')).toContainText('follow this order now');
  await expect(page.getByTestId('dp-since')).toHaveText('In use since today');
  await expect(page.getByTestId('dp-use')).toBeDisabled();

  await expect(page.getByTestId('sync-state')).toHaveText('synced', { timeout: 30_000 });
  await page.reload();
  await expect(rows(page)).toHaveText(['Garden', 'Portal', 'Exam'], { timeout: 30_000 });
  await expect(page.getByTestId('dp-hours')).toHaveText('2h');
  await expect(page.getByTestId('dp-since')).toHaveText('In use since today');
});

test('the priority lists follow the order in use, not the one being tried out', async ({ page }) => {
  await register(page, 'lists');
  await seed(page);
  await goto(page, 'decisions');
  await expect(page.getByText('No boards yet')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('new-board').click();
  await expect(rows(page)).toHaveCount(3, { timeout: 30_000 });
  await give(page, 'Garden', 10);
  await give(page, 'Portal', 5);
  await give(page, 'Exam', 1);
  await page.getByTestId('dp-use').click();
  await expect(page.getByTestId('dp-since')).toHaveText('In use since today');
  // now try something else: by date, the exam comes first
  await page.getByTestId('dp-by-date').click();
  await expect(rows(page).first()).toHaveText('Exam');
  await expect(page.getByTestId('dp-since')).toContainText('moved since');

  await goto(page, 'myday');
  await pickList(page, 'priority');
  const list = page.locator('[data-testid^="myday-row-"]');
  await expect(list).toHaveCount(3);
  await expect(list.nth(0)).toContainText('Plant the garden');
  await expect(list.nth(1)).toContainText('Build the portal');
  await expect(list.nth(2)).toContainText('Study for the exam');
});

test('a project set aside takes its tasks off the lists, stays in Projects, and comes back', async ({ page }) => {
  await register(page, 'aside');
  const ids = await seed(page);
  await goto(page, 'decisions');
  await expect(page.getByText('No boards yet')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('new-board').click();
  await expect(rows(page)).toHaveCount(3, { timeout: 30_000 });

  await page.getByTestId(`dp-name-${ids.garden}`).click();
  await page.keyboard.press('s');
  await page.getByTestId('dp-aside-soon').click();
  await expect(rows(page)).toHaveText(['Exam', 'Portal']);
  await expect(page.getByTestId(`dp-aside-${ids.garden}`)).toContainText('Garden');

  await goto(page, 'myday');
  await expect(page.getByTestId(`myday-row-${ids.tPortal}`)).toBeVisible();
  await expect(page.getByTestId(`myday-row-${ids.tGarden}`)).toHaveCount(0);
  await goto(page, 'gallery');
  await expect(page.getByTestId(`pj-card-${ids.garden}`)).toContainText('Set aside until');
  await expect(page.getByTestId(`pj-card-${ids.garden}`)).toContainText('0/1');

  await goto(page, 'decisions');
  await page.getByTestId(`dp-back-${ids.garden}`).click();
  await expect(rows(page)).toHaveCount(3);
  await goto(page, 'myday');
  await expect(page.getByTestId(`myday-row-${ids.tGarden}`)).toBeVisible();
});
