/**
 * Tasks › Unassigned is a height-limited list: it shows 12 rows in a maximised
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

/** What the list shows right now: whole rows in view, scroll metrics, the fade lengths. */
const listState = (page: Page) =>
  page.getByTestId('inbox').evaluate((ul) => {
    const box = ul.getBoundingClientRect();
    const rows = Array.from(ul.children) as HTMLElement[];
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
      // the fade lengths live on the card; its two strips blur the fading edges
      fadeTop: card.style.getPropertyValue('--px-fade-top'),
      fadeBot: card.style.getPropertyValue('--px-fade-bot'),
      listMask: getComputedStyle(ul).maskImage,
      cardMask: getComputedStyle(card).maskImage,
      cardBorder: getComputedStyle(card).borderTopWidth,
      blurTop: { height: getComputedStyle(card, '::before').height, filter: getComputedStyle(card, '::before').backdropFilter },
      blurBot: { height: getComputedStyle(card, '::after').height, filter: getComputedStyle(card, '::after').backdropFilter },
    };
  });

test('Unassigned shows 12 rows maximised, fewer as the window shrinks, with a fade and no scroll bar', async ({ page }) => {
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

  // ── maximised: 12 whole rows, the rest scrolled, no bar, a fade below only ──
  await expect.poll(async () => (await listState(page)).whole).toBe(12);
  let s = await listState(page);
  expect(s.scroll).toBeGreaterThan(s.client);
  expect(s.barWidth).toBe(0);
  expect(s.fadeTop).toBe('0px');
  expect(s.fadeBot).not.toBe('0px');
  expect(s.listMask).toContain('linear-gradient');
  // the fading bottom edge is blurred too; the top edge, nothing behind it, is not
  expect(s.blurBot.filter).toContain('blur');
  expect(parseFloat(s.blurBot.height)).toBeGreaterThan(40);
  expect(s.blurTop.height).toBe('0px');
  // the card is the bubble: it keeps its border and is not itself masked
  expect(s.cardMask).toBe('none');
  expect(s.cardBorder).toBe('1px');

  // ── scrolled to the end: the fade moves to the top, the bottom stays crisp ──
  await page.getByTestId('inbox').evaluate((ul) => { ul.scrollTop = ul.scrollHeight; });
  await expect.poll(async () => (await listState(page)).fadeBot).toBe('0px');
  s = await listState(page);
  expect(s.fadeTop).not.toBe('0px');
  expect(parseFloat(s.blurTop.height)).toBeGreaterThan(40); // the blur follows the fade to the top…
  expect(s.blurBot.height).toBe('0px'); // …and leaves the end that was reached sharp
  await expect(page.getByTestId('inbox').locator('li', { hasText: 'Item 01' })).toBeVisible(); // still there, just scrolled
  await page.getByTestId('inbox').evaluate((ul) => { ul.scrollTop = 0; });

  // ── half the height: half the rows ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT / 2 });
  await expect.poll(async () => (await listState(page)).whole).toBe(6);
  expect((await listState(page)).barWidth).toBe(0);

  // ── a very short window: never fewer than 3 ──
  await page.setViewportSize({ width: 1280, height: 200 });
  await expect.poll(async () => (await listState(page)).whole).toBe(3);

  // ── and back to maximised ──
  await page.setViewportSize({ width: 1280, height: MAXIMISED_HEIGHT });
  await expect.poll(async () => (await listState(page)).whole).toBe(12);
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
  expect(s.fadeTop).toBe('0px');
  expect(s.fadeBot).toBe('0px');
});
