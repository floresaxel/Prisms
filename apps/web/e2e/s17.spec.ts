/**
 * S17 DoD e2e (Playwright). The agenda surface:
 *   - drag a to-do task → valid time windows light up → drop creates a
 *     committed block;
 *   - an anchored block refuses the drag (I7);
 *   - a server-style suggested block accepts → promotes to committed (§2.6);
 *   - a block whose ancestry reaches no vision renders dark grey (§12.2).
 *
 * Suggested + unjustified states can't be produced through the command API
 * (suggestions are server-generated; the I1 trigger forbids orphan chains), so
 * those two rows are seeded straight into Postgres — they sync down like any
 * server write. Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { nextWeek, openToSchedule, showNextWeek } from './util/agenda';
import { goto } from './util/nav';

const DB_URL = process.env.PRISMS_DB_TEST_URL ?? 'postgresql://prisms:prisms_dev_password@localhost:5434/prisms';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1, // R6: clients emit the §7.11 version (absent = below-floor rejection)
});

const TZ = 'America/New_York';

/**
 * ISO on next week's day `offset` (0 = Monday … 6 = Sunday), `hourUtc` (→ a daytime
 * hour in New York, the same day). The Week view runs Monday to Sunday, so next
 * week is a page every day of which is still to come: its column N is day N here.
 */
const dayISO = (offset: number, hourUtc: number): string => `${nextWeek(TZ)[offset]}T${String(hourUtc).padStart(2, '0')}:00:00.000Z`;

/**
 * An hour's height on the grid. Not a constant: the calendar sizes its hours
 * so the whole page fits the window (44px with room to spare, less on a short
 * one), and says what it chose on `data-hour-px`. Read once the Agenda is up.
 */
let hourPx = 44;
async function readHourPx(page: Page): Promise<void> {
  hourPx = Number(await page.getByTestId('agenda-layout').getAttribute('data-hour-px'));
  expect(hourPx).toBeGreaterThan(0);
}
/**
 * Pixels down a column body for a wall-clock time, on the calendar's
 * midnight-to-midnight grid. The drop overlay covers exactly that body, so a
 * `hover({ position })` on it lands the pointer at a known minute — and unlike
 * a raw `mouse.move` to a `boundingBox`, hover scrolls the point into view
 * first (the grid is routinely scrolled off-screen by the preceding steps).
 */
const gridY = (hour: number, minute = 0) => hour * hourPx + minute * (hourPx / 60);
/**
 * The day scrolls inside the calendar, which only shows a window of it. Bring
 * `hour` to a third of the way down that window (every row scrolls together),
 * so a hover aimed at it — and an hour or two below — is on screen.
 */
async function showHour(page: Page, hour: number): Promise<void> {
  await page.evaluate(
    ([h, px]) => {
      for (const el of document.querySelectorAll<HTMLElement>('.px-cal-scroll')) el.scrollTop = Math.max(0, h * px - el.clientHeight / 3);
    },
    [hour, hourPx] as const,
  );
}
/**
 * A held task is centred on the cursor, so to aim an hour-long one's TOP at a
 * time the pointer goes half an hour below it.
 */
const held = () => hourPx / 2;

test('agenda: drag→valid windows→drop commits; anchored refuses; suggestion accepts; grey rule', async ({ page }) => {
  const sql = postgres(DB_URL);
  try {
    const email = `e2e-s17-${Date.now()}@prisms.test`;

    // --- register --------------------------------------------------------
    await page.goto('/');
    await page.getByRole('link', { name: 'Register' }).click();
    await page.locator('input[autocomplete="name"]').fill('S17 User');
    await page.getByTestId('email').fill(email);
    await page.getByTestId('password').fill('e2e-password-123');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('sync-state')).toBeVisible();

    // the app caches the session user — read our id without a DB round-trip
    const userId = await page.evaluate(() => {
      const raw = localStorage.getItem('prisms.user');
      return raw ? (JSON.parse(raw) as { id: string }).id : '';
    });
    expect(userId).not.toEqual('');

    // --- seed via the command API ---------------------------------------
    const ids = {
      vj: randomUUID(), rj: randomUUID(), pj: randomUUID(),
      vu: randomUUID(), ru: randomUUID(), pu: randomUUID(),
      t1: randomUUID(), t2: randomUUID(), t3: randomUUID(), tu: randomUUID(),
      anchored: randomUUID(), grey: randomUUID(), suggested: randomUUID(),
    };
    const seed = await page.request.post('/sync/upload', {
      data: {
        device_id: 'e2e-seed',
        commands: [
          // justified chain
          cmd('node.create', { id: ids.vj, node_type: 'vision', title: 'Vision J', sort_order: 'a0' }),
          cmd('node.create', { id: ids.rj, node_type: 'roadmap', title: 'Roadmap J', sort_order: 'a0', parent_id: ids.vj }),
          cmd('node.create', { id: ids.pj, node_type: 'project', title: 'Project J', sort_order: 'a0', parent_id: ids.rj }),
          cmd('node.create', { id: ids.t1, node_type: 'task', title: 'Drag Me', sort_order: 'a0', parent_id: ids.pj, estimate_minutes: 60 }),
          cmd('node.create', { id: ids.t2, node_type: 'task', title: 'Suggest Me', sort_order: 'a1', parent_id: ids.pj, estimate_minutes: 60 }),
          cmd('node.create', { id: ids.t3, node_type: 'task', title: 'Anchored Task', sort_order: 'a2', parent_id: ids.pj, estimate_minutes: 60 }),
          // a second chain we will orphan (soft-delete its vision) → unjustified
          cmd('node.create', { id: ids.vu, node_type: 'vision', title: 'Vision U', sort_order: 'a1' }),
          cmd('node.create', { id: ids.ru, node_type: 'roadmap', title: 'Roadmap U', sort_order: 'a0', parent_id: ids.vu }),
          cmd('node.create', { id: ids.pu, node_type: 'project', title: 'Project U', sort_order: 'a0', parent_id: ids.ru }),
          cmd('node.create', { id: ids.tu, node_type: 'task', title: 'Grey Task', sort_order: 'a0', parent_id: ids.pu, estimate_minutes: 60 }),
          // committed blocks: one anchored (drag refusal), one for the soon-to-be-grey task
          cmd('block.create', { id: ids.anchored, task_id: ids.t3, starts_at: dayISO(2, 14), ends_at: dayISO(2, 15), anchor_type: 'both' }),
          cmd('block.create', { id: ids.grey, task_id: ids.tu, starts_at: dayISO(1, 14), ends_at: dayISO(1, 15) }),
        ],
      },
    });
    expect(seed.ok()).toBeTruthy();

    await goto(page, 'agenda');
    await showNextWeek(page, TZ);
    await expect(page.getByTestId(`block-${ids.anchored}`)).toBeVisible({ timeout: 30_000 });

    // --- server-style rows via Postgres (sync down like any server write) ---
    await sql`UPDATE nodes SET deleted_at = now(), updated_at = now() WHERE id = ${ids.vu}`;
    await sql`
      INSERT INTO schedule_blocks (id, user_id, task_id, starts_at, ends_at, anchor_type, status, suggestion_reason, updated_at)
      VALUES (${ids.suggested}, ${userId}, ${ids.t2}, ${dayISO(1, 16)}, ${dayISO(1, 17)}, 'none', 'suggested', 'nightly_optimization', now())
    `;

    // --- DoD: grey rule (unjustified ancestry) --------------------------
    await expect(page.getByTestId(`block-${ids.grey}`)).toHaveClass(/px-cal-block--unjustified/, { timeout: 30_000 });

    // --- DoD: anchored block shows a lock and refuses the drag ----------
    const anchored = page.getByTestId(`block-${ids.anchored}`);
    await expect(anchored).toHaveClass(/px-cal-block--anchored/);
    await expect(anchored).toContainText('🔒');
    await anchored.hover();
    await page.mouse.down();
    await expect(page.locator('.px-cal-drop')).toHaveCount(0); // no drag started
    await page.mouse.up();
    // …so that press was a click: it selected the block, whose card now lies
    // over the task list — close it to reach the list again
    await expect(page.getByTestId('timeblock-card')).toBeVisible();
    await page.getByTestId('tb-close').click();
    await expect(page.getByTestId('timeblock-card')).toHaveCount(0);

    // --- DoD: drag a to-do task → valid windows render → drop commits ----
    await openToSchedule(page);
    const todo = page.getByTestId(`todo-${ids.t1}`);
    await expect(todo).toBeVisible();
    await todo.hover();
    await page.mouse.down();
    // valid windows light up the moment the drag starts
    await expect(page.locator('.px-cal-drop').first()).toBeVisible({ timeout: 5000 });
    // col 5 (next Saturday) is always free & in-window (seeds only touch next week's
    // days 1–2 → cols ≤ 2), so the only time
    // it can't take is outside the working day: ONE striped stretch at each end
    // — and the hours it fits are left plain (no outline around them).
    const grid = page.getByTestId('drop-col-5');
    await expect(grid.locator('.px-cal-blocked')).toHaveCount(2);
    await expect(page.locator('.px-cal-free')).toHaveCount(0);
    await expect(page.locator('.px-cal-cell')).toHaveCount(0);

    // …and the stripes are diagonal and drift
    const stripes = await grid.locator('.px-cal-blocked').first().evaluate((el) => {
      const cs = getComputedStyle(el, '::before');
      return { image: cs.backgroundImage, animation: cs.animationName };
    });
    expect(stripes.image).toContain('linear-gradient');
    expect(stripes.animation).toBe('px-cal-blocked-drift');

    // the grabbed item rides the cursor for as long as the drag is live
    await expect(page.getByTestId('drag-ghost')).toContainText('Drag Me');

    // …and the calendar outlines where it would land. Aimed ten minutes into the
    // 9am hour, which the default 15-minute grid rounds to 9:15 — the outline
    // sits there, and the floating block says so, before the drop.
    await readHourPx(page);
    await showHour(page, 9);
    await grid.hover({ position: { x: 20, y: gridY(9, 10) + held() } });
    const outline = page.getByTestId('drop-preview-5');
    await expect(outline).toHaveAttribute('data-start-min', '555');
    await expect(outline).toHaveAttribute('data-conflict', 'false');
    await expect(page.getByTestId('drag-ghost-time')).toContainText('9:15am – 10:15am');
    await expect(page.locator('.px-cal-hot')).toHaveCount(0); // the outline is the only mark

    await page.mouse.up();
    await expect(outline).toHaveCount(0); // the drag furniture goes away with it
    await expect(page.getByTestId('drag-ghost')).toHaveCount(0);

    // the task leaves the to-do panel and now has a committed block
    await expect(page.getByTestId(`todo-${ids.t1}`)).toHaveCount(0);
    await expect(page.locator('.px-cal-block', { hasText: 'Drag Me' })).toBeVisible();

    // …and the outline was a promise about the drop: what reached Postgres
    // starts at :15, not on the hour the pointer happened to be inside.
    await expect
      .poll(
        async () => {
          const rows = await sql<{ starts_at: Date }[]>`
            SELECT starts_at FROM schedule_blocks WHERE task_id = ${ids.t1} AND deleted_at IS NULL`;
          return rows[0] ? new Date(rows[0].starts_at).getUTCMinutes() : null;
        },
        { timeout: 30_000 },
      )
      .toBe(15);

    // --- DoD: accept a suggestion → it promotes to committed ------------
    const suggested = page.getByTestId(`block-${ids.suggested}`);
    await expect(suggested).toHaveClass(/px-cal-block--suggested/);
    await page.getByTestId(`accept-${ids.suggested}`).click();
    await expect(page.getByTestId(`accept-${ids.suggested}`)).toHaveCount(0);
    await expect(page.getByTestId(`block-${ids.suggested}`)).not.toHaveClass(/px-cal-block--suggested/);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('agenda: a committed block moves to another day and resizes (block.move)', async ({ page }) => {
  const email = `e2e-s17b-${Date.now()}@prisms.test`;
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('S17 User');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), task: randomUUID(), block: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.task, node_type: 'task', title: 'Move Block', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
        // a 1-hour committed block on day+1 at ~10:00 local
        cmd('block.create', { id: ids.block, task_id: ids.task, starts_at: dayISO(1, 14), ends_at: dayISO(1, 15) }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'agenda');
  await showNextWeek(page, TZ);
  const block = page.getByTestId(`block-${ids.block}`);
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(block).toHaveAttribute('data-duration-min', '60');

  // --- move: drag the block to col 5, mid-morning (always free & in-window) ---
  await block.hover();
  await page.mouse.down();
  await readHourPx(page);
  await showHour(page, 9);
  await page.getByTestId('drop-col-5').hover({ position: { x: 20, y: gridY(9) + held() } });
  await expect(page.getByTestId('drop-preview-5')).toHaveAttribute('data-conflict', 'false');
  await page.mouse.up();
  await expect(page.getByTestId('day-5').getByTestId(`block-${ids.block}`)).toBeVisible();

  // --- resize: drag the bottom edge down one hour → 120 min ------------
  // The end follows the POINTER, so it is aimed an hour below the block's own
  // bottom edge, not below the grip's middle (a few px up — a quarter-hour's
  // worth once the hours are drawn short enough to fit the window).
  const handle = page.getByTestId(`resize-${ids.block}`);
  const box = await handle.boundingBox();
  const blockBox = await page.getByTestId(`block-${ids.block}`).boundingBox();
  if (!box || !blockBox) throw new Error('resize handle has no bounding box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await readHourPx(page);
  await page.mouse.move(box.x + box.width / 2, blockBox.y + blockBox.height + hourPx, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId(`block-${ids.block}`)).toHaveAttribute('data-duration-min', '120');
});

/**
 * A drop is never refused any more — it is accepted and MARKED. The two ways a
 * placement can be wrong (it lands on something, or outside the hours work may
 * land in) both survive the round-trip to the calendar as a caution glyph, and
 * the pair that overlaps is drawn side by side: a block hidden underneath
 * another would take its own caution down with it.
 */
test('agenda: a clashing drop is accepted, flagged, and drawn beside what it clashes with', async ({ page }) => {
  const email = `e2e-s17d-${Date.now()}@prisms.test`;
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('S17 User');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), a: randomUUID(), b: randomUUID(), c: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.a, node_type: 'task', title: 'Clash A', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
        cmd('node.create', { id: ids.b, node_type: 'task', title: 'Clash B', sort_order: 'a1', parent_id: ids.p, estimate_minutes: 60 }),
        cmd('node.create', { id: ids.c, node_type: 'task', title: 'Too early', sort_order: 'a2', parent_id: ids.p, estimate_minutes: 60 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'agenda');
  await showNextWeek(page, TZ);
  await openToSchedule(page);
  await expect(page.getByTestId(`todo-${ids.a}`)).toBeVisible({ timeout: 30_000 });

  /** Drop `taskId` on col 5 at a wall-clock time, and say what the outline warned. */
  async function dropAt(taskId: string, hour: number, minute = 0): Promise<string | null> {
    const placed = page.getByTestId('day-5').locator('.px-cal-block');
    const before = await placed.count();
    await page.getByTestId(`todo-${taskId}`).hover();
    await page.mouse.down();
    await readHourPx(page);
    await showHour(page, hour);
    await page.getByTestId('drop-col-5').hover({ position: { x: 20, y: gridY(hour, minute) + held() } });
    const problems = await page.getByTestId('drop-preview-5').getAttribute('data-problems');
    await page.mouse.up();
    await expect(page.getByTestId(`todo-${taskId}`)).toHaveCount(0); // it landed
    /*
     * …and it is ON THE GRID before the caller drags anything else. Leaving the
     * to-do list only says the task was placed; the block reaches the day a beat
     * later, and the next drag reads that day to decide whether it clashes. Drop
     * two overlapping blocks quickly enough and the second one computed its
     * preview against a day that still looked empty and reported no overlap —
     * a 2s failure of an otherwise 17s test, passing on the very next run.
     */
    await expect(placed).toHaveCount(before + 1);
    return problems;
  }

  // a clean 9am placement warns about nothing
  expect(await dropAt(ids.a, 9)).toBe('');
  await expect(page.locator('.px-cal-block[data-conflict="true"]')).toHaveCount(0);

  // scheduled tasks don't block others unless "Blocks other items" is turned on
  await page.getByTestId('day-5').locator('.px-cal-block').first().click();
  await expect(page.getByTestId('timeblock-card')).toBeVisible();
  await page.getByTestId('tb-toggle-blocks').click();
  await expect(page.getByTestId('tb-toggle-blocks')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('tb-close').click();

  // …then one straight on top of it: warned about, and accepted anyway
  expect(await dropAt(ids.b, 9, 15)).toBe('overlap');
  const clashing = page.locator('.px-cal-block[data-conflict="true"]');
  await expect(clashing).toHaveCount(2); // BOTH sides of the overlap are marked
  await expect(page.getByTestId('day-5').locator('.px-cal-warn')).toHaveCount(2);

  // and they share the column rather than stacking, so both cautions are visible
  const xs = await Promise.all((await clashing.all()).map(async (b) => (await b.boundingBox())!.x));
  expect(new Set(xs).size).toBe(2);

  // the other way to be wrong: before the day's hours open
  expect(await dropAt(ids.c, 6, 30)).toBe('outside-hours');
  await expect(page.locator('.px-cal-block[data-conflict="true"]')).toHaveCount(3);
});

/**
 * The snap grid is a Settings preference and the calendar obeys it: one pixel,
 * held still, reads as 9:15 on the default 15-minute grid and 9:00 on an hourly
 * one. Proving it across a navigation also proves the preference outlives the
 * screen that set it.
 */
test('agenda: the drop preview snaps to the interval chosen in Settings', async ({ page }) => {
  const email = `e2e-s17c-${Date.now()}@prisms.test`;
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('S17 User');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  const ids = { v: randomUUID(), r: randomUUID(), p: randomUUID(), task: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
        cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
        cmd('node.create', { id: ids.task, node_type: 'task', title: 'Snap Me', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  await goto(page, 'agenda');
  await showNextWeek(page, TZ);
  await openToSchedule(page);
  await expect(page.getByTestId(`todo-${ids.task}`)).toBeVisible({ timeout: 30_000 });

  /** Hold the task ten minutes into the 9am hour (9:10) and report what the outline says. */
  async function previewStartMin(): Promise<string | null> {
    await showNextWeek(page, TZ); // a fresh visit opens on this week
    await openToSchedule(page);
    await page.getByTestId(`todo-${ids.task}`).hover();
    await page.mouse.down();
    await readHourPx(page);
    await showHour(page, 9);
    await page.getByTestId('drop-col-5').hover({ position: { x: 20, y: gridY(9, 10) + held() } });
    const min = await page.getByTestId('drop-preview-5').getAttribute('data-start-min');
    await page.mouse.move(4, 4); // off the calendar, so the release drops nothing
    await page.mouse.up();
    return min;
  }

  // default: a quarter-hour grid rounds 9:10 up to 9:15
  expect(await previewStartMin()).toBe('555');

  await goto(page, 'settings');
  await page.getByTestId('snap-60').click();
  await expect(page.getByTestId('snap-60')).toHaveAttribute('aria-pressed', 'true');

  // hourly: the same pixel now means 9:00
  await goto(page, 'agenda');
  expect(await previewStartMin()).toBe('540');

  // and a 5-minute grid keeps the minute the pointer is actually on
  await goto(page, 'settings');
  await page.getByTestId('snap-5').click();
  await goto(page, 'agenda');
  expect(await previewStartMin()).toBe('550');

  // nothing was committed by any of that — the drops all landed off-calendar
  await openToSchedule(page);
  await expect(page.getByTestId(`todo-${ids.task}`)).toBeVisible();
});
