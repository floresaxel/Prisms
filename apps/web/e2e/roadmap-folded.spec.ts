/**
 * Plan › Roadmap › Flow › Structured on a roadmap well under way, in a real browser: what is
 * finished is folded into ticks and thin rows, cards linked alike share a tray, and no line runs
 * behind a card, folded or not. Unfolding glides and is remembered. The rules themselves are unit
 * tested (test/roadmap-board.test.ts); this proves what is drawn. Requires the live stack.
 */
import { expect, test, type Page } from '@playwright/test';

import { openLaunchRoadmap } from './util/launch-roadmap';

/** Every line drawn on the board that passes behind a card it neither leaves nor reaches. */
const behind = (page: Page) =>
  page.evaluate(() => {
    const cards = [...document.querySelectorAll<HTMLElement>('.px-rf-card')].map((el) => ({ id: el.dataset['trace']!, r: el.getBoundingClientRect() }));
    const wrong: string[] = [];
    for (const g of document.querySelectorAll<SVGGElement>('g[data-testid^="rf-link-"], g[data-testid^="rf-deliver-"]')) {
      const name = g.dataset['testid']!;
      const line = g.querySelector('path')!;
      const m = line.getScreenCTM()!;
      const total = line.getTotalLength();
      const hit = new Set<string>();
      for (let s = 0; s <= total; s += 4) {
        const p = line.getPointAtLength(s).matrixTransform(m);
        for (const c of cards) if (!name.includes(c.id) && p.x > c.r.left + 2 && p.x < c.r.right - 2 && p.y > c.r.top + 2 && p.y < c.r.bottom - 2) hit.add(c.id);
      }
      for (const id of hit) wrong.push(`${name} behind ${id}`);
    }
    return wrong;
  });

test('Plan › Roadmap › Flow folds what is finished, and keeps its lines clear of the cards', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const { id, flow } = await openLaunchRoadmap(page);
  const card = (title: string) => flow.getByTestId(`rf-card-${id[title]}`);
  const board = flow.getByTestId('rf-board');
  const fold = flow.getByTestId('rf-fold');

  // --- folded to begin with: nine ticks, three thin rows, and the rest at full size ---
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(fold).toContainText('Phases 1–7');
  await expect(fold).toContainText('9 done');
  await expect(flow.locator('.px-rf-card[data-tick]')).toHaveCount(9);
  await expect(flow.locator('.px-rf-cap--thin')).toHaveCount(3);
  await expect(flow.locator('.px-rf-step-h').first()).toContainText('Phase 8');
  await expect(flow.getByTestId(`rf-tray-${id['Roadmaps tab']}`)).toBeVisible();
  // the whole of it fits the window's width: the last project stands clear of the outcomes
  const last = (await card('Launch').boundingBox())!;
  const cap = (await flow.getByTestId('rf-cap-o-F').boundingBox())!;
  expect(last.x + last.width).toBeLessThan(cap.x);
  expect(await behind(page)).toEqual([]);

  // --- a tick is still its project ---
  await card('Core engine').locator('.px-rf-body').click();
  await expect(flow.getByTestId('rf-p-title')).toHaveValue('Core engine');
  await page.keyboard.press('Escape');

  // --- a card opened on its tray pushes only what is under it, and moves nothing sideways ---
  const at = async (title: string) => {
    const [b, c] = [(await board.boundingBox())!, (await card(title).boundingBox())!];
    return { x: c.x - b.x, y: c.y - b.y };
  };
  const [beside, below] = [await at('Tasks tab'), await at('Accounts')];
  await flow.getByTestId(`rf-open-${id['Roadmaps tab']}`).click();
  await expect.poll(async () => (await at('Accounts')).y - below.y).toBeGreaterThan(50);
  expect((await at('Accounts')).x).toBeCloseTo(below.x, 0);
  expect((await at('Tasks tab')).x).toBeCloseTo(beside.x, 0);
  expect((await at('Tasks tab')).y).toBeCloseTo(beside.y, 0);
  await flow.getByTestId(`rf-open-${id['Roadmaps tab']}`).click();
  await expect.poll(async () => Math.abs((await at('Accounts')).y - below.y)).toBeLessThan(1);

  // --- a link the long way round already says: only when its project is pointed at ---
  const said = flow.getByTestId(`rf-link-${id['Web redesign']}>${id['Tasks tab']}`);
  await expect(said).toHaveCount(0);
  await card('Tasks tab').hover();
  await expect(said).toHaveAttribute('data-implied', 'true');
  await page.getByTestId('rm-views').hover({ position: { x: 4, y: 300 } });
  await expect(said).toHaveCount(0);

  // --- unfolded, every project is a card again, and it stays that way ---
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await expect(flow.locator('.px-rf-card[data-tick]')).toHaveCount(0);
  await expect(board).not.toHaveClass(/px-rf-board--folding/);
  await expect.poll(async () => (await card('Concept').boundingBox())!.width).toBeGreaterThan(100);
  await expect(flow.locator('.px-rf-step-h').first()).toContainText('Phase 1');
  await expect(flow.getByTestId(`rf-link-${id['Concept']}>${id['Architecture']}`)).toBeAttached();
  expect(await behind(page)).toEqual([]);
  await page.reload();
  await expect(card('Concept')).toBeVisible({ timeout: 30_000 });
  await expect(flow.locator('.px-rf-card[data-tick]')).toHaveCount(0);
  await flow.getByTestId('rf-fold').click();
  await expect(flow.locator('.px-rf-card[data-tick]')).toHaveCount(9);
});
