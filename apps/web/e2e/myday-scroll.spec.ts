/**
 * My Day fits the window: only its lists scroll, each inside its own side, with no scroll bar.
 * The end with more behind it fades out, easing as it is left and reached, and what is around
 * the list (the door, the bar a new task is typed in) stays where it is.
 *
 * Needs the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openOnAllAvailable } from './util/myday';
import { goto } from './util/nav';
import { settled } from './util/tasks';

test.use({ viewport: { width: 1280, height: 860 } });
test.beforeEach(({ page }) => openOnAllAvailable(page));

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1,
});

const listState = (page: Page) =>
  page.getByTestId('worklist').evaluate((ul) => {
    const box = ul.parentElement as HTMLElement; // what scrolls
    const host = box.parentElement as HTMLElement;
    const edge = (name: string) => parseFloat(getComputedStyle(host).getPropertyValue(name));
    return { client: box.clientHeight, scroll: box.scrollHeight, bar: box.offsetWidth - box.clientWidth, top: edge('--px-edge-top'), bot: edge('--px-edge-bot') };
  });
/** The bottom fade on every frame while the list is scrolled to one end. */
const sampleFade = (page: Page, to: 'end' | 'start') =>
  page.getByTestId('worklist').evaluate(
    (ul, to) =>
      new Promise<number[]>((resolve) => {
        const box = ul.parentElement as HTMLElement;
        const host = box.parentElement as HTMLElement;
        const seen: number[] = [];
        const read = () => seen.push(parseFloat(getComputedStyle(host).getPropertyValue('--px-edge-bot')));
        read();
        box.scrollTop = to === 'end' ? box.scrollHeight : 0;
        const start = performance.now();
        const tick = () => {
          read();
          if (performance.now() - start < 600) requestAnimationFrame(tick);
          else resolve(seen);
        };
        requestAnimationFrame(tick);
      }),
    to,
  );

test('only the list scrolls, its ends fade, and the page always fits the window', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Scroll User');
  await page.getByTestId('email').fill(`e2e-inbox-scroll-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID() };
  const tasks = Array.from({ length: 25 }, (_, i) => ({ id: randomUUID(), title: `Task ${String(i + 1).padStart(2, '0')}` }));
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        ...tasks.map((t, i) => cmd('node.create', { id: t.id, node_type: 'task', title: t.title, sort_order: `b${String.fromCharCode(97 + i)}`, parent_id: ids.p, estimate_minutes: 30 })),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();
  await goto(page, 'myday');
  await expect(page.getByTestId('worklist').locator('li.px-trow')).toHaveCount(25, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await settled(page);

  const s = await listState(page);
  expect(s.scroll).toBeGreaterThan(s.client + 100);
  expect(s.bar).toBe(0);
  expect([s.top, s.bot]).toEqual([0, 1]);
  const foot = (await page.getByTestId('day-now').boundingBox())!;

  // ── to the end and back: the fade eases, it does not snap ──
  const out = await sampleFade(page, 'end');
  expect(out[0]).toBe(1);
  expect(out.at(-1)).toBe(0);
  expect(out.some((v) => v > 0.05 && v < 0.95)).toBe(true); // seen part-way
  expect((await listState(page)).top).toBe(1);
  await expect(page.getByTestId('worklist').locator('li.px-trow').last()).toBeInViewport();
  expect((await sampleFade(page, 'start')).at(-1)).toBe(1);
  expect(await page.getByTestId('day-now').boundingBox()).toEqual(foot); // nothing around it moved

  // ── a task opened in it scrolls with the rest: the list keeps its size ──
  await page.locator('[data-testid^="title-"]').nth(2).click();
  await expect(page.locator('[data-testid^="task-open-"]')).toBeVisible();
  await settled(page);
  expect((await listState(page)).client).toBe(s.client);

  // ── whatever the window, the page itself has nothing to scroll ──
  for (const height of [860, 640, 520]) {
    await page.setViewportSize({ width: 1280, height });
    await expect.poll(() => page.locator('.px-content').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    expect((await listState(page)).client).toBeGreaterThanOrEqual(120); // three rows, at the least
  }
});
