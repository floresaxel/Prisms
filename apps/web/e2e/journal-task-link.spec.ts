/**
 * "Make a task" in the Journal (Playwright, live stack): the line becomes an underlined
 * link, the task is in Personal › To-do for the note's own day, a click on the words
 * opens its details, written or locked, and all of it is still so after a reload.
 * The button is there on a checkbox line or over highlighted text. The words are the
 * task's title, and taking them out of the note asks about the task.
 * From a week's, month's or quarter's note it goes to the project of those dates, due at
 * their end, and a month's or quarter's project is grouped with what is inside it.
 */
import { addDays, asEpochMillis, bucketDate, periodSpan, notePeriodStart } from '@prisms/core';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import { registerFast } from './util/auth';
import { exposeDb } from './util/db';
import { goto } from './util/nav';

const today = bucketDate(asEpochMillis(Date.now()), 4, 'America/New_York');
const yesterday = addDays(today, -1);

/** A new account's first sync brings its Personal vision; before that a task has only Unassigned to go to. */
const settled = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        const db = (window as unknown as { __db?: { getAll(sql: string): Promise<unknown[]> } }).__db;
        return (await db?.getAll(`SELECT id FROM nodes WHERE node_type = 'vision' AND title = 'Personal'`))?.length ?? 0;
      }),
    )
    .toBe(1);

const tasks = (page: Page) =>
  page.evaluate(async () => {
    const db = (window as unknown as { __db: { getAll(sql: string): Promise<Record<string, string>[]> } }).__db;
    return db.getAll(
      `SELECT t.title, t.due_date, p.title AS project, v.title AS vision FROM nodes t
       JOIN nodes p ON p.id = t.parent_id JOIN nodes r ON r.id = p.parent_id JOIN nodes v ON v.id = r.parent_id
       WHERE t.node_type = 'task' AND t.deleted_at IS NULL ORDER BY t.title`,
    );
  });

test('a line made a task is a link to it, in Personal › To-do, for the day of the note', async ({ page }) => {
  await exposeDb(page);
  await registerFast(page, 'journal-task-link');
  await settled(page);
  await goto(page, 'journal');
  const live = page.locator('.px-note-layer:not([data-note-ghost])');

  const make = async (text: string) => {
    await live.getByTestId('journal-rich').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText(text);
    await expect(live.getByTestId('rt-make-task')).toBeHidden(); // a plain line, nothing highlighted
    await page.keyboard.press('Shift+Home');
    await live.getByTestId('rt-make-task').click();
    await expect(live.getByTestId('rt-make-task')).toBeHidden(); // it is one now
  };
  await make('Call Ana');
  await expect(page.getByTestId('journal-toast')).toContainText('Added to To-do in Personal, for today');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('Just a thought');
  await page.keyboard.press('Enter');
  await make('Buy milk');

  const link = live.locator('.px-md-task');
  await expect(link).toHaveText(['Call Ana', 'Buy milk']);
  await expect(link.first()).toHaveCSS('text-decoration-line', 'underline');
  await expect(link.first()).toHaveCSS('cursor', 'pointer');
  const filed = { project: 'To-do', vision: 'Personal' };
  await expect.poll(() => tasks(page)).toEqual([
    { title: 'Buy milk', due_date: today, ...filed },
    { title: 'Call Ana', due_date: today, ...filed },
  ]);

  await link.first().click();
  const card = page.getByTestId('td-dialog');
  await expect(card).toContainText('Call Ana');
  await expect(card.getByTestId('td-due')).toHaveValue(today);
  if (process.env['PRISMS_SHOT_DIR']) await page.screenshot({ path: `${process.env['PRISMS_SHOT_DIR']}/details.png` });
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  if (process.env['PRISMS_SHOT_DIR']) await page.screenshot({ path: `${process.env['PRISMS_SHOT_DIR']}/note.png` });

  // stored, and read back from the server's own copy
  await page.reload();
  await expect(link).toHaveText(['Call Ana', 'Buy milk']);

  // the same in a locked note
  await live.getByTestId('journal-menu').click();
  await live.getByTestId('journal-preview-toggle').click();
  await live.getByRole('button', { name: 'Buy milk' }).click();
  await expect(card).toContainText('Buy milk');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();

  // another day's note, another date; undone, the words stay and are plain
  await live.getByTestId('journal-prev').click();
  await expect(live.getByTestId(`journal-${yesterday}`)).toBeVisible();
  await make('Water the plants');
  await expect.poll(async () => (await tasks(page)).find((t) => t['title'] === 'Water the plants')?.['due_date']).toBe(yesterday);
  await expect(page.getByTestId('journal-toast')).toBeHidden(); // its own undo, next, not this one's
  await page.keyboard.press('Enter');
  await make('Sweep the stairs');
  await page.getByTestId('journal-toast-undo').click();
  await expect(link).toHaveText(['Water the plants']);
  await expect(live.getByTestId('journal-rich')).toContainText('Sweep the stairs');
  await expect.poll(async () => (await tasks(page)).map((t) => t['title'])).toEqual(['Buy milk', 'Call Ana', 'Water the plants']);
});

test('from a week, a month and a quarter: projects of their own, grouped by milestones', async ({ page }) => {
  await exposeDb(page);
  await registerFast(page, 'journal-task-period');
  await settled(page);
  await goto(page, 'journal');
  const live = page.locator('.px-note-layer:not([data-note-ghost])');
  const week = notePeriodStart('week', today);
  // the month the week is counted in, which at a month's ends is not always today's
  const inMonth = addDays(week, 3);

  const make = async (scale: 'week' | 'month' | 'quarter', text: string) => {
    await live.getByTestId(`journal-scale-${scale}`).click();
    await expect(live.getByTestId(`journal-${scale}:${notePeriodStart(scale, scale === 'week' ? today : inMonth)}`)).toBeVisible();
    await live.getByTestId('journal-rich').click();
    await live.getByTestId('rt-task').click();
    await page.keyboard.insertText(text);
    await live.getByTestId('rt-make-task').click();
    await expect(live.locator('.px-md-task')).toHaveText([text]);
    await expect(page.getByTestId('journal-toast')).toContainText('in Personal, due');
  };
  await make('week', 'Ship the beta');
  // the week may reach into another month than today's: go to the one it counts in
  for (let d = today; d.slice(0, 7) !== inMonth.slice(0, 7); d = addDays(d, -1)) {
    await live.getByTestId('journal-scale-day').click();
    await live.getByTestId('journal-prev').click();
  }
  await make('month', 'Close the books');
  await make('quarter', 'Hire a designer');

  const end = (scale: 'week' | 'month' | 'quarter', date: string) => periodSpan(scale, notePeriodStart(scale, date)).to;
  await expect.poll(async () => (await tasks(page)).map((t) => [t['title'], t['due_date'], t['vision']])).toEqual([
    ['Close the books', end('month', inMonth), 'Personal'],
    ['Hire a designer', end('quarter', inMonth), 'Personal'],
    ['Ship the beta', end('week', today), 'Personal'],
  ]);
  const byTask = Object.fromEntries((await tasks(page)).map((t) => [t['title']!, t['project']!]));
  expect(byTask['Ship the beta']).toMatch(/^Week \d+$/);
  expect(byTask['Close the books']).toMatch(/^[A-Z][a-z]+ \d{4}$/);
  expect(byTask['Hire a designer']).toMatch(/^Q[1-4] \d{4}$/);

  const milestones = () =>
    page.evaluate(async () => {
      const db = (window as unknown as { __db: { getAll(sql: string): Promise<Record<string, string>[]> } }).__db;
      const nodes = await db.getAll(`SELECT id, title, node_type, attributes FROM nodes WHERE deleted_at IS NULL AND node_type IN ('project', 'roadmap')`);
      const title = new Map(nodes.map((n) => [n['id'], n['title']]));
      return nodes
        .filter((n) => n['node_type'] === 'roadmap')
        .flatMap((n) => (JSON.parse(n['attributes'] ?? '{}') as { milestones?: { name: string; projectIds: string[] }[] }).milestones ?? [])
        .map((m) => [m.name, m.projectIds.map((id) => title.get(id)).sort()]);
    });
  const [w, m, q] = [byTask['Ship the beta']!, byTask['Close the books']!, byTask['Hire a designer']!];
  await expect.poll(milestones).toEqual([
    [m, [m, w].sort()],
    [q, [q, m, w].sort()],
  ]);

  await live.locator('.px-md-task').click();
  const card = page.getByTestId('td-dialog');
  await expect(card).toContainText('Hire a designer');
  await expect(card).toContainText(q);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  const shots = process.env['PRISMS_SHOT_DIR'];
  if (shots) {
    await page.screenshot({ path: `${shots}/quarter.png` });
    await goto(page, 'roadmap');
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${shots}/roadmap.png` });
  }
});

test('its words are the title; taking them out asks about the task, and Ctrl+Z brings back both', async ({ page }) => {
  await exposeDb(page);
  // its day turns at midnight: before 4am the Journal would be on yesterday's note and the Agenda on today's
  await registerFast(page, 'journal-task-words', {
    commands: [{ id: randomUUID(), name: 'settings.update', hlc: '000000000001-0000-e2e', payload: { day_reset_hour: 0 }, schema_version: 1 }],
  });
  await settled(page);
  await goto(page, 'journal');
  const live = page.locator('.px-note-layer:not([data-note-ghost])');
  const button = live.getByTestId('rt-make-task');
  const link = live.locator('.px-md-task');
  const ask = page.getByTestId('note-task-ask');
  const titles = async () => (await tasks(page)).map((t) => t['title']);
  const shots = process.env['PRISMS_SHOT_DIR'];

  await live.getByTestId('journal-rich').click();
  await page.keyboard.insertText('Groceries');
  await expect(button).toBeHidden();
  if (shots) await page.screenshot({ path: `${shots}/button-off.png` });
  await page.keyboard.press('Enter');
  await live.getByTestId('rt-task').click();
  await expect(button).toBeVisible();
  await page.keyboard.type('Buy milk');
  if (shots) await page.screenshot({ path: `${shots}/button-on.png` });
  await button.click();
  await expect(link).toHaveText(['Buy milk']);
  await expect.poll(titles).toEqual(['Buy milk']);

  // typed on at its end, its title follows; the next line is not part of it
  await page.keyboard.type(' and eggs');
  await expect.poll(titles).toEqual(['Buy milk and eggs']);
  await page.keyboard.press('Enter');
  await page.keyboard.type('bread');
  await expect(link).toHaveText(['Buy milk and eggs']);

  // letter by letter, slower than the title follows: it keeps its whole name
  for (let i = 0; i < 'bread'.length + 1; i++) await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  const last = 'Buy milk and eggs'.length;
  for (let i = 0; i < last; i++) {
    await page.keyboard.press('Backspace');
    if (i === last - 5) await page.waitForTimeout(900);
  }
  await expect(ask).toContainText('Buy milk and eggs');
  if (shots) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/ask.png` });
  }
  await page.keyboard.press('Enter'); // "Keep" has the keyboard
  await expect(ask).toBeHidden();
  await expect(link).toHaveCount(0);
  await expect.poll(titles).toEqual(['Buy milk and eggs']);

  // the writing goes on where it was: another one, deleted with its words, and back with them
  await page.keyboard.type('Call Ana');
  await button.click();
  await expect.poll(titles).toEqual(['Buy milk and eggs', 'Call Ana']);
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Delete');
  await page.getByTestId('note-task-delete').click();
  await expect(page.getByTestId('journal-toast')).toContainText('Task deleted');
  await expect.poll(titles).toEqual(['Buy milk and eggs']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(link).toHaveText(['Call Ana']);
  await expect.poll(titles).toEqual(['Buy milk and eggs', 'Call Ana']);

  // cut to be moved: nothing to ask, and it is the same task where it lands
  await link.evaluate((el) => window.getSelection()!.selectAllChildren(el));
  await page.keyboard.press('ControlOrMeta+x');
  await expect(link).toHaveCount(0);
  await expect(ask).toBeHidden();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('End');
  await page.keyboard.type(': ');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(live.locator('p').first()).toHaveText('Groceries: Call Ana');
  await page.keyboard.type(' today');
  await expect.poll(titles).toEqual(['Buy milk and eggs', 'Call Ana today']);

  // and from the note beside the Agenda
  await goto(page, 'agenda');
  const beside = page.locator('.px-agenda-journal .px-note-layer:not([data-note-ghost]) .px-md-task');
  await expect(beside).toHaveText(['Call Ana today']);
  await beside.evaluate((el) => {
    (el.closest('[contenteditable]') as HTMLElement).focus();
    window.getSelection()!.collapse(el.firstChild, el.textContent!.length);
  });
  await page.keyboard.type(' at 5');
  await expect.poll(titles).toEqual(['Buy milk and eggs', 'Call Ana today at 5']);
});
