/**
 * Tasks › Unassigned (and every other ScrollRows list) is height-limited: room for
 * 10 two-line rows in a maximised window and proportionally fewer as the window
 * shrinks (never under 3) — a height, so one-line rows fit more than 10 and the
 * card keeps its size whatever rows are in it. It scrolls the rest with NO scroll
 * bar, and fades the edge that has more behind it — inside the card, which keeps
 * its own border.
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
    // Where WebGL is there (glass-edges.ts) the ends are glass, drawn on a canvas over the list,
    // instead of the CSS mask and blur strips; the canvas says how much of each end it draws.
    const glass = card.classList.contains('px-rows--glass');
    const cv = card.querySelector<HTMLCanvasElement>('canvas.px-rows-glass');
    const blurAmount = (pseudo: string) => parseFloat(getComputedStyle(card, pseudo).backdropFilter.replace(/[^\d.]/g, '')) / 7;
    return {
      rows: rows.length,
      glass,
      // how much of each end is drawn out of focus right now (0–1): the glass, or the CSS blur strip
      drawnTop: glass ? parseFloat(cv?.dataset.top ?? 'NaN') : blurAmount('::before'),
      drawnBot: glass ? parseFloat(cv?.dataset.bot ?? 'NaN') : blurAmount('::after'),
      glassLen: cv ? cv.getBoundingClientRect().height : 0,
      whole: whole.length,
      client: ul.clientHeight,
      scroll: ul.scrollHeight,
      // the height limit ScrollRows set: room for N two-line rows, whatever rows are there.
      // While the card animates its height the list is at `100%` instead: no limit yet (NaN),
      // so a poll for one waits the animation out rather than reading 100 px.
      maxH: (ul as HTMLElement).style.maxHeight.endsWith('px') ? parseFloat((ul as HTMLElement).style.maxHeight) : NaN,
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
        // the glass's own amount where the ends are glass, else the CSS fade's
        const cv = card.classList.contains('px-rows--glass') ? card.querySelector<HTMLCanvasElement>('canvas.px-rows-glass') : null;
        const read = () => (cv ? parseFloat(cv.dataset.bot ?? 'NaN') : parseFloat(getComputedStyle(card).getPropertyValue('--px-edge-bot')));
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

test('Unassigned has room for 10 two-line rows maximised, less as the window shrinks, with a fade and no scroll bar', async ({ page }) => {
  await register(page);
  const v = randomUUID();
  const items = Array.from({ length: 20 }, (_, i) => `Item ${String(i + 1).padStart(2, '0')}`);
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
  await expect.poll(async () => (await listState(page)).rows, { timeout: 30_000 }).toBe(20);

  // ── maximised: one-line rows, so MORE than 10 fit in the room for 10 two-line
  // ones; the card is exactly that tall, the rest scrolled, no bar, a fade below only ──
  await expect.poll(async () => (await listState(page)).whole).toBeGreaterThan(10);
  let s = await listState(page);
  const maxH = s.maxH;
  expect(s.client).toBe(maxH);
  expect(s.scroll).toBeGreaterThan(s.client);
  expect(s.barWidth).toBe(0);
  if (s.glass) {
    // glass ends: a canvas over the whole list, and no CSS mask or strips under it
    expect(s.listMask).toBe('none');
    expect(s.glassLen).toBe(s.client);
  } else {
    expect(s.listMask).toContain('linear-gradient');
    expect(parseFloat(s.stripHeight)).toBeGreaterThan(40); // a fade longer than a row
  }
  // the fade shows below (more there) and not above (the top is reached)…
  await expect.poll(async () => (await listState(page)).edgeBot).toBe(1);
  expect((await listState(page)).edgeTop).toBe(0);
  // …and the bottom edge is drawn out of focus with it; the top edge, nothing behind it, is not
  await expect.poll(async () => (await listState(page)).drawnBot).toBe(1);
  await expect.poll(async () => (await listState(page)).drawnTop).toBe(0);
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
  await expect.poll(async () => (await listState(page)).drawnTop).toBe(1); // the blur follows the fade to the top…
  expect((await listState(page)).drawnBot).toBe(0); // …and leaves the end that was reached sharp
  await expect(page.getByTestId('inbox').locator('li', { hasText: 'Item 01' })).toBeVisible(); // still there, just scrolled

  // ── and back to the top: the bottom fade EASES back in ──
  const back = await sampleBottomFade(page, 'start');
  expect(back[0]).toBe(0);
  expect(back.at(-1)).toBe(1);
  expect(back.some((v) => v > 0.05 && v < 0.95)).toBe(true);
  expect(back.every((v, i) => i === 0 || v >= back[i - 1]! - 1e-6)).toBe(true); // only ever up

  // ── half the height: half the room (5 two-line rows' worth) ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT / 2 });
  await expect.poll(async () => (await listState(page)).maxH).toBeCloseTo(maxH / 2, -0.5);
  expect((await listState(page)).client).toBe((await listState(page)).maxH);
  expect((await listState(page)).barWidth).toBe(0);

  // ── a very short window: never less than 3 rows' worth ──
  await page.setViewportSize({ width: 1280, height: 200 });
  await expect.poll(async () => (await listState(page)).maxH).toBeCloseTo((maxH * 3) / 10, -0.5);

  // ── and back to maximised ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT });
  await expect.poll(async () => (await listState(page)).maxH).toBe(maxH);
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
  expect(s.drawnTop).toBe(0);
  expect(s.drawnBot).toBe(0);
});

test('My Day › Available now is limited, scrolls and fades the same way — and keeps its size when a steps panel opens', async ({ page }) => {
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

  // ── maximised: room for 10 two-line rows, no bar, a fade and blur below only ──
  // ScrollRows fits in passes (a first limit, then one from the measured rows), and
  // My Day refits once the web fonts are in (they reflow the headers): take the
  // baseline only from the limit the list actually sits at, unchanged a beat later.
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(async () => {
      const st = await listState(page, 'worklist');
      if (!(st.maxH > 0 && st.client === st.maxH && st.whole >= 10)) return false;
      await page.waitForTimeout(250);
      return (await listState(page, 'worklist')).maxH === st.maxH;
    })
    .toBe(true);
  let s = await listState(page, 'worklist');
  const maxH = s.maxH;
  expect(s.client).toBe(maxH);
  expect(s.whole).toBeGreaterThanOrEqual(10);
  expect(s.scroll).toBeGreaterThan(s.client);
  expect(s.barWidth).toBe(0);
  await expect.poll(async () => (await listState(page, 'worklist')).edgeBot).toBe(1);
  s = await listState(page, 'worklist');
  expect(s.edgeTop).toBe(0);
  await expect.poll(async () => (await listState(page, 'worklist')).drawnBot).toBe(1);
  await expect.poll(async () => (await listState(page, 'worklist')).drawnTop).toBe(0);
  expect(s.cardMask).toBe('none'); // the card keeps its border; only the rows fade
  expect(s.cardBorder).toBe('1px');

  // ── an open steps panel scrolls with the rows: the card keeps its size ──
  await page.getByTestId(`steps-toggle-${tasks[1]!.id}`).click();
  await expect(page.getByTestId(`substeps-${tasks[1]!.id}`)).toBeVisible();
  // poll: a single read can land mid-resize; what matters is where it settles. Within a pixel:
  // the height is worked out from the window and can round either way (770 vs 771 on CI), while
  // a card that grew with the panel would be a whole steps panel taller.
  const near = (v: number) => Math.abs(v - maxH);
  await expect.poll(async () => near((await listState(page, 'worklist')).maxH)).toBeLessThanOrEqual(1);
  await expect.poll(async () => near((await listState(page, 'worklist')).client)).toBeLessThanOrEqual(1);
  await page.getByTestId(`steps-toggle-${tasks[1]!.id}`).click();
  await expect(page.getByTestId(`substeps-${tasks[1]!.id}`)).toHaveCount(0);
  await expect.poll(async () => near((await listState(page, 'worklist')).client)).toBeLessThanOrEqual(1);

  // ── maximised: fits inside the viewport with no outer page scroll ──
  const pageOverflow = () =>
    page.locator('.px-content').evaluate((el) => el.scrollHeight - el.clientHeight);
  await expect.poll(pageOverflow).toBeLessThanOrEqual(1);

  // ── half the height: shrinks to fit the viewport; a very short window: never under 3 rows' worth ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT / 2 });
  await expect.poll(async () => (await listState(page, 'worklist')).maxH).toBeLessThan(maxH - 100);
  const halfH = (await listState(page, 'worklist')).maxH;
  expect(halfH).toBeGreaterThanOrEqual(120);
  await page.setViewportSize({ width: 1280, height: 200 });
  await expect.poll(async () => (await listState(page, 'worklist')).maxH).toBeLessThan(halfH);
  await page.getByTestId('worklist').evaluate((ul) => { ul.scrollTop = 0; });
  await expect.poll(async () => (await listState(page, 'worklist')).whole).toBeGreaterThanOrEqual(3);
  const minH = (await listState(page, 'worklist')).maxH;
  expect(minH).toBeLessThanOrEqual(halfH);
  expect(minH).toBeGreaterThanOrEqual(120);
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT });
  // back to the same size, within the same rounding pixel as above
  await expect.poll(async () => near((await listState(page, 'worklist')).maxH)).toBeLessThanOrEqual(1);

  // ── scrolled to the end: the fade eases from the bottom to the top ──
  // (scroll again on every poll: right after a resize the rows can still be settling, and a
  // single early scroll would be left short of the end)
  await expect.poll(async () => {
    await page.getByTestId('worklist').evaluate((ul) => { ul.scrollTop = ul.scrollHeight; });
    return (await listState(page, 'worklist')).edgeBot;
  }).toBe(0);
  await expect.poll(async () => (await listState(page, 'worklist')).edgeTop).toBe(1);
  // the blur is read from the computed style, which is still easing for 240ms after the edge flips
  await expect.poll(async () => (await listState(page, 'worklist')).drawnBot).toBe(0);
  await expect.poll(async () => (await listState(page, 'worklist')).drawnTop).toBe(1);
  await expect(page.getByTestId('worklist').locator('li', { hasText: 'Task 15' })).toBeVisible();
});

test('every Tasks list scrolls and fades the same way, one size whatever its rows: a project group, Available, a fold', async ({ page }) => {
  await register(page);
  const ids = { v: randomUUID(), r: randomUUID(), big: randomUUID(), small: randomUUID() };
  // a few titles long enough to wrap onto several lines: fewer rows fit, the card is no taller
  const long = 'Write up every decision from the planning week, with the reasons behind each one and who agreed to it, so that nobody has to ask again and again later on';
  const tasks = Array.from({ length: 15 }, (_, i) => ({ id: randomUUID(), title: i % 5 === 1 ? `${long} (${i + 1})` : `Task ${String(i + 1).padStart(2, '0')}` }));
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.big, node_type: 'project', title: 'Big project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.small, node_type: 'project', title: 'Small project', sort_order: 'a1', parent_id: ids.r }),
        ...tasks.map((t, i) => cmd('node.create', { id: t.id, node_type: 'task', title: t.title, sort_order: `b${String.fromCharCode(97 + i)}`, parent_id: ids.big, estimate_minutes: 30 })),
        cmd('node.create', { id: randomUUID(), node_type: 'task', title: 'Only task', sort_order: 'a0', parent_id: ids.small, estimate_minutes: 30 }),
        // and Unassigned, whose one-line rows are shorter still
        ...Array.from({ length: 20 }, (_, i) => cmd('node.create', { id: randomUUID(), node_type: 'activity', title: `Item ${i + 1}`, sort_order: `c${String.fromCharCode(97 + i)}` })),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await goto(page, 'tasks');
  const big = `project-group-${ids.big}`;
  const small = `project-group-${ids.small}`;

  // ── By project: the big group is limited, fades below, no bar; the one-task group has no fade ──
  await expect.poll(async () => (await listState(page, big)).rows, { timeout: 30_000 }).toBe(15);
  await expect.poll(async () => (await listState(page, 'inbox')).rows).toBe(20);
  let s = await listState(page, big);
  const maxH = s.maxH;
  expect(maxH).toBeGreaterThan(0);
  expect(s.client).toBe(maxH);
  expect(s.whole).toBeLessThan(10); // its wrapping rows take more than two lines' room
  // Unassigned's rows are all one line, so more than 10 fit in its room for 10 two-line ones
  const inbox = await listState(page, 'inbox');
  expect(inbox.client).toBe(inbox.maxH);
  expect(inbox.whole).toBeGreaterThan(10);
  expect(s.scroll).toBeGreaterThan(s.client);
  expect(s.barWidth).toBe(0);
  await expect.poll(async () => (await listState(page, big)).edgeBot).toBe(1);
  expect((await listState(page, big)).edgeTop).toBe(0);
  await expect.poll(async () => (await listState(page, big)).drawnBot).toBe(1);
  const one = await listState(page, small);
  expect(one.scroll).toBe(one.client);
  expect(one.edgeTop).toBe(0);
  expect(one.edgeBot).toBe(0);
  expect(one.drawnBot).toBe(0);

  // ── folding hides the group; unfolding brings it back still limited ──
  await page.getByTestId(`project-toggle-${ids.big}`).click();
  await expect(page.getByTestId(big)).toBeHidden();
  await page.getByTestId(`project-toggle-${ids.big}`).click();
  await expect(page.getByTestId(big)).toBeVisible();
  await expect.poll(async () => (await listState(page, big)).client).toBe(maxH);

  // ── half the height: half the room ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT / 2 });
  await expect.poll(async () => (await listState(page, big)).maxH).toBeCloseTo(maxH / 2, -0.5);
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT });
  await expect.poll(async () => (await listState(page, big)).maxH).toBe(maxH);

  // ── By status › Available: the same room ──
  await page.getByTestId('tasks-tab-bystatus').click();
  await expect.poll(async () => (await listState(page, 'status-available')).client, { timeout: 30_000 }).toBe(maxH);
  s = await listState(page, 'status-available');
  expect(s.barWidth).toBe(0);
  await expect.poll(async () => (await listState(page, 'status-available')).drawnBot).toBe(1);
  expect((await listState(page, 'status-available')).drawnTop).toBe(0);
});
