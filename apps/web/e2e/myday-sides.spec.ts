/**
 * My Day's two folding sides: both folded at first, each opens by sliding, takes its room from
 * the itinerary, and is remembered. What a side holds keeps its own width all the way, so
 * nothing in it wraps anew while it moves. Sampled on every animation frame.
 *
 * Needs the live stack (see playwright.config.ts).
 */
import { expect, test, type Page } from '@playwright/test';

import { registerFast } from './util/auth';
import { goto } from './util/nav';
import { settled } from './util/tasks';

interface Frame {
  side: number;
  inner: number;
  next: number;
}
/** How wide the side, what it holds and the itinerary are, on every frame from NOW (not awaited) until it has moved and come to rest. */
function sample(page: Page, side: 'agenda' | 'could'): () => Promise<Frame[]> {
  const run = page.evaluate(
    (side) =>
      new Promise<Frame[]>((resolve) => {
        const pane = document.querySelector(`[data-testid="day-${side}"]`)!;
        const wide = (el: Element) => el.getBoundingClientRect().width;
        const out: Frame[] = [];
        const t0 = performance.now();
        let still = 0;
        const tick = () => {
          out.push({ side: wide(pane), inner: wide(pane.querySelector('.px-dy-pane-in')!), next: wide(document.querySelector('.px-dy-mid')!) });
          const [was, now] = [out.at(-2)?.side, out.at(-1)!.side];
          still = was === now ? still + 1 : 0;
          const rested = now !== out[0]!.side && still >= 10;
          if (!rested && performance.now() - t0 < 10_000) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }),
    side,
  );
  return () => run;
}

const agenda = (page: Page) => page.getByTestId('day-agenda');
const could = (page: Page) => page.getByTestId('day-could');
const folded = async (page: Page, sides: { agenda: boolean; could: boolean }) => {
  await expect(page.getByTestId('day-agenda-fold')).toBeVisible({ visible: !sides.agenda });
  await expect(page.getByTestId('day-could-fold')).toBeVisible({ visible: !sides.could });
};

test('the sides slide open and shut, from their strips and the keyboard, and are remembered', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 860 });
  await registerFast(page, 'sides');
  await settled(page);
  await folded(page, { agenda: true, could: true });

  const opening = sample(page, 'agenda');
  await page.getByTestId('day-agenda-open').click();
  const seen = await opening();
  const [first, last] = [seen[0]!, seen.at(-1)!];
  expect([first.side, last.side].map(Math.round)).toEqual([46, 364]);
  expect(seen.some((f) => f.side > 60 && f.side < 350)).toBe(true); // through the widths between
  expect(new Set(seen.map((f) => Math.round(f.inner)))).toEqual(new Set([364])); // what it holds keeps its own
  expect(seen.every((f) => Math.abs(f.next + f.side - first.next - first.side) < 1.5)).toBe(true); // the room is the itinerary's
  await expect(page.getByTestId('day-agenda-fold')).toBeFocused(); // the strip went: the focus is on what folds it again

  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press('c');
  await folded(page, { agenda: false, could: false });
  await page.reload();
  await folded(page, { agenda: false, could: false });
  await settled(page);
  await page.keyboard.press('a');
  await folded(page, { agenda: true, could: false });
  await page.getByTestId('day-could-fold').click();
  await folded(page, { agenda: true, could: true });
  // what is folded takes no clicks and no focus
  await expect(page.getByTestId('myday-capture-title')).toBeHidden();
  await page.keyboard.press('n');
  await expect(page.getByTestId('myday-capture-title')).toBeFocused();
});

test('with no room for both, one folds as the other opens; a wider window has both back', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await registerFast(page, 'sides-tight');
  await folded(page, { agenda: true, could: true });
  await expect(page.getByTestId('day-agenda-open')).toBeVisible();
  await page.keyboard.press('a');
  await page.keyboard.press('c');
  await folded(page, { agenda: false, could: false });
  await page.setViewportSize({ width: 1280, height: 800 });
  await folded(page, { agenda: true, could: false }); // the one opened last stays
  await page.keyboard.press('a');
  await folded(page, { agenda: false, could: true });
  const room = await page.locator('.px-dy').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(room).toBeLessThanOrEqual(0);

  // on a phone's width they are bars that open downwards, and both can be open
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator('.px-dy')).toHaveAttribute('data-stacked', 'true');
  await expect.poll(() => page.locator('.px-dy').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const top = async (l: ReturnType<typeof agenda>) => (await l.boundingBox())!.y;
  expect(await top(agenda(page))).toBeLessThan(await top(page.getByTestId('day-next')));
  expect(await top(page.getByTestId('day-next'))).toBeLessThan(await top(could(page)));
});

test('Open Agenda opens the Agenda on the next 4 days', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 860 });
  await registerFast(page, 'sides-next4');
  await settled(page);
  await page.getByTestId('day-agenda-open').click();
  await page.getByTestId('day-open-agenda').click();
  await expect(page.getByTestId('view-4day')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await goto(page, 'myday');
  await expect(page.getByTestId('day-agenda-fold')).toBeVisible();
});
