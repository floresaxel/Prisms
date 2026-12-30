/** The MCP tools for the plan, tasks, decisions and rules, through the real client and a real database. */
import { loadRootEnv } from '@prisms/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { McpHarness, type Account, type Answer, type Assistant } from './helpers/mcp';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;
const titles = (list: { title: string }[] | undefined): string[] => (list ?? []).map((x) => x.title);

describe.skipIf(!adminUrl)('MCP: the plan, tasks, decisions and rules', () => {
  let h: McpHarness;
  let me: Account;
  let a: Assistant;

  beforeAll(async () => {
    h = await McpHarness.start(adminUrl!, 'plan');
    me = await h.account();
    a = await h.connect((await h.token(me)).token);
    await a.call('save_vision', { title: 'A home that runs itself', horizon: { amount: 3, unit: 'years' } });
  });
  afterAll(() => h?.stop());

  /** A project of its own for a test, on the vision's roadmap. */
  const project = async (title: string, more: Record<string, unknown> = {}): Promise<Answer> => a.call('save_project', { title, vision: 'A home that runs itself', ...more });

  it('makes a vision, and a project straight under it in a roadmap made for it', async () => {
    const plan = await a.call('get_plan');
    expect(titles(plan.visions)).toEqual(['A home that runs itself', 'Personal']);
    const v = await a.call('get_item', { item: 'A home that runs itself' });
    expect(v).toMatchObject({ type: 'vision', horizon: '3 years' });
    const p = await project('Kitchen', { due: '2027-03-01', budget_hours: 40, tags: ['#Home'], status_note: 'Measuring', done_when: 'We cook in it', task_defaults: { estimate_minutes: 45, steps: ['Read the brief'] }, links: [{ url: 'example.com/plans' }] });
    expect(p).toMatchObject({ title: 'Kitchen', phase: 'idle', due: '2027-03-01', budget_hours: 40, tags: ['home'], status_note: 'Measuring', done_when: 'We cook in it', path: 'A home that runs itself › Direct projects' });
    expect(p.links[0]).toMatchObject({ url: 'https://example.com/plans', label: 'example.com' });
    // only what is given changes, and '' or null clears
    const q = await a.call('save_project', { project: 'Kitchen', due: null, status_note: '', why: 'We eat there' });
    expect(q).toMatchObject({ budget_hours: 40, why: 'We eat there', tags: ['home'] });
    expect(q.due).toBeUndefined();
    expect(q.status_note).toBeUndefined();
    expect(await a.refused('save_project', { title: 'Nowhere' })).toContain('roadmap or vision');
    expect(await a.refused('save_vision', { vision: 'Personal', color: 'red' })).toContain('gray');
  });

  it('creates tasks with defaults, checklists and links, in the order given', async () => {
    await project('Bathroom', { task_defaults: { estimate_minutes: 30, location: 'Upstairs', steps: ['Check the plan'] } });
    const { created, not_created } = await a.call('create_tasks', {
      tasks: [
        { title: 'Buy tiles', in: 'Bathroom', estimate_minutes: 60, due: 'tomorrow', steps: ['Choose', 'Pay'] },
        { title: 'Lay tiles', in: 'Bathroom', depends_on: ['Buy tiles'] },
        { title: 'Lost', in: 'No such project' },
      ],
    });
    expect(titles(created)).toEqual(['Buy tiles', 'Lay tiles']);
    expect(not_created).toEqual([{ item: 'Lost', why: expect.stringContaining('No such project') }]);
    expect(created[0]).toMatchObject({ ref: expect.stringMatching(/^#\d+$/), status: 'available', estimate_minutes: 60, steps: '0/2' });
    expect(created[1]).toMatchObject({ status: 'blocked', estimate_minutes: 30, steps: '0/1', blocked_by: [expect.stringContaining('"Buy tiles" to finish')] });
    const lay = await a.call('get_item', { item: created[1].ref });
    expect(lay).toMatchObject({ location: 'Upstairs', project: 'Bathroom', depends_on: [{ title: 'Buy tiles', link: 'FS' }], steps: [{ title: 'Check the plan', done: false }] });
    expect(titles((await a.call('list_tasks', { in: 'Bathroom', sort: 'plan' })).tasks)).toEqual(['Buy tiles', 'Lay tiles']);
    expect((await a.call('list_tasks', { in: 'Bathroom', sort: 'unblocks_most' })).tasks).toMatchObject([{ title: 'Buy tiles', holds_up: 1 }]);

    // finishing one says what it freed; and the project follows its tasks
    const done = await a.call('complete_tasks', { tasks: ['Buy tiles'] });
    expect(done.now_unblocked).toEqual([expect.stringContaining('Lay tiles')]);
    expect(await a.call('get_item', { item: 'Bathroom' })).toMatchObject({ phase: 'executing', done_tasks: 1, open_tasks: 1 });
    await a.call('complete_tasks', { tasks: ['Lay tiles'], as: 'dropped' });
    expect((await a.call('get_item', { item: 'Bathroom' })).phase).toBe('completed');
    expect(titles((await a.call('list_projects')).projects)).not.toContain('Bathroom');
    const back = await a.call('complete_tasks', { tasks: ['Lay tiles'], done: false });
    expect(back.tasks[0].status).toBe('available');
  });

  it('will not finish what has to wait, and links refuse a loop', async () => {
    await project('Roof');
    await a.call('create_tasks', { tasks: [{ title: 'Scaffold', in: 'Roof' }, { title: 'Slates', in: 'Roof', depends_on: ['Scaffold'] }] });
    expect(await a.refused('complete_tasks', { tasks: ['Slates'] })).toContain('E_COMPLETION_BLOCKED');
    expect(await a.refused('link_items', { add: [{ first: 'Slates', then: 'Scaffold' }] })).toContain('E_CYCLE');
    await a.call('link_items', { remove: [{ first: 'Scaffold', then: 'Slates' }] });
    expect((await a.call('get_item', { item: 'Slates' })).status).toBe('available');
    // a refusal is the assistant's to put right: nothing of it lands in the user's Review
    expect((await a.call('list_reviews')).items).toEqual([]);
    expect((await a.call('get_changes', { include_rejected: true })).changes.some((x: Answer) => x.rejected)).toBe(true);
  });

  it('changes many tasks at once, moves them, and clears fields', async () => {
    await project('Garden');
    await a.call('save_task_group', { title: 'Beds', project: 'Garden' });
    await a.call('create_tasks', { tasks: ['Dig', 'Sow', 'Water'].map((title) => ({ title, in: 'Garden', due: '2027-04-01', estimate_minutes: 20 })) });
    const { tasks } = await a.call('update_tasks', { updates: [{ task: 'Dig', in: 'Beds', due: null, pinned: true, color: 'teal' }, { task: 'Sow', title: 'Sow beans', estimate_minutes: null }] });
    expect(tasks[0]).toMatchObject({ title: 'Dig', pinned: true });
    expect(tasks[0].due).toBeUndefined();
    expect(tasks[1].estimate_minutes).toBeUndefined();
    expect(await a.call('get_item', { item: 'Dig' })).toMatchObject({ task_group: { title: 'Beds' }, color: 'teal' });
    expect((await a.call('move_item', { item: 'Water', before: 'Sow beans' })).order).toEqual(['Water', 'Sow beans']);
    expect((await a.call('list_tasks', { in: 'Garden', no_estimate: true })).tasks).toMatchObject([{ title: 'Sow beans' }]);
    expect(await a.refused('move_item', { item: 'Garden', to: 'Dig' })).toContain('E_HIERARCHY');
  });

  it('edits a checklist by title or number', async () => {
    await project('Shed');
    await a.call('create_tasks', { tasks: [{ title: 'Paint', in: 'Shed', steps: ['Sand', 'Prime', 'Coat'] }] });
    const { steps } = await a.call('edit_steps', { task: 'Paint', tick: ['1'], rename: [{ step: 'Coat', title: 'Two coats' }], remove: ['Prime'], add: ['Clean brushes'] });
    expect(steps.map((s: Answer) => [s.title, s.done])).toEqual([['Sand', true], ['Two coats', false], ['Clean brushes', false]]);
    const again = await a.call('edit_steps', { task: 'Paint', order: ['Clean brushes'] });
    expect(titles(again.steps)).toEqual(['Clean brushes', 'Sand', 'Two coats']);
    expect(await a.refused('edit_steps', { task: 'Paint', tick: ['Varnish'] })).toContain('no step "Varnish"');
    // one call that renames, adds and puts in order may use the names it gives
    const all = await a.call('edit_steps', { task: 'Paint', rename: [{ step: 'Two coats', title: 'Three coats' }], add: ['Tidy', 'Admire'], order: ['Sand', 'Three coats', 'Tidy'] });
    expect(titles(all.steps)).toEqual(['Sand', 'Three coats', 'Tidy', 'Clean brushes', 'Admire']);
    expect(all.steps[0].done).toBe(true);
    expect(titles((await a.call('edit_steps', { task: 'Paint', add: ['Last'] })).steps)).toEqual(['Sand', 'Three coats', 'Tidy', 'Clean brushes', 'Admire', 'Last']);
  });

  it('files a capture, with the project defaults it lacks', async () => {
    await project('Office', { task_defaults: { estimate_minutes: 25, steps: ['Look it up'] } });
    await a.call('capture', { items: [{ title: 'New chair' }, { title: 'Lamp', due: 'today' }] });
    expect(titles((await a.call('list_tasks', { status: ['unassigned'] })).tasks).sort()).toEqual(['Lamp', 'New chair']);
    const { assigned } = await a.call('assign_captures', { captures: ['New chair'], to: 'Office' });
    expect(assigned[0]).toMatchObject({ project: 'Office', estimate_minutes: 25, steps: '0/1', status: 'available' });
    expect(titles((await a.call('list_tasks', { status: ['unassigned'] })).tasks)).toEqual(['Lamp']);
  });

  it('keeps a task as a template and makes tasks from it', async () => {
    await project('Boiler');
    await a.call('create_tasks', { tasks: [{ title: 'Yearly service', in: 'Boiler', estimate_minutes: 90, steps: ['Call', 'File the report'] }] });
    const t = await a.call('save_template', { from_task: 'Yearly service', title: 'Service visit' });
    expect(t).toMatchObject({ ref: 'T1', estimate_minutes: 90, steps: ['Call', 'File the report'] });
    const { created } = await a.call('create_tasks', { tasks: [{ title: 'Service 2027', in: 'Boiler', template: 'T1' }] });
    expect(created[0]).toMatchObject({ ref: expect.stringMatching(/^#T1-\d+$/), estimate_minutes: 90, steps: '0/2' });
    expect((await a.call('get_item', { item: created[0].ref })).title).toBe('Service 2027');
    await a.call('save_template', { template: 'T1', steps: ['Call'] });
    expect((await a.call('list_templates')).templates[0]).toMatchObject({ title: 'Service visit', steps: ['Call'] });
  });

  it('two items of one name have to be told apart', async () => {
    await project('Twin one');
    await project('Twin two');
    await a.call('create_tasks', { tasks: [{ title: 'Same', in: 'Twin one' }, { title: 'Same', in: 'Twin two' }] });
    const why = await a.refused('complete_tasks', { tasks: ['same'] });
    expect(why).toContain('2 items are called "same"');
    expect(why).toContain('Twin one');
  });

  it('deletes with a warning about what goes along, and brings it all back', async () => {
    const p = await project('Attic');
    await a.call('create_tasks', { tasks: [{ title: 'Insulate', in: 'Attic', steps: ['Measure'] }] });
    expect(await a.refused('delete_item', { item: 'Attic' })).toContain('holds 1 task');
    expect((await a.call('get_item', { item: 'Insulate' })).status).toBe('available');
    await a.call('delete_item', { item: 'Attic', confirm_contents: true });
    expect(await a.refused('get_item', { item: p.id })).toContain('restore_item');
    expect((await a.call('list_deleted')).deleted[0]).toMatchObject({ title: 'Attic', with_it: 1 });
    await a.call('restore_item', { id: p.id });
    expect((await a.call('get_item', { item: 'Insulate' })).steps).toMatchObject([{ title: 'Measure' }]);
  });

  it('runs a roadmap: outcomes, milestones, a decision, and an alternate', async () => {
    await a.call('save_roadmap', { vision: 'A home that runs itself', title: 'Energy', standing: 'current' });
    for (const title of ['Survey', 'Solar', 'Heat pump', 'Gas boiler', 'Battery']) await a.call('save_project', { title, roadmap: 'Energy' });
    await a.call('create_tasks', { tasks: ['Survey', 'Solar', 'Heat pump', 'Gas boiler', 'Battery'].map((p) => ({ title: `Do ${p}`, in: p, estimate_minutes: 60 })) });
    await a.call('link_items', { add: [{ first: 'Survey', then: 'Solar' }, { first: 'Heat pump', then: 'Battery' }] });

    const o = await a.call('edit_outcomes', { of: 'Energy', add: [{ name: 'Off gas', statement: 'No gas meter', critical: true }] });
    expect(o.outcomes[0]).toMatchObject({ name: 'Off gas', critical: true, true_now: false });
    await a.call('save_project', { project: 'Solar', delivers_outcome: 'Off gas' });
    expect((await a.call('get_roadmap', { roadmap: 'Energy' })).outcomes[0].delivered_by).toMatchObject([{ title: 'Solar' }]);
    expect(await a.refused('edit_outcomes', { of: 'Energy', update: [{ outcome: 'Off gas', waits_on_vision: 'A home that runs itself' }] })).toContain('wait on each other');

    // a blocking milestone holds up the tasks after it
    const m = await a.call('edit_milestones', { roadmap: 'Energy', add: [{ name: 'Surveyed', projects: ['Survey'], then: ['Battery'] }] });
    expect(m.milestones[0]).toMatchObject({ name: 'Surveyed', blocking: true, reached: false, holding_up: [{ title: 'Battery' }] });
    expect((await a.call('get_item', { item: 'Do Battery' })).blocked_by).toContain('roadmap milestone "Surveyed" is not reached');
    // the board orders by links and scores, so it says when a milestone holds one back
    const held = async () => (await a.call('get_decision_board', { board: 'Heating' })).order.find((x: Answer) => x.title === 'Battery').held_back_by;
    await a.call('save_decision_board', { title: 'Heating' });
    expect(await held()).toEqual([expect.stringContaining('"Surveyed"')]);
    await a.call('complete_tasks', { tasks: ['Do Survey'] });
    expect(await held()).toBeUndefined();
    expect((await a.call('get_roadmap', { roadmap: 'Energy' })).milestones[0].reached).toBe(true);

    // going with one path archives what only the other leads to, and reopening brings it back
    await a.call('edit_decision', { roadmap: 'Energy', action: 'save', question: 'Which heating?', a: { label: 'Pump', projects: ['Heat pump'] }, b: { label: 'Gas', projects: ['Gas boiler'] }, comes_after: ['Survey'] });
    await a.call('clock_in', { task: 'Do Gas boiler' });
    const d = await a.call('edit_decision', { roadmap: 'Energy', action: 'decide', decision: 'Which heating?', choose: 'a' });
    expect(d.decisions[0]).toMatchObject({ chosen: 'a', archived_by_it: [{ title: 'Gas boiler' }] });
    expect(titles(d.projects)).toEqual(['Survey', 'Solar', 'Heat pump', 'Battery']);
    expect((await a.call('get_today')).running).toEqual([]); // the timer under it stopped
    expect((await a.call('get_item', { item: 'Do Gas boiler' })).archived).toBe(true);
    const r = await a.call('edit_decision', { roadmap: 'Energy', action: 'reopen', decision: 'Which heating?' });
    expect(titles(r.projects)).toContain('Gas boiler');

    const copy = await a.call('save_roadmap', { copy_of: 'Energy' });
    expect(copy).toMatchObject({ copied: { projects: 5, tasks: 5 }, roadmap: { title: 'Energy (OR)', standing: 'alternate' } });
    expect(copy.roadmap.outcomes[0].delivered_by).toMatchObject([{ title: 'Solar' }]);
    // switching archives the one that was current; its work leaves the lists until restored
    expect((await a.call('get_plan', { vision: 'Personal', include_archived: true })).archived).toEqual({ roadmaps: 0, projects: 0 });
    const had = (await a.call('get_plan', { include_archived: true })).archived.roadmaps;
    expect(await a.call('save_roadmap', { roadmap: 'Energy (OR)', standing: 'current' })).toMatchObject({ standing: 'current', now_archived: ['Energy'] });
    expect((await a.call('get_plan')).left_out).toMatch(/^\d+ archived roadmaps? and 0 archived projects: include_archived/);
    expect((await a.call('get_plan', { include_archived: true })).archived.roadmaps).toBe(had + 1);
    expect((await a.call('get_roadmap', { roadmap: 'Energy' })).standing).toBe('archived');
    expect((await a.call('save_roadmap', { roadmap: 'Energy', standing: 'restored' })).standing).toBe('alternate');
  });

  it('a temporary roadmap, and a project set aside', async () => {
    expect((await a.call('save_roadmap', { vision: 'Personal', title: 'Trip' })).expires_on).toMatch(/^\d{4}-/);
    expect((await a.call('save_roadmap', { roadmap: 'Trip', expires_on: null })).expires_on).toBeUndefined();
    await a.call('save_project', { title: 'Packing', roadmap: 'Trip' });
    await a.call('create_tasks', { tasks: [{ title: 'Find passport', in: 'Packing' }] });
    expect(await a.call('save_project', { project: 'Packing', set_aside: { until: '2030-01-01' } })).toMatchObject({ set_aside: true, set_aside_until: '2030-01-01' });
    expect((await a.call('list_tasks', { in: 'Packing' })).tasks).toEqual([]);
    const away = await a.call('get_item', { item: 'Find passport' }); // not now is not archived
    expect(away.set_aside).toBe('with its project, back on 2030-01-01');
    expect(away.archived).toBeUndefined();
    expect(await a.refused('clock_in', { task: 'Find passport' })).toContain('set aside');
    await a.call('save_project', { project: 'Packing', set_aside: false });
    expect(titles((await a.call('list_tasks', { in: 'Packing' })).tasks)).toEqual(['Find passport']);
  });

  it('a decision board orders projects, and its order can be put to use', async () => {
    await a.call('save_project', { title: 'Small and due', vision: 'Personal', due: 'tomorrow' });
    await a.call('save_project', { title: 'Large and open', vision: 'Personal' });
    await a.call('create_tasks', { tasks: [{ title: 'S', in: 'Small and due', estimate_minutes: 60 }, { title: 'L', in: 'Large and open', estimate_minutes: 3000 }] });
    const b = await a.call('save_decision_board', { title: 'First things', hours_a_week: 5 });
    expect(b.criteria.map((x: Answer) => x.label)).toEqual(['Impact', 'Deadline', 'Unblocks', 'Quick']);
    const place = (x: Answer, t: string): number => x.order.find((o: Answer) => o.title === t).place;
    expect(await a.refused('save_decision_board', { board: 'Second things', hours_a_week: 5 })).toContain('without `board` makes one');
    expect(place(b, 'Small and due')).toBeLessThan(place(b, 'Large and open'));
    await a.call('set_scores', { board: 'First things', scores: [{ project: 'Large and open', criterion: 'Impact', score: 10 }] });
    expect(await a.refused('set_scores', { board: 'First things', scores: [{ project: 'Large and open', criterion: 'Deadline', score: 1 }] })).toContain('scored by Prisms');
    await a.call('save_criterion', { board: 'First things', criterion: 'Impact', weight: 5 });
    const pinned = await a.call('save_decision_board', { board: 'First things', pin: ['Large and open'], use_order: true });
    expect(pinned.order[0]).toMatchObject({ title: 'Large and open', pinned: true, place: 1 });
    expect(pinned.order_in_use_since).toBeDefined();
    await a.call('save_criterion', { board: 'First things', label: 'Joy', weight: 2 });
    const joy = (await a.call('get_decision_board', { board: 'First things' })).criteria.find((x: Answer) => x.label === 'Joy');
    await a.call('delete_record', { kind: 'criterion', ids: [joy.id] });
    expect((await a.call('get_decision_board', { board: 'First things' })).criteria).toHaveLength(4);
  });

  it('automations and blocker rules', async () => {
    await project('Letters');
    const rule = await a.call('save_automation', { when: 'task_completed', only_if: { fact: 'node.title', op: 'matches', value: '^Send' }, adds: [{ title: 'Chase: {trigger.title}', due: 'trigger.completed_at + P3D', estimate_minutes: 5 }] });
    await a.call('create_tasks', { tasks: [{ title: 'Send the letter', in: 'Letters' }, { title: 'Stamp', in: 'Letters' }] });
    const done = await a.call('complete_tasks', { tasks: ['Send the letter'] });
    expect(done.added_by_automations).toMatchObject([{ title: 'Chase: Send the letter', project: 'Letters', estimate_minutes: 5 }]);
    await a.call('save_automation', { automation: rule.id, on: false });
    expect((await a.call('list_rules')).automations[0].on).toBe(false);
    await a.call('delete_record', { kind: 'automation', ids: [rule.id] });
    expect(await a.refused('save_automation', { when: 'task_created', only_if: { nonsense: 1 }, adds: [{ title: 'x' }] })).toContain('not a condition');

    const block = await a.call('save_blocker', { label: 'Post office shut', under: 'Letters', blocked_while: { fact: 'node.title', op: 'eq', value: 'Stamp' } });
    expect(block.now_blocking).toEqual([expect.stringContaining('Stamp')]);
    expect((await a.call('get_item', { item: 'Stamp' })).blocked_by).toEqual(['blocker rule: Post office shut']);
    await a.call('save_blocker', { blocker: block.id, on: false });
    expect((await a.call('get_item', { item: 'Stamp' })).status).toBe('available');
  });

  it('sprints make their work prioritized', async () => {
    await project('Fence');
    await a.call('create_tasks', { tasks: [{ title: 'Posts', in: 'Fence' }] });
    await a.call('save_sprint', { title: 'This week', starts: 'today', ends: 'tomorrow', add: ['Fence'] });
    expect((await a.call('get_item', { item: 'Posts' })).status).toBe('prioritized');
    expect(titles((await a.call('list_tasks', { sprint: 'This week' })).tasks)).toEqual(['Posts']);
    // a task that is there through its project is not "not in the sprint"
    expect(await a.refused('save_sprint', { sprint: 'This week', remove: ['Posts'] })).toMatch(/only because its project "Fence" is/);
    await a.call('save_sprint', { sprint: 'This week', remove: ['Fence'] });
    expect(await a.refused('save_sprint', { sprint: 'This week', remove: ['Posts'] })).toContain('is not in the sprint');
    expect((await a.call('list_sprints')).sprints[0].items).toBeUndefined();
    await a.call('delete_record', { kind: 'sprint', ids: ['This week'] });
  });

  it('an assistant wins over a device whose clock runs ahead, and over nothing else', async () => {
    const p = await project('Clocks');
    // a phone ten minutes fast renames it; the assistant then renames it knowingly
    await h.upload(me, [{ name: 'node.rename', payload: { id: p.id, title: 'From the phone' } }], Date.now() + 600_000);
    await a.call('save_project', { project: p.id, title: 'From the assistant' });
    expect((await a.call('get_item', { item: p.id })).title).toBe('From the assistant');
    expect((await a.call('get_changes', { mine: true, limit: 5 })).changes[0]).toMatchObject({ change: 'node.rename', by: 'assistant: Test assistant' });
  });

  it('raw commands: described, checked before any runs, and stopped at the first refusal', async () => {
    const d = await a.call('describe_commands', { names: ['group.create'] });
    expect(d.commands[0].payload.properties).toHaveProperty('diagram_id');
    const roadmap = (await a.call('get_plan')).visions[0].roadmaps[0].id;
    const { done } = await a.call('run_commands', { commands: [{ name: 'group.create', payload: { diagram_id: roadmap, label: 'Ideas' } }] });
    expect(done[0].id).toMatch(/^[0-9a-f-]{36}$/);
    const bad = await a.refused('run_commands', { commands: [{ name: 'group.update', payload: { id: done[0].id, label: 'Changed' } }, { name: 'group.update', payload: { id: done[0].id } }] });
    expect(bad).toContain('Nothing was run');
    expect(await h.sql`SELECT label FROM diagram_groups WHERE id = ${done[0].id}`).toMatchObject([{ label: 'Ideas' }]);
  });

  it('finds things by any of their words', async () => {
    await project('Paint colors', { description: 'Swatches for the hallway' });
    expect((await a.call('search', { query: 'hallway swatches' })).results).toMatchObject([{ type: 'project', title: 'Paint colors', found_in: 'Swatches for the hallway' }]);
    expect((await a.call('search', { query: 'paint', types: ['project'] })).results[0].title).toBe('Paint colors');
    // nothing found is not "there is none": it says what to try, and what it left out
    expect(await a.call('search', { query: 'zebra' })).toMatchObject({ results: [], total: 0, tip: expect.stringContaining('shorter form') });
    await a.call('create_tasks', { tasks: [{ title: 'Order swatchbooks', in: 'Paint colors' }] });
    await a.call('complete_tasks', { tasks: ['Order swatchbooks'] });
    const gone = await a.call('search', { query: 'swatchbooks', types: ['task'] });
    expect(gone).toMatchObject({ total: 0, left_out: expect.stringContaining('1 more is finished') });
    expect(gone.tip).toBeUndefined();
  });

  // found by letting assistants loose on it that know nothing but the tools
  it('says what a list leaves out, and what a name belongs to', async () => {
    await project('Porch');
    await a.call('create_tasks', { tasks: [{ title: 'Sweep the porch', in: 'Porch' }] });
    const before = await a.call('list_projects', { vision: 'A home that runs itself' });
    await a.call('complete_tasks', { tasks: ['Sweep the porch'] });
    const after = await a.call('list_projects', { vision: 'A home that runs itself' });
    expect(titles(before.projects)).toContain('Porch');
    expect(titles(after.projects)).not.toContain('Porch');
    expect(after.left_out).toMatch(/^\d+ completed \(ask for them with phase\), \d+ archived/);
    const all = await a.call('list_projects', { phase: ['idle', 'planned', 'executing', 'completed'], include_archived: true });
    expect(all.left_out).toBeUndefined();
    expect(titles(all.projects)).toContain('Porch');

    await a.call('save_project', { title: 'Resting', vision: 'Personal', set_aside: { until: null } });
    await a.call('create_tasks', { tasks: [{ title: 'Later', in: 'Resting' }] });
    expect(await a.call('list_tasks', { in: 'Resting' })).toMatchObject({ tasks: [], left_out: expect.stringContaining('1 more is archived or set aside') });

    expect(await a.refused('update_tasks', { updates: [{ task: 'Porch', due: 'today' }] })).toContain('"Porch" is a project, not a task');
    await a.call('save_habit', { title: 'Tidy up', vision: 'Personal' });
    expect(await a.refused('get_item', { item: 'Tidy up' })).toContain('is a habit');
    expect(await a.refused('describe_commands', { names: ['create_tasks'] })).toContain('is a tool of its own');
    expect(await a.refused('describe_commands', { names: ['node.paint'] })).toContain('There is no command "node.paint"');
    expect((await a.call('describe_commands', { names: ['group.create'] })).commands[0].note).toContain('edit_milestones');
  });

  it("arranges a roadmap's picture, and reads it back", async () => {
    await a.call('save_roadmap', { vision: 'A home that runs itself', title: 'Cellar' });
    for (const title of ['Dig out', 'Tank', 'Shelves']) await a.call('save_project', { title, roadmap: 'Cellar' });
    expect((await a.call('get_roadmap', { roadmap: 'Cellar' })).projects.some((p: Answer) => 'card_at' in p)).toBe(false);
    const placed = await a.call('arrange_roadmap', { roadmap: 'Cellar', cards: [{ project: 'Tank', x: 500, y: 40 }, { project: 'Dig out', x: 40.4, y: 40 }] });
    expect(placed).toEqual({ roadmap: 'Cellar', cards: [{ project: 'Dig out', x: 40, y: 40 }, { project: 'Tank', x: 500, y: 40 }], placed_by_the_app: ['Shelves'] });
    await a.call('arrange_roadmap', { roadmap: 'Cellar', cards: [{ project: 'Tank', x: 10, y: 200 }] });
    const spots = (await a.call('get_roadmap', { roadmap: 'Cellar' })).projects.map((p: Answer) => [p.title, p.card_at]);
    expect(spots).toEqual([['Dig out', { x: 40, y: 40 }], ['Tank', { x: 10, y: 200 }], ['Shelves', undefined]]);
    expect(await a.refused('arrange_roadmap', { roadmap: 'Cellar', cards: [{ project: 'Kitchen', x: 0, y: 0 }] })).toContain('not on the roadmap');
    expect(await a.refused('arrange_roadmap', { roadmap: 'Cellar', cards: [{ project: 'Tank', x: 0, y: 0 }, { project: 'Tank', x: 1, y: 1 }] })).toContain('given twice');
  });
});
