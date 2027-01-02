/**
 * My Day e2e: the itinerary and what could be added to it, the hours with their gestures, focus
 * time, an event's place and its weather, the door, and the capture bar, against the live stack
 * (see playwright.config.ts). The rules under them are unit-tested (test/myday-door.test.ts,
 * test/myday-page.test.ts, test/myday-ui.test.ts); this proves the wiring: what is pressed or
 * dragged is written, synced, and still there after a reload.
 *
 * The browser and the account are in a timezone where it is mid-morning, so there is a day
 * left to plan whenever this runs. No spec goes online for the weather: what the server would
 * answer is given here.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Locator, type Page } from '@playwright/test';
import postgres from 'postgres';

import { registerFast } from './util/auth';
import { dayIn, morningZone, openRow, openSides, pickList, startTask } from './util/myday';
import { goto } from './util/nav';
import { settled } from './util/tasks';

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';
const ZONE = morningZone();
// wide enough for both sides at once
test.use({ timezoneId: ZONE, viewport: { width: 1600, height: 860 } });
test.beforeEach(({ page }) => openSides(page, { day: true, could: true }));

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});
type Cmd = ReturnType<typeof cmd>;

/** `min` from now, on the five minutes. */
const inMin = (min: number): string => new Date(Math.round((Date.now() + min * 60_000) / 300_000) * 300_000).toISOString();
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();

async function register(page: Page, tag: string): Promise<void> {
  await registerFast(page, 'myday', { name: 'My Day User', email: `e2e-myday-${tag}-${Date.now()}@prisms.test`, password: 'e2e-password-123' });
}

/** A project under a vision (red) with these tasks: name → [title, minutes, due in days, more]. */
async function seed<T extends string>(page: Page, tasks: Record<T, [title: string, minutes?: number | null, due?: number | null, more?: object]>, more: (id: Record<T, string> & { project: string; vision: string }) => Cmd[] = () => [], settings: object = {}) {
  const names = Object.keys(tasks) as T[];
  const ids = Object.fromEntries([...names, 'project', 'vision', 'roadmap'].map((n) => [n, randomUUID()])) as Record<T, string> & { project: string; vision: string; roadmap: string };
  const res = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('settings.update', { timezone: ZONE, reserved_hours: [{ start: 20 * 60, end: 8 * 60 }], ...settings }),
        cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'Work', sort_order: 'a0', attributes: { color: 'red' } }),
        cmd('node.create', { id: ids.roadmap, node_type: 'roadmap', title: 'Plan', sort_order: 'a0', parent_id: ids.vision }),
        cmd('node.create', { id: ids.project, node_type: 'project', title: 'Launch', sort_order: 'a0', parent_id: ids.roadmap }),
        ...names.map((n, i) => {
          const [title, minutes = null, due = null, extra] = tasks[n];
          return cmd('node.create', { id: ids[n], node_type: 'task', title, sort_order: `a${String.fromCharCode(98 + i)}`, parent_id: ids.project, ...(minutes ? { estimate_minutes: minutes } : {}), ...(due !== null ? { due_date: dayIn(ZONE, due) } : {}), ...extra });
        }),
        ...more(ids),
      ],
    },
  });
  expect(res.ok()).toBeTruthy();
  const { results } = (await res.json()) as { results: { result: string }[] };
  expect(results.filter((r) => r.result === 'rejected')).toEqual([]);
  await expect(page.getByTestId('now-clock')).toContainText(/10|9|11/, { timeout: 30_000 });
  return ids;
}
const row = (page: Page, id: string) => page.getByTestId(`myday-row-${id}`);
const titles = (page: Page) => page.getByTestId('worklist').locator('li:not(.px-row-ghost) [data-testid^="title-"]');
/** The stops of the itinerary, by name. */
const stops = (page: Page) => page.getByTestId('day-itinerary').locator('li:not(.px-row-ghost) [data-testid^="stop-open-"]');
const stop = (page: Page, title: string) => page.getByTestId('day-itinerary').locator('li.px-dy-st:not(.px-row-ghost)', { hasText: title });
const block = (page: Page, title: string) => page.getByTestId('day-hours').locator('.px-dy-bk', { hasText: title });
const synced = (page: Page) => expect(page.getByTestId('sync-state')).toHaveText('synced', { timeout: 30_000 });
/** Minutes past midnight of "14:05". */
const minutesOf = (text: string | null): number => {
  const [, h, m] = /(\d{1,2}):(\d\d)/.exec(text ?? '')!;
  return Number(h) * 60 + Number(m);
};
const timeOf = async (l: Locator) => minutesOf(await l.locator('.px-dy-st-t b').textContent());

/** Press at the middle of `from` and carry it to `to`, letting go unless `hold`. */
async function carry(page: Page, from: Locator, to: { x: number; y: number }, { hold = false, grip = { x: 24, y: 8 } } = {}): Promise<void> {
  await from.hover();
  const box = (await from.boundingBox())!;
  await page.mouse.move(box.x + grip.x, box.y + grip.y);
  await page.mouse.down();
  await page.mouse.move(box.x + grip.x + 10, box.y + grip.y + 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  if (!hold) await page.mouse.up();
}

test('what could be added goes on the day at a press, in the first gap with room, and comes off again', async ({ page }) => {
  await register(page, 'add');
  const ids = await seed(
    page,
    { late: ['Call the plumber', 10, -2], due: ['Order samples', 15, 0], loose: ['Pick a colour', 25], big: ['Write the chapter', 90, 0], next: ['Publish it', 40, 3], done: ['Finished already', 30, 0] },
    (id) => [
      cmd('block.create', { id: randomUUID(), block_kind: 'timeblock', title: 'Call with Lena', anchor_type: 'both', starts_at: inMin(30), ends_at: inMin(60) }),
      cmd('edge.create', { id: randomUUID(), predecessor_id: id.late, successor_id: id.next, edge_type: 'FS', lag_minutes: 0 }),
      cmd('node.check_off', { id: id.done, completed_at: ago(20) }),
    ],
  );
  await expect(stops(page)).toHaveText(['Call with Lena'], { timeout: 30_000 });
  await expect(titles(page)).toHaveText(['Call the plumber', 'Write the chapter', 'Order samples']); // late first, then the newest
  await expect(page.getByTestId('day-list')).toHaveText('For today 3');
  await expect(page.getByTestId(`day-sub-${ids.late}`)).toContainText('2 days late');
  await expect(page.getByTestId('day-next-note')).toContainText('1 thing until');

  // fifteen minutes fit before the call; an hour and a half does not, and goes after it
  const call = await timeOf(stop(page, 'Call with Lena'));
  expect(minutesOf(await page.getByTestId(`day-add-${ids.due}`).textContent())).toBeLessThan(call);
  expect(minutesOf(await page.getByTestId(`day-add-${ids.big}`).textContent())).toBe(call + 30);
  const free = await page.getByTestId('day-spare').locator('b').textContent();
  await page.getByTestId(`day-add-${ids.big}`).click();
  await expect(stops(page)).toHaveText(['Call with Lena', 'Write the chapter']);
  await expect(titles(page)).toHaveText(['Call the plumber', 'Order samples']);
  await expect(block(page, 'Write the chapter')).toBeVisible();
  await expect(page.getByTestId('day-spare').locator('b')).not.toHaveText(free!);
  await synced(page);
  await page.reload();
  await expect(stops(page)).toHaveText(['Call with Lena', 'Write the chapter'], { timeout: 30_000 });

  // its card: five minutes later, longer, then off the day, where it waits for today again
  const was = call + 30;
  await expect.poll(() => timeOf(stop(page, 'Write the chapter'))).toBe(was); // (the account's timezone is in)
  await stop(page, 'Write the chapter').getByRole('button', { name: 'Write the chapter' }).click();
  await page.getByTestId('day-card-from-more').click();
  await expect.poll(() => timeOf(stop(page, 'Write the chapter'))).toBe(was + 5);
  await page.getByTestId('day-card-len-more').click();
  await expect(stop(page, 'Write the chapter')).toContainText('1h 35m');
  await page.getByTestId('day-card-off').click();
  await expect(stops(page)).toHaveText(['Call with Lena']);
  await expect(row(page, ids.big)).toBeVisible();
  await page.getByTestId('day-undo').click();
  await expect(stops(page)).toHaveText(['Call with Lena', 'Write the chapter']);

  // Tomorrow takes one away, and Undo brings it back
  await openRow(page, ids.due);
  await page.getByTestId(`day-tomorrow-${ids.due}`).click();
  await expect(row(page, ids.due)).toHaveCount(0);
  await page.getByTestId('day-undo').click();
  await expect(row(page, ids.due)).toBeVisible();

  // the other lists; the one picked last is remembered
  await pickList(page, 'bottlenecks');
  await expect(titles(page)).toHaveText(['Call the plumber']);
  await expect(page.getByTestId(`day-sub-${ids.late}`)).toContainText('holds up 1 task');
  await pickList(page, 'blocked');
  await expect(page.getByTestId(`day-sub-${ids.next}`)).toHaveText('waits on Call the plumber');
  await expect(page.getByTestId(`check-${ids.next}`)).toBeDisabled();
  await page.reload();
  await expect(titles(page)).toHaveText(['Publish it'], { timeout: 30_000 });
  await pickList(page, 'done');
  await expect(titles(page)).toHaveText(['Finished already']);
  await page.getByTestId(`reopen-${ids.done}`).click();
  await expect(titles(page)).toHaveCount(0);
  await pickList(page, 'today');
  await expect(row(page, ids.done)).toBeVisible();
});

test('a free stretch, filled, lists what fits in it; a time that went by is given another', async ({ page }) => {
  await register(page, 'fill');
  const ids = await seed(page, { short: ['Order samples', 15], long: ['Write the chapter', 90, 0], gone: ['Book a room', 20, 0] }, (id) => [
    cmd('block.create', { id: randomUUID(), block_kind: 'timeblock', title: 'Call with Lena', starts_at: inMin(30), ends_at: inMin(60) }),
    cmd('block.create', { id: randomUUID(), task_id: id.gone, starts_at: inMin(-70), ends_at: inMin(-50) }),
  ]);
  const late = stop(page, 'Book a room');
  await expect(late).toContainText('missed', { timeout: 30_000 });
  await expect(titles(page)).toHaveText(['Write the chapter']);

  await page.locator('[data-testid^="day-gap-"]').first().click();
  await expect(page.getByTestId('day-filling')).toContainText('Fits');
  await expect(titles(page)).toHaveText(['Order samples']); // whatever list it is in
  await page.getByTestId(`day-add-${ids.short}`).click();
  await expect(stops(page)).toHaveText(['Book a room', 'Order samples', 'Call with Lena']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('day-filling')).toHaveCount(0);
  await expect(titles(page)).toHaveText(['Write the chapter']);

  await late.getByRole('button', { name: /^Move to/ }).click();
  await expect(stops(page)).toHaveText(['Order samples', 'Call with Lena', 'Book a room']);
  await expect(page.getByTestId('day-toast')).toContainText('moved to');

  // stopping sooner leaves less free, and is kept for the day
  const free = await page.getByTestId('day-spare').locator('b').textContent();
  await page.getByTestId('day-stop').click();
  await page.locator('.px-dy-times button:not(:disabled)').nth(10).click();
  await expect(page.getByTestId('day-spare').locator('b')).not.toHaveText(free!);
  const until = await page.getByTestId('day-stop').textContent();
  await page.reload();
  await expect(page.getByTestId('day-stop')).toHaveText(until!, { timeout: 30_000 });
  await expect(page.getByTestId('day-stop-line')).toHaveText(`Stop ${until}`);
});

test('a reload never shows the day at the hours of another timezone', async ({ page }) => {
  await register(page, 'reload');
  await seed(page, { a: ['Order samples', 30, 0] }, () => [cmd('block.create', { id: randomUUID(), block_kind: 'timeblock', title: 'Call with Lena', anchor_type: 'both', starts_at: inMin(60), ends_at: inMin(90) })]);
  const call = stop(page, 'Call with Lena').locator('.px-dy-st-t b');
  await expect(call).toBeVisible({ timeout: 30_000 });
  await synced(page);
  const at = await call.textContent();
  const hour = async () => /\d+/.exec((await page.getByTestId('now-clock').textContent())!)![0];
  const was = await hour();
  // every time the itinerary shows from the first paint on, however briefly, and every hour of the clock
  await page.addInitScript(() => {
    const seen = new Set<string>();
    const hours = new Set<string>();
    Object.assign(window, { seen, hours });
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('[data-testid="day-itinerary"] .px-dy-st .px-dy-st-t b')) seen.add(el.textContent ?? '');
      const clock = document.querySelector('[data-testid="now-clock"]:not([aria-busy="true"])');
      if (clock) hours.add(/\d+/.exec(clock.textContent ?? '')?.[0] ?? '');
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  for (let i = 0; i < 3; i += 1) {
    await page.reload();
    await expect(call).toHaveText(at!, { timeout: 30_000 });
    expect(await page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen])).toEqual([at]);
    const hours = await page.evaluate(() => [...(window as unknown as { hours: Set<string> }).hours]);
    expect(hours.length).toBeGreaterThan(0);
    expect([was, await hour()]).toEqual(expect.arrayContaining(hours)); // (the hour may turn meanwhile)
  }
});

test('the hours: a task is carried onto them, moved, made longer, and taken off; a locked one stays', async ({ page }) => {
  await register(page, 'hours');
  const ids = await seed(page, { a: ['Order samples', 30, 0], b: ['Write the chapter', 90, 0] }, () => [cmd('block.create', { id: randomUUID(), block_kind: 'timeblock', title: 'Call with Lena', anchor_type: 'both', starts_at: inMin(60), ends_at: inMin(90) })]);
  await expect(block(page, 'Call with Lena')).toBeVisible({ timeout: 30_000 });
  await settled(page);

  // ── over the folded agenda it opens to take it ──
  await page.getByTestId('day-agenda-fold').click();
  await expect(page.getByTestId('day-agenda-fold')).toBeHidden();
  await settled(page);
  const strip = (await page.getByTestId('day-agenda').boundingBox())!;
  await carry(page, page.getByTestId(`title-${ids.a}`), { x: strip.x + 20, y: strip.y + 300 }, { hold: true });
  await expect(page.getByTestId('day-agenda-fold')).toBeVisible();
  await page.waitForTimeout(450); // it slides open under the pointer
  const hours = (await page.getByTestId('day-hours').boundingBox())!;
  await page.mouse.move(hours.x + 160, hours.y + hours.height * 0.6, { steps: 6 });
  await expect(page.getByTestId('day-slot')).toContainText('Order samples');
  await page.mouse.up();
  await expect(page.getByTestId('day-toast')).toContainText('is at');
  const mine = block(page, 'Order samples');
  await expect(mine).toHaveCount(1);
  await expect(page.getByTestId(`task-open-${ids.a}`)).toHaveCount(0); // letting go is not a press
  await expect(row(page, ids.a)).toHaveCount(0);
  const first = await timeOf(stop(page, 'Order samples'));
  expect(first % 5).toBe(0);

  // pointed at, its block, its stop and its mark light up together
  await stop(page, 'Order samples').hover();
  await expect(mine).toHaveAttribute('data-lit', '');

  // ── an hour later, then half an hour longer by its foot ──
  let at = (await mine.boundingBox())!;
  await carry(page, mine, { x: at.x + 24, y: at.y + 8 + 70 });
  await expect.poll(() => timeOf(stop(page, 'Order samples'))).toBe(first + 60);
  await settled(page);
  at = (await mine.boundingBox())!;
  await carry(page, mine, { x: at.x + 60, y: at.y + at.height - 2 + 35 }, { grip: { x: 60, y: at.height - 2 } });
  await expect(stop(page, 'Order samples')).toContainText('1h');
  await synced(page);
  await page.reload();
  await expect(stop(page, 'Order samples')).toContainText('1h', { timeout: 30_000 });
  expect(await timeOf(stop(page, 'Order samples'))).toBe(first + 60);

  // ── Escape puts back what is carried; let go off the hours, it is off the day ──
  await settled(page);
  const sheet = (await page.getByTestId('day-next').boundingBox())!;
  await carry(page, mine, { x: sheet.x + 300, y: sheet.y + 500 }, { hold: true });
  await expect(page.locator('.px-dy-ghost')).toHaveText('Take it off the day');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(mine).toHaveCount(1);
  await carry(page, mine, { x: sheet.x + 300, y: sheet.y + 500 });
  await expect(page.getByTestId('day-toast')).toContainText('is off the day');
  await expect(mine).toHaveCount(0);
  await expect(row(page, ids.a)).toBeVisible();
  await page.getByTestId('day-undo').click();
  await expect(mine).toHaveCount(1);

  // ── what is locked on the Agenda does not move ──
  const call = await timeOf(stop(page, 'Call with Lena'));
  at = (await block(page, 'Call with Lena').boundingBox())!;
  await carry(page, block(page, 'Call with Lena'), { x: at.x + 24, y: at.y + 150 });
  await expect(page.getByTestId('day-toast')).toContainText('is locked on the Agenda');
  expect(await timeOf(stop(page, 'Call with Lena'))).toBe(call);

  // ── onto Next: the first gap with room ──
  await carry(page, page.getByTestId(`title-${ids.b}`), { x: sheet.x + 300, y: sheet.y + 500 }, { hold: true });
  await expect(page.getByTestId('day-next')).toHaveAttribute('data-drop', 'true');
  await page.mouse.up();
  await expect(stop(page, 'Write the chapter')).toBeVisible();
});

test('the free hours: a press makes something new there, a drag says how long; a press with a card open only closes it', async ({ page }) => {
  await register(page, 'make');
  const ids = await seed(page, { a: ['Order samples', 45, 0], b: ['Write the chapter', 90, 0] });
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  await settled(page);
  const hours = (await page.getByTestId('day-hours').boundingBox())!;
  const x = hours.x + 160;
  const y = hours.y + hours.height * 0.5;

  // a press: half an hour, and a task there is takes its own time
  await page.mouse.click(x, y);
  await expect(page.getByTestId('day-make')).toBeVisible();
  await expect(page.getByTestId('day-make-find')).toBeFocused();
  await page.getByTestId(`day-make-pick-${ids.a}`).click();
  await expect(page.getByTestId('day-make')).toHaveCount(0);
  await expect(stop(page, 'Order samples')).toContainText('45m');

  // with the card open, a press on the hours closes it and makes nothing
  await page.mouse.click(x, y + 130);
  await expect(page.getByTestId('day-make')).toBeVisible();
  await page.mouse.click(x, y + 200);
  await expect(page.getByTestId('day-make')).toHaveCount(0);
  await expect(page.getByTestId('day-draft')).toHaveCount(0);

  // drawn over an hour, a new task is that long: no project yet, due today
  await page.mouse.move(x, y + 100);
  await page.mouse.down();
  await page.mouse.move(x, y + 170, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('day-make')).toContainText('1h');
  await page.keyboard.type('Ring the bank');
  await page.keyboard.press('Enter');
  await expect(stop(page, 'Ring the bank')).toContainText('1h');
  await expect(stop(page, 'Ring the bank')).toContainText('No project');
  await synced(page);
  await goto(page, 'byproject');
  await expect(page.getByTestId('inbox')).toContainText('Ring the bank');
});

test('focus time: made from the header, filled by carrying a task into it, and worked through from Next', async ({ page }) => {
  await register(page, 'focus');
  const ids = await seed(page, { outline: ['Write the outline', 30, 0], figures: ['Fix the figures', 45, 0], refs: ['Check the references', 15, 0] });
  await expect(row(page, ids.refs)).toBeVisible({ timeout: 30_000 });
  await settled(page);
  await page.getByTestId('day-focus-time').click();
  await page.getByTestId(`day-make-pool-${ids.refs}`).click();
  await page.getByTestId(`day-make-pool-${ids.outline}`).click();
  await expect(page.getByTestId('day-make')).toContainText('2 of 5, 45m of work');
  await page.getByTestId('day-make-go').click();
  const focus = stop(page, 'Focus time');
  await expect(focus).toContainText('2 of 2 to do');
  await expect(titles(page)).toHaveText(['Fix the figures']); // those in it are on the day

  // carried into it, a third joins
  const at = (await block(page, 'Focus time').boundingBox())!;
  await carry(page, page.getByTestId(`title-${ids.figures}`), { x: at.x + 60, y: at.y + 30 }, { hold: true });
  await expect(page.locator('.px-dy-ghost')).toContainText('3 of 5');
  await page.mouse.up();
  await expect(focus).toContainText('3 of 3 to do');
  await expect(titles(page)).toHaveCount(0);

  // checked there it is done; taken out on its card it waits again; and all of it holds after a reload
  await focus.getByTestId(`focus-check-${ids.refs}`).click();
  await expect(focus).toContainText('2 of 3 to do');
  await focus.getByRole('button', { name: 'Focus time' }).click();
  await page.getByTestId(`focus-remove-${ids.figures}`).click();
  await expect(row(page, ids.figures)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('day-card')).toHaveCount(0);
  await synced(page);
  await page.reload();
  await expect(stop(page, 'Focus time')).toContainText('1 of 2 to do', { timeout: 30_000 });

  // the last one done, its time is free again
  await stop(page, 'Focus time').getByTestId(`focus-check-${ids.outline}`).click();
  await expect(stop(page, 'Focus time')).toHaveCount(0);
  await expect(block(page, 'Focus time')).toHaveCount(0);
});

test('the weather: when rain and strong wind are due, and an event’s own where it is', async ({ page }) => {
  const sql = postgres(DB_URL, { max: 1 });
  const HOME = { lat: 45.68, lon: -111.04, label: 'Bozeman' };
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const asked: { lat: number; lon: number }[] = [];
  await page.route('**/api/weather', async (route) => {
    const { places } = route.request().postDataJSON() as { places: { lat: number; lon: number }[] };
    asked.push(...places);
    // at home it rains from two hours on, for three; by the coast it is dry, and it blows
    const of = (coast: boolean) => ({ hours: Array.from({ length: 30 }, (_, i) => ({ at: hour + (i - 4) * 3_600_000, temp_c: coast ? 11 : 7, rain: !coast && i >= 6 && i < 9 ? 80 : 10, wind_kph: 20, gust_kph: coast ? 75 : 30, code: !coast && i >= 6 && i < 9 ? 61 : 0 })), days: [{ date: dayIn(ZONE, 1), high_c: 9, low_c: 2, rain: 70, gust_kph: 40, code: 61 }] });
    await route.fulfill({ json: { places: places.map((p) => of(p.lat > 50)) } });
  });
  await page.route('**/api/places', async (route) => {
    const { q } = route.request().postDataJSON() as { q: string };
    await route.fulfill({ json: { places: q.startsWith('Har') ? [{ lat: 53.4, lon: -2.9, label: 'Harbour Road', where: 'Cheshire, United Kingdom' }] : [{ ...HOME, where: 'Montana, United States' }] } });
  });
  try {
    await register(page, 'weather');
    await seed(page, { a: ['Order samples', 30, 0] });

    // no place yet: one press away
    const head = page.getByTestId('day-forecast');
    await expect(head).toHaveText('Add your place for the weather', { timeout: 30_000 });
    await head.click();
    await page.getByTestId('day-home').click();
    await page.getByTestId('day-home-find').fill('Bozeman');
    await page.getByTestId('day-home-opt-0').click();
    await expect(head).toContainText('Rain');
    await expect(head).not.toContainText('Strong wind');
    const pop = page.getByTestId('day-forecast-pop');
    await expect(pop.locator('tbody tr')).toHaveCount(11);
    await expect(pop).toContainText('Next days');
    // what counts as strong is each device's to say
    for (let i = 0; i < 6; i += 1) await page.getByTestId('day-windy-less').click();
    await expect(head).toContainText('Strong wind');
    for (let i = 0; i < 6; i += 1) await page.getByTestId('day-windy-more').click();
    await expect(head).not.toContainText('Strong wind');
    await page.keyboard.press('Escape');

    // blocked time somewhere else shows that place's weather, not home's
    await page.getByTestId('day-block-time').click();
    await page.getByTestId('day-make-find').fill('Look at worktops');
    await page.getByTestId('day-make-place').click();
    await page.getByTestId('day-make-place-find').fill('Harbour');
    await expect(page.getByTestId('day-make-place-pop')).toContainText('Cheshire, United Kingdom');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('day-make-place')).toContainText('Harbour Road');
    await page.getByTestId('day-make-go').click();
    const there = stop(page, 'Look at worktops');
    await expect(there).toContainText('Harbour Road');
    await expect(there).toContainText('Gusts');
    expect(asked.some((p) => p.lat === 53.4)).toBe(true);
    // (only a spot is asked about: nothing says whose it is, or what it is called)
    expect(asked.every((p) => Object.keys(p).sort().join() === 'lat,lon')).toBe(true);

    // it is kept with the event, and the home with the account
    await synced(page);
    await page.reload();
    await expect(stop(page, 'Look at worktops')).toContainText('Gusts', { timeout: 30_000 });
    await expect(head).toContainText('Rain');
    const userId = await page.evaluate(() => (JSON.parse(localStorage.getItem('prisms.user')!) as { id: string }).id);
    await expect.poll(async () => (await sql`SELECT place FROM schedule_blocks WHERE user_id = ${userId} AND deleted_at IS NULL`).map((r) => r['place'])).toEqual([{ lat: 53.4, lon: -2.9, label: 'Harbour Road' }]);
    expect((await sql`SELECT weather_location AS home FROM user_settings WHERE user_id = ${userId}`)[0]!['home']).toEqual(HOME);

    // and taken off again
    await stop(page, 'Look at worktops').getByRole('button', { name: 'Look at worktops' }).click();
    await page.getByTestId('day-card-place').click();
    await page.getByTestId('day-card-place-none').click();
    await expect(stop(page, 'Look at worktops')).not.toContainText('Harbour Road');
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('your place: the browser is asked where this is, and the timezone goes with the place', async ({ page, context }) => {
  const sql = postgres(DB_URL, { max: 1 });
  const asked: unknown[] = [];
  const here = { town: { label: 'Newark', where: 'New Jersey, United States' }, timezone: 'America/New_York' };
  await page.route('**/api/weather', (route) => route.fulfill({ json: { places: (route.request().postDataJSON() as { places: unknown[] }).places.map(() => null) } }));
  await page.route('**/api/places/here', async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ json: here });
  });
  await page.route('**/api/places', (route) => route.fulfill({ json: { places: [{ lat: 40.42, lon: -3.7, label: 'Madrid', where: 'Spain', timezone: 'Europe/Madrid' }] } }));
  try {
    await register(page, 'locate');
    const userId = await page.evaluate(() => (JSON.parse(localStorage.getItem('prisms.user')!) as { id: string }).id);
    const settings = async () => (await sql`SELECT weather_location AS home, timezone, timezone_follow_device AS follow FROM user_settings WHERE user_id = ${userId}`)[0];
    const head = page.getByTestId('day-forecast');
    await expect(head).toHaveText('Add your place for the weather', { timeout: 30_000 });

    // not shared: it says so, and a town can be picked all the same
    await head.click();
    await expect(page.getByTestId('day-locate-error')).toContainText('not sharing your location');
    await page.keyboard.press('Escape');
    expect(asked).toEqual([]);

    // shared: one press and it is there; the timezone is this device's already, and is left alone
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 40.73566, longitude: -74.17237 });
    await head.click();
    await expect(head).toHaveText('Newark');
    await expect(page.getByTestId('day-locating')).toHaveCount(0);
    await expect(page.getByTestId('day-toast')).toHaveCount(0);
    expect(asked).toEqual([{ lat: 40.74, lon: -74.17 }]);
    await expect.poll(async () => (await settings())?.['home']).toEqual({ lat: 40.74, lon: -74.17, label: 'Newark' });

    // a town picked by name moves the timezone there, and it stays there
    await page.getByTestId('day-home').click();
    await page.getByTestId('day-home-find').fill('Madrid');
    await page.getByTestId('day-home-opt-0').click();
    await expect(page.getByTestId('day-toast')).toContainText('Timezone changed to Madrid');
    await expect.poll(settings).toEqual({ home: { lat: 40.42, lon: -3.7, label: 'Madrid' }, timezone: 'Europe/Madrid', follow: false });

    // and back to where this is
    await page.getByTestId('day-home').click();
    await page.getByTestId('day-home-here').click();
    await expect(head).toHaveText('Newark');
    await expect.poll(async () => (await settings())?.['timezone']).toBe('America/New_York');
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('to decide: a time the scheduler suggests is an outline on the hours until it is kept', async ({ page }) => {
  await register(page, 'ask');
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const ids = await seed(page, { sugg: ['Finish problem set', 40, 5], other: ['Something else', 15, 0] });
    await expect(row(page, ids.other)).toBeVisible({ timeout: 30_000 });
    const userId = await page.evaluate(() => (JSON.parse(localStorage.getItem('prisms.user')!) as { id: string }).id);
    // only the scheduler suggests: its row is written straight into the database, as in m9
    const suggested = randomUUID();
    await sql`INSERT INTO schedule_blocks (id, user_id, task_id, starts_at, ends_at, anchor_type, status, suggestion_reason, source_kind, updated_at)
      VALUES (${suggested}, ${userId}, ${ids.sugg}, ${inMin(120)}, ${inMin(160)}, 'none', 'suggested', 'nightly_optimization', 'scheduler', now())`;
    const ask = page.getByTestId('day-ask');
    await expect(ask).toContainText('Finish problem set', { timeout: 30_000 });
    await expect(page.getByTestId(`hour-${suggested}`)).toHaveClass(/px-dy-bk--suggested/);
    await expect(stop(page, 'Finish problem set')).toHaveCount(0);
    await page.getByTestId('day-ask-keep').click();
    await expect(page.getByTestId(`hour-${suggested}`)).toHaveClass(/px-dy-bk--task/);
    await expect(stop(page, 'Finish problem set')).toBeVisible();
    await expect(ask).toHaveCount(0);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('capture: due today, with its duration; Add and start needs a project; one without waits for one', async ({ page }) => {
  await register(page, 'capture');
  const ids = await seed(page, { other: ['Something else', 20, 0] });
  const input = page.getByTestId('myday-capture-title');
  await input.fill('Return the ladder');
  await expect(page.getByTestId('myday-capture-start')).toBeDisabled();
  await page.getByTestId('myday-capture-add').click();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  const loose = page.getByTestId('worklist').locator('li', { hasText: 'Return the ladder' });
  await expect(loose).toContainText('Due today');
  const looseId = (await loose.getAttribute('data-flip-id'))!;
  await openRow(page, looseId);
  await expect(page.getByTestId(`clock-in-${looseId}`)).toBeDisabled();

  // the same capture waits on Tasks, under Unassigned
  await goto(page, 'byproject');
  await expect(page.getByTestId('inbox')).toContainText('Return the ladder');
  await goto(page, 'myday');

  // into a project, with a duration
  await input.fill('Order the tiles 25m');
  await expect(page.getByTestId('myday-capture-takes')).toHaveText('Takes 25m');
  await page.getByTestId('myday-capture-project').click();
  await page.getByTestId(`myday-capture-project-opt-${ids.project}`).click();
  await expect(input).toBeFocused(); // so Enter adds
  await page.keyboard.press('Enter');
  const tiles = page.getByTestId('worklist').locator('li', { hasText: 'Order the tiles' });
  await expect(tiles).toContainText('Launch');
  await expect(tiles.locator('[data-testid^="day-left-"]')).toHaveText('25m');

  // the project stays picked: the next one can be started at once
  await input.fill('Call the bank');
  await page.getByTestId('myday-capture-start').click();
  await expect(page.getByTestId('run-banner')).toContainText('Call the bank');

  // checking off the one with no project asks what to do with it, as on Tasks
  await page.getByTestId(`check-${looseId}`).click();
  await page.getByTestId('inbox-complete-unfocused').click();
  await expect(row(page, looseId)).toHaveCount(0);
  await pickList(page, 'done');
  await expect(page.getByTestId(`myday-done-${looseId}`)).toContainText('Return the ladder');
});

test('a task opens under its own line: note, steps, date and duration', async ({ page }) => {
  await register(page, 'open');
  const step = randomUUID();
  const ids = await seed(page, { a: ['Fix the redirect', 60, 0], b: ['Another one', 30, 0] }, (id) => [cmd('step.add', { id: step, task_id: id.a, title: 'Reproduce it', sort_order: 'a0' })]);
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`title-${ids.a}`).click();
  const open = page.getByTestId(`task-open-${ids.a}`);
  await expect(open.getByText('Reproduce it')).toBeVisible();
  await settled(page);
  await page.getByTestId(`day-note-${ids.a}`).fill('Only on iOS 17');
  await page.getByTestId(`step-add-${ids.a}`).fill('Test on two phones');
  await page.getByTestId(`step-add-${ids.a}`).press('Enter');
  await expect(open.getByText('Test on two phones')).toBeVisible();
  await page.getByTestId(`day-takes-${ids.a}`).click();
  await page.getByTestId('task-duration-pop').getByRole('button', { name: '45m', exact: true }).click();
  await expect(page.getByTestId(`day-takes-${ids.a}`)).toHaveText('Takes 45m');
  await expect(page.getByTestId(`day-left-${ids.a}`)).toHaveText('45m');
  await page.getByTestId(`day-due-${ids.a}`).click();
  await page.getByTestId('task-day-pop').getByRole('button', { name: 'Tomorrow' }).click();
  await expect(row(page, ids.a)).toHaveCount(0); // no longer for today
  await pickList(page, 'available');
  await expect(page.getByTestId(`day-sub-${ids.a}`)).toContainText('Due tomorrow');

  // one at a time, and Escape shuts it
  await openRow(page, ids.a);
  await page.getByTestId(`title-${ids.b}`).click();
  await expect(open).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(`task-open-${ids.b}`)).toHaveCount(0);
  await synced(page);
  await page.reload();
  await page.getByTestId(`title-${ids.a}`).click({ timeout: 30_000 });
  await expect(page.getByTestId(`day-note-${ids.a}`)).toHaveValue('Only on iOS 17');

  // the rest is in its details card
  await page.getByTestId(`open-details-${ids.a}`).click();
  await expect(page.getByTestId('td-title')).toHaveValue('Fix the redirect');
});

test('an opened task folds from its empty space, not from its buttons, their edges or its fields', async ({ page }) => {
  await register(page, 'fold');
  const ids = await seed(page, { a: ['Fix the redirect', 60, 0], b: ['Another one', 30, 0] });
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  const open = page.getByTestId(`task-open-${ids.a}`);
  const box = async (testId: string) => (await page.getByTestId(testId).boundingBox())!;
  const openIt = async () => {
    await openRow(page, ids.a);
    await settled(page);
  };
  const folded = () => expect(open).toHaveCount(0);

  await openIt();
  const due = await box(`day-due-${ids.a}`);
  const middle = due.y + due.height / 2;
  const clear = (await row(page, ids.a).boundingBox())!.x + 8; // left of everything in it
  // just past a button
  await page.mouse.click(due.x + due.width + 4, middle);
  await expect(open).toBeVisible();
  // a menu that is open is all a press closes
  await page.getByTestId(`day-takes-${ids.a}`).click();
  await expect(page.getByTestId('task-duration-pop')).toBeVisible();
  await page.mouse.click(clear, middle);
  await expect(page.getByTestId('task-duration-pop')).toHaveCount(0);
  // a field is written in
  await page.getByTestId(`day-note-${ids.a}`).click();
  await page.keyboard.type('Only on iOS 17');
  await expect(open).toBeVisible();

  // the room beside the buttons; what was being written is kept
  await page.mouse.click(clear, middle);
  await folded();
  await openIt();
  await expect(page.getByTestId(`day-note-${ids.a}`)).toHaveValue('Only on iOS 17');
  // beside the words of the note: the field is no wider than they are
  const note = await box(`day-note-${ids.a}`);
  await page.mouse.click(note.x + note.width + 30, note.y + note.height / 2);
  await folded();
});

test('the door: every step of the running task, its time, Break and Done, and what is next', async ({ page }) => {
  await register(page, 'now');
  const [s1, s2] = [randomUUID(), randomUUID()];
  const ids = await seed(page, { a: ['Draft the email', null, 0], b: ['Order samples', 15, 0] }, (id) => [
    cmd('step.add', { id: s1, task_id: id.a, title: 'Open with the link', sort_order: 'a0' }),
    cmd('step.add', { id: s2, task_id: id.a, title: 'Say what changes', sort_order: 'a1' }),
    cmd('block.create', { id: randomUUID(), task_id: id.b, starts_at: inMin(60), ends_at: inMin(75) }),
    cmd('block.create', { id: randomUUID(), block_kind: 'timeblock', title: 'Call with Lena', starts_at: inMin(120), ends_at: inMin(150) }),
  ]);
  await expect(row(page, ids.a)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-idle')).toContainText('Up next: Order samples');
  await startTask(page, ids.a);
  const now = page.getByTestId('run-banner');
  await expect(now).toContainText('Draft the email');
  await expect(now).toContainText(/Call with Lena in (1h 5\dm|2h)/);
  await expect(row(page, ids.a)).toHaveCount(0); // it has its own place
  await expect(page.getByTestId('running-timer')).toHaveCount(0); // and the top bar does not repeat it
  // no time set: one press gives it some from now
  await expect(page.getByTestId(`run-left-${ids.a}`)).toHaveText('No time set');
  await page.getByTestId('run-estimate-30').click();
  await expect(page.getByTestId(`run-left-${ids.a}`)).toHaveText(/(30|35)m left of (30|35)m/);
  // on the hours it is the Agenda's own tile: its dot and its name, down to now
  const live = page.getByTestId('day-hours').locator('.px-cal-entry--live');
  await expect(live).toHaveText('Draft the email');
  await expect(live.getByTestId('running-dot')).toBeVisible();
  // steps are checked on it, and back again
  await page.getByTestId(`run-step-${s1}`).click();
  await expect(page.getByTestId(`run-step-${s1}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`run-step-${s2}`)).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId(`run-step-${s1}`).click();
  await expect(page.getByTestId(`run-step-${s1}`)).toHaveAttribute('aria-pressed', 'false');

  // its title opens its details
  await page.getByTestId(`run-open-${ids.a}`).click();
  await expect(page.getByTestId('td-title')).toHaveValue('Draft the email');
  await page.getByTestId('td-done').click();

  // on another screen the top bar has the timer
  await goto(page, 'tasks');
  await expect(page.getByTestId('running-timer')).toContainText('Draft the email');
  await goto(page, 'myday');
  await expect(page.getByTestId('running-timer')).toHaveCount(0);

  await page.getByTestId('run-break').click();
  await expect(page.getByTestId('myday-break')).toContainText('Then back to Draft the email');
  await expect(page.getByTestId(`clock-in-${ids.b}`)).toBeDisabled();
  await page.getByTestId('myday-break-resume').click();
  await expect(now).toContainText('Draft the email');

  // Done finishes the task and its session: nothing is left for the Review tab
  await page.getByTestId(`run-done-${ids.a}`).click();
  await expect(page.getByTestId('day-idle')).toBeVisible();
  await page.getByTestId('day-undo').click();
  await expect(now).toContainText('Draft the email'); // pressed by mistake: running again
  await page.getByTestId(`run-done-${ids.a}`).click();
  await expect(now).toHaveCount(0);

  // what is next is started from the door
  await page.getByTestId('day-next-start').click();
  await expect(now).toContainText('Order samples');
  await page.getByTestId(`run-done-${ids.b}`).click();
  await expect(now).toHaveCount(0);
  await goto(page, 'review');
  await expect(page.getByTestId('review-empty')).toBeVisible({ timeout: 30_000 });
});

test('split focus: run two timers together, bring one to the front, keep the ticked ones, then switch', async ({ page }) => {
  await register(page, 'split');
  const ids = await seed(page, { a: ['Alpha Task', 30, 0], b: ['Beta Task', 30, 0], c: ['Gamma Task', 30, 0] });
  const banners = page.getByTestId('run-banner');

  // the first timer asks nothing; the second offers to switch or split
  await startTask(page, ids.a);
  await expect(banners).toHaveCount(1);
  await startTask(page, ids.b);
  await expect(page.getByTestId(`clockin-keep-${ids.a}`)).toBeChecked(); // ticked = stays clocked in
  await page.getByTestId('clockin-split').click();
  await expect(banners).toHaveCount(2);
  await expect(banners.first()).toContainText('Beta Task'); // the one started last has the door
  await expect(banners.first()).toContainText('logging 1/2');
  await page.getByTestId(`run-front-${ids.a}`).click();
  await expect(banners.first()).toContainText('Alpha Task');

  // untick Alpha: the split keeps Beta only, and Alpha gets its review
  await startTask(page, ids.c);
  await expect(page.getByTestId('clockin-split')).toHaveText('Split 3 ways');
  await page.getByTestId(`clockin-keep-${ids.a}`).uncheck();
  await expect(page.getByTestId('clockin-split')).toHaveText('Split 2 ways');
  await page.getByTestId('clockin-split').click();
  await page.getByTestId('review-save').click();
  await expect(banners).toHaveCount(2);
  await expect(banners.first()).toContainText('Gamma Task'); // newly started, it takes the door
  await expect(banners.filter({ hasText: 'Alpha Task' })).toHaveCount(0);

  // each has its own Stop, with its own review
  await page.getByTestId(`run-clock-out-${ids.b}`).click();
  await page.getByTestId('review-save').click();
  await expect(banners).toHaveCount(1);
  await expect(banners).toContainText('Gamma Task');

  // nothing ticked: only the switch is left; it stops Gamma and starts Alpha
  await startTask(page, ids.a);
  await page.getByTestId(`clockin-keep-${ids.c}`).uncheck();
  await expect(page.getByTestId('clockin-split')).toBeDisabled();
  await page.getByTestId('clockin-switch').click();
  await expect(page.getByTestId('review-cancel')).toHaveCount(0); // already stopped: nothing to cancel
  await page.getByTestId('review-save').click();
  await expect(banners).toHaveCount(1);
  await expect(banners).toContainText('Alpha Task');
});

test('the top bar’s timer menu lists every running timer, on top of the page, and opens a task', async ({ page }) => {
  await register(page, 'menu');
  const ids = await seed(page, { a: ['Alpha Task', 30, 0], b: ['Beta Task', 30, 0] });
  await startTask(page, ids.a);
  await expect(page.getByTestId('run-banner')).toHaveCount(1);
  await startTask(page, ids.b);
  await page.getByTestId('clockin-split').click();
  await expect(page.getByTestId('run-banner')).toHaveCount(2);

  await goto(page, 'tasks');
  await expect(page.getByTestId('activity-title')).toBeVisible(); // the screen is in (it loads lazily)
  await expect(page.getByTestId('timer-more')).toHaveText('+1');
  await expect(page.getByTestId('timer-menu-toggle')).toContainText('Alpha Task'); // the longest-running one leads
  await page.getByTestId('timer-menu-toggle').click();
  const menu = page.getByTestId('timer-menu');
  await expect(menu.getByRole('menuitem')).toHaveCount(2);
  await expect(page.getByTestId(`timer-menu-open-${ids.a}`)).toHaveAttribute('title', 'Alpha Task');
  // Tasks pins its own header there, which once covered it (toBeVisible alone can't tell)
  await expect
    .poll(() =>
      menu.evaluate((m) => {
        const r = m.getBoundingClientRect();
        return [0.25, 0.75].every((f) => m.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * f)));
      }),
    )
    .toBe(true);
  await page.getByTestId(`timer-menu-open-${ids.a}`).click();
  await expect(page.getByTestId('td-title')).toHaveValue('Alpha Task');
  await expect(menu).toHaveCount(0);
});

test('the keyboard: arrows pick, letters act, and a field keeps its letters', async ({ page }) => {
  await register(page, 'keys');
  const ids = await seed(page, { a: ['Alpha Task', 30, -1], b: ['Beta Task', 20, 0] });
  await expect(row(page, ids.b)).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('ArrowDown');
  await expect(row(page, ids.a)).toHaveClass(/px-dy-cd--picked/);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('d');
  await expect(row(page, ids.b)).toHaveCount(0);
  await page.keyboard.press('n');
  await page.keyboard.type('dusting'); // the d is a letter here
  await expect(page.getByTestId('myday-capture-title')).toHaveValue('dusting');
  await expect(row(page, ids.a)).toBeVisible();
  await page.getByTestId('myday-capture-title').fill('');
  await page.keyboard.press('Escape');
  await page.keyboard.press('f');
  await expect(page.getByTestId('day-make-focus')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  await expect(page.getByTestId('day-make-event')).toHaveAttribute('aria-selected', 'true');
});

test('a block wears its vision’s colour', async ({ page }) => {
  await register(page, 'colour');
  const id = randomUUID();
  await seed(page, { a: ['Write the note', 30, 0] }, (ids) => [cmd('block.create', { id, task_id: ids.a, starts_at: inMin(60), ends_at: inMin(90) })]);
  await expect(page.getByTestId(`hour-${id}`)).toBeVisible({ timeout: 30_000 });
  expect(await page.getByTestId(`hour-${id}`).evaluate((el) => getComputedStyle(el).boxShadow)).toContain('rgb(220, 38, 38)');
});
