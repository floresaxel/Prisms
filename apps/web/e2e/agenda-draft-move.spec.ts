/**
 * Agenda: a new item still being named (the create card open beside it) can be
 * dragged — to another time and to another day — keeping its length and what
 * was typed; its bottom edge changes how long it is; the card follows it, and
 * saving makes it where (and as long as) it was left.
 * Requires the live stack.
 */
import { expect, test, type Page } from '@playwright/test';

import { dayBody, showNextWeek } from './util/agenda';
import { goto } from './util/nav';

/** Bring `hour` near the top of every calendar scroller. */
async function showHour(page: Page, hour: number, hourPx: number): Promise<void> {
  await page.evaluate(
    ([h, px]) => {
      for (const el of document.querySelectorAll<HTMLElement>('.px-cal-scroll')) el.scrollTop = Math.max(0, h * px - 20);
    },
    [hour, hourPx] as const,
  );
}

test('agenda: a draft being named can be dragged to another time and day', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Draft Move');
  await page.getByTestId('email').fill(`e2e-draft-move-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  await goto(page, 'agenda');
  const week = await showNextWeek(page, 'America/New_York');
  const hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));
  // 9:00 well below the top: the drags below stay out of the edge zone that scrolls the hours
  await showHour(page, 6, hourPx);

  // a one-hour draft at 11:00 on Tuesday, given a title
  const tue = dayBody(page, week[1]!);
  await tue.click({ position: { x: 12, y: 11 * hourPx + 2 } });
  const draft = page.getByTestId('slot-draft');
  const card = page.getByTestId('timeblock-create-card');
  await expect(card).toBeVisible();
  await expect(draft).toHaveAttribute('data-start-min', String(11 * 60));
  await page.getByTestId('slot-draft-title').fill('Moved Draft');

  // drag it up two hours: same day, same length, the card still open, filled, and gone with it
  const box = (await draft.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + 10;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - hourPx, { steps: 6 });
  await page.mouse.move(x, y - 2 * hourPx, { steps: 6 });
  await page.mouse.up();
  await expect(draft).toHaveAttribute('data-start-min', String(9 * 60));
  await expect(draft).toHaveAttribute('data-end-min', String(10 * 60));
  await expect(tue.getByTestId('slot-draft')).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect(page.getByTestId('slot-draft-title')).toHaveValue('Moved Draft');
  // the card sits level with the draft's new top, kept inside the window (8px margin) —
  // on a short window it stays clamped to the bottom, so compare with where it should be
  await expect
    .poll(async () => {
      const c = (await card.boundingBox())!;
      const top = (await draft.boundingBox())!.y;
      const vh = page.viewportSize()!.height;
      return Math.abs(c.y - Math.max(8, Math.min(top, vh - 8 - c.height)));
    })
    .toBeLessThan(2);

  // then across to Wednesday, at the same time
  const wed = dayBody(page, week[2]!);
  const box2 = (await draft.boundingBox())!;
  const wedBox = (await wed.boundingBox())!;
  const y2 = box2.y + 10;
  await page.mouse.move(box2.x + box2.width / 2, y2);
  await page.mouse.down();
  await page.mouse.move(wedBox.x + wedBox.width / 2, y2, { steps: 8 });
  await page.mouse.up();
  await expect(wed.getByTestId('slot-draft')).toHaveCount(1);
  await expect(tue.getByTestId('slot-draft')).toHaveCount(0);
  await expect(draft).toHaveAttribute('data-start-min', String(9 * 60));
  await expect(card).toBeVisible();
  await expect(page.getByTestId('slot-draft-title')).toHaveValue('Moved Draft');

  // its bottom edge stretches it an hour: 9:00–11:00, the card still open and filled
  const grip = page.getByTestId('slot-draft-resize');
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + hourPx, { steps: 6 });
  await page.mouse.up();
  await expect(draft).toHaveAttribute('data-start-min', String(9 * 60));
  await expect(draft).toHaveAttribute('data-end-min', String(11 * 60));
  await expect(card).toBeVisible();
  await expect(page.getByTestId('slot-draft-title')).toHaveValue('Moved Draft');

  // saved where it was left: Wednesday 9:00, two hours long
  await page.getByTestId('slot-draft-title').press('Enter');
  await expect(draft).toHaveCount(0);
  const made = wed.locator('.px-cal-block', { hasText: 'Moved Draft' });
  await expect(made).toHaveCount(1, { timeout: 30_000 });
  await expect(made).toHaveAttribute('data-duration-min', '120');
  await expect(tue.locator('.px-cal-block', { hasText: 'Moved Draft' })).toHaveCount(0);
});

test('agenda: holding a new item, or a block’s bottom edge, at the foot of the hours scrolls them', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Draft Scroll');
  await page.getByTestId('email').fill(`e2e-draft-scroll-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  await goto(page, 'agenda');
  const week = await showNextWeek(page, 'America/New_York');
  const hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));
  await showHour(page, 6, hourPx);
  const tue = dayBody(page, week[1]!);
  // the hours' visible box (the scroller holding Tuesday) and how far it is scrolled
  const scroller = tue.locator('xpath=ancestor::*[contains(concat(" ", @class, " "), " px-cal-scroll ")][1]');
  const box0 = (await scroller.boundingBox())!;
  // what of it is on screen: on a short window the hours run past its foot
  const view = { y: box0.y, height: Math.min(box0.height, page.viewportSize()!.height - box0.y) };
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  const room = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

  const holdAtFoot = async (x: number, y: number) => {
    const before = await scrollTop();
    const want = Math.min(2 * hourPx, (await room()) - 1);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, view.y + view.height - 6, { steps: 10 });
    await expect.poll(scrollTop).toBeGreaterThan(before + want);
    await page.mouse.up();
    return before;
  };

  // 1. a placed block (made at 7:00 for an hour): its bottom edge dragged down and held at the foot
  await tue.click({ position: { x: 12, y: 7 * hourPx + 2 } });
  await page.getByTestId('slot-draft-title').fill('Stretched Block');
  await page.getByTestId('slot-draft-title').press('Enter');
  const made = tue.locator('.px-cal-block', { hasText: 'Stretched Block' });
  await expect(made).toHaveCount(1, { timeout: 30_000 });
  const g = (await made.locator('[data-testid^="resize-"]').boundingBox())!;
  await holdAtFoot(g.x + g.width / 2, g.y + g.height / 2);
  // longer than the distance to the foot of the view alone could make it
  const reach = ((view.y + view.height - g.y) / hourPx) * 60 + 60;
  await expect.poll(async () => Number(await made.getAttribute('data-duration-min')), { timeout: 30_000 }).toBeGreaterThan(reach);

  // 2. a new item at 7:00 on Wednesday, carried down to the foot of the hours and held there
  await showHour(page, 6, hourPx);
  const wed = dayBody(page, week[2]!);
  await wed.click({ position: { x: 12, y: 7 * hourPx + 2 } });
  const draft = page.getByTestId('slot-draft');
  await expect(page.getByTestId('timeblock-create-card')).toBeVisible();
  await page.getByTestId('slot-draft-title').fill('Scrolled Draft');
  const box = (await draft.boundingBox())!;
  const before = await holdAtFoot(box.x + box.width / 2, box.y + 8);
  const lastShown = ((before + view.height) / hourPx) * 60; // the minute at the foot of the view before it scrolled
  expect(Number(await draft.getAttribute('data-start-min'))).toBeGreaterThan(lastShown - 60);
  await expect(page.getByTestId('slot-draft-title')).toHaveValue('Scrolled Draft');
  await expect(page.getByTestId('timeblock-create-card')).toBeVisible();
});