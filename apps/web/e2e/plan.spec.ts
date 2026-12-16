/**
 * Plan section e2e — the two levels above Projects now have their own screens
 * (Plan › Vision, Plan › Roadmap), and each is where that level is managed
 * individually:
 *   - a vision's name, description, colour and dateless timeline are all
 *     editable AFTER creation (previously they could only be set in the create
 *     dialog), and each edit survives a reload — i.e. the server took it, the
 *     overlay did not roll back;
 *   - a roadmap is created, filled with a project, and re-homed under another
 *     vision, which re-tints it;
 *   - the Roadmap tab is gone from the Projects hub, and the old
 *     `/projects#roadmap` deep link redirects to the new route.
 *
 * Requires the live stack (see playwright.config.ts).
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { goto } from './util/nav';

let seq = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`,
  payload,
  schema_version: 1, // R6: clients emit the §7.11 version (absent = below-floor rejection)
});

async function register(page: Page, tag: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Plan User');
  await page.getByTestId('email').fill(`e2e-plan-${tag}-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();
}

/** A rejected command rolls the overlay back — so nothing may land in the toast. */
async function expectNoRejection(page: Page): Promise<void> {
  await expect(page.getByTestId('rejection-toast')).toHaveCount(0);
}

test('Plan › Vision manages one vision at a time: create, rename, edit, reorder, delete', async ({ page }) => {
  // Two reloads and two waits for the server to take a write: ~18s warm, close
  // to the 60s default on a cold stack or a slow runner.
  test.setTimeout(120_000);
  await register(page, 'vision');
  const ids = { v: randomUUID(), r: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', {
          id: ids.v,
          node_type: 'vision',
          title: 'Build a company',
          sort_order: 'a0',
          description: 'the original description',
          attributes: { color: 'blue', horizon: { unit: 'years', amount: 3 } },
        }),
        cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'First roadmap', sort_order: 'a0', parent_id: ids.v }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // --- the nav item exists, in the Plan group, ABOVE Projects ---
  await goto(page, 'vision');
  await expect(page.getByTestId('vis-detail')).toHaveAttribute('data-vision', ids.v, { timeout: 30_000 });
  await expect(page.getByTestId('vis-title')).toHaveText('Build a company');
  await expect(page.getByTestId('vis-description')).toHaveText('the original description');
  await expect(page.getByTestId('vis-swatch')).toHaveAttribute('data-color', 'blue');
  await expect(page.getByTestId('vis-stats')).toContainText('3 years');

  // --- the name is NOT editable in place: it is a heading, not a field ---
  await expect(page.getByTestId('vis-detail').locator('input')).toHaveCount(0);
  // Let the seed reach the server, so the dialog does not open across the
  // handoff from the local copy to the synced one.
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });

  // --- every edit goes through the vision's ⋯ menu → Refine…, which opens on its values ---
  await page.getByTestId(`vis-menu-${ids.v}`).click();
  await expect(page.getByTestId('vis-menu-refine')).toHaveText('Refine…');
  await page.getByTestId('vis-menu-refine').click();
  await expect(page.getByTestId('vision-dialog-title')).toHaveValue('Build a company');
  await page.getByTestId('vision-dialog-title').fill('Build a studio');
  await expect(page.getByTestId('vision-dialog-description')).toHaveValue('the original description');
  await expect(page.getByTestId('vision-dialog-color')).toHaveText('Blue');
  await expect(page.getByTestId('vision-dialog-horizon')).toHaveText('3 years');

  await page.getByTestId('vision-dialog-description').fill('A studio that ships one good thing a year.');
  // re-colour: the swatch a vision wears is content, editable after creation
  await page.getByTestId('vision-dialog-swatch-emerald').click();
  await expect(page.getByTestId('vision-dialog-color')).toHaveText('Emerald');
  // re-time: a unit switch re-seeds the amount to that unit's first preset
  await page.getByTestId('vision-dialog-unit-months').click();
  await expect(page.getByTestId('vision-dialog-horizon')).toHaveText('3 months');
  await page.getByTestId('vision-dialog-preset-9').click();
  await expect(page.getByTestId('vision-dialog-horizon')).toHaveText('9 months');
  await page.getByTestId('vision-dialog-save').click();
  await expect(page.getByTestId('vision-dialog-save')).toHaveCount(0);

  await expectNoRejection(page);

  // `vis-stats`, the swatch and the description render the STORED node, so they
  // only change once the write is in the row; the chip reports the QUEUE, so
  // `synced` means the server took it. Read `data-sync` rather than the chip's
  // words, which lag 200ms behind on purpose and would still say "synced" just
  // after a fresh write. Without both, a reload races the write it is there to
  // verify (it once landed ~60ms after the click, before the command reached
  // SQLite, and the edit was simply gone).
  await expect(page.getByTestId('vis-stats')).toContainText('9 months');
  await expect(page.getByTestId('vis-title')).toHaveText('Build a studio');
  await expect(page.getByTestId(`vis-item-${ids.v}`)).toContainText('Build a studio');
  await expect(page.getByTestId('vis-swatch')).toHaveAttribute('data-color', 'emerald');
  await expect(page.getByTestId('vis-description')).toHaveText('A studio that ships one good thing a year.');
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });

  // --- all four survive a reload: the server took them, nothing rolled back ---
  await page.reload();
  await expect(page.getByTestId('vis-title')).toHaveText('Build a studio', { timeout: 30_000 });
  await expect(page.getByTestId('vis-description')).toHaveText('A studio that ships one good thing a year.');
  await expect(page.getByTestId('vis-swatch')).toHaveAttribute('data-color', 'emerald');
  await expect(page.getByTestId('vis-stats')).toContainText('9 months');

  // --- the create dialog still creates from here, and the new vision is selected ---
  await expect(page.getByTestId('vis-count')).toHaveText('1 of 10');
  await page.getByTestId('vis-new').click();
  await page.getByTestId('vision-dialog-title').fill('Stay healthy');
  await page.getByTestId('vision-dialog-description').fill('Move every day.');
  await page.getByTestId('vision-dialog-unit-decades').click();
  await page.getByTestId('vision-dialog-create').click();
  await expect(page.getByTestId('vis-count')).toHaveText('2 of 10');
  await expect(page.getByTestId('vis-title')).toHaveText('Stay healthy');
  await expect(page.getByTestId('vis-no-roadmaps')).toBeVisible(); // brand new: nothing under it yet

  // --- the menu moves a vision: the new one (last) up above the first ---
  const list = page.getByTestId('vis-list');
  const newId = await page.getByTestId('vis-detail').getAttribute('data-vision');
  // the user's own visions: the account's Personal one sits below them
  const order = () => list.locator('[data-testid^="vis-item-"]:not([data-personal])').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  await expect.poll(order).toEqual([`vis-item-${ids.v}`, `vis-item-${newId}`]);
  // Let the new vision's synced row land before working its menu: the handoff
  // from the local copy is where the row once re-mounted under the click.
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
  // --- the Personal vision every account has: last, gray, one pentagon, no Delete ---
  const personal = list.locator('[data-personal]');
  await expect(personal).toHaveCount(1);
  await expect(personal.locator('.px-mgr-item-main')).toHaveText('Personal'); // no roadmap count, no timeframe
  await expect(personal).toHaveAttribute('data-color', 'gray');
  await expect(personal.locator('.px-vmark')).toHaveAttribute('data-pentagons', '1');
  await personal.locator('.px-menu-btn').click();
  await expect(page.getByTestId('vis-menu-down')).toBeDisabled(); // already last
  await expect(page.getByTestId('vis-menu-delete')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId(`vis-menu-${newId}`).click();
  await page.getByTestId('vis-menu-up').click();
  await expect.poll(order).toEqual([`vis-item-${newId}`, `vis-item-${ids.v}`]);

  // --- and deletes it, after a confirm that names what goes with it ---
  page.once('dialog', (d) => {
    expect(d.message()).toContain('Delete "Stay healthy"?');
    void d.accept();
  });
  await page.getByTestId(`vis-menu-${newId}`).click();
  await page.getByTestId('vis-menu-delete').click();
  await expect(page.getByTestId('vis-count')).toHaveText('1 of 10');
  await expect(page.getByTestId(`vis-item-${newId}`)).toHaveCount(0);

  // --- a vision's roadmap chip hands the roadmap over to Plan › Roadmap ---
  await page.getByTestId(`vis-item-${ids.v}`).locator('.px-mgr-pick').click();
  await page.getByTestId(`vis-roadmap-${ids.r}`).click();
  await expect(page).toHaveURL(new RegExp(`/roadmap#${ids.r}$`));
  await expect(page.getByTestId('rm-detail')).toHaveAttribute('data-roadmap', ids.r);
  await expectNoRejection(page);
});

test('Plan › Roadmap manages one roadmap at a time: create, fill, re-home under another vision', async ({ page }) => {
  await register(page, 'roadmap');
  const ids = { work: randomUUID(), side: randomUUID() };
  const seed = await page.request.post('/sync/upload', {
    data: {
      device_id: 'e2e-seed',
      commands: [
        cmd('node.create', { id: ids.work, node_type: 'vision', title: 'Work', sort_order: 'a0', attributes: { color: 'blue' } }),
        cmd('node.create', { id: ids.side, node_type: 'vision', title: 'Side', sort_order: 'a1', attributes: { color: 'amber' } }),
      ],
    },
  });
  expect(seed.ok()).toBeTruthy();

  // --- with no roadmap yet, the screen offers to make one rather than dead-end ---
  await goto(page, 'roadmap');
  await expect(page.getByTestId('roadmap-empty')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('rm-new-roadmap-title').fill('Ship v1');
  await page.getByTestId('rm-roadmap-vision').selectOption({ label: 'Work' });
  await page.getByTestId('rm-create-roadmap').click();

  const detail = page.getByTestId('rm-detail');
  await expect(detail).toBeVisible();
  // the canvas: the top-left island names the roadmap and its vision
  await expect(page.getByTestId('rm-name')).toHaveText('Ship v1');
  await expect(page.getByTestId('rm-vision-name')).toHaveText('Work');
  await expect(page.getByTestId('rm-no-projects')).toBeVisible();

  // --- "+ Project" adds one under the roadmap and hands its name to the details column ---
  await page.getByTestId('rf-add-project').click();
  const projectName = page.getByTestId('rf-p-title');
  await expect(projectName).toBeFocused();
  await projectName.fill('Landing page');
  await projectName.press('Enter');
  await expect(page.getByTestId('rm-project-count')).toHaveText('1');
  await expect(page.getByTestId('rm-views').getByText('Landing page')).toBeVisible();

  // --- rename in place, in the roadmap's details sheet; the switcher follows ---
  await page.getByTestId('rf-details').click();
  await page.getByTestId('rm-title').click();
  await page.getByTestId('rm-title').fill('Ship v1.0');
  await page.getByTestId('rm-title').press('Enter');
  await expect(page.getByTestId('rm-name')).toHaveText('Ship v1.0');
  await page.getByTestId('rm-switch').click();
  await expect(page.getByTestId(`rm-item-${await page.getByTestId('rm-detail').getAttribute('data-roadmap')}`)).toContainText('Ship v1.0');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });

  // --- describe + re-home through the ⋯ menu: I1 keeps the parent a vision, and
  //     the roadmap re-tints because colour comes from whichever vision owns it ---
  await page.getByTestId('rm-menu').click();
  await page.getByTestId('rm-menu-edit').click();
  await expect(page.getByTestId('rm-dialog-title')).toHaveValue('Ship v1.0');
  await page.getByTestId('rm-dialog-description').fill('Everything the first release needs.');
  await page.getByTestId('rm-dialog-vision').selectOption(ids.side);
  await page.getByTestId('rm-dialog-save').click();
  await expect(page.getByTestId('rm-vision-swatch')).toHaveAttribute('data-color', 'amber');
  await expect(page.getByTestId('rm-description')).toHaveValue('Everything the first release needs.');
  await expectNoRejection(page);
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });

  await page.reload();
  await expect(page.getByTestId('rm-name')).toHaveText('Ship v1.0', { timeout: 30_000 });
  await page.getByTestId('rf-details').click();
  await expect(page.getByTestId('rm-title')).toHaveValue('Ship v1.0');
  await expect(page.getByTestId('rm-description')).toHaveValue('Everything the first release needs.');
  await expect(page.getByTestId('rm-vision-name')).toHaveText('Side');
  await expect(page.getByTestId('rm-project-count')).toHaveText('1');

  // --- the switcher's "+" beside a vision starts a roadmap under THAT vision ---
  await page.getByTestId('rm-switch').click();
  await page.getByTestId(`rm-add-${ids.work}`).click();
  await page.getByTestId('rm-new-roadmap-title').fill('Hire a designer');
  await page.getByTestId('rm-create-roadmap').click();
  await expect(page.getByTestId('rm-name')).toHaveText('Hire a designer');
  await expect(page.getByTestId('rm-vision-name')).toHaveText('Work');
  await page.getByTestId('rm-switch').click();
  await expect(page.getByTestId('rm-count')).toHaveText('2 roadmaps across 3 visions'); // Work, Side and the account's Personal
  await page.getByTestId('rm-list').getByText('Ship v1.0').click();

  // --- the old deep link follows the tab to its new route. A COLD load (a
  //     different pathname), the way a bookmark arrives: the redirect runs at
  //     boot, so a same-document hash change would never trigger it ---
  await page.goto('/projects#roadmap');
  await expect(page).toHaveURL(/\/roadmap$/);
  await expect(page.getByTestId('rm-detail')).toBeVisible({ timeout: 30_000 });

  // --- and the hub it left no longer carries the tab ---
  await goto(page, 'projects');
  await expect(page.getByTestId('tab-roadmap')).toHaveCount(0);
  await expect(page.getByTestId('tab-gallery')).toBeVisible();

  // --- delete takes the subtree with it, and says so first ---
  await goto(page, 'roadmap');
  await page.getByTestId('rm-switch').click();
  await page.getByTestId('rm-list').getByText('Ship v1.0').click();
  await expect(page.getByTestId('rm-name')).toHaveText('Ship v1.0');
  page.once('dialog', (d) => {
    expect(d.message()).toContain('1 project');
    void d.accept();
  });
  await page.getByTestId('rm-menu').click();
  await page.getByTestId('rm-delete').click();
  await expect(page.getByTestId('rm-name')).toHaveText('Hire a designer');
  await page.getByTestId('rm-switch').click();
  await expect(page.getByTestId('rm-count')).toHaveText('1 roadmap across 3 visions');
  await expectNoRejection(page);
});
