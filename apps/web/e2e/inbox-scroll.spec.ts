/**
 * Tasks › Unassigned is a height-limited list: it shows 10 rows in a maximised
 * window and proportionally fewer as the window shrinks (never under 3), scrolls
 * the rest with NO scroll bar, and fades the edge that has more behind it —
 * inside the card, which keeps its own border.
 *
 * Needs the live stack (see playwright.config.ts). The list sizes itself against
 * the screen's height, and a headless browser's "screen" IS its window (it moves
 * with every setViewportSize), which would make every window look maximised. So
 * the test gives the page a fixed 1080 px screen, as a real display has.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

const SCREEN_HEIGHT = 1080;
const MAXIMISED_HEIGHT = Math.round(SCREEN_HEIGHT * 0.9); // 972: the viewport of a maximised window

test.use({ viewport: { width: 1280, height: MAXIMISED_HEIGHT } });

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
  await page.locator('input[autocomplete="name"]').fill('Scroll User');
  await page.getByTestId('email').fill(`e2e-inbox-scroll-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

/**
 * What the list shows right now: whole rows in view, scroll metrics, the fade and
 * blur amounts. "Rows" are task rows (`li.px-trow`): a steps panel under one is not.
 */
const listState = (page: Page, testId = 'inbox') =>
  page.getByTestId(testId).evaluate((ul) => {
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
      client: ul.clientHeight,
      scroll: ul.scrollHeight,
      barWidth: (ul as HTMLElement).offsetWidth - ul.clientWidth,
      // How much of each end's fade shows RIGHT NOW (0–1): the card's computed value,
      // so it is mid-way while the transition runs. What the hook asked for is the
      // inline value.
      edgeTop: parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-top')),
      edgeBot: parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-bot')),
      wantTop: card.style.getPropertyValue('--px-edge-top'),
      wantBot: card.style.getPropertyValue('--px-edge-bot'),
      listMask: getComputedStyle(ul).maskImage,
      cardMask: getComputedStyle(card).maskImage,
      cardBorder: getComputedStyle(card).borderTopWidth,
      // the two blur strips, as tall as the fade: how out of focus each end is now
      stripHeight: getComputedStyle(card, '::after').height,
      blurTop: getComputedStyle(card, '::before').backdropFilter,
      blurBot: getComputedStyle(card, '::after').backdropFilter,
    };
  });

/**
 * Samples the bottom fade's amount every frame while `act` runs the scroll that
 * changes it, so the test can see the values IN BETWEEN — a snap would only ever
 * show the two ends.
 */
const sampleBottomFade = (page: Page, scrollTo: 'end' | 'start') =>
  page.getByTestId('inbox').evaluate(
    (ul, to) =>
      new Promise<number[]>((resolve) => {
        const card = ul.parentElement as HTMLElement;
        const seen: number[] = [];
        const read = () => parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-bot'));
        seen.push(read());
        ul.scrollTop = to === 'end' ? ul.scrollHeight : 0;
        const start = performance.now();
        const tick = () => {
          seen.push(read());
          if (performance.now() - start < 600) requestAnimationFrame(tick);
          else resolve(seen);
        };
        requestAnimationFrame(tick);
      }),
    scrollTo,
  );

test('Unassigned shows 10 rows maximised, fewer as the window shrinks, with a fade and no scroll bar', async ({ page }) => {
  await register(page);
  const v = randomUUID();
  const items = Array.from({ length: 15 }, (_, i) => `Item ${String(i + 1).padStart(2, '0')}`);
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: v, node_type: 'vision', title: 'Unused vision', sort_order: 'a0' }),
        ...items.map((title, i) => cmd('node.create', { id: randomUUID(), node_type: 'activity', title, sort_order: `b${String.fromCharCode(97 + i)}` })),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'tasks');
  await expect.poll(async () => (await listState(page)).rows, { timeout: 30_000 }).toBe(15);

  // ── maximised: 10 whole rows, the rest scrolled, no bar, a fade below only ──
  await expect.poll(async () => (await listState(page)).whole).toBe(10);
  let s = await listState(page);
  expect(s.scroll).toBeGreaterThan(s.client);
  expect(s.barWidth).toBe(0);
  expect(s.listMask).toContain('linear-gradient');
  expect(parseFloat(s.stripHeight)).toBeGreaterThan(40); // a fade longer than a row
  // the fade shows below (more there) and not above (the top is reached)…
  await expect.poll(async () => (await listState(page)).edgeBot).toBe(1);
  expect((await listState(page)).edgeTop).toBe(0);
  // …and the bottom edge is blurred with it; the top edge, nothing behind it, is not
  await expect.poll(async () => (await listState(page)).blurBot).toBe('blur(7px)');
  await expect.poll(async () => (await listState(page)).blurTop).toBe('blur(0px)');
  // the card is the bubble: it keeps its border and is not itself masked
  expect(s.cardMask).toBe('none');
  expect(s.cardBorder).toBe('1px');

  // ── scrolled to the end: the bottom fade EASES out (it does not snap) ──
  const out = await sampleBottomFade(page, 'end');
  expect(out[0]).toBe(1);
  expect(out.at(-1)).toBe(0);
  expect(out.some((v) => v > 0.05 && v < 0.95)).toBe(true); // seen part-way
  expect(out.every((v, i) => i === 0 || v <= out[i - 1]! + 1e-6)).toBe(true); // …and only ever down
  // the fade moved to the top, the bottom is crisp and unblurred
  await expect.poll(async () => (await listState(page)).edgeTop).toBe(1);
  s = await listState(page);
  expect(s.wantBot).toBe('0');
  expect(s.blurTop).toBe('blur(7px)'); // the blur follows the fade to the top…
  expect(s.blurBot).toBe('blur(0px)'); // …and leaves the end that was reached sharp
  await expect(page.getByTestId('inbox').locator('li', { hasText: 'Item 01' })).toBeVisible(); // still there, just scrolled

  // ── and back to the top: the bottom fade EASES back in ──
  const back = await sampleBottomFade(page, 'start');
  expect(back[0]).toBe(0);
  expect(back.at(-1)).toBe(1);
  expect(back.some((v) => v > 0.05 && v < 0.95)).toBe(true);
  expect(back.every((v, i) => i === 0 || v >= back[i - 1]! - 1e-6)).toBe(true); // only ever up

  // ── half the height: half the rows ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT / 2 });
  await expect.poll(async () => (await listState(page)).whole).toBe(5);
  expect((await listState(page)).barWidth).toBe(0);

  // ── a very short window: never fewer than 3 ──
  await page.setViewportSize({ width: 1280, height: 200 });
  await expect.poll(async () => (await listState(page)).whole).toBe(3);

  // ── and back to maximised ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT });
  await expect.poll(async () => (await listState(page)).whole).toBe(10);
});

test('a short Unassigned list is not clamped and has no fade', async ({ page }) => {
  await register(page);
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: ['One', 'Two'].map((title, i) => cmd('node.create', { id: randomUUID(), node_type: 'activity', title, sort_order: `a${i}` })),
    },
  });
  expect(seed.ok()).toBeTruthy();
  await goto(page, 'tasks');
  await expect.poll(async () => (await listState(page)).rows, { timeout: 30_000 }).toBe(2);
  const s = await listState(page);
  expect(s.whole).toBe(2);
  expect(s.scroll).toBe(s.client); // nothing to scroll
  expect(s.edgeTop).toBe(0);
  expect(s.edgeBot).toBe(0);
  expect(s.blurTop).toBe('blur(0px)');
  expect(s.blurBot).toBe('blur(0px)');
});

test('My Day › Available now is limited, scrolls and fades the same way — and an open steps panel costs no row', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const tasks = Array.from({ length: 15 }, (_, i) => ({ id: randomUUID(), title: `Task ${String(i + 1).padStart(2, '0')}` }));
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        ...tasks.map((t, i) => cmd('node.create', { id: t.id, node_type: 'task', title: t.title, sort_order: `b${String.fromCharCode(97 + i)}`, parent_id: ids.p, estimate_minutes: 30 })),
        // My Day shows a task's steps toggle once it has a step
        cmd('step.add', { id: randomUUID(), task_id: tasks[1]!.id, title: 'First step', sort_order: 'a0' }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await goto(page, 'myday');
  await expect.poll(async () => (await listState(page, 'worklist')).rows, { timeout: 30_000 }).toBe(15);

  // ── maximised: 10 whole rows, no bar, a fade and blur below only ──
  await expect.poll(async () => (await listState(page, 'worklist')).whole).toBe(10);
  let s = await listState(page, 'worklist');
  expect(s.scroll).toBeGreaterThan(s.client);
  expect(s.barWidth).toBe(0);
  await expect.poll(async () => (await listState(page, 'worklist')).edgeBot).toBe(1);
  s = await listState(page, 'worklist');
  expect(s.edgeTop).toBe(0);
  await expect.poll(async () => (await listState(page, 'worklist')).blurBot).toBe('blur(7px)');
  await expect.poll(async () => (await listState(page, 'worklist')).blurTop).toBe('blur(0px)');
  expect(s.cardMask).toBe('none'); // the card keeps its border; only the rows fade
  expect(s.cardBorder).toBe('1px');

  // ── an open steps panel belongs to its task: it does not take a task's place ──
  const before = s.client;
  await page.getByTestId(`steps-toggle-${tasks[1]!.id}`).click();
  await expect(page.getByTestId(`substeps-${tasks[1]!.id}`)).toBeVisible();
  await expect.poll(async () => (await listState(page, 'worklist')).client).toBeGreaterThan(before); // the window grew to keep 10
  s = await listState(page, 'worklist');
  expect(s.whole).toBe(10);
  await page.getByTestId(`steps-toggle-${tasks[1]!.id}`).click();
  await expect.poll(async () => (await listState(page, 'worklist')).client).toBe(before);

  // ── half the height: half the rows; a very short window: never under 3 ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT / 2 });
  await expect.poll(async () => (await listState(page, 'worklist')).whole).toBe(5);
  await page.setViewportSize({ width: 1280, height: 200 });
  await expect.poll(async () => (await listState(page, 'worklist')).whole).toBe(3);
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT });
  await expect.poll(async () => (await listState(page, 'worklist')).whole).toBe(10);

  // ── scrolled to the end: the fade eases from the bottom to the top ──
  // (scroll again on every poll: right after a resize the rows can still be settling, and a
  // single early scroll would be left short of the end)
  await expect.poll(async () => {
    await page.getByTestId('worklist').evaluate((ul) => { ul.scrollTop = ul.scrollHeight; });
    return (await listState(page, 'worklist')).edgeBot;
  }).toBe(0);
  await expect.poll(async () => (await listState(page, 'worklist')).edgeTop).toBe(1);
  // the blur is read from the computed style, which is still easing for 240ms after the edge flips
  await expect.poll(async () => (await listState(page, 'worklist')).blurBot).toBe('blur(0px)');
  await expect.poll(async () => (await listState(page, 'worklist')).blurTop).toBe('blur(7px)');
  await expect(page.getByTestId('worklist').locator('li', { hasText: 'Task 15' })).toBeVisible();
});
