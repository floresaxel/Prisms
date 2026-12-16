/**
 * Plan › Roadmap › Flow against the live stack: build a roadmap's outcomes, say
 * what each project delivers and what has to come first, switch a link to start
 * together, and lay it out by hand in Free flow — then reload and find every
 * edit still there, because each one went out as a real command:
 *
 *   outcomes          → the roadmap node's attributes (node.set_attributes)
 *   what a project
 *   delivers, size    → the project node's attributes
 *   links             → edge.create / edge.delete, FS or SS, project to project
 *   free-flow spots   → layout.set_position, the roadmap as the diagram
 *
 * …and Structured's cards open in place, in a real browser: what is under a card
 * moves down and nothing moves sideways, a link leaves the row it belongs to, and
 * pointing at something dims the rest. What is open stays open after a reload.
 *
 * The layout rules are unit tested in test/roadmap-flow*.test.ts; this proves
 * the builder's writes survive the round trip. Requires the live stack.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Locator, type Page } from '@playwright/test';

import { goto } from './util/nav';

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
  await page.locator('input[autocomplete="name"]').fill('Flow User');
  await page.getByTestId('email').fill(`e2e-rmflow-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

/** Wait until every local write has gone up (the chip's attribute, not its lagging words). */
async function synced(page: Page): Promise<void> {
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
}

test('Plan › Roadmap › Flow builds outcomes, order and a free layout that survive a reload', async ({ page }) => {
  test.setTimeout(120_000);
  await register(page);

  //   Open the studio (roadmap)
  //   ├─ Find the space      t1 DONE
  //   ├─ Lease & permits     t2           (t1 → t2: Lease waits on Find, through their tasks)
  //   ├─ Fit-out             t3
  //   └─ Course curriculum   t4
  const id = { v: randomUUID(), r: randomUUID(), p1: randomUUID(), p2: randomUUID(), p3: randomUUID(), p4: randomUUID(), t1: randomUUID(), t2: randomUUID(), t3: randomUUID(), t4: randomUUID() };
  const project = (pid: string, title: string, sort: string) => cmd('node.create', { id: pid, node_type: 'project', title, sort_order: sort, parent_id: id.r });
  const task = (tid: string, parent: string, sort: string) => cmd('node.create', { id: tid, node_type: 'task', title: `Task ${sort}`, sort_order: sort, parent_id: parent, estimate_minutes: 60 });
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: id.v, node_type: 'vision', title: 'A studio that pays for itself', sort_order: 'a0', attributes: { color: 'blue' } }),
        cmd('node.create', { id: id.r, node_type: 'roadmap', title: 'Open the studio', sort_order: 'a0', parent_id: id.v }),
        project(id.p1, 'Find the space', 'a0'),
        project(id.p2, 'Lease & permits', 'a1'),
        project(id.p3, 'Fit-out', 'a2'),
        project(id.p4, 'Course curriculum', 'a3'),
        task(id.t1, id.p1, 'a0'),
        task(id.t2, id.p2, 'a1'),
        task(id.t3, id.p3, 'a2'),
        task(id.t4, id.p4, 'a3'),
        cmd('node.check_off', { id: id.t1, completed_at: new Date().toISOString() }),
        cmd('edge.create', { id: randomUUID(), predecessor_id: id.t1, successor_id: id.t2, edge_type: 'FS', lag_minutes: 0 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'roadmap');
  await page.getByTestId('rm-switch').click({ timeout: 30_000 });
  await page.getByTestId(`rm-item-${id.r}`).click();
  const views = page.getByTestId('rm-views');
  await expect(views).toHaveAttribute('data-view', 'flow');
  // the builder is the whole screen: the board edge to edge, islands over it, details in a sheet
  const flow = page.getByTestId('rf');
  const card =(pid: string) => flow.getByTestId(`rf-card-${pid}`);
  const pick = (pid: string) => card(pid).locator('.px-rf-body').click();

  // --- Structured is the default; steps come from the synced task edge ---
  await expect(flow).toHaveAttribute('data-layout', 'structured');
  await expect(card(id.p2)).toHaveAttribute('data-step', '2', { timeout: 30_000 });
  await expect(card(id.p1)).toHaveAttribute('data-state', 'done');
  await expect(card(id.p4)).toHaveAttribute('data-step', 'any');

  // --- two outcomes: each becomes a row; the second is named in its panel ---
  await flow.getByTestId('rf-add-outcome').click();
  const nameField = flow.getByTestId('rf-o-name');
  await expect(nameField).toHaveValue('New outcome');
  await nameField.fill('Space');
  await nameField.press('Enter');
  await flow.getByTestId('rf-o-statement').fill('Studio open, safe and equipped');
  await flow.getByTestId('rf-o-statement').blur();
  // the top-right island counts what has to be true, a ring per outcome
  await expect(flow.getByTestId('rf-outcomes')).toContainText('0 of 1 outcome true');
  await expect(flow.locator('[data-testid^="rf-ochip-"]').first()).toHaveAttribute('title', 'Studio open, safe and equipped');
  await flow.getByTestId('rf-add-outcome').click();
  await expect(nameField).toHaveValue('New outcome');
  await nameField.fill('Craft');
  await nameField.press('Enter');
  await expect(flow.getByTestId('rf-outcomes')).toContainText('0 of 2 outcomes true');
  await expect(flow.getByTestId('rf-gaps')).toHaveAttribute('aria-expanded', 'false');
  await flow.getByTestId('rf-gaps').click();
  await expect(flow.getByTestId('rf-gaps-menu')).toContainText('doesn’t deliver an outcome');
  await page.keyboard.press('Escape');
  await expect(flow.getByTestId('rf-gaps-menu')).toHaveCount(0);

  // --- say what each project delivers ---
  const outcomeIds = await flow.locator('[data-testid^="rf-ochip-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('rf-ochip-', '')));
  expect(outcomeIds).toHaveLength(2);
  const [space, craft] = outcomeIds as [string, string];
  for (const [pid, oid] of [[id.p1, space], [id.p2, space], [id.p3, space], [id.p4, craft]] as const) {
    await pick(pid);
    await flow.getByTestId('rf-p-outcome').selectOption(oid);
    await expect(card(pid)).toHaveAttribute('data-lane', oid);
  }
  await expect(flow.getByTestId('rf-gaps')).toHaveCount(0);

  // --- order: Fit-out waits on Lease, a project-to-project link added from the panel ---
  await pick(id.p3);
  await flow.getByTestId('rf-add-before').selectOption(id.p2);
  await expect(card(id.p3)).toHaveAttribute('data-step', '3');
  await expect(flow.getByTestId(`rf-dep-${id.p2}-${id.p3}`)).toContainText('finish → start');
  // …switched to start together: it shares Lease's step
  await flow.getByTestId(`rf-dep-kind-${id.p2}-${id.p3}`).click();
  await expect(flow.getByTestId(`rf-dep-${id.p2}-${id.p3}`)).toContainText('start together');
  await expect(card(id.p3)).toHaveAttribute('data-step', '2');
  // a link that would loop is not even offered
  await pick(id.p1);
  await expect(flow.getByTestId('rf-add-before').locator(`option[value="${id.p3}"]`)).toHaveCount(0);
  await pick(id.p3);
  await flow.getByTestId('rf-p-size-L').click();
  await expect(card(id.p3)).toContainText('L');

  // --- free flow: same roadmap, outcomes as glass pentagons the projects point at; Tidy up writes every spot ---
  await flow.getByTestId('rf-layout-free').click();
  await expect(flow).toHaveAttribute('data-layout', 'free');
  await expect(flow.getByTestId(`rf-opent-${space}`)).toBeVisible();
  await expect(flow.getByTestId(`rf-deliver-${id.p4}`)).toBeAttached();
  await expect(flow.getByTestId(`rf-fcard-${id.p4}`)).toHaveAttribute('data-outcome', craft);
  await flow.getByTestId('rf-display').click();
  await flow.getByTestId('rf-tidy').click();
  await expect(page.getByTestId('rf-toast')).toContainText('Lined up');

  // Course curriculum's dot dropped on the Space pentagon: it delivers Space now. hover()
  // scrolls the card into view first (a bare boundingBox() can be off-screen).
  const target = flow.getByTestId(`rf-fcard-${id.p4}`);
  await target.hover({ position: { x: 40, y: 30 } });
  await flow.getByTestId(`rf-handle-r-${id.p4}`).hover();
  await page.mouse.down();
  const from = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width + 40, from.y + 10, { steps: 4 });
  const spaceBox = (await flow.getByTestId(`rf-opent-${space}`).boundingBox())!;
  await page.mouse.move(spaceBox.x + spaceBox.width / 2, spaceBox.y + spaceBox.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(target).toHaveAttribute('data-outcome', space, { timeout: 15_000 });

  await synced(page);
  await page.reload();

  // --- everything came back from the synced rows ---
  const views2 = page.getByTestId('rm-views');
  await expect(views2).toHaveAttribute('data-view', 'flow', { timeout: 30_000 });
  const flow2 = page.getByTestId('rf');
  await expect(flow2).toHaveAttribute('data-layout', 'free'); // remembered on this device
  await expect(flow2.getByTestId(`rf-fcard-${id.p4}`)).toHaveAttribute('data-outcome', space, { timeout: 30_000 });
  await expect(flow2.getByTestId(`rf-opent-${craft}`)).toContainText('nothing delivers it');
  await flow2.getByTestId('rf-layout-structured').click();
  await expect(flow2.getByTestId(`rf-card-${id.p3}`)).toHaveAttribute('data-step', '2');
  await expect(flow2.getByTestId(`rf-card-${id.p3}`)).toHaveAttribute('data-lane', space);
  await expect(flow2.locator('[data-testid^="rf-ochip-"]').first()).toHaveAttribute('title', 'Studio open, safe and equipped');
  await expect(flow2.getByTestId('rf-lane-' + space)).toContainText('Space');
  await expect(flow2.getByTestId(`rf-cap-${space}`)).toContainText('Studio open, safe and equipped');
  await flow2.getByTestId(`rf-card-${id.p3}`).locator('.px-rf-body').click();
  await expect(flow2.getByTestId(`rf-dep-${id.p2}-${id.p3}`)).toContainText('start together');
});

/** Where a link starts and where its arrow points, on screen. */
const ends = (link: Locator) =>
  link.evaluate((g) => {
    const [line, head] = g.querySelectorAll('path') as unknown as [SVGPathElement, SVGPathElement];
    const start = line.getPointAtLength(0).matrixTransform(line.getScreenCTM()!);
    const tip = head.getBoundingClientRect();
    return { start: { x: start.x, y: start.y }, tip: { x: tip.right, y: tip.top + tip.height / 2 } };
  });
const boxOf = async (l: Locator) => (await l.boundingBox())!;

test('Plan › Roadmap › Flow opens its cards in place', async ({ page }) => {
  test.setTimeout(120_000);
  await register(page);

  //   Write the book
  //   ├─ Research
  //   │  ├─ Sources               a task group
  //   │  │  ├─ Find the archives  s1 ─┐
  //   │  │  └─ Book interviews    s2 ─┼─┐
  //   │  └─ Read the classics         │ │
  //   ├─ Draft                        │ │
  //   │  ├─ Chapter one           d1 ◂┘ │
  //   │  └─ Chapter two           d2 ◂──┘
  //   └─ Website                          (under Research, linked to nothing)
  const id = { v: randomUUID(), r: randomUUID(), research: randomUUID(), draft: randomUUID(), website: randomUUID(), sources: randomUUID(), s1: randomUUID(), s2: randomUUID(), r1: randomUUID(), d1: randomUUID(), d2: randomUUID(), w1: randomUUID() };
  const node = (nid: string, node_type: string, title: string, sort_order: string, parent_id: string) => cmd('node.create', { id: nid, node_type, title, sort_order, parent_id });
  const edge = (predecessor_id: string, successor_id: string) => cmd('edge.create', { id: randomUUID(), predecessor_id, successor_id, edge_type: 'FS', lag_minutes: 0 });
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: id.v, node_type: 'vision', title: 'A book worth reading', sort_order: 'a0', attributes: { color: 'blue' } }),
        node(id.r, 'roadmap', 'Write the book', 'a0', id.v),
        node(id.research, 'project', 'Research', 'a0', id.r),
        node(id.draft, 'project', 'Draft', 'a1', id.r),
        node(id.website, 'project', 'Website', 'a2', id.r),
        node(id.sources, 'milestone', 'Sources', 'a0', id.research),
        node(id.s1, 'task', 'Find the archives', 'a0', id.sources),
        node(id.s2, 'task', 'Book interviews', 'a1', id.sources),
        node(id.r1, 'task', 'Read the classics', 'a1', id.research),
        node(id.d1, 'task', 'Chapter one', 'a0', id.draft),
        node(id.d2, 'task', 'Chapter two', 'a1', id.draft),
        node(id.w1, 'task', 'Pick a name', 'a0', id.website),
        edge(id.s1, id.d1),
        edge(id.s2, id.d2),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'roadmap');
  await page.getByTestId('rm-switch').click({ timeout: 30_000 });
  await page.getByTestId(`rm-item-${id.r}`).click();
  const flow = page.getByTestId('rf');
  await expect(flow).toHaveAttribute('data-layout', 'structured');
  const card = (pid: string) => flow.getByTestId(`rf-card-${pid}`);
  const row = (rid: string) => flow.getByTestId(`rf-row-${rid}`);
  const link = (from: string, to: string) => flow.getByTestId(`rf-link-${from}>${to}`);
  const chevron = (pid: string) => flow.getByTestId(`rf-open-${pid}`);

  // --- closed: one bundle, thicker than a single link ---
  await expect(card(id.draft)).toHaveAttribute('data-step', '2', { timeout: 30_000 });
  await expect(link(id.research, id.draft).locator('path').first()).toHaveAttribute('stroke-width', '2.25', { timeout: 30_000 });
  await expect(chevron(id.website)).toBeVisible({ timeout: 30_000 });
  await synced(page);

  // --- opening a card: what is under it moves straight down, what is beside it stays put ---
  const meta = card(id.research).locator('.px-rf-meta');
  const metaTop = await meta.evaluate((el: HTMLElement) => el.offsetTop);
  // where a card sits ON THE BOARD: the board itself may scroll or re-centre in the window while a
  // card opens (a slow runner catches it mid-way), and that is not a card moving
  const board = flow.getByTestId('rf-board');
  const onBoard = async (l: Locator) => {
    const [b, o] = [await boxOf(l), await boxOf(board)];
    return { x: b.x - o.x, y: b.y - o.y };
  };
  const below = await onBoard(card(id.website));
  const beside = await onBoard(card(id.draft));
  const besideH = (await boxOf(card(id.draft))).height;
  await chevron(id.research).click();
  await expect(chevron(id.research)).toHaveAttribute('aria-expanded', 'true');
  await expect(row(id.sources)).toBeVisible();
  await row(id.sources).click();
  await expect(row(id.s1)).toBeVisible();
  // four rows of it, once it has eased open
  await expect.poll(async () => (await onBoard(card(id.website))).y - below.y).toBeGreaterThan(80);
  expect((await onBoard(card(id.website))).x).toBeCloseTo(below.x, 1);
  expect((await onBoard(card(id.draft))).x).toBeCloseTo(beside.x, 1);
  expect((await onBoard(card(id.draft))).y).toBeCloseTo(beside.y, 1);
  // the header keeps its shape: its last line doesn't slide down with the card's foot
  expect(await meta.evaluate((el: HTMLElement) => el.offsetTop)).toBe(metaTop);

  // --- the bundle has split: a link leaves the task's row and ends at the card's left edge ---
  await expect(link(id.research, id.draft)).toHaveCount(0);
  await expect(link(id.s2, id.draft)).toHaveCount(1);
  await expect(async () => {
    const { start, tip } = await ends(link(id.s1, id.draft));
    const from = await boxOf(row(id.s1));
    const source = await boxOf(card(id.research));
    const target = await boxOf(card(id.draft));
    expect(Math.abs(start.x - (source.x + source.width))).toBeLessThan(1);
    expect(start.y).toBeGreaterThan(from.y);
    expect(start.y).toBeLessThan(from.y + from.height);
    expect(Math.abs(tip.x - target.x)).toBeLessThan(2); // an arrow stops 1px short of the card
    expect(Math.abs(tip.y - (target.y + target.height / 2))).toBeLessThan(1);
  }).toPass({ timeout: 15_000 });

  // --- pointing at a task lights its chain and dims the rest ---
  await row(id.s1).hover();
  await expect(card(id.website).locator('.px-rf-body')).toHaveCSS('opacity', '0.42');
  await expect(card(id.draft).locator('.px-rf-body')).toHaveCSS('opacity', '1');
  await expect(card(id.research).locator('.px-rf-body')).toHaveCSS('opacity', '1');
  await expect(row(id.s2)).toHaveClass(/px-rf-row--dim/);
  await expect(flow.getByTestId('rf-trace')).toHaveText('Find the archives · unblocks 1 in Draft');
  await page.getByTestId('rm-views').hover({ position: { x: 4, y: 4 } });
  await expect(card(id.website).locator('.px-rf-body')).toHaveCSS('opacity', '1');

  // --- a reload keeps it open ---
  await page.reload();
  await expect(chevron(id.research)).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
  await expect(row(id.s1)).toBeVisible({ timeout: 30_000 });
  await expect(link(id.s1, id.draft)).toHaveCount(1);

  // --- open all, then shut all: one bundle again (the switch lives in the display menu) ---
  await flow.getByTestId('rf-display').click();
  const all = flow.getByTestId('rf-open-all');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(row(id.w1)).toBeVisible();
  await expect(link(id.s1, id.d1)).toHaveCount(1);
  await expect(link(id.s2, id.d2)).toHaveCount(1);
  await all.click();
  await expect(flow.locator('.px-rf-row')).toHaveCount(0);
  await expect(link(id.research, id.draft)).toHaveCount(1);
  expect((await boxOf(card(id.draft))).height).toBe(besideH);
});
