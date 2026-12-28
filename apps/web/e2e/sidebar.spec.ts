/**
 * The sidebar's own controls, with a real pointer.
 *
 * The unit tests own the state machine; what only a browser can show is that
 * the peek is driven by an actual cursor resting on the rail — that it does NOT
 * open under a pointer merely passing through, that it opens once the delay is
 * up, that it shuts again the moment the pointer goes elsewhere, and that
 * pressing a tab on the shut rail goes there without opening it. Focus is
 * checked as the keyboard's way in — past the brand mark, which is deliberately
 * the one thing that does not peek — and the pin as the escape from all of it,
 * across a reload too.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { expect, test, type Locator } from '@playwright/test';

/** Comfortably inside the page, far from the sidebar. */
const AWAY = { x: 900, y: 400 };
/** The middle of the rail's icons, and the strip between them and its border (`RAIL_EDGE_X` 40 to 52px). */
const ICON_X = 26;
const EDGE_X = 46;
/**
 * How long the pointer must rest before the rail opens (`Layout.tsx`): on a tab, and
 * on the strip off the tabs. Timed from inside the page — when the pointer arrived
 * and when the rail opened — never by waiting a fraction of it out here, which raced
 * CI's latency and twice asserted the opposite of what it meant.
 */
const PEEK_DELAY_MS = 750;
const EDGE_DELAY_MS = 1300;

test('sidebar: collapses by unpinning, peeks on a resting pointer, and pins open', async ({ page }) => {
  const email = `e2e-sidebar-${Date.now()}@prisms.test`;
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Sidebar User');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  const sidebar = page.locator('.px-sidebar');
  const pin = page.getByTestId('sidebar-pin');

  // --- the pin is the only control, in the sidebar, not the topbar -------
  await expect(sidebar.getByTestId('sidebar-pin')).toBeVisible();
  await expect(page.locator('.px-topbar').getByTestId('sidebar-pin')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-toggle')).toHaveCount(0); // no chevron
  await expect(sidebar).toHaveAttribute('data-state', 'open');
  await expect(sidebar).toHaveAttribute('data-pinned', 'true'); // starts held open

  // --- unpinning collapses it: the rail keeps only the brand mark --------
  await pin.click();
  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(sidebar).toHaveAttribute('data-state', 'rail');
  await expect(pin).toHaveCount(0); // the mark takes over
  await expect(page.getByTestId('brand-expand')).toBeVisible();

  // --- it opens only for a pointer that rests on it, and takes itself back when
  //     the pointer leaves
  const width = () => sidebar.evaluate((el) => el.getBoundingClientRect().width);
  const restAt = async (x: number, spot: Locator) => {
    const box = (await spot.boundingBox())!;
    await sidebar.evaluate((el) => {
      const marks: { enter?: number; open?: number; width?: number } = {};
      (window as unknown as { __edge: typeof marks }).__edge = marks;
      el.addEventListener('mouseenter', () => {
        marks.enter ??= performance.now();
        // well past the 160ms glide, well short of the wait: the CSS look must still be shut
        setTimeout(() => (marks.width = el.getBoundingClientRect().width), 500);
      }, { once: true });
      new MutationObserver(() => {
        if ((el as HTMLElement).dataset.state === 'peek') marks.open ??= performance.now();
      }).observe(el, { attributes: true, attributeFilter: ['data-state'] });
    });
    await page.mouse.move(x, box.y + box.height / 2);
    await expect(sidebar).toHaveAttribute('data-state', 'peek', { timeout: 5000 });
    await expect(pin).toBeVisible();
    const edge = await page.evaluate(() => (window as unknown as { __edge: { enter: number; open: number; width: number } }).__edge);
    expect(edge.width).toBe(52);
    await expect.poll(width).toBe(211);
    await page.mouse.move(AWAY.x, AWAY.y);
    await expect(sidebar).toHaveAttribute('data-state', 'rail');
    await expect.poll(width).toBe(52); // folded all the way: back on it any sooner, it opens again at once
    return edge.open - edge.enter;
  };
  // short of the icons, between two groups of tabs: the long wait
  expect(await restAt(EDGE_X, sidebar.locator('.px-nav-group').nth(1))).toBeGreaterThanOrEqual(EDGE_DELAY_MS - 20);
  // on a tab, its icon or its row right up to the border: the short one
  for (const x of [ICON_X, EDGE_X]) {
    const onTab = await restAt(x, page.getByTestId('nav-agenda'));
    expect(onTab).toBeGreaterThanOrEqual(PEEK_DELAY_MS - 20);
    expect(onTab).toBeLessThan(EDGE_DELAY_MS);
  }

  // --- pressing a tab on the rail goes there, and the rail stays shut: under the
  //     press, through the page switch (which reports the pointer gone and back),
  //     and however long the pointer then rests on the tab
  await sidebar.evaluate((el) => {
    const seen = { widest: 0, opened: false };
    (window as unknown as { __press: typeof seen }).__press = seen;
    const look = () => {
      seen.widest = Math.max(seen.widest, el.getBoundingClientRect().width);
      seen.opened ||= (el as HTMLElement).dataset.state !== 'rail';
      requestAnimationFrame(look);
    };
    look();
  });
  for (const [key, route] of [['agenda', '/agenda'], ['habits', '/habits']] as const) {
    const box = (await page.getByTestId(`nav-${key}`).boundingBox())!;
    await page.mouse.move(ICON_X, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator(`#px-page[data-route="${route}"]`)).toBeVisible();
    await page.waitForTimeout(EDGE_DELAY_MS + 500); // longer than any wait there is
  }
  expect(await page.evaluate(() => (window as unknown as { __press: { widest: number; opened: boolean } }).__press)).toEqual({ widest: 52, opened: false });
  await page.mouse.move(AWAY.x, AWAY.y); // …and leaving makes it ready to open again (below)

  // --- the keyboard's way in ---------------------------------------------
  // A real Tab first: a focus only counts as a keyboard arrival while the
  // keyboard is actually driving, so the press is what arms it. Which element
  // that press lands on is not this test's business — it is tab order, and
  // asserting it made this spec fail the moment the shell grew a control — so
  // focus is then put where the assertion means it.
  await page.keyboard.press('Tab');
  await page.getByTestId('nav-agenda').focus();
  await expect(sidebar).toHaveAttribute('data-state', 'peek'); // at once, no pointer wait
  expect(await sidebar.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(sidebar).toHaveAttribute('data-state', 'rail');

  // --- the brand mark is the exception: focus must NOT open it -----------
  // It is the rail's explicit way open, so it does not also peek. If it did,
  // landing on it would open the sidebar, which swaps the button for a link —
  // unmounting the element holding focus and shutting the rail again under a
  // keyboard that had just arrived.
  await page.getByTestId('brand-expand').focus();
  await expect(sidebar).toHaveAttribute('data-state', 'rail');
  await expect(page.getByTestId('brand-expand')).toBeFocused(); // …still there to press

  // --- …and pressing it opens it -----------------------------------------
  // Pressed from the keyboard, where focus already is: the same onClick. Not
  // with a pointer here: one that rests on the rail peeks it, and a peek turns
  // the mark into the Home link. On a slow runner a real click could race that:
  // the button gone, and every retry re-hovering the rail until the test timed out.
  await page.keyboard.press('Enter');
  await expect(sidebar).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId('brand-home')).toBeVisible(); // now it means home
  await expect(sidebar).toHaveAttribute('data-pinned', 'true'); // expanding by hand pins
  await pin.click(); // back to the rail for the pin checks below
  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(sidebar).toHaveAttribute('data-state', 'rail');

  // --- pin the next peek open -------------------------------------------
  await sidebar.hover();
  await expect(sidebar).toHaveAttribute('data-state', 'peek', { timeout: 5000 });
  await pin.click();
  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(sidebar).toHaveAttribute('data-state', 'open'); // walking away no longer shuts it
  await expect(sidebar).toHaveAttribute('data-pinned', 'true');

  // --- the pin survives a reload, and unpinning still collapses ----------
  await page.reload();
  await expect(sidebar).toHaveAttribute('data-state', 'open');
  await page.getByTestId('sidebar-pin').click();
  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(sidebar).toHaveAttribute('data-state', 'rail');
  await page.reload();
  await expect(sidebar).toHaveAttribute('data-state', 'rail'); // …and that sticks too
});
