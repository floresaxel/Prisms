/**
 * A roadmap well under way, on a fresh account: seven finished phases, twelve projects being
 * worked on (eight of them linked alike), four to come, six outcomes, a milestone and links that
 * a longer way round already says. For the specs of Plan › Roadmap › Flow's folded board.
 */
import { randomUUID } from 'node:crypto';

import { expect, type Locator, type Page } from '@playwright/test';

import { goto } from './nav';

const TABS = ['Roadmaps tab', 'Tasks tab', 'Projects tab', 'Agenda tab', 'Clock-in tab', 'My Day tab', 'Habits tab', 'Journal tab'];
const PROJECTS: readonly (readonly [string, string, 'done' | 'now' | 'todo'])[] = [
  ['Concept', 'A', 'done'], ['Brand identity', 'A', 'done'],
  ['Architecture', 'B', 'done'], ['Core engine', 'B', 'done'], ['v1.4 Convergence', 'B', 'done'],
  ['Desktop alpha', 'C', 'done'], ['Web redesign', 'C', 'done'], ['Early web UX', 'C', 'done'],
  ...TABS.map((t) => [t, 'D', 'now'] as const),
  ['Android app', 'E', 'done'], ['iPhone app', 'E', 'now'], ['Watch apps', 'E', 'now'],
  ['Accounts', 'F', 'now'], ['Landing page', 'F', 'now'], ['Closed beta', 'F', 'todo'], ['Load testing', 'F', 'todo'], ['Public beta', 'F', 'todo'], ['Launch', 'F', 'todo'],
];
const OUTCOMES = { A: 'Concept & brand identity', B: 'Local-first core & sync engine', C: 'Multi-platform alpha', D: 'Planning & execution workspaces', E: 'Phone and watch apps', F: 'Public beta and launch' };
const LINKS: readonly (readonly [string, string])[] = [
  ['Concept', 'Brand identity'], ['Concept', 'Architecture'], ['Brand identity', 'Web redesign'], ['Architecture', 'Core engine'],
  ['Core engine', 'Desktop alpha'], ['Desktop alpha', 'v1.4 Convergence'], ['v1.4 Convergence', 'Web redesign'],
  ['Web redesign', 'Early web UX'], ['Web redesign', 'Android app'],
  ...TABS.map((t) => ['Early web UX', t] as const), ['Early web UX', 'Accounts'], ['Early web UX', 'Landing page'],
  ['Android app', 'iPhone app'], ['Android app', 'Watch apps'],
  ...TABS.map((t) => [t, 'Closed beta'] as const), ['iPhone app', 'Closed beta'], ['Watch apps', 'Closed beta'],
  ['Accounts', 'Load testing'], ['Closed beta', 'Public beta'], ['Load testing', 'Public beta'], ['Landing page', 'Public beta'], ['Public beta', 'Launch'],
  // said already, the long way round
  ['Desktop alpha', 'Web redesign'], ['Web redesign', 'Tasks tab'],
];

let seq = 0;
const cmd = (name: string, payload: unknown) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-e2e`, payload, schema_version: 1 });

/** Registers, seeds the roadmap and opens it on Plan › Roadmap. Returns each project's id by its title. */
export async function openLaunchRoadmap(page: Page): Promise<{ id: Record<string, string>; flow: Locator }> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('input[autocomplete="name"]').fill('Fold User');
  await page.getByTestId('email').fill(`e2e-rmfold-${Date.now()}@prisms.test`);
  await page.getByTestId('password').fill('e2e-password-123');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('sync-state')).toBeVisible();

  const id: Record<string, string> = Object.fromEntries(PROJECTS.map(([title]) => [title, randomUUID()]));
  const [v, r] = [randomUUID(), randomUUID()];
  const sort = (i: number) => `a${String(i).padStart(3, '0')}`;
  const outcomes = Object.entries(OUTCOMES).map(([o, name]) => ({ id: `o-${o}`, name, statement: '', measure: '' }));
  const milestones = [{ id: randomUUID(), name: 'Alpha ready', blocking: false, projectIds: [id['Early web UX'], id['Android app']], afterIds: [] }];
  const now = new Date().toISOString();
  const nodes = [
    cmd('node.create', { id: v, node_type: 'vision', title: 'Launch Prisms', sort_order: 'a0', attributes: { color: 'orange' } }),
    cmd('node.create', { id: r, node_type: 'roadmap', title: 'Build Prisms', sort_order: 'a0', parent_id: v, attributes: { outcomes, milestones } }),
    ...PROJECTS.map(([title, o], i) => cmd('node.create', { id: id[title], node_type: 'project', title, sort_order: sort(i), parent_id: r, attributes: { outcome_id: `o-${o}` } })),
  ];
  const tasks = PROJECTS.flatMap(([title, , state], i) => {
    const first = randomUUID();
    const make = (tid: string, name: string, s: string) => cmd('node.create', { id: tid, node_type: 'task', title: name, sort_order: s, parent_id: id[title], estimate_minutes: 60 });
    return [
      make(first, `First step ${i}`, 'a0'),
      ...(state === 'now' ? [make(randomUUID(), `Next step ${i}`, 'a1')] : []),
      ...(state === 'todo' ? [] : [cmd('node.check_off', { id: first, completed_at: now })]),
    ];
  });
  const edges = LINKS.map(([a, b]) => cmd('edge.create', { id: randomUUID(), predecessor_id: id[a], successor_id: id[b], edge_type: 'FS', lag_minutes: 0 }));
  for (const commands of [nodes, tasks, edges]) expect((await page.request.post('/sync/upload', { data: { device_id: 'e2e-seed', commands } })).ok()).toBeTruthy();

  await goto(page, 'roadmap');
  await page.getByTestId('rm-switch').click({ timeout: 30_000 });
  await page.getByTestId(`rm-item-${r}`).click();
  const flow = page.getByTestId('rf');
  await expect(flow).toHaveAttribute('data-layout', 'structured');
  await expect(flow.getByTestId(`rf-card-${id['Launch']}`)).toHaveAttribute('data-step', '11', { timeout: 30_000 });
  await expect(page.getByTestId('sync-state')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 });
  return { id, flow };
}
