/** Where a line of the Journal is filed: the project of its dates, and the milestones that hold them. */
import { buildTreeIndex, MAX_ROADMAP_MILESTONES, readRoadmapMilestones, type Node } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';
import { describe, expect, it, vi } from 'vitest';

import { addJournalTask, settleFiling, withPeriodProject, type Filing, type NoteDates, type PeriodProject } from '../src/journal-tasks';

const p = (id: string, scale: PeriodProject['scale'], start: string): PeriodProject => ({ id, scale, start });
const groups = (attributes: unknown) => Object.fromEntries(readRoadmapMilestones(attributes).map((m) => [m.name, m.projectIds]));
/** The projects added one after the other, as their notes are first used. */
const addAll = (list: readonly PeriodProject[], format: 'iso' | 'us' = 'iso', from: Record<string, unknown> = {}) =>
  list.reduce<Record<string, unknown>>((at, x, i) => withPeriodProject(at, x, list.slice(0, i), format), from);

describe('the milestones of months and quarters', () => {
  const W53 = p('w53', 'week', '2026-12-28'); // Thursday 31 December: December's
  const W1 = p('w1', 'week', '2027-01-04');
  const W5 = p('w5', 'week', '2027-02-01');
  const JAN = p('jan', 'month', '2027-01-01');
  const FEB = p('feb', 'month', '2027-02-01');
  const Q1 = p('q1', 'quarter', '2027-01-01');

  it('a week alone makes none; its month gathers it, and the weeks that come later', () => {
    expect(groups(addAll([W1]))).toEqual({});
    expect(groups(addAll([W53, W1, JAN]))).toEqual({ 'January 2027': ['jan', 'w1'] });
    expect(groups(addAll([JAN, W53, W1, W5]))).toEqual({ 'January 2027': ['jan', 'w1'] });
  });

  it('a quarter holds its months and their weeks, in whatever order they are made', () => {
    const all = [W53, W1, W5, JAN, FEB, Q1];
    const sorted = (list: PeriodProject[]) => Object.fromEntries(Object.entries(groups(addAll(list))).map(([k, v]) => [k, [...v].sort()]));
    const want = { 'January 2027': ['jan', 'w1'], 'February 2027': ['feb', 'w5'], 'Q1 2027': ['feb', 'jan', 'q1', 'w1', 'w5'] };
    expect(sorted(all)).toEqual(want);
    expect(sorted([...all].reverse())).toEqual(want);
  });

  it('a week over two months is in the one most of it is in, as the user’s weeks go', () => {
    const week = p('w', 'week', '2027-03-29'); // Mon 29 March to Sun 4 April; from Sunday, 28 March to Sat 3 April
    const months = [p('mar', 'month', '2027-03-01'), p('apr', 'month', '2027-04-01'), week];
    expect(groups(addAll(months, 'iso'))).toEqual({ 'March 2027': ['mar'], 'April 2027': ['apr', 'w'] });
    expect(groups(addAll(months, 'us'))).toEqual({ 'March 2027': ['mar', 'w'], 'April 2027': ['apr'] });
  });

  it('holds nothing back, keeps what the user did, and what else the roadmap has', () => {
    const before = { implicit_default: true, milestones: [{ id: 'mine', name: 'Mine', blocking: true, projectIds: ['x'], afterIds: [] }] };
    const after = addAll([JAN], 'iso', before);
    expect(after['implicit_default']).toBe(true);
    const [mine, jan] = readRoadmapMilestones(after);
    expect(mine).toMatchObject({ id: 'mine', projectIds: ['x'] });
    expect(jan).toMatchObject({ blocking: false });
    expect(jan!.grow).toBeUndefined();
    expect(readRoadmapMilestones(addAll([JAN, Q1]))[1]!.grow!.t).toBeGreaterThan(0); // room for its months' names
    // renamed by the user, it is still January's
    const renamed = { milestones: [{ ...jan!, name: 'New start' }] };
    expect(groups(withPeriodProject(renamed, W1, [JAN], 'iso'))).toEqual({ 'New start': ['jan', 'w1'] });
  });

  it('when the roadmap is full, the oldest of these makes room, never one of the user’s', () => {
    const own = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `u${i}`, name: `U${i}`, blocking: true, projectIds: ['x'], afterIds: [] }));
    const nearly = addAll([p('old', 'month', '2025-01-01'), p('newer', 'month', '2025-02-01')], 'iso', { milestones: own(MAX_ROADMAP_MILESTONES - 2) });
    const names = Object.keys(groups(withPeriodProject(nearly, JAN, [], 'iso')));
    expect(names).toHaveLength(MAX_ROADMAP_MILESTONES);
    expect(names).not.toContain('January 2025');
    expect(names.slice(-2)).toEqual(['February 2025', 'January 2027']);
    const full = { milestones: own(MAX_ROADMAP_MILESTONES) };
    expect(Object.keys(groups(withPeriodProject(full, JAN, [], 'iso')))).not.toContain('January 2027');
  });
});

describe('filing a task', () => {
  const node = (id: string, node_type: string, parent_id: string | null, title: string, attributes: object = {}) =>
    ({ id, node_type, parent_id, title, attributes, sort_order: 'a0', deleted_at: null, completed_at: null }) as unknown as Node;
  const personal = node('me', 'vision', null, 'Personal', { personal: true });
  const direct = node('direct', 'roadmap', 'me', 'Personal Projects', { implicit_default: true });
  const setup = (...nodes: Node[]) => {
    const made: Node[] = [];
    let n = 0;
    const commands = {
      createRoadmap: vi.fn(async () => 'direct'),
      createProject: vi.fn(async (i: { title: string; attributes?: object }) => {
        const id = `p${++n}`;
        made.push(node(id, 'project', 'direct', i.title, i.attributes));
        return id;
      }),
      createTask: vi.fn(async () => 't'),
      patchNodeAttributes: vi.fn(async (_id: string, patch: (now: object) => object) => void Object.assign(direct.attributes, patch(direct.attributes))),
    };
    const filing: Filing = new Map();
    const tree = () => buildTreeIndex([personal, direct, ...nodes, ...made]);
    const add = (of: NoteDates, at = tree()) => addJournalTask(at, commands as unknown as PrismsCommands, filing, { id: 't', title: 'x' }, of, 'iso');
    return { commands, filing, tree, add };
  };

  it('a project once per week, also across years and after it was renamed', async () => {
    const renamed = node('old', 'project', 'direct', 'The launch', { journal_period: 'week:2027-01-04' });
    const { commands, add } = setup(renamed);
    expect(await add({ scale: 'week', start: '2027-01-04' })).toEqual({ project: 'The launch', vision: 'Personal', due: '2027-01-10' });
    expect(commands.createProject).not.toHaveBeenCalled();
    await add({ scale: 'week', start: '2028-01-03' }); // Week 1 again, a year on
    expect(commands.createProject).toHaveBeenCalledWith(expect.objectContaining({ title: 'Week 1' }));
  });

  it('two at once share the project, and so does the next before the tree has it', async () => {
    const { commands, filing, tree, add } = setup();
    const before = tree();
    const month: NoteDates = { scale: 'month', start: '2027-02-01' };
    await Promise.all([add(month, before), add(month, before)]);
    await add(month, before);
    expect(commands.createProject).toHaveBeenCalledTimes(1);
    expect(commands.createTask).toHaveBeenCalledTimes(3);
    expect(commands.createTask).toHaveBeenLastCalledWith(expect.objectContaining({ parentId: 'p1', dueDate: '2027-02-28' }));
    expect(commands.patchNodeAttributes).toHaveBeenCalledTimes(1);
    settleFiling(tree(), filing);
    expect(filing.size).toBe(0);
  });

  it('a project that could not be made is tried again', async () => {
    const { commands, add } = setup();
    commands.createProject.mockRejectedValueOnce(new Error('no'));
    await expect(add({ scale: 'quarter', start: '2027-01-01' })).rejects.toThrow('no');
    expect(await add({ scale: 'quarter', start: '2027-01-01' })).toMatchObject({ project: 'Q1 2027', due: '2027-03-31' });
  });
});
