/**
 * The Agenda's To schedule list (up over the day rail, from the button at its
 * foot): a limited, scrolling list like Tasks › Unassigned (10
 * rows maximised, no scroll bar, a fade where there is more), whose title is a
 * dropdown of which list it shows — To schedule, Available now, All tasks,
 * Unassigned, or one project's. Picking another fades the old rows out, fades the
 * new ones in, and grows or shrinks the card between the two heights.
 *
 * Needs the live stack (see playwright.config.ts). As in inbox-scroll.spec.ts, the
 * page gets a fixed 1080 px screen so the row limit has a real "maximised" to
 * measure against.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openToSchedule } from './util/agenda';
import { goto } from './util/nav';

const SCREEN_HEIGHT = 1080;
const MAXIMISED_HEIGHT = Math.round(SCREEN_HEIGHT * 0.9);

test.use({ viewport: { width: 1440, height: MAXIMISED_HEIGHT } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript((height) => {
    Object.defineProperty(window.screen, 'availHeight', { get: () => height, configurable: true });
  }, SCREEN_HEIGHT);
});

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

async function register(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Agenda List User');
  await page.getByTestId('email').fill(`e2e-agenda-list-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible({ timeout: 30_000 });
}

const listState = (page: Page) =>
  page.getByTestId('todo-list').evaluate((ul) => {
    const box = ul.getBoundingClientRect();
    const rows = (Array.from(ul.children) as HTMLElement[]).filter((r) => r.classList.contains('px-trow') && !r.classList.contains('px-row-ghost'));
    const whole = rows.filter((r) => {
      const b = r.getBoundingClientRect();
      return b.top >= box.top - 1 && b.bottom <= box.bottom + 1;
    });
    const card = ul.parentElement as HTMLElement;
    return {
      rows: rows.length,
      whole: whole.length,
      titles: rows.map((r) => r.querySelector('.px-ag-row-title')?.textContent ?? ''),
      subs: rows.map((r) => r.querySelector('.px-ag-row-sub')?.textContent ?? ''),
      barWidth: (ul as HTMLElement).offsetWidth - ul.clientWidth,
      wantBot: card.style.getPropertyValue('--px-edge-bot'),
      // fade + blur as drawn right now: the amounts, the blur strips, the list's mask
      fadeOff: card.getAttribute('data-fade') === 'off',
      edgeTop: parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-top')),
      edgeBot: parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-bot')),
      stripTop: getComputedStyle(card, '::before').display,
      stripBot: getComputedStyle(card, '::after').display,
      listMask: getComputedStyle(ul).maskImage,
      // where WebGL is there the ends are glass (glass-edges.ts), on a canvas over the list, instead
      // of the mask and strips; the canvas says how much of the bottom end it draws
      glass: card.classList.contains('px-rows--glass'),
      glassBot: parseFloat(card.querySelector<HTMLCanvasElement>('canvas.px-rows-glass')?.dataset.bot ?? 'NaN'),
      rowHeights: rows.map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10),
      cardHeight: card.getBoundingClientRect().height,
    };
  });

interface Frame {
  h: number;
  listOpacity: number;
  rowOpacity: number;
  first: string;
  edgeTop: number;
  edgeBot: number;
  strip: string;
  /** How much of both ends the glass draws (0 in CSS mode). */
  glass: number;
}

/** Pick list `key` from the title's dropdown, sampling the card every frame for ~1s. */
async function pickAndSample(page: Page, key: string): Promise<Frame[]> {
  await page.getByTestId('todo-list-pick').click();
  await expect(page.getByTestId('todo-list-pick-menu')).toBeVisible();
  await page.evaluate(() => {
    const ul = document.querySelector('[data-testid="todo-list"]') as HTMLElement;
    const card = ul.parentElement as HTMLElement;
    const frames: Frame[] = [];
    (window as unknown as { __frames: Frame[] }).__frames = frames;
    const t0 = performance.now();
    const tick = () => {
      const first = ul.querySelector('li.px-ag-row:not(.px-row-ghost)') as HTMLElement | null;
      frames.push({
        h: card.getBoundingClientRect().height,
        listOpacity: Number(getComputedStyle(ul).opacity),
        rowOpacity: first ? Number(getComputedStyle(first).opacity) : 1,
        first: first?.querySelector('.px-ag-row-title')?.textContent ?? '',
        edgeTop: parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-top')),
        edgeBot: parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-bot')),
        strip: getComputedStyle(card, '::after').display,
        glass: ((cv) => (cv ? parseFloat(cv.dataset.top ?? '0') + parseFloat(cv.dataset.bot ?? '0') : 0))(card.querySelector<HTMLCanvasElement>('canvas.px-rows-glass')),
      });
      if (performance.now() - t0 < 1000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.getByTestId(`todo-list-pick-opt-${key}`).click();
  await page.waitForTimeout(1100);
  return page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
}

const between = (v: number, a: number, b: number) => v > Math.min(a, b) + 2 && v < Math.max(a, b) - 2;

test('the Agenda list picks what it shows from its title, and swaps with a fade and a resize', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), alpha: randomUUID(), beta: randomUUID() };
  const alpha = Array.from({ length: 14 }, (_, i) => ({ id: randomUUID(), title: `Alpha ${String(i + 1).padStart(2, '0')}` }));
  const beta = [
    { id: randomUUID(), title: 'Beta one' },
    { id: randomUUID(), title: 'Beta two' },
  ];
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.alpha, node_type: 'project', title: 'Alpha project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.beta, node_type: 'project', title: 'Beta project', sort_order: 'a1', parent_id: ids.r }),
        ...alpha.map((t, i) => cmd('node.create', { id: t.id, node_type: 'task', title: t.title, sort_order: `b${String.fromCharCode(97 + i)}`, parent_id: ids.alpha, estimate_minutes: 30 })),
        ...beta.map((t, i) => cmd('node.create', { id: t.id, node_type: 'task', title: t.title, sort_order: `c${i}`, parent_id: ids.beta, estimate_minutes: 90 })),
        cmd('node.create', { id: randomUUID(), node_type: 'activity', title: 'Loose capture', sort_order: 'd0' }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'agenda');
  // the list lies over the day rail, as tall as the calendar beside it
  await openToSchedule(page);
  await expect.poll(async () => (await listState(page)).rows, { timeout: 30_000 }).toBe(17);

  // ── To schedule, by default: limited to 10 rows, no bar, a fade below ──
  await expect(page.getByTestId('todo-list-pick')).toHaveAttribute('data-value', 'todo');
  await expect(page.getByTestId('todo-list-pick')).toHaveText('To schedule');
  await expect(page.getByTestId('todo-count')).toHaveText('17');
  await expect.poll(async () => (await listState(page)).whole).toBe(10);
  let s = await listState(page);
  expect(s.barWidth).toBe(0);
  expect(s.wantBot).toBe('1');
  expect(s.fadeOff).toBe(false); // there is more to scroll: the fade and blur are live
  if (s.glass) {
    expect(s.listMask).toBe('none');
    await expect.poll(async () => (await listState(page)).glassBot).toBe(1);
  } else {
    expect(s.stripBot).not.toBe('none');
    expect(s.listMask).toContain('linear-gradient');
  }
  const rowH = s.rowHeights[0]!;
  expect(rowH).toBeGreaterThan(30);
  expect(Math.max(...s.rowHeights) - Math.min(...s.rowHeights)).toBeLessThanOrEqual(1); // every row the same height (the last has no rule under it)
  // each row says which project it sits under; the capture says it has none
  expect(s.subs[s.titles.indexOf('Alpha 01')]).toBe('Alpha project');
  await page.getByTestId('todo-list').evaluate((ul) => { ul.scrollTop = ul.scrollHeight; });
  await expect.poll(async () => (await listState(page)).subs[(await listState(page)).titles.indexOf('Loose capture')]).toBe('Unassigned');
  await expect(page.getByTestId(`todo-${beta[0]!.id}`)).toContainText('1h 30m');
  const tall = (await listState(page)).cardHeight;

  // ── the menu: four lists, then the projects with open tasks, each with its count ──
  await page.getByTestId('todo-list-pick').click();
  const menu = page.getByTestId('todo-list-pick-menu');
  await expect(menu.getByRole('option')).toHaveText([/To schedule\s*17/, /All Available/, /All tasks\s*17/, /Unassigned\s*1/, /Alpha project\s*14/, /Beta project\s*2/]);
  await expect(page.getByTestId('todo-list-pick-opt-todo')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // ── a short list: the old rows fade out, the new fade in, the card SHRINKS through the heights between ──
  const down = await pickAndSample(page, `project:${ids.beta}`);
  await expect(page.getByTestId('todo-list-pick')).toHaveText('Beta project');
  s = await listState(page);
  expect(s.titles).toEqual(['Beta one', 'Beta two']);
  expect(s.subs).toEqual(['', '']); // the project's own list doesn't repeat its name
  expect(s.whole).toBe(2);
  expect(s.wantBot).toBe('0');
  // a project's rows have no project line, yet sit at the same height as every other list's
  // (within a pixel and a half: rows land on fractional pixels, and a missing project line is ~15px)
  for (const h of s.rowHeights) expect(Math.abs(h - rowH)).toBeLessThanOrEqual(1.5);
  // too short to scroll: no fade and no blur at all — not even a trace
  expect(s.fadeOff).toBe(true);
  expect([s.edgeTop, s.edgeBot]).toEqual([0, 0]);
  expect([s.stripTop, s.stripBot]).toEqual(['none', 'none']);
  expect(s.listMask).toBe('none');
  if (s.glass) expect(s.glassBot).toBe(0);
  // …and from the moment the new rows are in: the old list's fade does not linger on them
  const arrived = down.filter((f) => f.first === 'Beta one');
  expect(arrived.length).toBeGreaterThan(3);
  expect(arrived.every((f) => f.edgeBot === 0 && f.edgeTop === 0 && f.strip === 'none' && f.glass === 0)).toBe(true);
  await expect(page.getByTestId('todo-count')).toHaveText('2');
  const short = s.cardHeight;
  expect(short).toBeLessThan(tall - 100);
  expect(down.some((f) => f.first !== 'Beta one' && f.listOpacity > 0.05 && f.listOpacity < 0.95)).toBe(true); // old rows part-faded
  expect(down.some((f) => f.first === 'Beta one' && f.rowOpacity > 0.05 && f.rowOpacity < 0.95)).toBe(true); // new rows part-faded in
  expect(down.some((f) => between(f.h, tall, short))).toBe(true); // seen part-way
  const shrinking = down.filter((f) => f.first === 'Beta one').map((f) => f.h);
  expect(shrinking.every((h, i) => i === 0 || h <= shrinking[i - 1]! + 0.5)).toBe(true); // …and only ever down
  expect(down.at(-1)!.h).toBeCloseTo(short, 0);

  // ── and back to a long one: the card GROWS ──
  const up = await pickAndSample(page, 'all');
  s = await listState(page);
  expect(s.rows).toBe(17);
  expect(s.whole).toBe(10);
  expect(s.fadeOff).toBe(false); // scrollable again: the fade is back
  expect(up.some((f) => between(f.h, short, s.cardHeight))).toBe(true);
  const growing = up.filter((f) => f.first === s.titles[0]).map((f) => f.h);
  expect(growing.every((h, i) => i === 0 || h >= growing[i - 1]! - 0.5)).toBe(true);

  // ── Unassigned ──
  await page.getByTestId('todo-list-pick').click();
  await page.getByTestId('todo-list-pick-opt-inbox').click();
  await expect.poll(async () => (await listState(page)).titles).toEqual(['Loose capture']);

  // ── the choice is remembered ──
  await page.getByTestId('todo-list-pick').click();
  await page.getByTestId(`todo-list-pick-opt-project:${ids.beta}`).click();
  await expect.poll(async () => (await listState(page)).rows).toBe(2);
  await page.reload();
  await openToSchedule(page);
  await expect(page.getByTestId('todo-list-pick')).toHaveAttribute('data-value', `project:${ids.beta}`, { timeout: 30_000 });
  await expect.poll(async () => (await listState(page)).titles, { timeout: 30_000 }).toEqual(['Beta one', 'Beta two']);
});

test('a row picked from a project list still drags onto the week', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Garden', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.t, node_type: 'task', title: 'Plant the beds', sort_order: 'b0', parent_id: ids.p, estimate_minutes: 60 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'agenda');
  await openToSchedule(page);
  await expect(page.getByTestId(`todo-${ids.t}`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('todo-list-pick').click();
  await page.getByTestId(`todo-list-pick-opt-project:${ids.p}`).click();
  await expect(page.getByTestId('todo-list-pick')).toHaveText('Garden');
  const row = page.getByTestId(`todo-${ids.t}`);
  await expect(row).toBeVisible();

  // drag it onto the week's second column (the drop columns are there only mid-drag),
  // at about 10:30; the project list keeps it, now marked as on the week
  await row.hover();
  await page.mouse.down();
  await page.getByTestId('drop-col-1').hover({ position: { x: 20, y: 200 } });
  await page.mouse.up();
  await expect(row).toHaveAttribute('data-scheduled', 'true', { timeout: 30_000 });
  await expect(row.locator('.px-ag-row-placed')).toHaveCount(1);
});
